/**
 * Декларативный интерфейс плагинов: ядро рисует, логика — у плагина (host.ui.widget/settingsSection).
 * Контролы: toggle, select, status, button, text. Взаимодействие — IPC plugins:ui-call.
 */
import type { PluginUiView } from '../../shared/plugins'

export const PLUGIN_UI_CSS = `
.pui { display: flex; flex-direction: column; gap: 4px; padding: 4px 2px 0; font-size: calc(11px * var(--font-scale, 1)); color: var(--text-2); }
.pui-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-height: 20px; }
.pui-title { font-weight: 700; color: var(--text-1); font-size: calc(11px * var(--font-scale, 1)); }
.pui-toggle { position: relative; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; flex: 0 0 auto; }
.pui-toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }
.pui-track { width: 26px; height: 15px; border-radius: 8px; background: rgba(var(--tint), 0.22); border: 1px solid rgba(var(--tint), 0.35); position: relative; transition: background 0.15s; }
.pui-thumb { position: absolute; top: 1px; left: 1px; width: 11px; height: 11px; border-radius: 50%; background: var(--text-2); transition: transform 0.15s, background 0.15s; }
.pui-toggle input:checked + .pui-track { background: linear-gradient(140deg, var(--accent), var(--accent-deep)); border-color: rgba(var(--tint-soft), 0.8); }
.pui-toggle input:checked + .pui-track .pui-thumb { transform: translateX(11px); background: #fff; }
.pui-label { font-weight: 600; color: var(--text-1); }
.pui-hint { color: var(--muted); }
.pui-select { background: rgba(var(--well), 0.65); border: 1px solid rgba(var(--tint), 0.35); color: var(--text-hi); border-radius: 7px; font: inherit; font-size: calc(11px * var(--font-scale, 1)); padding: 2px 6px; max-width: 170px; }
.pui-status { color: var(--text-hi); min-width: 0; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pui-btn { border: 1px solid rgba(var(--tint), 0.35); background: rgba(var(--tint), 0.12); color: var(--text-hi); border-radius: 7px; font: inherit; font-size: calc(10.5px * var(--font-scale, 1)); padding: 2px 8px; cursor: pointer; flex: 0 0 auto; white-space: nowrap; }
.pui-btn:disabled { opacity: 0.55; cursor: default; }
:root[data-theme='light'] .pui { color: var(--text-2); }
:root[data-theme='light'] .pui-title, :root[data-theme='light'] .pui-label, :root[data-theme='light'] .pui-status { color: var(--text); }
:root[data-theme='light'] .pui-select { background: #fff; color: var(--text); border-color: rgba(var(--tint-strong), 0.35); }
:root[data-theme='light'] .pui-btn { color: var(--accent-text); }
`

type UiControl = PluginUiView['widgets'][number]['controls'][number]

type Call = (controlId: string, op: 'set' | 'run', value?: string | boolean) => Promise<{ ok: boolean; error?: string; value?: string | number | boolean }>

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

/** Один контрол: тумблер, выбор, статус, кнопка или строка. */
function renderControl(control: UiControl, call: Call, onDone: () => void): HTMLElement {
  if (control.kind === 'toggle') {
    const label = el('label', 'pui-toggle')
    const input = el('input')
    input.type = 'checkbox'
    input.checked = Boolean(control.value)
    if (control.hint) input.title = control.hint
    const track = el('span', 'pui-track')
    track.append(el('span', 'pui-thumb'))
    label.append(input, track, el('span', 'pui-label', control.label))
    input.addEventListener('change', () => {
      input.disabled = true
      void call(control.id, 'set', input.checked).finally(() => {
        input.disabled = false
        onDone()
      })
    })
    return label
  }
  if (control.kind === 'select') {
    const row = el('div', 'pui-row')
    row.append(el('span', 'pui-label', control.label))
    const select = el('select', 'pui-select')
    for (const option of control.options ?? []) {
      const o = el('option', undefined, option.label)
      o.value = option.value
      select.append(o)
    }
    select.value = String(control.value)
    select.addEventListener('change', () => {
      void call(control.id, 'set', select.value).finally(onDone)
    })
    row.append(select)
    return row
  }
  if (control.kind === 'status' || control.kind === 'text') {
    const row = el('div', 'pui-row')
    if (control.label) row.append(el('span', 'pui-label', control.label))
    row.append(el('span', 'pui-status', String(control.value ?? '')))
    return row
  }
  if (control.kind === 'button') {
    const button = el('button', 'pui-btn', control.label)
    button.addEventListener('click', () => {
      button.disabled = true
      void call(control.id, 'run')
        .then((r) => {
          if (r.error) button.title = r.error
          else if (r.value) button.title = String(r.value)
        })
        .finally(() => {
          button.disabled = false
          onDone()
        })
    })
    return button
  }
  return el('div')
}

/** Блок контролов: виджет под полем ввода или секция настроек. */
export function renderPluginControls(controls: UiControl[], call: Call, onDone: () => void): HTMLElement {
  const box = el('div', 'pui')
  for (const control of controls) box.append(renderControl(control, call, onDone))
  return box
}

/** Виджет композера (host.ui.widget). После вызова main сам рассылает plugins:ui-changed — перерисовка на стороне окна. */
export function renderPluginWidget(widget: PluginUiView['widgets'][number]): HTMLElement {
  const box = el('div', 'pui plugin-widget')
  if (widget.title) box.append(el('div', 'pui-title', widget.title))
  box.append(renderPluginControls(widget.controls, (id, op, value) => window.deepe.pluginsUiCall(widget.pluginId, id, op, value), () => undefined))
  return box
}

/** Секция во вкладке «Настройки» (host.ui.settingsSection). */
export function renderPluginSection(section: PluginUiView['sections'][number]): HTMLElement {
  const card = el('div', 'section plugin-section')
  card.dataset.section = `plugin:${section.pluginId}:${section.id}`
  const head = el('div', 'section-head')
  head.append(el('div', 'section-title', section.title))
  card.append(head)
  card.append(renderPluginControls(section.controls, (id, op, value) => window.deepe.pluginsUiCall(section.pluginId, id, op, value), () => undefined))
  return card
}
