/**
 * Этап 6, прототип: запуск проверочной команды в изолированной копии проекта на Windows.
 * По умолчанию выключен, приложение его не вызывает. Согласованная архитектура: Deepe-Team #17.
 *
 * - Копия: файлы проекта копируются в отдельный каталог. Ссылки и junction не раскрываются,
 *   копия отклоняется с путём ссылки. Файлы секретов и каталог .git не копируются.
 * - Запуск: build/helper/deepe-sandbox.exe (SandboxRunner.cs). AppContainer без возможностей (нет сети),
 *   запись только в копию, Job Object с лимитами, окружение без переменных хоста.
 * - Перед запуском проба изоляции: если контейнер читает или пишет вне копии, запуск запрещён.
 * - Снимок: при копировании хеши и текст файлов берутся из тех же байтов, что записаны в копию,
 *   и хранятся в памяти процесса, вне доступа команды. После команды reviewSandboxCopy строит список
 *   созданных, изменённых и удалённых файлов с ограниченным diff. Любая неполная проверка отвергает результат.
 * - Сам модуль правки в проект не переносит: перенос подтверждённого набора в sandboxTransfer.ts. Копия и профиль контейнера удаляются после запуска
 *   и при следующем запуске, если прошлый процесс упал.
 *
 * Модуль без Electron: проверяется scripts/check-sandbox.cjs.
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, type Stats, readFileSync, realpathSync, existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DEFAULT_DIFF_LIMITS, type DiffLimits, isText, unifiedDiff } from './sandboxDiff'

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
  | 'review_rejected' | 'transfer_rejected'

export interface SandboxRefusal { ok: false, reason: SandboxRefusalReason, detail: string }

export interface ManifestEntry { size: number, sha256: string }

/** Снимок исходного состояния копии. Живёт только в памяти процесса Дипи. */
export interface SandboxManifest {
  files: ReadonlyMap<string, ManifestEntry>
  /** текст файлов для diff: только текстовые файлы в пределах бюджета снимка */
  texts: ReadonlyMap<string, Buffer>
  /** двоичные файлы: не UTF-8 или с нулевым байтом */
  binaries: ReadonlySet<string>
}

export interface SandboxCopy {
  ok: true, id: string, dir: string, copy: string, source: string, origin: { real: string, dev: number, ino: number }, skipped: string[], manifest: SandboxManifest
}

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
export const SKIP_DIR = /^\.git$/i
// Эвристика для известных форматов, не гарантия отсутствия секретов.
const CREDENTIAL = /(?:api[_ -]?key|token|токен|парол[ья]|secret|passw(?:or)?d)["']?\s*[:=]|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{16,}|\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[\w-]+|-----BEGIN [\w ]*PRIVATE KEY-----/iu
const OWNER = '.deepe-sandbox-owner'
/** Служебная папка помощника в корне копии (TEMP). Из проекта не копируется, в просмотре не показывается. */
export const SERVICE_TMP = '.tmp'
/** Текст для diff в снимке: на файл и на весь снимок. */
const SNAPSHOT_TEXT_FILE = 1024 * 1024
const SNAPSHOT_TEXT_TOTAL = 32 * 1024 * 1024
const NAME = /^Deepe\.Sandbox\.[0-9a-f]{16}$/

export function isSecretFile(name: string): boolean {
  return SECRET_FILE.test(name)
}

/** Эвристика учётных данных в содержимом: нулевые байты и невидимые символы формата не мешают поиску. */
export function hasCredential(data: Buffer): boolean {
  return CREDENTIAL.test(data.toString('utf8').replace(/(\0|\p{Cf})/gu, ''))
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

export function separateRoots(source: string, root: string): boolean {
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

/**
 * lstat на Windows отмечает не каждый junction как ссылку: junction, созданный mklink /J в контейнере,
 * lstat показал обычной папкой (Windows CI). Поэтому каждый путь сверяется с реальным путём:
 * он должен совпасть с реальным путём корня плюс относительный путь. Ошибка проверки считается перенаправлением.
 */
export function redirected(path: string, rootReal: string, rel: string): boolean {
  try {
    const real = realpathSync.native(path)
    const expected = join(rootReal, ...rel.split('/'))
    return process.platform === 'win32' ? real.toLowerCase() !== expected.toLowerCase() : real !== expected
  } catch {
    return true
  }
}

export function realRoot(path: string): string | null {
  try { return realpathSync.native(path) } catch { return null }
}

/**
 * Удаляет дерево, не заходя за ссылки и junction: сначала удаляются сами ссылки (rmdir для junction,
 * unlink для ссылок на файлы), затем остальное. rmSync зашёл бы в junction, который lstat не опознал.
 * false: дерево оставлено, потому что ссылку убрать не удалось.
 */
export function removeTree(dir: string): boolean {
  try {
    const st = lstatSync(dir, { throwIfNoEntry: false })
    if (!st) return true
    const parent = realRoot(dirname(dir))
    if (!st.isDirectory() || st.isSymbolicLink() || !parent || redirected(dir, parent, basename(dir))) return false
  } catch { return false }
  const rootReal = realRoot(dir)
  if (rootReal === null) return !existsSync(dir)
  let safe = true
  const strip = (current: string, rel: string) => {
    let names: string[]
    try { names = readdirSync(current) } catch { safe = false; return }
    for (const name of names) {
      const path = join(current, name)
      const childRel = rel ? rel + '/' + name : name
      let st: Stats
      try { st = lstatSync(path) } catch { safe = false; continue }
      if (st.isSymbolicLink() || (st.isDirectory() && redirected(path, rootReal, childRel))) {
        try {
          if (st.isDirectory() || process.platform === 'win32') rmdirSync(path)
          else unlinkSync(path)
        } catch {
          try { unlinkSync(path) } catch { safe = false }
        }
        continue
      }
      if (st.isDirectory()) strip(path, childRel)
    }
  }
  strip(dir, '')
  // Ссылку не удалось убрать: копия остаётся до следующей очистки, содержимое за ссылкой не трогаем.
  if (!safe) return false
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  return true
}

// Проверяем именно открытый файл до чтения и после. Рост файла не увеличивает буфер.
export function readPlannedFile(path: string, expected: Stats): Buffer | null {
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
  const sourceReal = realRoot(source)
  if (sourceReal === null) return { ok: false, reason: 'link', detail: 'Папка проекта не найдена' }
  const walk = (dir: string): SandboxRefusal | null => {
    for (const name of readdirSync(dir).sort()) {
      const from = join(dir, name)
      const rel = relative(source, from).split(sep).join('/')
      const st = lstatSync(from)
      if (st.isSymbolicLink() || redirected(from, sourceReal, rel)) return { ok: false, reason: 'link', detail: `Ссылка не раскрывается: ${rel}` }
      if (plan.length + skipped.length >= limits.maxFiles) return { ok: false, reason: 'too_large', detail: 'Слишком много элементов' }
      if (st.isDirectory()) {
        if (SKIP_DIR.test(name) || (dir === source && name.toLowerCase() === SERVICE_TMP)) { skipped.push(rel + '/'); continue }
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
  const files = new Map<string, ManifestEntry>()
  const texts = new Map<string, Buffer>()
  const binaries = new Set<string>()
  let textBytes = 0
  mkdirSync(root, { recursive: true })
  mkdirSync(dir, { mode: 0o700 })
  try {
    writeFileSync(join(dir, OWNER), id + ':' + process.pid, { flag: 'wx' })
    mkdirSync(copy)
    for (const item of plan) {
      const current = lstatSync(item.from)
      if (current.isSymbolicLink() || redirected(item.from, sourceReal, item.rel) || current.dev !== item.stat.dev || current.ino !== item.stat.ino ||
          current.size !== item.stat.size || current.mtimeMs !== item.stat.mtimeMs ||
          (!item.dir && (!current.isFile() || current.nlink !== 1))) {
        removeTree(dir)
        return { ok: false, reason: 'link', detail: 'Проект изменился при копировании' }
      }
      const to = join(copy, ...item.rel.split('/'))
      if (item.dir) mkdirSync(to)
      else {
        // Проверяем и записываем один и тот же буфер. Содержимое не журналируем.
        const data = readPlannedFile(item.from, item.stat)
        if (data === null) {
          removeTree(dir)
          return { ok: false, reason: 'link', detail: 'Не удалось подтвердить исходный файл при чтении' }
        }
        if (hasCredential(data)) {
          skipped.push(item.rel)
          continue
        }
        writeFileSync(to, data, { flag: 'wx' })
        files.set(item.rel, { size: data.length, sha256: sha256(data) })
        if (isBinary(data)) binaries.add(item.rel)
        else if (data.length <= SNAPSHOT_TEXT_FILE && textBytes + data.length <= SNAPSHOT_TEXT_TOTAL) {
          texts.set(item.rel, data)
          textBytes += data.length
        }
      }
    }
  } catch (err) {
    removeTree(dir)
    throw err
  }
  return { ok: true, id, dir, copy, source, origin: { real: sourceReal, dev: top.dev, ino: top.ino }, skipped, manifest: { files, texts, binaries } }
}

/** До 1 МБ проверяется весь UTF-8, у больших файлов только нулевой байт. */
function isBinary(data: Buffer): boolean {
  return data.length <= SNAPSHOT_TEXT_FILE ? !isText(data) : data.includes(0)
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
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
    if (removeTree(join(root, id))) removed++
  }
  return removed
}

export interface ReviewLimits {
  /** элементов и байт в копии после команды, как при копировании */
  maxFiles: number
  maxBytes: number
  /** байт diff на весь просмотр; сверх него diff файлов не строится */
  maxTotalDiffBytes: number
  /** пределы diff одного файла */
  diff: DiffLimits
  /** только эти пути получают diff и тратят бюджет; остальные помечаются diffTruncated (артефакты тестов) */
  diffFor?: (path: string) => boolean
}

export const DEFAULT_REVIEW_LIMITS: ReviewLimits = {
  maxFiles: DEFAULT_LIMITS.maxFiles, maxBytes: DEFAULT_LIMITS.maxBytes, maxTotalDiffBytes: 256 * 1024, diff: DEFAULT_DIFF_LIMITS
}

export interface SandboxChange {
  path: string
  kind: 'created' | 'modified' | 'deleted'
  /** секрет или служебные данные: без хешей, размеров и diff */
  withheld: boolean
  before?: ManifestEntry
  after?: ManifestEntry
  binary?: boolean
  diff?: string
  /** diff обрезан по лимиту или не построен (нет текста в снимке, общий бюджет исчерпан) */
  diffTruncated?: boolean
  /** оригинал по этому пути изменился с момента копии */
  conflict: boolean
}

export interface SandboxReview { ok: true, changes: SandboxChange[], unchanged: number, conflicts: number }

// Имена, которые Windows трактует особо: устройства, точка или пробел в конце, запрещённые символы.
export const WIN_DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\..*)?$/i
export const WIN_BAD_CHAR = /[\u0000-\u001f<>:"|?*\\/]/

export function foldName(rel: string): string {
  return rel.normalize('NFC').toLowerCase()
}

export function underExcluded(rel: string, excluded: readonly string[]): boolean {
  const key = foldName(rel)
  return excluded.some(e => {
    const x = foldName(e)
    return x.endsWith('/') ? key === x.slice(0, -1) || key.startsWith(x) : key === x
  })
}

function reject(detail: string): SandboxRefusal {
  return { ok: false, reason: 'review_rejected', detail }
}

/** Состояние файла оригинала: хеш, отсутствие или null, если его нельзя надёжно прочитать. */
function originalState(source: string, sourceReal: string, rel: string, snap?: ManifestEntry): ManifestEntry | 'missing' | 'changed' | null {
  let parent = ''
  for (const part of rel.split('/').slice(0, -1)) {
    parent = parent ? parent + '/' + part : part
    const folder = join(source, parent)
    try {
      const st = lstatSync(folder, { throwIfNoEntry: false })
      if (!st) return 'missing'
      if (!st.isDirectory() || st.isSymbolicLink() || redirected(folder, sourceReal, parent)) return null
    } catch { return null }
  }
  const path = join(source, ...rel.split('/'))
  let st: Stats
  try {
    st = lstatSync(path)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : null
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || redirected(path, sourceReal, rel)) return null
  if (!snap || snap.size !== st.size) return 'changed'
  const data = readPlannedFile(path, st)
  return data ? { size: data.length, sha256: sha256(data) } : null
}

/**
 * Сравнивает копию со снимком после остановки дерева процессов, до удаления копии.
 * Отвергает результат при ссылках, junction, жёстких ссылках, особых файлах, именах, опасных для Windows,
 * коллизиях имён, файлах по исключённым путям, подмене при чтении и превышении лимитов.
 * Оригинал только читается: для изменённых путей проверяется, не правили ли его вручную.
 */
export function reviewSandboxCopy(copy: SandboxCopy, limits: ReviewLimits = DEFAULT_REVIEW_LIMITS): SandboxReview | SandboxRefusal {
  const { files: manifest, texts, binaries } = copy.manifest
  const excluded = copy.skipped
  const top = lstatSync(copy.copy, { throwIfNoEntry: false })
  if (!top || !top.isDirectory() || top.isSymbolicLink()) return reject('Копия заменена или удалена')
  const dirReal = realRoot(copy.dir)
  const copyReal = realRoot(copy.copy)
  if (dirReal === null || copyReal === null || redirected(copy.copy, dirReal, 'project')) return reject('Копия заменена или удалена')
  const current = new Map<string, { path: string, stat: Stats }>()
  const folded = new Map<string, string>()
  const service: string[] = []
  let bytes = 0
  let entries = 0
  const walk = (dir: string): SandboxRefusal | null => {
    let names: string[]
    try { names = readdirSync(dir).sort() } catch { return reject('Не удалось прочитать каталог копии') }
    for (const name of names) {
      const path = join(dir, name)
      const rel = relative(copy.copy, path).split(sep).join('/')
      if (dir === copy.copy && name.toLowerCase() === SERVICE_TMP) {
        const st = lstatSync(path)
        if (st.isSymbolicLink() || !st.isDirectory() || redirected(path, copyReal, rel)) return reject(`Служебная папка подменена: ${name}`)
        continue
      }
      if (WIN_DEVICE.test(name) || WIN_BAD_CHAR.test(name) || /[. ]$/.test(name)) return reject(`Недопустимое имя Windows: ${rel}`)
      const key = foldName(rel)
      if (folded.has(key)) return reject(`Коллизия имён: ${rel}`)
      folded.set(key, rel)
      if (++entries > limits.maxFiles) return reject('Слишком много элементов после команды')
      let st: Stats
      try { st = lstatSync(path) } catch { return reject(`Не удалось проверить: ${rel}`) }
      if (st.isSymbolicLink() || redirected(path, copyReal, rel)) return reject(`Ссылка или junction в копии: ${rel}`)
      if (st.isDirectory()) {
        if (underExcluded(rel + '/', excluded) || underExcluded(rel, excluded)) return reject(`Подстановка по исключённому пути: ${rel}`)
        if (SKIP_DIR.test(name)) { service.push(rel + '/'); continue }
        const bad = walk(path)
        if (bad) return bad
        continue
      }
      if (!st.isFile()) return reject(`Особый файл в копии: ${rel}`)
      if (st.nlink !== 1) return reject(`Жёсткая ссылка в копии: ${rel}`)
      if (underExcluded(rel, excluded)) return reject(`Подстановка по исключённому пути: ${rel}`)
      bytes += st.size
      if (bytes > limits.maxBytes) return reject('Копия больше лимита после команды')
      current.set(rel, { path, stat: st })
    }
    return null
  }
  const bad = walk(copy.copy)
  if (bad) return bad
  // Переименование только регистром или формой Unicode неотличимо на Windows: результат отвергается.
  for (const rel of manifest.keys()) {
    const now = folded.get(foldName(rel))
    if (now !== undefined && now !== rel) return reject(`Путь отличается только регистром: ${rel}`)
  }
  const changes: SandboxChange[] = []
  let unchanged = 0
  let diffBudget = limits.maxTotalDiffBytes
  const addDiff = (change: SandboxChange, before: Buffer | undefined, after: Buffer | undefined, binary: boolean) => {
    change.binary = binary
    if (binary) return
    if (limits.diffFor && !limits.diffFor(change.path)) { change.diffTruncated = true; return }
    const beforeText = change.kind === 'created' ? null : before
    const afterText = change.kind === 'deleted' ? null : after
    // Нет текста в снимке (бюджет) или файл больше предела: только хеши, diff помечен как неполный.
    if (beforeText === undefined || afterText === undefined || diffBudget <= 0) { change.diffTruncated = true; return }
    const d = unifiedDiff(change.path, beforeText ? beforeText.toString('utf8') : null, afterText ? afterText.toString('utf8') : null,
      { ...limits.diff, maxBytes: Math.min(limits.diff.maxBytes, diffBudget) })
    if (d.truncated) change.diffTruncated = true
    if (!d.diff) { change.diffTruncated = true; diffBudget = 0; return }
    change.diff = d.diff
    diffBudget -= Buffer.byteLength(d.diff, 'utf8')
  }
  for (const [rel, { path, stat }] of current) {
    const data = readPlannedFile(path, stat)
    if (!data) return reject(`Файл изменился при проверке: ${rel}`)
    const after = { size: data.length, sha256: sha256(data) }
    const before = manifest.get(rel)
    if (before && before.sha256 === after.sha256 && before.size === after.size) { unchanged++; continue }
    const withheld = isSecretFile(basename(rel)) || hasCredential(data)
    const change: SandboxChange = { path: rel, kind: before ? 'modified' : 'created', withheld, conflict: false }
    if (!withheld) {
      if (before) change.before = before
      change.after = after
      addDiff(change, texts.get(rel), data.length <= SNAPSHOT_TEXT_FILE ? data : undefined,
        isBinary(data) || (!!before && binaries.has(rel)))
    }
    changes.push(change)
  }
  for (const [rel, before] of manifest) {
    if (current.has(rel)) continue
    const change: SandboxChange = { path: rel, kind: 'deleted', withheld: false, before, conflict: false }
    addDiff(change, texts.get(rel), undefined, binaries.has(rel))
    changes.push(change)
  }
  for (const dir of service) changes.push({ path: dir, kind: 'created', withheld: true, conflict: false })
  if (changes.length > limits.maxFiles) return reject('Слишком много изменений')
  // Конфликт: оригинал по изменённому пути уже не совпадает со снимком.
  let conflicts = 0
  const sourceReal = realRoot(copy.source)
  try {
    const top = lstatSync(copy.source)
    if (!top.isDirectory() || top.isSymbolicLink() || sourceReal !== copy.origin.real ||
        top.dev !== copy.origin.dev || top.ino !== copy.origin.ino) return reject('Папка оригинала заменена')
  } catch { return reject('Папка оригинала недоступна') }
  for (const change of changes) {
    if (change.path.endsWith('/')) continue
    const state = sourceReal === null ? null : originalState(copy.source, sourceReal, change.path, manifest.get(change.path))
    if (state === null) return reject(`Не удалось проверить оригинал: ${change.path}`)
    const snap = manifest.get(change.path)
    const same = state === 'missing' ? !snap : state !== 'changed' && !!snap && snap.sha256 === state.sha256 && snap.size === state.size
    if (!same) { change.conflict = true; conflicts++ }
  }
  changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { ok: true, changes, unchanged, conflicts }
}

/** Полный цикл: проверка доступности, копия, проба изоляции, команда, просмотр изменений, удаление копии. */
export async function sandboxRun(opts: {
  enabled: boolean, helper: string, root: string, source: string, command: string, limits?: Partial<SandboxLimits>
  /** до пробы и команды: запись заявленных файлов в копию (sandboxCheck.ts); отказ прекращает запуск */
  prepare?: (copy: SandboxCopy) => SandboxRefusal | null
  /** выбор путей для diff в просмотре */
  diffFor?: (path: string) => boolean
  /** вызывается после успешного просмотра, пока копия на месте (план переноса, sandboxTransfer.ts) */
  onReviewed?: (copy: SandboxCopy, result: SandboxResult, review: SandboxReview, limits: ReviewLimits) => void
}): Promise<(SandboxResult & { skipped: string[], review: SandboxReview }) | SandboxRefusal> {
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
    const prepared = opts.prepare?.(copy)
    if (prepared) return prepared
    const probe = await probeIsolation(opts.helper, copy)
    if (probe) return probe
    const result = await runInCopy(opts.helper, copy, opts.command, limits)
    if (!result.ok) return result
    // Помощник вернулся после TerminateJobObject: дерево процессов остановлено, копия ещё на месте.
    const reviewLimits: ReviewLimits = { ...DEFAULT_REVIEW_LIMITS, maxFiles: limits.maxFiles, maxBytes: limits.maxBytes, ...(opts.diffFor ? { diffFor: opts.diffFor } : {}) }
    const review = reviewSandboxCopy(copy, reviewLimits)
    if (!review.ok) return review
    opts.onReviewed?.(copy, result, review, reviewLimits)
    return { ...result, skipped: copy.skipped, review }
  } finally {
    await helperCall(opts.helper, ['delete-profile', '--name', containerName(copy.id)], 15000).catch(() => null)
    removeTree(copy.dir)
  }
}
