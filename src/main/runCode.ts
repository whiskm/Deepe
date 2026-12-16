import { produced } from './deliverables'
import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'
import type { ToolDef } from './tools'
import { allowedDirs, isAllowed, realPath } from './access'
import { beforeChange } from './checkpoints'
import { killTree } from './jobs'
import { get } from './settings'
import { ensureWorkspace, workspacesRoot } from './workspace'
import { formatBytes } from './outFiles'
import { projectDir } from './project'

/**
 * run_code: короткая программа для расчётов, разбора данных и обработки файлов.
 *
 * JavaScript идёт в Node из самого Electron (ELECTRON_RUN_AS_NODE) с моделью разрешений Node
 * (--permission): читать можно разрешённые папки и рабочие папки чатов, писать только в рабочую
 * папку этого чата, программы, потоки, расширения и отладчик запрещены. Такой запуск не спрашивает
 * подтверждения. Запись в другие папки (write) и Python и PowerShell идут как запуск программы:
 * с подтверждением по политике «Подтверждения» и только при настройке «Запуск кода: полный».
 *
 * Каждый запуск: файл скрипта во временной папке, рабочая папка (cwd), предел времени, вывод
 * до 200 КБ, список новых и изменённых файлов в cwd.
 */

const IS_WIN = process.platform === 'win32'
const MAX_OUTPUT = 200 * 1024
const pexec = promisify(execFile)

type Language = 'javascript' | 'python' | 'powershell'

function runMode(): 'off' | 'sandbox' | 'full' {
  const v = String(get<string>('agent.runCode') ?? 'full')
  return v === 'off' || v === 'sandbox' ? v : 'full'
}

/* ------------------------------ песочница ------------------------------ */

let sandboxState: boolean | null = null
let sandboxProbe: Promise<boolean> | null = null

/** Можно ли запускать JavaScript в песочнице (модель разрешений Node есть в этой версии Electron). */
export function codeSandboxReady(): boolean {
  if (sandboxState === null && !sandboxProbe) void probeSandbox()
  return sandboxState === true
}

export function probeSandbox(): Promise<boolean> {
  if (sandboxProbe) return sandboxProbe
  sandboxProbe = (async () => {
    try {
      const { stdout } = await pexec(process.execPath, ['--permission', '-e', "process.stdout.write(String(Boolean(process.permission) && !process.permission.has('child') && !process.permission.has('fs.write')))"], {
        env: { ...baseEnv(), ELECTRON_RUN_AS_NODE: '1' },
        timeout: 15000,
        windowsHide: true
      })
      sandboxState = stdout.trim() === 'true'
    } catch (err) {
      console.error('[run_code] sandbox probe failed', err)
      sandboxState = false
    }
    return sandboxState
  })()
  return sandboxProbe
}

/**
 * Папки для флагов --allow-fs-*: путь как есть и настоящий путь. Модель разрешений Node сравнивает
 * строки путей, а один и тот же каталог пишется по-разному: короткое имя 8.3 (C:\Users\RUNNER~1 во
 * временной папке Windows), регистр букв, junction. cwd скрипта берётся настоящим путём, поэтому
 * без настоящей формы запись в рабочую папку чата отклонялась.
 */
async function bothForms(dirs: string[]): Promise<string[]> {
  const out = new Set<string>()
  for (const dir of dirs) {
    out.add(dir)
    out.add(await realPath(dir))
  }
  return [...out]
}

/** Окружение без ключей, токенов и паролей Deepe и пользователя. */
function baseEnv(): NodeJS.ProcessEnv {
  const keep = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|COMMONPROGRAMFILES|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|LANG|LC_ALL|LC_CTYPE|TZ|USERNAME|USER|LOGNAME|SHELL|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|NODE_USE_ENV_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|PYTHONHOME|VIRTUAL_ENV|CONDA_PREFIX)$/i
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (keep.test(k) && v !== undefined) env[k] = v
  return env
}

/* ------------------------------ интерпретаторы ------------------------------ */

let pythonCmd: { cmd: string; args: string[]; version: string } | null | undefined

/** Python на ПК: py -3 (лаунчер Windows), python или python3. Заглушка Microsoft Store не считается. */
async function findPython(): Promise<{ cmd: string; args: string[]; version: string } | null> {
  if (pythonCmd !== undefined) return pythonCmd
  const candidates: Array<[string, string[]]> = IS_WIN ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]]
  for (const [cmd, pre] of candidates) {
    try {
      const { stdout, stderr } = await pexec(cmd, [...pre, '--version'], { timeout: 10000, windowsHide: true })
      const version = `${stdout}${stderr}`.trim()
      if (/^Python 3\./.test(version)) {
        pythonCmd = { cmd, args: pre, version }
        return pythonCmd
      }
    } catch {
      /* нет такой команды */
    }
  }
  pythonCmd = null
  return null
}

/* ------------------------------ файлы до и после ------------------------------ */

type Snapshot = Map<string, { size: number; mtime: number }>

const SNAP_SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv'])

async function snapshot(dir: string, limit = 3000): Promise<Snapshot> {
  const out: Snapshot = new Map()
  const walk = async (d: string, depth: number): Promise<void> => {
    if (out.size >= limit || depth > 4) return
    for (const entry of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (out.size >= limit) return
      const abs = join(d, entry.name)
      if (entry.isDirectory()) {
        if (!SNAP_SKIP.has(entry.name)) await walk(abs, depth + 1)
      } else if (entry.isFile()) {
        const st = await fs.stat(abs).catch(() => null)
        if (st) out.set(abs, { size: st.size, mtime: st.mtimeMs })
      }
    }
  }
  await walk(dir, 0)
  return out
}

function changesText(cwd: string, before: Snapshot, after: Snapshot): string {
  const created: string[] = []
  const changed: string[] = []
  for (const [path, info] of after) {
    const old = before.get(path)
    if (!old) created.push(`${relative(cwd, path)} (${formatBytes(info.size)})`)
    else if (old.mtime !== info.mtime || old.size !== info.size) changed.push(`${relative(cwd, path)} (${formatBytes(info.size)})`)
  }
  const removed = [...before.keys()].filter((p) => !after.has(p)).map((p) => relative(cwd, p))
  const lines: string[] = []
  const cut = (list: string[]): string => `${list.slice(0, 30).join(', ')}${list.length > 30 ? ` … и ещё ${list.length - 30}` : ''}`
  if (created.length > 0) lines.push(`Новые файлы: ${cut(created)}`)
  if (changed.length > 0) lines.push(`Изменены: ${cut(changed)}`)
  if (removed.length > 0) lines.push(`Удалены: ${cut(removed)}`)
  return lines.length > 0 ? `${lines.join('\n')}\n(пути от ${cwd})` : ''
}

/* ------------------------------ запуск ------------------------------ */

interface Run {
  code: number | null
  output: string
  timedOut: boolean
  aborted: boolean
  ms: number
}

function execute(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }): Promise<Run> {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, detached: !IS_WIN })
    let output = ''
    let dropped = 0
    const take = (chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      if (output.length < MAX_OUTPUT) output += text.slice(0, MAX_OUTPUT - output.length)
      else dropped += text.length
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    let timedOut = false
    let aborted = false
    const stop = (): void => killTree(child.pid, () => child.kill('SIGKILL'))
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, opts.timeoutMs)
    const onAbort = (): void => {
      aborted = true
      stop()
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    const finish = (code: number | null, extra = ''): void => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      const tail = dropped > 0 ? `\n… вывод обрезан: ещё ${dropped} символов` : ''
      resolve({ code, output: `${output}${extra}${tail}`, timedOut, aborted, ms: Date.now() - started })
    }
    child.on('error', (err) => finish(null, `\nНе удалось запустить ${cmd}: ${err.message}`))
    child.on('close', (code) => finish(code))
  })
}

let counter = 0

async function scriptFile(ext: string, body: string | Buffer): Promise<{ dir: string; file: string }> {
  const dir = join(app.getPath('userData'), 'run-code')
  await fs.mkdir(dir, { recursive: true })
  counter += 1
  const file = join(dir, `run-${Date.now()}-${counter}${ext}`)
  await fs.writeFile(file, body)
  return { dir, file }
}

/** В скрипт ESM подставляются require и __dirname: Дипи пишет и require, и import. Строка подстановки первая, номера строк в ошибках сдвигаются обратно. */
const JS_PRELUDE = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __dirname = process.cwd(); const __filename = __dirname + '/script.mjs';"

/** Строка вывода длиннее этого обрезается: минифицированный код в трассировке не должен вытеснять саму ошибку. */
const LINE_MAX = 2000

function clipLines(output: string): string {
  return output
    .split('\n')
    .map((line) => (line.length > LINE_MAX ? `${line.slice(0, 200)}… (строка ${line.length} символов обрезана)` : line))
    .join('\n')
}

function fixLines(output: string, file: string): string {
  const name = file.split(/[\\/]/).pop() ?? ''
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return output
    // ошибка внутри встроенного кода Electron: Node печатает его строку целиком (десятки тысяч символов)
    .replace(/^node:internal\/[^\n]*:\d+\n[^\n]*\n\s*\^+\n?/gm, '')
    .replace(new RegExp(`(?:file:///?)?[^\\s()]*${escaped}:(\\d+)`, 'g'), (_m, n: string) => `script:${Math.max(1, Number(n) - 1)}`)
    .replace(/ERR_ACCESS_DENIED[^\n]*/g, (m) => `${m}\n(песочница: читать можно разрешённые и рабочие папки, писать только в рабочую папку чата; другие папки: параметр write с подтверждением)`)
}

const runCode: ToolDef = {
  name: 'run_code',
  description:
    'Выполнить код и получить вывод: расчёты, разбор и преобразование данных, пакетная обработка файлов, проверка гипотез. ' +
    'javascript (по умолчанию): Node.js, встроенные модули (fs, path, zlib, crypto, fetch), require и import; песочница: читать можно разрешённые и рабочие папки, ' +
    'писать только в рабочую папку чата (cwd по умолчанию), запуск программ запрещён; идёт без подтверждения. write: другие папки для записи (с подтверждением). ' +
    'python и powershell: если установлены, с подтверждением. Печатай результат в вывод (console.log, print). Ответ: вывод, код выхода, новые и изменённые файлы.',
  dangerous: true,
  parameters: {
    type: 'object',
    properties: {
      language: { type: 'string', enum: ['javascript', 'python', 'powershell'] },
      code: { type: 'string', description: 'Текст программы' },
      cwd: { type: 'string', description: 'Рабочая папка (абсолютный путь). По умолчанию рабочая папка чата или папка проекта' },
      write: { type: 'array', items: { type: 'string' }, maxItems: 5, description: 'javascript: дополнительные папки, куда скрипту можно писать' },
      timeout_sec: { type: 'number', description: 'Предел времени, секунд (по умолчанию 60, до 600)' }
    },
    required: ['code'],
    additionalProperties: false
  },
  run: async (args, signal, ctx) => {
    const mode = runMode()
    if (mode === 'off') return 'Запуск кода выключен в настройках (Настройки → Агент → Запуск кода).'
    const language: Language = args.language === 'python' || args.language === 'powershell' ? args.language : 'javascript'
    const code = typeof args.code === 'string' ? args.code : ''
    if (!code.trim()) return 'Пустой код.'
    if (code.length > 200_000) return 'Слишком длинный код: до 200 000 символов. Большую программу запиши файлом и запусти её.'
    if (language !== 'javascript') {
      if (mode !== 'full') return `${language === 'python' ? 'Python' : 'PowerShell'} выключен: в настройке «Запуск кода» разрешён только JavaScript в песочнице.`
      if (String(get<string>('agent.shellMode') ?? 'readonly') === 'off') return 'Командная строка запрещена в настройках: Python и PowerShell не запускаю. JavaScript в песочнице работает.'
    }
    if (!ctx?.sessionId) return 'run_code работает в чате.'
    const workspace = await ensureWorkspace(ctx.sessionId)
    let cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : projectDir(ctx.sessionId) ?? workspace
    if (!isAbsolute(cwd)) return `Нужен абсолютный путь cwd: ${cwd}`
    if (!(await isAllowed(cwd))) return `Папка вне разрешённых: ${cwd}`
    try {
      if (!(await fs.stat(cwd)).isDirectory()) return `Это не папка: ${cwd}`
    } catch {
      return `Нет папки: ${cwd}`
    }
    cwd = await realPath(cwd)
    const timeoutMs = Math.min(600, Math.max(5, Number(args.timeout_sec ?? 60) || 60)) * 1000
    const extraWrite = Array.isArray(args.write) ? args.write.map((w) => String(w).trim()).filter(Boolean) : []
    for (const w of extraWrite) {
      if (!isAbsolute(w) || !(await isAllowed(w))) return `Папка для записи вне разрешённых: ${w}`
    }
    const warnings: string[] = []
    // откат: папки, куда пишет не песочница, сохраняются целиком, если не слишком большие
    const touched = language === 'javascript' ? extraWrite : [cwd]
    for (const dir of touched) {
      if (await isInside(dir, workspace)) continue
      const warn = await beforeChange(ctx.sessionId, dir)
      if (warn) warnings.push(`${warn} Изменения в этой папке откатить не получится.`)
    }
    const before = await snapshot(cwd)
    let run: Run
    let script: { dir: string; file: string }
    if (language === 'javascript') {
      const sandbox = await probeSandbox()
      script = await scriptFile('.mjs', `${JS_PRELUDE}\n${code}`)
      const read = await bothForms([script.dir, cwd, workspacesRoot(), ...(await allowedDirs())])
      const write = await bothForms([workspace, ...extraWrite])
      const flags = sandbox
        ? ['--permission', ...read.map((d) => `--allow-fs-read=${d}`), ...write.map((d) => `--allow-fs-write=${d}`)]
        : []
      if (!sandbox) warnings.push('Песочница Node недоступна: скрипт запущен без ограничений.')
      run = await execute(process.execPath, [...flags, '--max-old-space-size=2048', '--disable-warning=ExperimentalWarning', script.file], {
        cwd,
        env: { ...baseEnv(), ELECTRON_RUN_AS_NODE: '1', NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY ?? '' },
        timeoutMs,
        signal
      })
    } else if (language === 'python') {
      const py = await findPython()
      if (!py) return 'Python не найден на этом ПК (py, python, python3). Можно поставить: winget install Python.Python.3.12 (через shell_run с подтверждением) или решить задачу на javascript.'
      script = await scriptFile('.py', code)
      run = await execute(py.cmd, [...py.args, '-X', 'utf8', script.file], { cwd, env: { ...baseEnv(), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }, timeoutMs, signal })
    } else {
      if (!IS_WIN) return 'PowerShell есть только на Windows. Используй javascript.'
      // BOM: иначе PowerShell 5 читает русский текст скрипта в кодировке ANSI
      script = await scriptFile('.ps1', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$OutputEncoding = [System.Text.Encoding]::UTF8\n${code}`, 'utf8')]))
      run = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script.file], { cwd, env: baseEnv(), timeoutMs, signal })
    }
    await fs.rm(script.file, { force: true }).catch(() => undefined)
    const after = await snapshot(cwd)
    if (!run.aborted && run.code === 0) for (const [path, item] of after) {
      const prev = before.get(path)
      if (!prev || prev.size !== item.size || prev.mtime !== item.mtime) produced(path)
    }
    const head = run.aborted
      ? 'Остановлено пользователем.'
      : run.timedOut
        ? `Остановлено по времени: дольше ${timeoutMs / 1000} с (timeout_sec до 600).`
        : `Код выхода ${run.code ?? 'нет'} · ${(run.ms / 1000).toFixed(1)} с · ${language}${language === 'javascript' && sandboxState ? ' в песочнице' : ''}`
    const output = clipLines(language === 'javascript' ? fixLines(run.output, script.file) : run.output)
    const files = changesText(cwd, before, after)
    return [head, warnings.join('\n'), output.trim() ? `Вывод:\n${output.trimEnd()}` : '(вывода нет: печатай результат через console.log или print)', files].filter(Boolean).join('\n\n')
  }
}

async function isInside(dir: string, root: string): Promise<boolean> {
  const a = (await realPath(dir)).toLowerCase()
  const b = (await realPath(root)).toLowerCase()
  return a === b || a.startsWith(b.endsWith('\\') || b.endsWith('/') ? b : `${b}${IS_WIN ? '\\' : '/'}`)
}

export const CODE_TOOLS: ToolDef[] = [runCode]
