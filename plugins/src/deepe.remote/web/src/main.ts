/**
 * Оболочка сайта «Удалённого подключения» (docs/REMOTE_PLAN.md, раздел 8.5): /main.js.
 *
 * Не привязан: экран привязки. Привязан: строка состояния ПК сверху, под ней панель Deepe во фрейме.
 * Без канала с ПК панель скрыта, видны состояние и «Повторить». Устройство отключено на ПК:
 * привязка забывается, телефон возвращается на экран привязки.
 */
import type { WebShell } from '../../../../sdk'
import { servePluginFrames } from './frames.ts'
import { Link, type LinkStatus } from './link.ts'
import { Pairing } from './pair.ts'
import { PANEL_CACHE, Panel } from './panel.ts'
import { Push, PushError, pushLabel } from './push.ts'
import { Rpc } from './rpc.ts'
import { deviceKeys, forgetPaired, paired as storedPaired, wipe, type DeviceKeys, type Paired } from './store.ts'
import { statusLine } from './text.ts'
import { button, byId, h } from './ui.ts'

const els = {
  bar: byId('bar', HTMLElement),
  dot: byId('dot', HTMLElement),
  status: byId('status', HTMLElement),
  retry: byId('retry', HTMLButtonElement),
  menu: byId('menu', HTMLButtonElement),
  menuList: byId('menuList', HTMLElement),
  notify: byId('notify', HTMLButtonElement),
  logout: byId('logout', HTMLButtonElement),
  screen: byId('screen', HTMLElement),
  stage: byId('stage', HTMLElement),
  toast: byId('toast', HTMLElement)
}

type ShellWindow = Window & { deepeShell?: WebShell }

interface App {
  link: Link
  rpc: Rpc
  panel: Panel
  push: Push
}

/** id чата из нажатого уведомления: открывается, когда панель готова */
const CHAT_ID = /^[\w-]{1,64}$/
let pendingChat: string | null = null

let device: DeviceKeys | null = null
let app: App | null = null
let pairing: Pairing | null = null
let busyText: string | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

function fatal(text: string): void {
  els.bar.hidden = true
  els.stage.hidden = true
  els.screen.replaceChildren(h('section', { class: 'card' }, h('h1', {}, 'Deepe на телефоне'), h('p', { class: 'error' }, text)))
  els.screen.hidden = false
}

function notice(text: string, action?: { label: string; run(): void }): void {
  if (toastTimer) clearTimeout(toastTimer)
  const close = button('✕', () => (els.toast.hidden = true), 'icon')
  close.setAttribute('aria-label', 'Закрыть')
  els.toast.replaceChildren(h('span', {}, text), ...(action ? [button(action.label, () => action.run(), 'primary')] : []), close)
  els.toast.hidden = false
  toastTimer = setTimeout(() => (els.toast.hidden = true), action ? 20_000 : 8000)
}

// ─── строка состояния ────────────────────────────────────────────────────────

function renderStatus(): void {
  if (!app) return
  const status = app.link.status
  const line = statusLine(status, Date.now())
  els.bar.hidden = false
  els.bar.dataset['tone'] = busyText ? 'warn' : line.tone
  els.status.textContent = busyText ?? line.text
  els.retry.hidden = !line.retry || busyText !== null
  if (app.panel.shown) {
    els.screen.hidden = true
    return
  }
  // без канала с ПК панель не показывается: только состояние и «Повторить»
  const retry = line.retry ? button('Повторить', () => app?.link.retryNow(), 'primary') : null
  els.screen.replaceChildren(h('section', { class: 'card wait' }, h('p', { id: 'waitText' }, busyText ?? line.text), retry))
  els.screen.hidden = false
}

function onStatus(status: LinkStatus): void {
  if (status.kind === 'revoked') return void revoked()
  renderStatus()
}

// ─── приложение ──────────────────────────────────────────────────────────────

function visibility(): void {
  if (!app) return
  const visible = document.visibilityState === 'visible'
  if (app.link.secure) void app.link.post({ type: 'visible', value: visible })
  if (visible) app.link.check()
}

function startApp(keys: DeviceKeys, paired: Paired): void {
  pairing?.stop()
  pairing = null
  els.screen.hidden = true
  let current: App | null = null
  const link = new Link(keys, paired.pc.sign, {
    status: onStatus,
    message: (message) => current?.rpc.message(message),
    channel: (open) => {
      if (!current) return
      if (!open) {
        current.rpc.reset()
        current.panel.hide()
        renderStatus()
        return
      }
      void link.post({ type: 'visible', value: document.visibilityState === 'visible' })
      current.panel.open().then(() => {
        renderStatus()
        openPendingChat()
      }, (err: unknown) => {
        notice(`Панель не загрузилась: ${err instanceof Error ? err.message : String(err)}`)
        renderStatus()
      })
    }
  })
  const rpc = new Rpc(link)
  const push = new Push((message) => link.post(message))
  rpc.onVapid = (key) => void push.key(key).catch((err: unknown) => console.error('[deepe] уведомления', err))
  const panel = new Panel(rpc, els.stage, {
    busy: (text) => {
      busyText = text
      renderStatus()
    },
    notice
  })
  current = { link, rpc, panel, push }
  app = current
  ;(window as ShellWindow).deepeShell = panel.shell
  link.start()
}

function stopApp(reason?: 'logout'): void {
  if (!app) return
  app.link.stop(reason)
  app.rpc.reset()
  app.panel.destroy()
  app = null
  busyText = null
  delete (window as ShellWindow).deepeShell
  els.bar.hidden = true
}

function startPairing(keys: DeviceKeys, note: string | null): void {
  pairing?.stop()
  els.bar.hidden = true
  els.stage.hidden = true
  pairing = new Pairing({ device: keys, screen: els.screen, note, done: (paired) => startApp(keys, paired) })
  void pairing.start()
}

async function revoked(): Promise<void> {
  // ПК устройство уже забыл: подписка браузера больше не нужна
  void navigator.serviceWorker.ready.then((r) => r.pushManager?.getSubscription()).then((s) => s?.unsubscribe()).catch(() => undefined)
  stopApp()
  await forgetPaired()
  if (device) startPairing(device, 'Это устройство отключено на ПК. Чтобы пользоваться Deepe с телефона, привяжите его заново.')
}

async function logout(): Promise<void> {
  if (!confirm('Выйти на этом телефоне? Ключи телефона сотрутся, для входа понадобится новая привязка. Список устройств на ПК не изменится.')) return
  await app?.push.disable().catch(() => undefined)
  stopApp('logout')
  await wipe()
  for (const key of await caches.keys()) if (key.startsWith(PANEL_CACHE)) await caches.delete(key)
  device = await deviceKeys()
  startPairing(device, null)
}

// ─── уведомления ─────────────────────────────────────────────────────────────

async function renderNotify(): Promise<void> {
  const state = app ? await app.push.state().catch(() => 'unsupported' as const) : 'unsupported'
  els.notify.textContent = pushLabel(state)
  els.notify.dataset['state'] = state
  els.notify.hidden = !app
}

async function toggleNotify(): Promise<void> {
  if (!app) return
  const push = app.push
  // до первого await: иначе Safari не покажет запрос разрешения
  const asked = els.notify.dataset['state'] === 'on' ? null : Push.ask()
  try {
    if ((await push.state()) === 'on') {
      await push.disable()
      notice('Уведомления выключены.')
    } else {
      await push.enable(asked)
      notice('Уведомления включены: придут, когда Дипи ответит, а сайт свёрнут.')
    }
  } catch (err) {
    notice(err instanceof PushError ? err.message : `Уведомления не включились: ${err instanceof Error ? err.message : String(err)}`)
  }
  void renderNotify()
}

/** Нажатое уведомление: его чат становится текущим на ПК и телефоне (chat:load). */
function openPendingChat(): void {
  const chat = pendingChat
  if (!chat || !app?.panel.shown) return
  pendingChat = null
  app.rpc.call('chat:load', [chat]).catch((err: unknown) => console.error('[deepe] чат из уведомления', err))
}

function openChat(chat: unknown): void {
  if (typeof chat !== 'string' || !CHAT_ID.test(chat)) return
  pendingChat = chat
  openPendingChat()
}

// ─── запуск ──────────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !globalThis.crypto?.subtle || !('indexedDB' in window) || !('caches' in window)) {
    return fatal('Этот браузер не подходит для Deepe: нужен Safari 16.4 и новее, Chrome или Firefox без режима инкогнито.')
  }
  navigator.serviceWorker.register('/sw.js').catch((err: unknown) => console.error('[deepe] service worker', err))
  const params = new URLSearchParams(location.search)
  if (params.has('chat')) {
    openChat(params.get('chat'))
    history.replaceState(null, '', '/')
  }
  try {
    device = await deviceKeys()
  } catch {
    return fatal('Браузер не сохранил ключи телефона. Выйдите из режима инкогнито и откройте сайт снова.')
  }
  const paired = await storedPaired()
  if (paired) startApp(device, paired)
  else startPairing(device, null)
}

els.retry.addEventListener('click', () => app?.link.retryNow())
els.menu.addEventListener('click', () => {
  const open = els.menuList.hidden
  els.menuList.hidden = !open
  els.menu.setAttribute('aria-expanded', String(open))
  if (open) void renderNotify()
})
els.notify.addEventListener('click', () => {
  els.menuList.hidden = true
  void toggleNotify()
})
// нажатие на уведомление при открытом сайте: service worker присылает id чата
navigator.serviceWorker?.addEventListener('message', (event: MessageEvent<unknown>) => {
  const data = event.data
  if (data && typeof data === 'object' && 'deepeChat' in data) openChat(data.deepeChat)
})
els.logout.addEventListener('click', () => {
  els.menuList.hidden = true
  void logout()
})
document.addEventListener('visibilitychange', visibility)
window.addEventListener('pageshow', visibility)
window.addEventListener('online', () => app?.link.retryNow())
// строка «ПК не в сети с 14:32» меняет «сегодня» на дату после полуночи
setInterval(renderStatus, 60_000)
servePluginFrames(() => app?.panel.iframe ?? null, {
  file: (request) => {
    if (!app) return Promise.reject(new Error('Нет связи с ПК'))
    return app.rpc.file(request)
  }
})

void boot().catch((err: unknown) => fatal(`Сайт не запустился: ${err instanceof Error ? err.message : String(err)}`))
