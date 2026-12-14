import { PLUGIN_VIEWS_CSS, createPluginFrame } from '../shared/plugin-views'
import { applyTheme } from '../shared/ui'

/**
 * Отдельное окно HTML-окна плагина (слот window, host.ui.openWindow). Какой плагин и какое окно,
 * main передаёт в адресе страницы. Связь фрейма с плагином та же, что у вкладок (plugin-views.ts).
 */
const params = new URLSearchParams(location.search)
const pluginId = params.get('plugin') ?? ''
const viewId = params.get('view') ?? ''
const root = document.getElementById('root') as HTMLElement

function empty(text: string): void {
  const note = document.createElement('div')
  note.className = 'plugin-window-empty'
  note.textContent = text
  root.replaceChildren(note)
}

async function render(): Promise<void> {
  const ui = await window.deepe.pluginsUi()
  const view = ui.views.find((v) => v.pluginId === pluginId && v.id === viewId && v.slot === 'window')
  if (!view) {
    empty('Окно плагина недоступно: плагин выключен или обновился.')
    return
  }
  document.title = `${view.pluginName}: ${view.title}`
  // фрейм не пересоздаётся при перерисовке интерфейса плагинов: окно плагина хранит своё состояние
  const current = root.querySelector<HTMLIFrameElement>('.plugin-frame')
  if (current && current.dataset['src'] === view.url) return
  const frame = createPluginFrame(view)
  frame.dataset['src'] = view.url
  root.replaceChildren(frame)
}

async function start(): Promise<void> {
  const style = document.createElement('style')
  style.textContent = PLUGIN_VIEWS_CSS
  document.head.append(style)
  applyTheme((await window.deepe.getSettings()).values, 'plugins')
  window.deepe.onSettings((bundle) => applyTheme(bundle.values, 'plugins'))
  window.deepe.onPluginsUiChanged(() => void render())
  await render()
}

void start()
