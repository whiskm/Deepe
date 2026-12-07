/**
 * Каналы окон Deepe в главном процессе: один обработчик на канал для окон ПК и для телефона.
 *
 * Окна ПК вызывают каналы через IPC (`bindIpc`). Телефон вызывает те же каналы через плагин
 * «Удалённое подключение» (`callRoute` с `origin: 'phone'`). Что телефону нельзя, задаёт
 * `PHONE_RULES` (src/shared/phoneRules.ts): плагин этот список расширить не может. Список методов окна и их
 * каналов: src/shared/api-client.ts. Модуль без импортов Electron во время работы: его проверяют
 * тесты (scripts/check-routes.cjs).
 */
import type { BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { PHONE_DENIED, PHONE_RULES, PLUGIN_ID_CHANNELS } from '../shared/phoneRules'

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

export { PHONE_DENIED, PHONE_RULES, PLUGIN_ID_CHANNELS, type PhoneRule } from '../shared/phoneRules'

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
