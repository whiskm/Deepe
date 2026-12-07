/**
 * Каналы окон Deepe в главном процессе: один обработчик на канал для окон ПК и для телефона.
 *
 * Окна ПК вызывают каналы через IPC (`bindIpc`). Телефон вызывает те же каналы через плагин
 * «Удалённое подключение» (`callRoute` с `origin: 'phone'`). Что телефону нельзя, задаёт
 * `PHONE_RULES` здесь, в ядре: плагин этот список расширить не может. Список методов окна и их
 * каналов: src/shared/api-client.ts. Модуль без импортов Electron во время работы: его проверяют
 * тесты (scripts/check-routes.cjs).
 */
import type { BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'

export type RouteOrigin = 'pc' | 'phone'

export interface RouteDevice {
  id: string
  name: string
}

export interface RouteContext {
  origin: RouteOrigin
  /** окно ПК, из которого пришёл вызов; у телефона null */
  readonly win: BrowserWindow | null
  /** отправитель IPC на ПК; у телефона null */
  sender: WebContents | null
  /** телефон: устройство, с которого пришёл вызов */
  device: RouteDevice | null
  /** телефон: id плагина, через который пришёл вызов */
  via: string | null
}

/**
 * Что делает канал, когда его вызывает телефон.
 * - allow: тот же обработчик, что для окон ПК.
 * - deny: отказ «Меняется только на ПК». Окна, мышка и меню ПК, выход из Deepe, буфер обмена ПК.
 * - phone: свой обработчик для телефона (`phoneRoute`): без окон Windows «Открыть» и «Сохранить».
 */
export type PhoneRule = 'allow' | 'deny' | 'phone'

export const PHONE_RULES: Readonly<Record<string, PhoneRule>> = {
  'settings:get': 'allow',
  'settings:set': 'allow',
  'settings:reset': 'allow',
  'settings:applyPreset': 'allow',
  'settings:hotkeyErrors': 'allow',
  'settings:export': 'phone',
  'settings:import': 'phone',
  'app:status': 'allow',
  'app:quit': 'deny',

  'chat:list': 'allow',
  'chat:new': 'allow',
  'chat:load': 'allow',
  'chat:delete': 'allow',
  'chat:send': 'allow',
  'chat:current': 'allow',
  'chat:stop': 'allow',
  'chat:confirm': 'allow',
  'chat:saveFile': 'phone',
  'chat:showFile': 'phone',
  'chat:export': 'phone',
  'chat:clearAttachment': 'allow',
  'chat:removeAttachment': 'allow',
  'chat:typing': 'allow',
  'chat:captureScreen': 'allow',
  // файлы и картинки телефон выбирает у себя и прикладывает через host.remote.attach
  'chat:pickFiles': 'deny',
  'chat:attachPaths': 'deny',
  'chat:pasteImage': 'deny',
  'chat:window': 'deny',

  'immersion:get': 'allow',
  'immersion:profile': 'allow',
  'immersion:limits': 'allow',
  'immersion:profileUsage': 'allow',
  'immersion:chatProfile': 'allow',
  'immersion:setChatProfile': 'allow',
  'immersion:toggle': 'allow',
  'immersion:models': 'allow',
  'immersion:status': 'allow',
  'immersion:plain': 'allow',

  'selfsettings:list': 'allow',
  'selfsettings:revert': 'allow',
  'balance:get': 'allow',
  'limits:state': 'allow',
  'limits:setPassword': 'allow',
  'limits:reset': 'allow',
  'limits:unlock': 'allow',
  'stats:summary': 'allow',
  'stats:daily': 'allow',
  'stats:heatmap': 'allow',
  'stats:activity': 'allow',
  'stats:export': 'phone',
  'update:state': 'allow',
  'update:check': 'allow',
  'update:download': 'allow',
  'update:install': 'allow',
  'pilot:state': 'allow',
  'pilot:toggle': 'allow',

  'plugins:list': 'allow',
  'plugins:install': 'allow',
  'plugins:installFile': 'phone',
  'plugins:installStaged': 'phone',
  'plugins:discardStaged': 'allow',
  'plugins:setPermission': 'allow',
  'plugins:view-call': 'allow',
  'plugins:update': 'allow',
  'plugins:uninstall': 'allow',
  'plugins:setEnabled': 'allow',
  'plugins:setSetting': 'allow',
  'plugins:resetSettings': 'allow',
  'plugins:refresh': 'allow',
  'plugins:ui': 'allow',
  'plugins:ui-call': 'allow',
  'plugins:menu-run': 'allow',
  'plugins:openFolder': 'deny',

  'presence:wake': 'allow',
  'presence:sleep': 'allow',
  // «пользователь за ПК»: с телефона это неправда
  'presence:activity': 'deny',
  'shell:showItem': 'deny',
  // ссылки и копирование телефон выполняет у себя
  'shell:openExternal': 'deny',
  'clipboard:write': 'deny',
  'panel:open': 'deny',
  'panel:settings': 'deny',
  'panel:close': 'deny',
  'popup:close': 'deny',
  'chibi:walk-speed': 'deny',
  'chibi:click': 'deny',
  'chibi:menu': 'deny',
  'chibi:dropFiles': 'deny',
  'menu:ready': 'deny',
  'menu:pick': 'deny',
  'menu:close': 'deny',
  'window:dragStart': 'deny',
  'window:dragMove': 'deny',
  'window:dragEnd': 'deny'
}

/**
 * Каналы, где первый аргумент это id плагина. Плагин, через который пришёл вызов телефона,
 * этими каналами не меняется: выключение или удаление с телефона оборвало бы связь.
 */
export const PLUGIN_ID_CHANNELS: ReadonlySet<string> = new Set([
  'plugins:install',
  'plugins:update',
  'plugins:uninstall',
  'plugins:setEnabled',
  'plugins:setSetting',
  'plugins:resetSettings',
  'plugins:setPermission',
  'plugins:view-call',
  'plugins:ui-call',
  'plugins:menu-run'
])

export const PHONE_DENIED = 'Меняется только на ПК'

export type RouteKind = 'invoke' | 'send'
type Handler = (ctx: RouteContext, ...args: unknown[]) => unknown

interface Route {
  kind: RouteKind
  pc: Handler
  phone: Handler | null
}

const routes = new Map<string, Route>()
let bound = false

function add(channel: string, kind: RouteKind, fn: Handler): void {
  if (routes.has(channel)) throw new Error(`канал ${channel} уже зарегистрирован`)
  if (bound) throw new Error(`канал ${channel} зарегистрирован после bindIpc`)
  routes.set(channel, { kind, pc: fn, phone: null })
}

/** Канал с ответом (ipcRenderer.invoke). Аргументы приходят как есть: обработчик сам приводит типы. */
export function routeInvoke<A extends unknown[]>(channel: string, fn: (ctx: RouteContext, ...args: A) => unknown): void {
  add(channel, 'invoke', fn as unknown as Handler)
}

/** Канал без ответа (ipcRenderer.send). */
export function routeSend<A extends unknown[]>(channel: string, fn: (ctx: RouteContext, ...args: A) => void): void {
  add(channel, 'send', fn as unknown as Handler)
}

/** Обработчик для телефона у канала с правилом 'phone'. */
export function phoneRoute<A extends unknown[]>(channel: string, fn: (ctx: RouteContext, ...args: A) => unknown): void {
  const route = routes.get(channel)
  if (!route) throw new Error(`phoneRoute до регистрации канала ${channel}`)
  if (PHONE_RULES[channel] !== 'phone') throw new Error(`у канала ${channel} нет правила 'phone'`)
  route.phone = fn as unknown as Handler
}

/** Ошибки таблицы: канал без правила, правило без канала, 'phone' без обработчика. */
export function routeProblems(): string[] {
  const problems: string[] = []
  for (const [channel, route] of routes) {
    const rule = PHONE_RULES[channel]
    if (!rule) problems.push(`канал ${channel} без правила для телефона`)
    else if (rule === 'phone' && !route.phone) problems.push(`канал ${channel} без обработчика для телефона`)
  }
  for (const channel of Object.keys(PHONE_RULES)) {
    if (!routes.has(channel)) problems.push(`правило для неизвестного канала ${channel}`)
  }
  return problems
}

/** Зарегистрировать все каналы в IPC. Окно отправителя ищется только когда оно нужно обработчику. */
export function bindIpc(ipc: IpcMain, winOf: (sender: WebContents) => BrowserWindow | null): void {
  for (const problem of routeProblems()) console.error('[routes]', problem)
  const ctxOf = (sender: WebContents): RouteContext => {
    let win: BrowserWindow | null | undefined
    return {
      origin: 'pc',
      get win() {
        if (win === undefined) win = winOf(sender)
        return win
      },
      sender,
      device: null,
      via: null
    }
  }
  for (const [channel, route] of routes) {
    if (route.kind === 'invoke') {
      ipc.handle(channel, (e: IpcMainInvokeEvent, ...args: unknown[]) => route.pc(ctxOf(e.sender), ...args))
    } else {
      ipc.on(channel, (e: IpcMainEvent, ...args: unknown[]) => {
        route.pc(ctxOf(e.sender), ...args)
      })
    }
  }
  bound = true
}

/** Почему телефону нельзя этот вызов; null: можно. */
export function phoneRefusal(channel: string, args: readonly unknown[], via: string | null): string | null {
  const rule = PHONE_RULES[channel]
  if (!rule || rule === 'deny') return PHONE_DENIED
  if (via && PLUGIN_ID_CHANNELS.has(channel) && String(args[0] ?? '') === via) return PHONE_DENIED
  return null
}

export function routeKind(channel: string): RouteKind | null {
  return routes.get(channel)?.kind ?? null
}

/**
 * Вызов канала не из IPC: с телефона через плагин. Отказ бросает Error с текстом для пользователя.
 * У канала 'send' ответ всегда undefined.
 */
export async function callRoute(channel: string, args: readonly unknown[], device: RouteDevice, via: string): Promise<unknown> {
  const route = routes.get(channel)
  if (!route) throw new Error(`Неизвестный канал: ${channel}`)
  const refusal = phoneRefusal(channel, args, via)
  if (refusal) throw new Error(refusal)
  const ctx: RouteContext = { origin: 'phone', win: null, sender: null, device, via }
  const fn = PHONE_RULES[channel] === 'phone' ? route.phone : route.pc
  if (!fn) throw new Error(PHONE_DENIED)
  const result = await fn(ctx, ...args)
  return route.kind === 'invoke' ? result : undefined
}

/** Только для тестов: начать таблицу заново. */
export function resetRoutesForTests(): void {
  routes.clear()
  bound = false
}
