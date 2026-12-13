/**
 * Preload песочницы локального плагина (изолированный мир, без Node).
 *
 * Строит для плагина объект хоста API v2: каждый метод: вызов `plugin-runner:call` в главный
 * процесс, где хост проверяет разрешения. Функции плагина (инструменты, контролы, обработчики)
 * хост получает номерами и вызывает обратно через `plugin-runner:invoke`.
 *
 * Плагин работает в главном мире страницы и видит только `window.__deepeBridge`: ipcRenderer
 * и остальные IPC-каналы Deepe ему недоступны (contextIsolation).
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { DeepeHost, HostMethod, PluginPermission, RemoteFn, RunnerInit, RunnerInvoke, RunnerReply } from '../shared/plugin-api'
import type { PluginValue } from '../shared/plugins'

type Callable = (...args: unknown[]) => unknown

const init = ipcRenderer.sendSync('plugin-runner:init') as RunnerInit | { error: string }
if ('error' in init) throw new Error(init.error)

let settings: Record<string, PluginValue> = { ...init.settings }
const permissions = new Set<PluginPermission>(init.permissions)

/* ------------------------------ функции плагина ------------------------------ */

const fns = new Map<number, Callable>()
const fnIds = new WeakMap<Callable, number>()
let nextFn = 0

function remember(fn: Callable): RemoteFn {
  let id = fnIds.get(fn)
  if (id === undefined) {
    id = ++nextFn
    fnIds.set(fn, id)
    fns.set(id, fn)
  }
  return { __deepeFn: id }
}

/** Функции превращаются в номера, остальное копируется как есть. */
function encode(value: unknown, depth = 0): unknown {
  if (typeof value === 'function') return remember(value as Callable)
  if (depth > 8 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(v => encode(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) out[k] = encode(v, depth + 1)
  return out
}

function isSignal(value: unknown): value is { __deepeSignal: number; aborted: boolean } {
  return typeof value === 'object' && value !== null && typeof (value as { __deepeSignal?: unknown }).__deepeSignal === 'number'
}

/** AbortSignal хоста приходит номером: главный мир страницы создаёт свой (см. start.js). */
function decodeArg(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const signal = (value as { signal?: unknown }).signal
  if (!isSignal(signal)) return value
  const { signal: _signal, ...rest } = value as Record<string, unknown>
  return { ...rest, abortId: signal.__deepeSignal, aborted: signal.aborted }
}

async function call(path: HostMethod, args: unknown[]): Promise<unknown> {
  const reply = (await ipcRenderer.invoke('plugin-runner:call', path, encode(args))) as RunnerReply
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

function rpc<F extends (...args: never[]) => Promise<unknown>>(path: HostMethod): F
function rpc(path: HostMethod): (...args: unknown[]) => Promise<unknown> {
  return (...args: unknown[]) => call(path, args)
}

/** То же, но без ожидания ответа: регистрация обработчиков событий и окон. */
function fire<F extends (...args: never[]) => void>(path: HostMethod): F
function fire(path: HostMethod): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    void call(path, args).catch(err => log('error', String(err)))
  }
}

ipcRenderer.on('plugin-runner:invoke', async (_e, msg: RunnerInvoke) => {
  const fn = fns.get(msg.fn)
  let reply: RunnerReply
  try {
    if (!fn) throw new Error('Функция плагина больше не существует')
    reply = { ok: true, value: await fn(...msg.args.map(decodeArg)) }
  } catch (err) {
    reply = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  try {
    ipcRenderer.send('plugin-runner:result', msg.callId, reply)
  } catch {
    ipcRenderer.send('plugin-runner:result', msg.callId, { ok: false, error: 'Плагин вернул значение, которое нельзя передать (функцию или объект с циклом)' })
  }
})

/* ------------------------------ служебное ------------------------------ */

function log(level: 'log' | 'error', ...args: unknown[]): void {
  const text = args.map(a => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a) } catch { return String(a) } })())).join(' ')
  ipcRenderer.send('plugin-runner:log', level, text.slice(0, 4000))
}

const stopListeners: Callable[] = []
const abortListeners: Callable[] = []
ipcRenderer.on('plugin-runner:stop', () => {
  for (const fn of stopListeners) fn()
})
ipcRenderer.on('plugin-runner:abort', (_e, id: number) => {
  for (const fn of abortListeners) fn(id)
})

/* ------------------------------ хост ------------------------------ */

type RemoteHost = Omit<DeepeHost, 'signal'>

const host: RemoteHost = {
  api: 2,
  id: init.id,
  appVersion: init.appVersion,
  trust: init.trust,
  permissions: [...permissions],
  log: (...args: unknown[]) => log('log', ...args),
  has: (permission) => permissions.has(permission),
  settings: {
    get: <T extends PluginValue>(key: string): T => settings[key] as T,
    all: () => ({ ...settings }),
    set: async (key, value) => {
      await call('settings.set', [key, value])
      settings = { ...settings, [key]: value }
    },
    reset: rpc('settings.reset')
  },
  storage: {
    get: rpc('storage.get'),
    set: rpc('storage.set'),
    delete: rpc('storage.delete'),
    keys: rpc('storage.keys')
  },
  events: {
    on: fire('events.on'),
    off: fire('events.off')
  },
  tools: { register: rpc('tools.register'), unregister: rpc('tools.unregister') },
  chat: {
    canAsk: rpc('chat.canAsk'),
    send: rpc('chat.send'),
    recent: rpc('chat.recent'),
    intercept: rpc('chat.intercept'),
    releaseIntercept: rpc('chat.releaseIntercept')
  },
  llm: { complete: rpc('llm.complete') },
  agent: { runTool: rpc('agent.runTool') },
  screen: { capture: rpc('screen.capture') },
  windows: {
    foreground: rpc('windows.foreground'),
    focus: rpc('windows.focus'),
    rect: rpc('windows.rect'),
    elements: rpc('windows.elements')
  },
  input: {
    click: rpc('input.click'),
    clickElement: rpc('input.clickElement'),
    drag: rpc('input.drag'),
    pilotActive: rpc('input.pilotActive'),
    ensurePilot: rpc('input.ensurePilot'),
    guard: rpc('input.guard'),
    remember: rpc('input.remember')
  },
  memory: { facts: rpc('memory.facts') },
  prompt: { set: rpc('prompt.set') },
  app: {
    getSetting: rpc('app.getSetting'),
    setSetting: rpc('app.setSetting'),
    storedSetting: rpc('app.storedSetting'),
    run: rpc('app.run'),
    register: rpc('app.register'),
    unregister: rpc('app.unregister')
  },
  system: { idleSeconds: rpc('system.idleSeconds') },
  notify: rpc('notify'),
  ui: {
    widget: rpc('ui.widget'),
    settingsSection: rpc('ui.settingsSection'),
    panelTab: rpc('ui.panelTab'),
    menuItem: rpc('ui.menuItem'),
    refresh: rpc('ui.refresh'),
    handle: fire('ui.handle'),
    post: rpc('ui.post'),
    openWindow: rpc('ui.openWindow'),
    closeWindow: rpc('ui.closeWindow')
  },
  chibi: {
    mode: rpc('chibi.mode'),
    play: rpc('chibi.play'),
    addAnimation: rpc('chibi.addAnimation'),
    removeAnimation: rpc('chibi.removeAnimation')
  },
  moods: { register: rpc('moods.register'), unregister: rpc('moods.unregister') },
  immersion: {
    arm: rpc('immersion.arm'),
    disarm: rpc('immersion.disarm'),
    config: rpc('immersion.config'),
    setEnabled: rpc('immersion.setEnabled'),
    recover: rpc('immersion.recover')
  },
  extended: {
    arm: rpc('extended.arm'),
    disarm: rpc('extended.disarm'),
    configure: rpc('extended.configure')
  },
  // разрешение remote выдаётся только официальным плагинам: из песочницы хост ответит отказом
  remote: {
    invoke: rpc('remote.invoke'),
    send: rpc('remote.send'),
    onEvent: fire('remote.onEvent'),
    offEvent: fire('remote.offEvent'),
    bundle: rpc('remote.bundle'),
    filePath: rpc('remote.filePath'),
    pluginFile: rpc('remote.pluginFile'),
    inbox: rpc('remote.inbox'),
    attach: rpc('remote.attach')
  }
}

// настройки плагина в кэше: хост присылает их при каждом изменении
host.events.on('plugin:settings', (payload) => {
  settings = { ...payload.values }
})

contextBridge.exposeInMainWorld('__deepeBridge', {
  host: () => host,
  ready: (stop: Callable | null) => {
    ipcRenderer.send('plugin-runner:ready', typeof stop === 'function' ? remember(stop).__deepeFn : null)
  },
  failed: (message: string) => ipcRenderer.send('plugin-runner:failed', String(message).slice(0, 4000)),
  error: (message: string) => log('error', String(message)),
  onStop: (fn: Callable) => {
    stopListeners.push(fn)
  },
  onAbort: (fn: Callable) => {
    abortListeners.push(fn)
  }
})
