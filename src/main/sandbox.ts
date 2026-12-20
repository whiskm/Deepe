/**
 * Этап 6, прототип: запуск проверочной команды в изолированной копии проекта на Windows.
 * По умолчанию выключен, приложение его не вызывает. Согласованная архитектура: Deepe-Team #17.
 *
 * - Копия: файлы проекта копируются в отдельный каталог. Ссылки и junction не раскрываются,
 *   копия отклоняется с путём ссылки. Файлы секретов и каталог .git не копируются.
 * - Запуск: build/helper/deepe-sandbox.exe (SandboxRunner.cs). AppContainer без возможностей (нет сети),
 *   запись только в копию, Job Object с лимитами, окружение без переменных хоста.
 * - Перед запуском проба изоляции: если контейнер читает или пишет вне копии, запуск запрещён.
 * - Правки из копии в проект не переносятся. Копия и профиль контейнера удаляются после запуска
 *   и при следующем запуске, если прошлый процесс упал.
 *
 * Модуль без Electron: проверяется scripts/check-sandbox.cjs.
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, type Stats, readFileSync, realpathSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface SandboxLimits {
  memoryMb: number
  processes: number
  cpuSeconds: number
  wallSeconds: number
  outputBytes: number
  /** ограничения копии */
  maxFiles: number
  maxBytes: number
}

export const DEFAULT_LIMITS: SandboxLimits = {
  memoryMb: 512, processes: 16, cpuSeconds: 60, wallSeconds: 60, outputBytes: 65536,
  maxFiles: 5000, maxBytes: 200 * 1024 * 1024
}

export type SandboxRefusalReason =
  | 'disabled' | 'platform' | 'helper_missing' | 'link' | 'too_large' | 'isolation_unavailable' | 'helper_error'

export interface SandboxRefusal { ok: false, reason: SandboxRefusalReason, detail: string }

export interface SandboxCopy { ok: true, id: string, dir: string, copy: string, skipped: string[] }

export interface SandboxResult {
  ok: true
  exit: number | null
  timedOut: boolean
  /** какой лимит Job Object сработал */
  limit: 'cpu' | 'processes' | 'memory' | null
  seconds: number
  peakMemoryMb: number
  truncated: boolean
  output: string
}

/** Имена файлов с секретами: в копию не попадают. Проверка по имени, содержимое не читается. */
const SECRET_FILE = /^(?:\.env.*|.+\.(?:pem|pfx|p12|key|keystore|jks)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|secrets?\.(?:json|txt)|credentials(?:\.json)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials)$/i
/** Каталоги, которые не копируются: история и настройки git могут содержать токены. */
const SKIP_DIR = /^\.git$/i
// Эвристика для известных форматов, не гарантия отсутствия секретов.
const CREDENTIAL = /(?:api[_ -]?key|token|токен|парол[ья]|secret|passw(?:or)?d)["']?\s*[:=]|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{16,}|\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[\w-]+|-----BEGIN [\w ]*PRIVATE KEY-----/iu
const OWNER = '.deepe-sandbox-owner'
const NAME = /^Deepe\.Sandbox\.[0-9a-f]{16}$/

export function isSecretFile(name: string): boolean {
  return SECRET_FILE.test(name)
}

/** Почему запуск невозможен ещё до копии. null: можно готовить копию. */
export function sandboxAvailability(opts: { enabled: boolean, helper: string, platform?: string, osRelease?: string }): SandboxRefusal | null {
  if (opts.enabled !== true) return { ok: false, reason: 'disabled', detail: 'Изолированный запуск выключен' }
  if ((opts.platform ?? process.platform) !== 'win32') return { ok: false, reason: 'platform', detail: 'Изоляция есть только на Windows' }
  const build = Number((opts.osRelease ?? release()).split('.')[2])
  if (!(build >= 17763)) return { ok: false, reason: 'platform', detail: 'Нужна Windows 10 1809 или новее' }
  if (!existsSync(opts.helper)) return { ok: false, reason: 'helper_missing', detail: 'Нет помощника изоляции' }
  return null
}

function separateRoots(source: string, root: string): boolean {
  const src = realpathSync(source)
  let ancestor = resolve(root)
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) return false
    ancestor = parent
  }
  if (lstatSync(ancestor).isSymbolicLink() || !lstatSync(ancestor).isDirectory()) return false
  const dst = resolve(realpathSync(ancestor), relative(ancestor, root))
  const outside = (path: string) => isAbsolute(path) || path === '..' || path.startsWith('..' + sep)
  return outside(relative(src, dst)) && outside(relative(dst, src))
}

// Проверяем именно открытый файл до чтения и после. Рост файла не увеличивает буфер.
function readPlannedFile(path: string, expected: Stats): Buffer | null {
  const same = (st: Stats) => st.isFile() && st.nlink === 1 && st.dev === expected.dev &&
    st.ino === expected.ino && st.size === expected.size && st.mtimeMs === expected.mtimeMs &&
    st.ctimeMs === expected.ctimeMs
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    if (!same(fstatSync(fd))) return null
    const data = Buffer.alloc(expected.size)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset)
      if (!n) return null
      offset += n
    }
    return same(fstatSync(fd)) ? data : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Копия проекта в root/<id>/project. Ссылка или junction в любом месте дерева отклоняют копию:
 * содержимое за ссылкой не раскрывается. Секреты и .git пропускаются, их пути возвращаются в skipped.
 */
export function prepareSandboxCopy(source: string, root: string, limits: Pick<SandboxLimits, 'maxFiles' | 'maxBytes'> = DEFAULT_LIMITS): SandboxCopy | SandboxRefusal {
  const top = lstatSync(source)
  if (top.isSymbolicLink()) return { ok: false, reason: 'link', detail: 'Папка проекта сама является ссылкой' }
  if (!top.isDirectory()) return { ok: false, reason: 'link', detail: 'Папка проекта не найдена' }
  if (!separateRoots(source, root)) return { ok: false, reason: 'link', detail: 'Нужен отдельный каталог песочницы' }
  if (!Number.isSafeInteger(limits.maxFiles) || limits.maxFiles < 1 || !Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 0) {
    return { ok: false, reason: 'too_large', detail: 'Неверные ограничения копии' }
  }
  // Сначала обход без записи: отказ не оставляет частичной копии.
  const plan: { from: string, rel: string, dir: boolean, stat: import('node:fs').Stats }[] = []
  const skipped: string[] = []
  let bytes = 0
  const walk = (dir: string): SandboxRefusal | null => {
    for (const name of readdirSync(dir).sort()) {
      const from = join(dir, name)
      const rel = relative(source, from).split(sep).join('/')
      const st = lstatSync(from)
      if (st.isSymbolicLink()) return { ok: false, reason: 'link', detail: `Ссылка не раскрывается: ${rel}` }
      if (plan.length + skipped.length >= limits.maxFiles) return { ok: false, reason: 'too_large', detail: 'Слишком много элементов' }
      if (st.isDirectory()) {
        if (SKIP_DIR.test(name)) { skipped.push(rel + '/'); continue }
        plan.push({ from, rel, dir: true, stat: st })
        const bad = walk(from)
        if (bad) return bad
        continue
      }
      if (!st.isFile() || st.nlink !== 1) return { ok: false, reason: 'link', detail: `Особый файл не копируется: ${rel}` }
      if (isSecretFile(name)) { skipped.push(rel); continue }
      bytes += st.size
      plan.push({ from, rel, dir: false, stat: st })
      if (plan.length > limits.maxFiles || bytes > limits.maxBytes) {
        return { ok: false, reason: 'too_large', detail: `Проект больше лимита копии: ${limits.maxFiles} файлов или ${Math.round(limits.maxBytes / 1048576)} МБ` }
      }
    }
    return null
  }
  const bad = walk(source)
  if (bad) return bad
  const id = randomBytes(8).toString('hex')
  const dir = join(root, id)
  const copy = join(dir, 'project')
  mkdirSync(root, { recursive: true })
  mkdirSync(dir, { mode: 0o700 })
  try {
    writeFileSync(join(dir, OWNER), id + ':' + process.pid, { flag: 'wx' })
    mkdirSync(copy)
    for (const item of plan) {
      const current = lstatSync(item.from)
      if (current.isSymbolicLink() || current.dev !== item.stat.dev || current.ino !== item.stat.ino ||
          current.size !== item.stat.size || current.mtimeMs !== item.stat.mtimeMs ||
          (!item.dir && (!current.isFile() || current.nlink !== 1))) {
        rmSync(dir, { recursive: true, force: true })
        return { ok: false, reason: 'link', detail: 'Проект изменился при копировании' }
      }
      const to = join(copy, ...item.rel.split('/'))
      if (item.dir) mkdirSync(to)
      else {
        // Проверяем и записываем один и тот же буфер. Содержимое не журналируем.
        const data = readPlannedFile(item.from, item.stat)
        if (data === null) {
          rmSync(dir, { recursive: true, force: true })
          return { ok: false, reason: 'link', detail: 'Не удалось подтвердить исходный файл при чтении' }
        }
        const text = data.toString('utf8').replace(/(\0|\p{Cf})/gu, '')
        if (CREDENTIAL.test(text)) {
          skipped.push(item.rel)
          continue
        }
        writeFileSync(to, data, { flag: 'wx' })
      }
    }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    throw err
  }
  return { ok: true, id, dir, copy, skipped }
}

export function containerName(id: string): string {
  return `Deepe.Sandbox.${id}`
}

function helperCall(helper: string, args: string[], timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    execFile(helper, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) { reject(new Error('Ошибка запуска помощника изоляции')); return }
      const line = String(stdout).trim().split(/\r?\n/).pop() ?? ''
      try {
        resolve(JSON.parse(line))
      } catch {
        reject(err ?? new Error('Помощник изоляции не ответил'))
      }
    })
  })
}

// Диапазоны SandboxRunner.cs. Проверяем до вычисления таймера и запуска помощника.
function checkRunLimits(l: SandboxLimits): SandboxRefusal | null {
  const valid = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max
  if (valid(l.memoryMb, 16, 8192) && valid(l.processes, 1, 256) && valid(l.cpuSeconds, 1, 3600) &&
      valid(l.wallSeconds, 1, 3600) && valid(l.outputBytes, 1024, 4 * 1024 * 1024)) return null
  return { ok: false, reason: 'helper_error', detail: 'Неверные ограничения запуска' }
}

/** Одна команда cmd.exe в копии. Окружение хоста, сеть и запись вне копии недоступны. */
export async function runInCopy(helper: string, copy: SandboxCopy, command: string, limits: SandboxLimits = DEFAULT_LIMITS): Promise<SandboxResult | SandboxRefusal> {
  if (/[\r\n\0]/.test(command)) return { ok: false, reason: 'helper_error', detail: 'Команда в несколько строк не поддерживается' }
  const invalid = checkRunLimits(limits)
  if (invalid) return invalid
  const maxOutput = limits.outputBytes
  const args = ['run', '--name', containerName(copy.id), '--dir', copy.copy,
    '--command-b64', Buffer.from(command, 'utf8').toString('base64'),
    '--memory-mb', String(limits.memoryMb), '--processes', String(limits.processes),
    '--cpu-seconds', String(limits.cpuSeconds), '--wall-seconds', String(limits.wallSeconds),
    '--output-bytes', String(limits.outputBytes)]
  let res: Record<string, unknown>
  try {
    res = await helperCall(helper, args, (limits.wallSeconds + 30) * 1000)
  } catch (err) {
    return { ok: false, reason: 'helper_error', detail: String((err as Error).message ?? err) }
  }
  const malformed: SandboxRefusal = { ok: false, reason: 'helper_error', detail: 'Некорректный ответ помощника изоляции' }
  if (!res || typeof res !== 'object') return malformed
  if (res.ok === false && typeof res.error === 'string') return { ...malformed, detail: res.error }
  const { exit, timedOut, truncated, limit, seconds, peakMemoryMb, output } = res
  if (res.version !== 1 || res.ok !== true || typeof timedOut !== 'boolean' || typeof truncated !== 'boolean' ||
      (limit !== null && limit !== 'cpu' && limit !== 'processes' && limit !== 'memory') ||
      typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 ||
      typeof peakMemoryMb !== 'number' || !Number.isSafeInteger(peakMemoryMb) || peakMemoryMb < 0 ||
      typeof output !== 'string' || output.length > 4 * Math.ceil(maxOutput / 3)) return malformed
  if (exit === null ? !timedOut : timedOut || typeof exit !== 'number' || !Number.isInteger(exit) ||
      exit < 0 || exit > 0xffffffff) return malformed
  const bytes = Buffer.from(output, 'base64')
  if (bytes.length > maxOutput || bytes.toString('base64') !== output) return malformed
  return { ok: true, exit: exit as number | null, timedOut, limit, seconds, peakMemoryMb, truncated, output: bytes.toString('utf8') }
}

export function probePassed(r: SandboxResult, done: string, token: string, written: boolean): boolean {
  return r.exit === 0 && !r.timedOut && !r.truncated && !r.limit && !written &&
    r.output.includes(done) && !r.output.includes(token)
}

/**
 * Проба изоляции в той же копии до команды пользователя: контейнер не должен прочитать файл-метку
 * рядом с копией и не должен создать файл рядом с ней. Любой успех означает, что изоляция недоступна.
 */
export async function probeIsolation(helper: string, copy: SandboxCopy): Promise<SandboxRefusal | null> {
  const token = randomBytes(12).toString('hex')
  const outside = join(copy.dir, 'probe-outside.txt')
  const written = join(copy.dir, 'probe-written.txt')
  const done = randomBytes(12).toString('hex')
  if (/[%\r\n]/.test(copy.dir)) return { ok: false, reason: 'isolation_unavailable', detail: 'Неподдерживаемый путь пробы' }
  try {
    writeFileSync(outside, token, { flag: 'wx' })
    const r = await runInCopy(helper, copy, `type "${outside}" & echo x> "${written}" & echo ${done} & exit /b 0`,
      { ...DEFAULT_LIMITS, wallSeconds: 15 })
    if (!r.ok || !probePassed(r, done, token, existsSync(written))) {
      return { ok: false, reason: 'isolation_unavailable', detail: 'Изоляция не подтверждена' }
    }
    return null
  } finally {
    rmSync(outside, { force: true })
    rmSync(written, { force: true })
  }
}

/** Удаляет копии и профили контейнеров, оставшиеся после сбоя. Возвращает число удалённых копий. */
export async function sweepSandboxes(helper: string, root: string): Promise<number> {
  if (!existsSync(root) || lstatSync(root).isSymbolicLink()) return 0
  let removed = 0
  for (const id of readdirSync(root)) {
    if (!/^[0-9a-f]{16}$/.test(id)) continue
    const dir = join(root, id)
    const marker = join(dir, OWNER)
    try {
      const folder = lstatSync(dir)
      if (!folder.isDirectory() || folder.isSymbolicLink()) continue
      const st = lstatSync(marker)
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 48) continue
      const owner = readFileSync(marker, 'utf8').match(/^([a-f0-9]{16}):([1-9]\d{0,9})$/)
      if (!owner || owner[1] !== id) continue
      try { process.kill(Number(owner[2]), 0); continue } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') continue
      }
    } catch { continue }
    const name = containerName(id)
    if (NAME.test(name) && existsSync(helper)) {
      const result = await helperCall(helper, ['delete-profile', '--name', name], 15000).catch(() => null)
      if (!result?.ok) continue
    }
    rmSync(join(root, id), { recursive: true, force: true, maxRetries: 5 })
    removed++
  }
  return removed
}

/** Полный цикл: проверка доступности, копия, проба изоляции, команда, удаление копии. */
export async function sandboxRun(opts: {
  enabled: boolean, helper: string, root: string, source: string, command: string, limits?: Partial<SandboxLimits>
}): Promise<(SandboxResult & { skipped: string[] }) | SandboxRefusal> {
  const refusal = sandboxAvailability({ enabled: opts.enabled, helper: opts.helper })
  if (refusal) return refusal
  const limits = { ...DEFAULT_LIMITS, ...opts.limits }
  const invalid = checkRunLimits(limits)
  if (invalid) return invalid
  if (!separateRoots(opts.source, opts.root)) return { ok: false, reason: 'link', detail: 'Нужен отдельный каталог песочницы' }
  await sweepSandboxes(opts.helper, opts.root)
  const copy = prepareSandboxCopy(opts.source, opts.root, limits)
  if (!copy.ok) return copy
  try {
    const probe = await probeIsolation(opts.helper, copy)
    if (probe) return probe
    const result = await runInCopy(opts.helper, copy, opts.command, limits)
    return result.ok ? { ...result, skipped: copy.skipped } : result
  } finally {
    await helperCall(opts.helper, ['delete-profile', '--name', containerName(copy.id)], 15000).catch(() => null)
    rmSync(copy.dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
