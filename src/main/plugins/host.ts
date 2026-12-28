/**
 * Хост API v2 (src/shared/plugin-api.ts) для одного плагина. Каждый метод проверяет разрешение.
 *
 * Официальный плагин получает этот объект напрямую. Локальный плагин вызывает те же методы
 * из песочницы через IPC (sandbox.ts): функции из песочницы приходят сюда заглушками, которые
 * вызывают плагин обратно. Поэтому всё, что хост берёт у плагина (контролы, обработчики), он
 * вызывает через await: заглушки асинхронны.
 */
import { app, Notification } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  EVENT_PERMISSION,
  PERMISSIONS,
  type ClickResult,
  type DeepeHost,
  type JsonValue,
  type PluginEventName,
  type PluginPermission,
  type RemoteCaller,
  type RemoteFileRef,
  type UiBlock,
  type UiControl,
  type WindowInfo
} from '../../shared/plugin-api'
import type { PluginValue } from '../../shared/plugins'
import { setAbilityHandler, type Args, type Tier } from '../../shared/abilities'
import { pluginFile } from './protocol'
import { debug, isActive, notifyViewChange, registry, type EventHandler, type HelperClick, type HelperWindow, type PluginInstance, type PluginUiBlock, type RemoteEventHandler } from './registry'
import { coercePluginValue, persistEntry, pluginDataDir, pluginValues } from './state'

/* ---------------------------------- разрешения ---------------------------------- */

export class PermissionError extends Error {}

function need(p: PluginInstance, permission: PluginPermission): void {
  if (p.granted.has(permission)) return
  const info = PERMISSIONS[permission]
  throw new PermissionError(`Плагину «${p.manifest.name}» не выдано разрешение «${info.label}». Пользователь выдаёт его на карточке плагина.`)
}

function alive(p: PluginInstance, signal: AbortSignal): void {
  if (signal.aborted || !p.enabled) throw new Error(`Плагин «${p.manifest.name}» выключен`)
}

/* ---------------------------------- настройки ---------------------------------- */

export function setPluginSetting(id: string, key: string, value: PluginValue): { ok: boolean; error?: string } {
  const p = registry.plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  const def = p.manifest.settings?.find((f) => f.key === key)
  if (!def) return { ok: false, error: `Настройки «${key}» нет в схеме плагина` }
  p.settings[key] = coercePluginValue(def, value)
  persistEntry(id)
  emitPluginEvent('plugin:settings', { id: p.manifest.id, key, values: pluginValues(p) })
  notifyViewChange()
  return { ok: true }
}

export function resetPluginSettings(id: string): { ok: boolean; error?: string } {
  const p = registry.plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  p.settings = {}
  persistEntry(id)
  // движок плагина в приложении хранит свои данные отдельно от settings.json: сбрасывается вместе с настройками
  registry.adapters?.pluginSettingsReset?.(p.manifest.id)
  emitPluginEvent('plugin:settings', { id: p.manifest.id, key: null, values: pluginValues(p) })
  notifyViewChange()
  return { ok: true }
}

/* ---------------------------------- хранилище ---------------------------------- */

const STORAGE_LIMIT = 5 * 1024 * 1024
const storageCache = new Map<string, Record<string, JsonValue>>()
const storageWrites = new Map<string, Promise<void>>()

async function storageOf(id: string): Promise<Record<string, JsonValue>> {
  const cached = storageCache.get(id)
  if (cached) return cached
  let data: Record<string, JsonValue> = {}
  try {
    const parsed = JSON.parse(await fs.readFile(join(pluginDataDir(id), 'storage.json'), 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, JsonValue>
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[plugins] ${id}: хранилище повреждено, начато заново`, err)
  }
  storageCache.set(id, data)
  return data
}

function saveStorage(id: string, data: Record<string, JsonValue>): Promise<void> {
  const text = JSON.stringify(data)
  if (text.length > STORAGE_LIMIT) throw new Error('Хранилище плагина больше 5 МБ')
  const previous = storageWrites.get(id) ?? Promise.resolve()
  const next = previous.then(async () => {
    const dir = pluginDataDir(id)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(join(dir, 'storage.json.tmp'), text, 'utf8')
    await fs.rename(join(dir, 'storage.json.tmp'), join(dir, 'storage.json'))
  })
  storageWrites.set(id, next.catch(err => console.error(`[plugins] ${id}: не записалось хранилище`, err)))
  return next
}

/** Забыть данные удалённого плагина. */
export async function dropPluginData(id: string): Promise<void> {
  storageCache.delete(id)
  await (storageWrites.get(id) ?? Promise.resolve())
  storageWrites.delete(id)
  await fs.rm(pluginDataDir(id), { recursive: true, force: true })
}

function storageKey(key: unknown): string {
  const k = String(key ?? '')
  if (!k || k.length > 200 || k === '__proto__') throw new Error('Неверный ключ хранилища')
  return k
}

/** Значение должно пережить JSON: функции и циклы не сохраняются. */
function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue
}

/* ---------------------------------- удалённое подключение ---------------------------------- */

/** Файл HTML-окна плагина для телефона: больше не нужно, окна плагинов маленькие. */
const REMOTE_PLUGIN_FILE_LIMIT = 8 * 1024 * 1024

function remoteCaller(from: RemoteCaller): { id: string; name: string } {
  const id = String(from?.deviceId ?? '').trim().slice(0, 64)
  if (!id) throw new Error('Не указано устройство, с которого пришёл вызов')
  return { id, name: String(from?.name ?? '').trim().slice(0, 80) || 'Телефон' }
}

function remoteArgs(args: unknown): unknown[] {
  if (!Array.isArray(args)) throw new Error('Аргументы канала должны быть списком')
  return args
}

function remoteFileRef(ref: RemoteFileRef): RemoteFileRef {
  if (ref?.kind === 'out') return { kind: 'out', id: String(ref.id ?? '') }
  if (ref?.kind === 'download') return { kind: 'download', token: String(ref.token ?? '') }
  throw new Error('Неизвестный вид файла')
}

/**
 * Событие окон панели плагинам с разрешением remote (host.remote.onEvent): они пересылают его
 * на телефон. Значения копируются в JSON только если кто-то слушает.
 */
export function emitRemoteEvent(channel: string, args: readonly unknown[]): void {
  let json: JsonValue[] | null = null
  for (const p of registry.plugins.values()) {
    if (!isActive(p) || !p.granted.has('remote') || p.remoteHandlers.size === 0) continue
    json ??= args.map(toJson)
    for (const handler of [...p.remoteHandlers]) {
      try {
        void Promise.resolve(handler(channel, json) as unknown).catch(err => console.error(`[plugins] ${p.manifest.id}: обработчик ${channel} упал`, err))
      } catch (err) {
        console.error(`[plugins] ${p.manifest.id}: обработчик ${channel} упал`, err)
      }
    }
  }
}

/* ---------------------------------- события ---------------------------------- */

/** Событие приложения плагинам, у которых есть нужное разрешение. Ошибки обработчиков не роняют приложение. */
export function emitPluginEvent(event: string, payload: unknown): void {
  const permission = EVENT_PERMISSION[event as PluginEventName]
  for (const p of registry.plugins.values()) {
    if (!isActive(p)) continue
    if (event === 'plugin:settings' && (payload as { id?: string } | null)?.id !== p.manifest.id) continue
    if (permission && !p.granted.has(permission)) continue
    const set = p.handlers.get(event)
    if (!set) continue
    for (const handler of [...set]) {
      try {
        void Promise.resolve(handler(payload)).catch(err => console.error(`[plugins] ${p.manifest.id}: обработчик ${event} упал`, err))
      } catch (err) {
        console.error(`[plugins] ${p.manifest.id}: обработчик ${event} упал`, err)
      }
    }
  }
}

/* ---------------------------------- ход чата ---------------------------------- */

/** Плоские настройки плагина для движка: только строки, числа и логические значения. */
function flatConfig(raw: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v
  }
  return out
}

/** Выключить движок «Расширенных возможностей», если его включил этот плагин. */
export function releaseExtended(p: PluginInstance): void {
  if (registry.extendedOwner !== p) return
  registry.extendedOwner = null
  registry.adapters?.extendedDisarm?.()
}

export function releaseTurn(p: PluginInstance): void {
  if (registry.turnOwner !== p) return
  registry.turnOwner = null
  registry.adapters?.setUserInterceptor?.(null)
  registry.adapters?.turnDelegate?.(false)
}

/* ---------------------------------- интерфейс ---------------------------------- */

function uiBlock(kind: 'widgets' | 'sections' | 'tabs', block: UiBlock): PluginUiBlock {
  const id = String(block?.id ?? '')
  return {
    title: String(block?.title ?? ''),
    controls: new Map((block?.controls ?? []).map((c, i): [string, UiControl] => [`${kind}:${id}:${i}`, c]))
  }
}

/* ---------------------------------- окна и ввод ---------------------------------- */

const NO_HELPER = 'helper'

function windowInfo(r: HelperWindow): WindowInfo {
  if (r.missing) return { ok: false, name: '', error: NO_HELPER }
  return { ok: r.ok, name: r.name, rect: r.rect, client: r.client, focused: r.focused, error: r.ok ? undefined : r.reason ?? 'no-window' }
}

function clickResult(r: HelperClick): ClickResult {
  if (r.missing) return { ok: false, reason: NO_HELPER, summary: 'Управление ПК недоступно: helper ввода не запущен.' }
  return {
    ok: r.ok,
    reason: r.reason,
    message: r.message,
    changed: r.changed,
    element: r.element,
    elementType: r.elementType,
    elementRect: r.elementRect,
    invoked: r.invoked,
    method: r.method,
    point: r.point,
    summary: r.summary
  }
}

const unavailable = (what: string): Error => new Error(`Недоступно в этой сборке Deepe: ${what}`)

/* ---------------------------------- хост ---------------------------------- */

export function makeHost(p: PluginInstance, signal: AbortSignal): DeepeHost {
  const id = p.manifest.id
  const adapters = () => {
    alive(p, signal)
    const a = registry.adapters
    if (!a) throw unavailable('приложение')
    return a
  }
  const name = (value: unknown) => String(value ?? '').trim().toLowerCase()

  return {
    api: 2,
    id,
    appVersion: app.getVersion(),
    trust: p.trust,
    permissions: [...p.granted],
    signal,
    log: (...args: unknown[]) => console.log(`[plugin:${id}]`, ...args),
    has: (permission) => p.granted.has(permission),

    settings: {
      get: <T extends PluginValue>(key: string): T => pluginValues(p)[key] as T,
      all: () => pluginValues(p),
      set: async (key, value) => {
        const r = setPluginSetting(id, String(key), value)
        if (!r.ok) throw new Error(r.error)
      },
      reset: async () => {
        resetPluginSettings(id)
      }
    },

    storage: {
      get: async <T extends JsonValue>(key: string): Promise<T | undefined> => {
        const data = await storageOf(id)
        const k = storageKey(key)
        return Object.hasOwn(data, k) ? (data[k] as T) : undefined
      },
      // хранилище доступно и в deactivate: плагин сохраняет состояние перед выключением
      set: async (key, value) => {
        const data = await storageOf(id)
        data[storageKey(key)] = toJson(value)
        await saveStorage(id, data)
      },
      delete: async (key) => {
        const data = await storageOf(id)
        delete data[storageKey(key)]
        await saveStorage(id, data)
      },
      keys: async () => Object.keys(await storageOf(id))
    },

    events: {
      on: (event, handler) => {
        alive(p, signal)
        const permission = EVENT_PERMISSION[event]
        if (permission) need(p, permission)
        if (!p.handlers.has(event)) p.handlers.set(event, new Set())
        p.handlers.get(event)!.add(handler as EventHandler)
      },
      off: (event, handler) => {
        p.handlers.get(event)?.delete(handler as EventHandler)
      }
    },

    tools: {
      register: async (spec, run) => {
        alive(p, signal)
        need(p, 'tools')
        const toolName = String(spec?.name ?? '')
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(toolName) || typeof run !== 'function') throw new Error(`Неверное имя инструмента «${toolName}»`)
        if (registry.reservedToolNames.has(toolName) || [...registry.plugins.values()].some(other => other !== p && other.tools.has(toolName))) {
          throw new Error(`Имя инструмента «${toolName}» уже занято`)
        }
        p.tools.set(toolName, {
          spec: {
            name: toolName,
            description: String(spec.description ?? ''),
            parameters: spec.parameters && typeof spec.parameters === 'object' ? spec.parameters : { type: 'object', properties: {} },
            dangerous: spec.dangerous === true,
            controlsComputer: spec.controlsComputer === true
          },
          run
        })
        debug('инструмент плагина', id, toolName)
        notifyViewChange()
      },
      unregister: async (toolName) => {
        p.tools.delete(String(toolName))
        notifyViewChange()
      }
    },

    chat: {
      canAsk: async () => !signal.aborted && (registry.adapters?.canAsk() ?? false),
      send: async (text) => {
        need(p, 'chat.send')
        return adapters().send(String(text))
      },
      recent: async (n) => {
        need(p, 'chat.read')
        const a = adapters()
        return a.chatRecent ? a.chatRecent(Math.max(1, Math.min(50, Math.round(Number(n) || 1)))) : []
      },
      intercept: async (handler) => {
        alive(p, signal)
        need(p, 'chat.intercept')
        if (registry.turnOwner && registry.turnOwner !== p) return false
        const a = adapters()
        if (!a.setUserInterceptor) throw unavailable('перехват чата')
        releaseTurn(p)
        registry.turnOwner = p
        a.setUserInterceptor(async (ctx) => {
          try {
            const abort = AbortSignal.any([signal, ctx.signal])
            if (abort.aborted) return null
            let cancel!: () => void
            const stopped = new Promise<null>(resolve => { cancel = () => resolve(null) })
            abort.addEventListener('abort', cancel, { once: true })
            const raw = ctx.attachment as { mime?: string; data?: Buffer } | null
            const attachment = raw && raw.data ? { mime: String(raw.mime ?? ''), data: Buffer.from(raw.data).toString('base64') } : null
            try {
              const answer = await Promise.race([handler({ sessionId: ctx.sessionId, text: ctx.text, attachment, signal: abort }), stopped])
              return typeof answer === 'string' ? answer : null
            } finally {
              abort.removeEventListener('abort', cancel)
            }
          } catch (err) {
            console.error(`[plugins] ${id}: перехватчик упал`, err)
            return null
          }
        })
        return true
      },
      releaseIntercept: async () => {
        releaseTurn(p)
      }
    },

    llm: {
      complete: async (request) => {
        need(p, 'llm')
        const a = adapters()
        if (!a.llmComplete) throw unavailable('запрос к модели')
        return a.llmComplete({
          system: String(request?.system ?? ''),
          user: String(request?.user ?? ''),
          image: request?.image ? { data: String(request.image.data), mime: String(request.image.mime) } : undefined,
          model: request?.model ? String(request.model) : undefined,
          maxTokens: Number(request?.maxTokens) || undefined,
          temperature: typeof request?.temperature === 'number' ? request.temperature : undefined,
          thinking: request?.thinking === true,
          label: request?.label ? String(request.label).slice(0, 80) : p.manifest.name,
          kind: request?.kind === 'vision' ? 'vision' : 'chat'
        })
      }
    },

    agent: {
      runTool: async (toolName, args) => {
        need(p, 'agent')
        const a = adapters()
        if (!a.runTool) throw unavailable('инструменты ядра')
        return String(await a.runTool(String(toolName), args && typeof args === 'object' ? args : {}))
      }
    },

    screen: {
      capture: async () => {
        need(p, 'screen')
        const shot = await adapters().capture()
        return shot ? { data: shot.data.toString('base64'), mime: shot.mime, width: shot.width, height: shot.height } : null
      }
    },

    windows: {
      foreground: async () => {
        need(p, 'windows')
        const a = adapters()
        return a.windowForeground ? a.windowForeground() : null
      },
      focus: async (query) => {
        need(p, 'windows')
        const a = adapters()
        if (!a.windowFocus) throw unavailable('окна')
        return windowInfo(await a.windowFocus(String(query)))
      },
      rect: async (query) => {
        need(p, 'windows')
        const a = adapters()
        if (!a.windowRect) throw unavailable('окна')
        return windowInfo(await a.windowRect(String(query)))
      },
      elements: async (query, options) => {
        need(p, 'windows')
        const a = adapters()
        if (!a.windowElements) throw unavailable('окна')
        const depth = Math.max(1, Math.min(12, Math.round(Number(options?.depth ?? 8)) || 8))
        const r = await a.windowElements(String(query), depth, options?.wake !== false)
        if (r.missing) return { ok: false, error: NO_HELPER, count: 0, elements: [] }
        return { ok: r.ok, error: r.ok ? undefined : r.reason ?? 'no-window', count: r.elements.length, elements: r.elements, calib: r.calib }
      }
    },

    input: {
      click: async (query, x, y, options) => {
        need(p, 'input')
        const a = adapters()
        if (!a.windowClick) throw unavailable('ввод')
        if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error('Нужны числовые координаты')
        return clickResult(await a.windowClick(String(query), Math.round(Number(x)), Math.round(Number(y)), options?.button === 'right' ? 'right' : 'left', options?.double ? 2 : 1, options?.force === true))
      },
      clickElement: async (query, kind, needle, options) => {
        need(p, 'input')
        const a = adapters()
        if (!a.windowClickElement) throw unavailable('ввод')
        return clickResult(await a.windowClickElement(String(query), kind === 'type' ? 'type' : 'name', String(needle), options?.button === 'right' ? 'right' : 'left', options?.force === true, options?.wake !== false))
      },
      drag: async (query, x1, y1, x2, y2, options) => {
        need(p, 'input')
        const a = adapters()
        if (!a.windowDrag) throw unavailable('перетаскивание')
        const points = [x1, y1, x2, y2].map(Number)
        if (!points.every(Number.isFinite)) throw new Error('Нужны четыре числовые координаты')
        const [ax, ay, bx, by] = points.map(Math.round)
        const r = await a.windowDrag(String(query), ax, ay, bx, by, options?.button === 'right' ? 'right' : 'left', options?.force === true)
        return { ...clickResult(r), changedFrom: r.changedFrom, from: r.from }
      },
      pilotActive: async () => {
        need(p, 'input')
        return adapters().pilotActive?.() ?? false
      },
      ensurePilot: async () => {
        need(p, 'input')
        const a = adapters()
        return a.pilotEnsure ? a.pilotEnsure() : false
      },
      guard: async (x, y, force) => {
        need(p, 'input')
        return adapters().clickGuard?.(Math.round(Number(x)), Math.round(Number(y)), force === true) ?? null
      },
      remember: async (x, y, changed) => {
        need(p, 'input')
        adapters().clickRemember?.(Math.round(Number(x)), Math.round(Number(y)), changed)
      }
    },

    memory: {
      facts: async (n) => {
        need(p, 'memory')
        const a = adapters()
        return a.memoryFacts ? a.memoryFacts(Math.max(1, Math.min(200, Math.round(Number(n) || 1)))) : []
      }
    },

    prompt: {
      set: async (text) => {
        need(p, 'prompt')
        const a = adapters()
        const value = String(text ?? '').slice(0, 4000)
        if (value) a.addSystemExtension?.(`plugin:${id}`, value)
        else a.removeSystemExtension?.(`plugin:${id}`)
      }
    },

    app: {
      getSetting: async (key) => {
        need(p, 'app.settings')
        return adapters().getSetting(String(key), p.trust)
      },
      setSetting: async (key, value) => {
        need(p, 'app.settings')
        adapters().setSetting(String(key), value, p.trust)
      },
      storedSetting: async (key) => {
        need(p, 'app.settings')
        return adapters().getStoredSetting?.(String(key))
      },
      run: async (action, args) => {
        need(p, 'app.control')
        const a = adapters()
        if (!a.runAbility) throw unavailable('действия приложения')
        return String(await a.runAbility(String(action), args && typeof args === 'object' ? args : {}))
      },
      register: async (ability, run) => {
        alive(p, signal)
        need(p, 'app.control')
        const a = adapters()
        const abilityName = name(ability?.name)
        if (!abilityName || typeof run !== 'function' || !a.abilityRegister) return false
        const tier: Tier = ability.tier === 'free' || ability.tier === 'guarded' ? ability.tier : 'confirm'
        const ok = a.abilityRegister({
          name: abilityName,
          title: String(ability.title ?? abilityName),
          description: String(ability.description ?? ''),
          tier,
          params: (ability.params ?? []).map(String),
          phrases: []
        })
        if (!ok) return false
        setAbilityHandler(abilityName, async (args: Args) => {
          try {
            return String(await run(args ?? {}))
          } catch (err) {
            return `Действие ${abilityName} не выполнилось: ${err instanceof Error ? err.message : String(err)}`
          }
        })
        p.extras.abilities.add(abilityName)
        return true
      },
      unregister: async (abilityName) => {
        const key = name(abilityName)
        if (p.extras.abilities.delete(key)) registry.adapters?.abilityUnregister?.(key)
      }
    },

    system: {
      idleSeconds: async () => adapters().idleSeconds?.() ?? 0
    },

    notify: async (text) => {
      alive(p, signal)
      const body = String(text).slice(0, 200)
      try {
        if (Notification.isSupported()) new Notification({ title: `${p.manifest.name} (Deepe)`, body }).show()
        else console.log(`[plugin:${id}]`, body)
      } catch {
        console.log(`[plugin:${id}]`, body)
      }
    },

    ui: {
      widget: async (block) => {
        alive(p, signal)
        p.ui.widgets.set(String(block?.id ?? ''), uiBlock('widgets', block))
        uiChanged()
      },
      settingsSection: async (block) => {
        alive(p, signal)
        p.ui.sections.set(String(block?.id ?? ''), uiBlock('sections', block))
        uiChanged()
      },
      panelTab: async (block) => {
        alive(p, signal)
        p.ui.tabs.set(String(block?.id ?? ''), uiBlock('tabs', block))
        uiChanged()
      },
      menuItem: async (item) => {
        alive(p, signal)
        if (typeof item?.run !== 'function') throw new Error('У пункта меню нет run')
        p.ui.menuItems.set(String(item.id ?? ''), { label: String(item.label ?? ''), icon: item.icon ? String(item.icon) : undefined, run: item.run })
        uiChanged()
      },
      refresh: async () => uiChanged(),
      handle: (method, handler) => {
        alive(p, signal)
        if (typeof handler !== 'function') throw new Error('Обработчик должен быть функцией')
        p.viewHandlers.set(String(method), handler)
      },
      post: async (message, view) => {
        alive(p, signal)
        registry.adapters?.pluginsViewMessage?.(id, view ? String(view) : null, toJson(message))
      },
      openWindow: async (viewId, options) => {
        const view = p.manifest.contributes?.views?.find((v) => v.id === String(viewId) && v.slot === 'window')
        if (!view || !p.dir) return false
        const open = adapters().pluginWindowOpen
        if (!open) throw unavailable('окна плагинов')
        const size = (value: unknown, fallback: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(value) || fallback)))
        return open(
          { pluginId: id, viewId: view.id, title: `${p.manifest.name}: ${view.title}` },
          { width: size(options?.width, 520, 320, 1600), height: size(options?.height, 640, 240, 1200), onTop: options?.onTop === true }
        )
      },
      closeWindow: async (viewId) => {
        registry.adapters?.pluginWindowClose?.(id, String(viewId))
      }
    },

    chibi: {
      mode: async (mode) => {
        adapters().chibiMode?.(String(mode))
      },
      play: async (names, seconds) => {
        const a = adapters()
        return a.chibiShowcase ? a.chibiShowcase(Array.isArray(names) ? names.map(String) : [String(names)], Number(seconds) || 0) : 'Персонаж недоступен.'
      },
      addAnimation: async (info) => addAnimation(p, info),
      removeAnimation: async (animation) => {
        const key = name(animation)
        if (p.extras.animations.delete(key)) registry.adapters?.chibiAnimRemove?.(key)
      }
    },

    moods: {
      register: async (mood) => addMood(p, mood),
      unregister: async (mood) => {
        const key = name(mood)
        if (p.extras.moods.delete(key)) registry.adapters?.moodUnregister?.(key)
      }
    },

    immersion: {
      arm: async () => {
        need(p, 'immersion')
        if (signal.aborted || (registry.turnOwner && registry.turnOwner !== p)) return false
        releaseTurn(p)
        registry.turnOwner = p
        adapters().turnDelegate?.(true)
        return true
      },
      disarm: async () => {
        need(p, 'immersion')
        releaseTurn(p)
      },
      config: async () => {
        need(p, 'immersion')
        return registry.adapters?.immersionConfig?.() ?? { enabled: false, profiles: [] }
      },
      setEnabled: async (enabled) => {
        need(p, 'immersion')
        const a = registry.adapters
        return a?.immersionSetEnabled ? a.immersionSetEnabled(Boolean(enabled)) : { enabled: false, profiles: [] }
      },
      recover: async () => {
        need(p, 'immersion')
        return registry.adapters?.immersionRecover?.() ?? 0
      }
    },

    extended: {
      arm: async (config) => {
        need(p, 'extended')
        if (signal.aborted || (registry.extendedOwner && registry.extendedOwner !== p)) return false
        const arm = registry.adapters?.extendedArm
        if (!arm) throw unavailable('движок «Расширенных возможностей»')
        registry.extendedOwner = p
        return arm(flatConfig(config))
      },
      disarm: async () => {
        need(p, 'extended')
        releaseExtended(p)
      },
      configure: async (config) => {
        need(p, 'extended')
        if (registry.extendedOwner === p) registry.adapters?.extendedConfigure?.(flatConfig(config))
      }
    },

    remote: {
      invoke: async (channel, args, from) => {
        need(p, 'remote')
        const call = adapters().remoteCall
        if (!call) throw unavailable('каналы панели')
        return toJson(await call(String(channel), remoteArgs(args), remoteCaller(from), id))
      },
      send: async (channel, args, from) => {
        need(p, 'remote')
        const call = adapters().remoteCall
        if (!call) throw unavailable('каналы панели')
        await call(String(channel), remoteArgs(args), remoteCaller(from), id)
      },
      onEvent: (handler) => {
        need(p, 'remote')
        alive(p, signal)
        if (typeof handler !== 'function') throw new Error('Обработчик должен быть функцией')
        p.remoteHandlers.add(handler as RemoteEventHandler)
      },
      offEvent: (handler) => {
        p.remoteHandlers.delete(handler as RemoteEventHandler)
      },
      bundle: async () => {
        need(p, 'remote')
        const make = adapters().remoteBundle
        if (!make) throw unavailable('файлы панели')
        return make()
      },
      filePath: async (ref) => {
        need(p, 'remote')
        return (await adapters().remoteFilePath?.(remoteFileRef(ref))) ?? null
      },
      pluginFile: async (pluginId, path) => {
        need(p, 'remote')
        const target = registry.plugins.get(String(pluginId))
        // окно настроек самого удалённого подключения на телефоне не открывается
        if (!target || target === p || !isActive(target)) return null
        const file = await pluginFile(target, String(path ?? '').replace(/^\/+/, ''), REMOTE_PLUGIN_FILE_LIMIT)
        return file ? { type: file.type, data: file.body } : null
      },
      inbox: async () => {
        need(p, 'remote')
        const dir = adapters().remoteInbox
        if (!dir) throw unavailable('папка входящих')
        return dir()
      },
      attach: async (paths) => {
        need(p, 'remote')
        const attach = adapters().remoteAttach
        if (!attach) throw unavailable('вложения')
        return attach(Array.isArray(paths) ? paths.map(String).slice(0, 50) : [])
      }
    }
  }
}

function uiChanged(): void {
  registry.adapters?.pluginsUiChanged?.()
  notifyViewChange()
}

/** Анимация персонажа от плагина (host.chibi.addAnimation и manifest.contributes.animations). */
/**
 * CSS анимации попадает в окно персонажа. Плагину без сети нельзя грузить оттуда внешние адреса:
 * @import, @font-face и image-set запрещены, url(): только data: и файлы самого плагина.
 * null: CSS отклонён.
 */
export function animationCss(p: PluginInstance, css: string): string | null {
  if (p.trust === 'official' || p.granted.has('network')) return css
  if (/@import|@font-face|image-set|\\/i.test(css)) return null
  const own = `deepe-plugin://${p.manifest.id.toLowerCase()}/`
  return css.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _q: string, target: string) => {
    const t = target.trim().toLowerCase()
    return t.startsWith('data:') || t.startsWith(own) ? match : 'url(about:invalid)'
  })
}

export function addAnimation(p: PluginInstance, info: { name: string; kind: 'reaction' | 'loop' | 'effect'; dur?: number; ru: string; css?: string }): boolean {
  const key = String(info?.name ?? '').trim().toLowerCase()
  const kind = info?.kind === 'loop' || info?.kind === 'effect' ? info.kind : 'reaction'
  const css = info?.css ? animationCss(p, String(info.css)) : undefined
  if (css === null) {
    debug(`${p.manifest.id}: CSS анимации ${key} отклонён (внешние адреса без разрешения «Интернет»)`)
    return false
  }
  const ok = registry.adapters?.chibiAnimAdd ? registry.adapters.chibiAnimAdd({ name: key, kind, dur: Number(info?.dur) || undefined, ru: String(info?.ru ?? ''), css }) : false
  if (ok) p.extras.animations.add(key)
  return ok
}

/** Эмоция [[mood:X]] от плагина (host.moods.register и manifest.contributes.moods). */
export function addMood(p: PluginInstance, mood: { name: string; ru: string; reaction: string }): boolean {
  const key = String(mood?.name ?? '').trim().toLowerCase()
  const ok = registry.adapters?.moodRegister ? registry.adapters.moodRegister({ name: key, ru: String(mood?.ru ?? ''), reaction: String(mood?.reaction ?? '') }) : false
  if (ok) p.extras.moods.add(key)
  return ok
}

/** Снять всё, что плагин зарегистрировал в ядре. */
export function unregisterAll(p: PluginInstance): void {
  releaseTurn(p)
  releaseExtended(p)
  p.tools.clear()
  p.handlers.clear()
  p.viewHandlers.clear()
  p.ui.widgets.clear()
  p.ui.sections.clear()
  p.ui.menuItems.clear()
  p.ui.tabs.clear()
  p.remoteHandlers.clear()
  const a = registry.adapters
  const safely = (what: string, fn: () => void) => {
    try {
      fn()
    } catch (err) {
      console.error(`[plugins] ${p.manifest.id}: не снялось ${what}`, err)
    }
  }
  safely('дополнение промпта', () => a?.removeSystemExtension?.(`plugin:${p.manifest.id}`))
  safely('окна плагина', () => a?.pluginWindowClose?.(p.manifest.id, null))
  for (const n of p.extras.animations) safely(`анимация ${n}`, () => a?.chibiAnimRemove?.(n))
  for (const n of p.extras.moods) safely(`эмоция ${n}`, () => a?.moodUnregister?.(n))
  for (const n of p.extras.abilities) safely(`действие ${n}`, () => a?.abilityUnregister?.(n))
  p.extras.animations.clear()
  p.extras.moods.clear()
  p.extras.abilities.clear()
}
