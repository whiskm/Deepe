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
import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { join, relative, sep } from 'node:path'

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
const SECRET_FILE = /^(?:\.env(?:\..+)?|.+\.(?:pem|pfx|p12|key|keystore|jks)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|secrets?\.json|credentials(?:\.json)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials)$/i
/** Каталоги, которые не копируются: история и настройки git могут содержать токены. */
const SKIP_DIR = /^\.git$/i
const NAME = /^Deepe\.Sandbox\.[0-9a-f]{16}$/

export function isSecretFile(name: string): boolean {
  return SECRET_FILE.test(name)
}

/** Почему запуск невозможен ещё до копии. null: можно готовить копию. */
export function sandboxAvailability(opts: { enabled: boolean, helper: string, platform?: string, osRelease?: string }): SandboxRefusal | null {
  if (!opts.enabled) return { ok: false, reason: 'disabled', detail: 'Изолированный запуск выключен' }
  if ((opts.platform ?? process.platform) !== 'win32') return { ok: false, reason: 'platform', detail: 'Изоляция есть только на Windows' }
  const build = Number((opts.osRelease ?? release()).split('.')[2])
  if (!(build >= 17763)) return { ok: false, reason: 'platform', detail: 'Нужна Windows 10 1809 или новее' }
  if (!existsSync(opts.helper)) return { ok: false, reason: 'helper_missing', detail: 'Нет помощника изоляции' }
  return null
}

/**
 * Копия проекта в root/<id>/project. Ссылка или junction в любом месте дерева отклоняют копию:
 * содержимое за ссылкой не раскрывается. Секреты и .git пропускаются, их пути возвращаются в skipped.
 */
export function prepareSandboxCopy(source: string, root: string, limits: Pick<SandboxLimits, 'maxFiles' | 'maxBytes'> = DEFAULT_LIMITS): SandboxCopy | SandboxRefusal {
  const top = lstatSync(source)
  if (top.isSymbolicLink()) return { ok: false, reason: 'link', detail: 'Папка проекта сама является ссылкой' }
  if (!top.isDirectory()) return { ok: false, reason: 'link', detail: 'Папка проекта не найдена' }
  // Сначала обход без записи: отказ не оставляет частичной копии.
  const plan: { from: string, rel: string, dir: boolean }[] = []
  const skipped: string[] = []
  let bytes = 0
  const walk = (dir: string): SandboxRefusal | null => {
    for (const name of readdirSync(dir).sort()) {
      const from = join(dir, name)
      const rel = relative(source, from).split(sep).join('/')
      const st = lstatSync(from)
      if (st.isSymbolicLink()) return { ok: false, reason: 'link', detail: `Ссылка не раскрывается: ${rel}` }
      if (st.isDirectory()) {
        if (SKIP_DIR.test(name)) { skipped.push(rel + '/'); continue }
        plan.push({ from, rel, dir: true })
        const bad = walk(from)
        if (bad) return bad
        continue
      }
      if (!st.isFile()) return { ok: false, reason: 'link', detail: `Особый файл не копируется: ${rel}` }
      if (isSecretFile(name)) { skipped.push(rel); continue }
      bytes += st.size
      plan.push({ from, rel, dir: false })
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
  mkdirSync(copy, { recursive: true })
  try {
    for (const item of plan) {
      const to = join(copy, ...item.rel.split('/'))
      if (item.dir) mkdirSync(to)
      else copyFileSync(item.from, to, constants.COPYFILE_EXCL)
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
      const line = String(stdout).trim().split(/\r?\n/).pop() ?? ''
      try {
        resolve(JSON.parse(line))
      } catch {
        reject(err ?? new Error('Помощник изоляции не ответил'))
      }
    })
  })
}

/** Одна команда cmd.exe в копии. Окружение хоста, сеть и запись вне копии недоступны. */
export async function runInCopy(helper: string, copy: SandboxCopy, command: string, limits: SandboxLimits = DEFAULT_LIMITS): Promise<SandboxResult | SandboxRefusal> {
  if (/[\r\n\0]/.test(command)) return { ok: false, reason: 'helper_error', detail: 'Команда в несколько строк не поддерживается' }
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
  if (res.ok !== true) return { ok: false, reason: 'helper_error', detail: String(res.error ?? 'неизвестная ошибка') }
  return {
    ok: true,
    exit: typeof res.exit === 'number' ? res.exit : null,
    timedOut: res.timedOut === true,
    limit: res.limit === 'cpu' || res.limit === 'processes' || res.limit === 'memory' ? res.limit : null,
    seconds: Number(res.seconds) || 0,
    peakMemoryMb: Number(res.peakMemoryMb) || 0,
    truncated: res.truncated === true,
    output: Buffer.from(String(res.output ?? ''), 'base64').toString('utf8')
  }
}

/**
 * Проба изоляции в той же копии до команды пользователя: контейнер не должен прочитать файл-метку
 * рядом с копией и не должен создать файл рядом с ней. Любой успех означает, что изоляция недоступна.
 */
export async function probeIsolation(helper: string, copy: SandboxCopy): Promise<SandboxRefusal | null> {
  const token = randomBytes(12).toString('hex')
  const outside = join(copy.dir, 'probe-outside.txt')
  const written = join(copy.dir, 'probe-written.txt')
  writeFileSync(outside, token)
  const r = await runInCopy(helper, copy, `type "${outside}" & echo x> "${written}"`, { ...DEFAULT_LIMITS, wallSeconds: 15 })
  rmSync(outside, { force: true })
  if (!r.ok) return { ok: false, reason: 'isolation_unavailable', detail: r.detail }
  const leaked = r.output.includes(token) || existsSync(written)
  rmSync(written, { force: true })
  return leaked ? { ok: false, reason: 'isolation_unavailable', detail: 'Контейнер видит файлы вне копии' } : null
}

/** Удаляет копии и профили контейнеров, оставшиеся после сбоя. Возвращает число удалённых копий. */
export async function sweepSandboxes(helper: string, root: string): Promise<number> {
  if (!existsSync(root)) return 0
  let removed = 0
  for (const id of readdirSync(root)) {
    if (!/^[0-9a-f]{16}$/.test(id)) continue
    const name = containerName(id)
    if (NAME.test(name) && existsSync(helper)) await helperCall(helper, ['delete-profile', '--name', name], 15000).catch(() => null)
    rmSync(join(root, id), { recursive: true, force: true, maxRetries: 5 })
    removed++
  }
  return removed
}

/** Полный цикл: проверка доступности, копия, проба изоляции, команда, удаление копии. */
export async function sandboxRun(opts: {
  enabled: boolean, helper: string, root: string, source: string, command: string, limits?: Partial<SandboxLimits>
}): Promise<(SandboxResult & { skipped: string[] }) | SandboxRefusal> {
  const refusal = sandboxAvailability(opts)
  if (refusal) return refusal
  const limits = { ...DEFAULT_LIMITS, ...opts.limits }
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
