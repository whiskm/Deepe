/**
 * HTML-окна плагинов (manifest.contributes.views) во фреймах окон Deepe.
 *
 * Фрейм с sandbox="allow-scripts allow-forms" без allow-same-origin: у окна плагина своё непрозрачное
 * происхождение, нет доступа к window.deepe, к DOM и хранилищу окна Deepe. Связь только через postMessage:
 * окно шлёт call/height/ready, этот модуль проверяет источник (фрейм, который он сам создал),
 * передаёт вызов в main (plugins:view-call → host.ui.handle плагина) и возвращает ответ.
 * Сеть фрейма режут CSP протокола deepe-plugin:// и фильтр запросов в main.
 */
import type { JsonValue, PluginViewSlot } from '../../shared/plugin-api'
import type { PluginViewFromHost, PluginViewInfo, PluginViewToHost } from '../../shared/plugins'

export const PLUGIN_VIEWS_CSS = `
.plugin-frame { display: block; width: 100%; border: 0; background: transparent; color-scheme: normal; }
.plugin-frame-box { display: flex; flex-direction: column; gap: 4px; }
.plugin-frames { display: flex; flex-direction: column; gap: 6px; }
.plugin-frames:empty { display: none; }
.plugin-tab-frame { min-height: 100%; }
.plugin-frame-title { font-size: calc(11px * var(--font-scale, 1)); font-weight: 700; color: var(--text-1); }
:root[data-theme='light'] .plugin-frame-title { color: var(--text); }
`

/** Наибольшая высота фрейма по слоту: под полем ввода окно не должно вытеснять чат. Слот window занимает всё окно. */
const MAX_HEIGHT: Record<PluginViewSlot, number> = { composer: 240, settings: 900, tab: 20000, window: 20000 }

interface FrameEntry {
  frame: HTMLIFrameElement
  view: PluginViewInfo
  /** фрейм уже был в документе: если его сняли, запись удаляется */
  attached: boolean
}

/** созданные фреймы; окно фрейма сверяется при каждом сообщении (WindowProxy не меняется при навигации) */
const frames = new Set<FrameEntry>()

/**
 * Тема и размер букв окна Deepe для фрейма. view.js ставит vars на :root фрейма, view.css пишет размеры шрифта
 * через calc(13px * var(--font-scale, 1)): буквы плагина следуют ползунку «Плагины» в «Размере текста»
 * (--fs-plugins, applyTheme в shared/ui.ts).
 */
function theme(): PluginViewFromHost {
  const root = document.documentElement
  const scale = root.style.getPropertyValue('--fs-plugins').trim() || root.style.getPropertyValue('--font-scale').trim() || '1'
  return { deepe: 'theme', mode: root.dataset['theme'] === 'light' ? 'light' : 'dark', vars: { '--font-scale': scale } }
}

function post(entry: FrameEntry, message: PluginViewFromHost): void {
  // фрейм без allow-same-origin: его origin: 'null', адресуем через '*', получатель: только этот фрейм
  entry.frame.contentWindow?.postMessage(message, '*')
}

function isJson(value: unknown): value is JsonValue {
  try {
    JSON.stringify(value)
    return true
  } catch {
    return false
  }
}

function parse(data: unknown): PluginViewToHost | null {
  if (!data || typeof data !== 'object') return null
  const msg = data as Record<string, unknown>
  if (msg['deepe'] === 'ready') return { deepe: 'ready' }
  if (msg['deepe'] === 'height' && typeof msg['height'] === 'number' && Number.isFinite(msg['height'])) return { deepe: 'height', height: msg['height'] }
  if (msg['deepe'] === 'call' && typeof msg['seq'] === 'number' && typeof msg['method'] === 'string') {
    const payload = msg['data'] ?? null
    return { deepe: 'call', seq: msg['seq'], method: msg['method'].slice(0, 100), data: isJson(payload) ? payload : null }
  }
  return null
}

function onMessage(event: MessageEvent): void {
  if (!event.source) return
  const entry = live().find(e => e.frame.contentWindow === event.source)
  if (!entry) return
  const msg = parse(event.data)
  if (!msg) return
  if (msg.deepe === 'ready') {
    post(entry, { deepe: 'init', plugin: entry.view.pluginId, view: entry.view.id, slot: entry.view.slot })
    post(entry, theme())
    return
  }
  if (msg.deepe === 'height') {
    if (entry.view.slot === 'window') return
    const height = Math.max(24, Math.min(MAX_HEIGHT[entry.view.slot], Math.ceil(msg.height)))
    entry.frame.style.height = `${height}px`
    return
  }
  const { seq } = msg
  void window.deepe
    .pluginsViewCall(entry.view.pluginId, entry.view.id, msg.method, msg.data)
    .then(
      r => post(entry, r.ok ? { deepe: 'reply', seq, ok: true, data: r.data ?? null } : { deepe: 'reply', seq, ok: false, error: r.error ?? 'Ошибка плагина' }),
      (err: unknown) => post(entry, { deepe: 'reply', seq, ok: false, error: err instanceof Error ? err.message : String(err) })
    )
}

let installed = false

/** Слушатели окна: сообщения фреймов, смена темы, сообщения плагина из main (host.ui.post). */
function install(): void {
  if (installed) return
  installed = true
  window.addEventListener('message', onMessage)
  // тема (data-theme) и размер букв (--font-scale в style): фреймы получают их сразу, без перезагрузки
  let sent = ''
  new MutationObserver(() => {
    const message = theme()
    const key = JSON.stringify(message)
    if (key === sent) return
    sent = key
    for (const entry of live()) post(entry, message)
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  window.deepe.onPluginsViewMessage(({ pluginId, view, message }) => {
    for (const entry of live()) {
      if (entry.view.pluginId === pluginId && (view === null || entry.view.id === view)) post(entry, { deepe: 'message', data: message })
    }
  })
}

/** Фреймы в документе. Снятые с экрана забываются: их окна больше не получают сообщений. */
function live(): FrameEntry[] {
  const out: FrameEntry[] = []
  for (const entry of frames) {
    if (entry.frame.isConnected) {
      entry.attached = true
      out.push(entry)
    } else if (entry.attached) frames.delete(entry)
  }
  return out
}

/** Фрейм с HTML-окном плагина. Регистрируется, когда фрейм попадает в документ и получает своё окно. */
export function createPluginFrame(view: PluginViewInfo): HTMLIFrameElement {
  install()
  const frame = document.createElement('iframe')
  frame.className = `plugin-frame plugin-frame-${view.slot}`
  frame.setAttribute('sandbox', 'allow-scripts allow-forms')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.title = `${view.pluginName}: ${view.title}`
  if (view.slot !== 'window') frame.style.height = `${view.height}px`
  frame.dataset['plugin'] = view.pluginId
  frame.dataset['view'] = view.id
  const entry: FrameEntry = { frame, view, attached: false }
  frames.add(entry)
  frame.src = view.url
  return frame
}

/** Окно плагина с подписью (слоты settings и composer). */
export function renderPluginFrameBlock(view: PluginViewInfo, withTitle = true): HTMLElement {
  const box = document.createElement('div')
  box.className = 'plugin-frame-box'
  box.dataset['plugin'] = view.pluginId
  if (withTitle && view.title) {
    const title = document.createElement('div')
    title.className = 'plugin-frame-title'
    title.textContent = view.title
    box.append(title)
  }
  box.append(createPluginFrame(view))
  return box
}

/** Ключ окна: перерисовывать фрейм только когда изменился набор окон, иначе окно плагина теряет состояние. */
export function viewKey(views: PluginViewInfo[]): string {
  return views.map(v => `${v.pluginId}/${v.id}@${v.url}`).join('|')
}
