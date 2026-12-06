/**
 * Песочница локального плагина: скрытое окно Chromium с sandbox и contextIsolation, без Node,
 * в отдельной сессии без доступа к интернету (если не выдано разрешение network).
 *
 * Плагин вызывает хост через preload (src/preload/plugin-runner.ts) → IPC `plugin-runner:call`.
 * Здесь вызов попадает в тот же объект хоста, что у официальных плагинов (host.ts), где
 * проверяются разрешения. Функции плагина приходят номерами: хост получает заглушки, которые
 * вызывают плагин обратно через `plugin-runner:invoke`.
 */
import { BrowserWindow, ipcMain, session, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { join } from 'node:path'
import { isHostMethod, type DeepeHost, type RemoteFn, type RemoteSignal, type RunnerInit, type RunnerReply } from '../../shared/plugin-api'
import { pluginUrl, mayUseNetwork, servePluginFiles } from './protocol'
import { debug, type PluginInstance, type SandboxHandle } from './registry'
import { pluginValues } from './state'

type Callable = (...args: unknown[]) => unknown

interface Runner {
  p: PluginInstance
  host: DeepeHost
  wc: WebContents
  pending: Map<number, { resolve(value: unknown): void; reject(err: Error): void }>
  stubs: Map<number, Callable>
  stopFn: number | null
  started: { resolve(): void; reject(err: Error): void } | null
  closed: boolean
}

const runners = new Map<number, Runner>()
let nextCall = 0
let nextSignal = 0
let wired = false

/** Путь к preload песочницы: собирается рядом с основным preload. */
function runnerPreload(): string {
  return join(__dirname, '../preload/plugin-runner.js')
}

function isRemoteFn(value: unknown): value is RemoteFn {
  return typeof value === 'object' && value !== null && typeof (value as { __deepeFn?: unknown }).__deepeFn === 'number'
}

/** Номера функций плагина → заглушки, которые вызывают плагин в песочнице. */
function decode(runner: Runner, value: unknown, depth = 0): unknown {
  if (isRemoteFn(value)) return stub(runner, value.__deepeFn)
  if (depth > 8 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(v => decode(runner, v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__') continue
    out[k] = decode(runner, v, depth + 1)
  }
  return out
}

/** AbortSignal в аргументах вызова плагина: номер и рассылка abort в песочницу. */
function encodeArg(runner: Runner, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const signal = (value as { signal?: unknown }).signal
  if (!(signal instanceof AbortSignal)) return value
  const id = ++nextSignal
  const marker: RemoteSignal = { __deepeSignal: id, aborted: signal.aborted }
  signal.addEventListener('abort', () => {
    if (!runner.closed) runner.wc.send('plugin-runner:abort', id)
  }, { once: true })
  return { ...(value as Record<string, unknown>), signal: marker }
}

function stub(runner: Runner, fn: number): Callable {
  const cached = runner.stubs.get(fn)
  if (cached) return cached
  const made: Callable = (...args: unknown[]) => invoke(runner, fn, args.map(a => encodeArg(runner, a)))
  runner.stubs.set(fn, made)
  return made
}

function invoke(runner: Runner, fn: number, args: unknown[]): Promise<unknown> {
  if (runner.closed) return Promise.reject(new Error(`Плагин «${runner.p.manifest.name}» остановлен`))
  const callId = ++nextCall
  return new Promise((resolve, reject) => {
    runner.pending.set(callId, { resolve, reject })
    try {
      runner.wc.send('plugin-runner:invoke', { callId, fn, args })
    } catch (err) {
      runner.pending.delete(callId)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/** Метод хоста по пути «раздел.метод». */
function method(host: DeepeHost, path: string): Callable | null {
  let owner: unknown = host
  let target: unknown = host
  for (const part of path.split('.')) {
    owner = target
    target = typeof target === 'object' && target !== null && Object.hasOwn(target, part) ? Reflect.get(target, part) : undefined
  }
  if (typeof target !== 'function') return null
  const fn = target
  return (...args: unknown[]) => Reflect.apply(fn, owner, args)
}

function runnerOf(event: IpcMainEvent | IpcMainInvokeEvent): Runner | undefined {
  const runner = runners.get(event.sender.id)
  return runner && !runner.closed ? runner : undefined
}

function close(runner: Runner, reason: string): void {
  if (runner.closed) return
  runner.closed = true
  runners.delete(runner.wc.id)
  for (const pending of runner.pending.values()) pending.reject(new Error(reason))
  runner.pending.clear()
  runner.started?.reject(new Error(reason))
  runner.started = null
}

function wireIpc(): void {
  if (wired) return
  wired = true
  ipcMain.on('plugin-runner:init', (event) => {
    const runner = runnerOf(event)
    if (!runner) {
      event.returnValue = { error: 'Окно не принадлежит плагину' }
      return
    }
    const p = runner.p
    const init: RunnerInit = {
      id: p.manifest.id,
      name: p.manifest.name,
      appVersion: runner.host.appVersion,
      trust: p.trust,
      permissions: [...p.granted],
      settings: pluginValues(p)
    }
    event.returnValue = init
  })
  ipcMain.handle('plugin-runner:call', async (event, path: unknown, args: unknown): Promise<RunnerReply> => {
    const runner = runnerOf(event)
    if (!runner) return { ok: false, error: 'Окно не принадлежит плагину' }
    if (!isHostMethod(path)) return { ok: false, error: `Нет метода хоста ${String(path)}` }
    const fn = method(runner.host, path)
    if (!fn) return { ok: false, error: `Нет метода хоста ${path}` }
    try {
      const decoded = decode(runner, Array.isArray(args) ? args : [])
      const value = await fn(...(decoded as unknown[]))
      return { ok: true, value: value === undefined ? null : value }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.on('plugin-runner:result', (event, callId: unknown, reply: unknown) => {
    const runner = runnerOf(event)
    if (!runner || typeof callId !== 'number') return
    const pending = runner.pending.get(callId)
    if (!pending) return
    runner.pending.delete(callId)
    const r = reply as RunnerReply | null
    if (r && r.ok) pending.resolve(r.value)
    else pending.reject(new Error(r && !r.ok ? String(r.error) : 'Плагин не ответил'))
  })
  ipcMain.on('plugin-runner:ready', (event, stop: unknown) => {
    const runner = runnerOf(event)
    if (!runner) return
    runner.stopFn = typeof stop === 'number' ? stop : null
    runner.started?.resolve()
    runner.started = null
  })
  ipcMain.on('plugin-runner:failed', (event, message: unknown) => {
    const runner = runnerOf(event)
    if (!runner) return
    runner.started?.reject(new Error(String(message || 'Плагин не запустился')))
    runner.started = null
  })
  ipcMain.on('plugin-runner:log', (event, level: unknown, text: unknown) => {
    const runner = runnerOf(event)
    if (!runner) return
    const line = `[plugin:${runner.p.manifest.id}] ${String(text)}`
    if (level === 'error') console.error(line)
    else console.log(line)
  })
}

/** Отдельная сессия на плагин: свой протокол файлов, интернет только с разрешением, без прав браузера. */
function sandboxSession(p: PluginInstance): Electron.Session {
  const ses = session.fromPartition(`plugin:${p.manifest.id.toLowerCase()}`)
  servePluginFiles(ses)
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url
    if (url.startsWith('deepe-plugin://') || url.startsWith('devtools://')) return callback({ cancel: false })
    const network = /^(https?|wss?):/i.test(url) && mayUseNetwork(p)
    if (!network) debug('песочница', p.manifest.id, 'запрос заблокирован:', url)
    callback({ cancel: !network })
  })
  return ses
}

/**
 * Запустить локальный плагин в песочнице. host — объект хоста этого плагина (host.ts).
 * onCrash — песочница упала после запуска.
 */
export async function startSandbox(p: PluginInstance, host: DeepeHost, onCrash: (reason: string) => void): Promise<SandboxHandle> {
  wireIpc()
  const win = new BrowserWindow({
    show: false,
    width: 400,
    height: 300,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      spellcheck: false,
      // таймеры плагина (паузы, напоминания) не должны засыпать в скрытом окне
      backgroundThrottling: false,
      session: sandboxSession(p),
      preload: runnerPreload(),
      devTools: Boolean(process.env['DEEPE_DEBUG_PLUGINS'])
    }
  })
  const wc = win.webContents
  const runner: Runner = { p, host, wc, pending: new Map(), stubs: new Map(), stopFn: null, started: null, closed: false }
  runners.set(wc.id, runner)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (event) => event.preventDefault())
  wc.on('will-frame-navigate', (event) => {
    if (!event.url.startsWith('deepe-plugin://')) event.preventDefault()
  })
  wc.on('render-process-gone', (_e, details) => {
    const wasRunning = !runner.closed && !runner.started
    close(runner, `Песочница плагина остановилась (${details.reason})`)
    if (wasRunning) onCrash(details.reason)
  })
  win.on('closed', () => close(runner, 'Песочница плагина закрыта'))

  const started = new Promise<void>((resolve, reject) => {
    runner.started = { resolve, reject }
  })
  const timer = setTimeout(() => runner.started?.reject(new Error('Плагин не запустился за 15 секунд')), 15000)
  try {
    await win.loadURL(pluginUrl(p.manifest.id, '__deepe__/runner.html'))
    await started
  } catch (err) {
    close(runner, 'Плагин не запустился')
    if (!win.isDestroyed()) win.destroy()
    throw err
  } finally {
    clearTimeout(timer)
  }
  debug('песочница запущена', p.manifest.id)

  return {
    deactivate: async () => {
      if (runner.closed) return
      wc.send('plugin-runner:stop')
      if (runner.stopFn === null) return
      let timeout: NodeJS.Timeout | undefined
      try {
        await Promise.race([invoke(runner, runner.stopFn, []), new Promise(resolve => { timeout = setTimeout(resolve, 3000) })])
      } catch (err) {
        console.error(`[plugins] ${p.manifest.id}: deactivate в песочнице упал`, err)
      } finally {
        clearTimeout(timeout)
      }
    },
    stop: async () => {
      close(runner, 'Плагин выключен')
      if (!win.isDestroyed()) win.destroy()
    }
  }
}
