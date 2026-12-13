import type { ChatAttachmentInfo, HeatmapData, PanelView, Presence, SettingChangeInfo, SettingsBundle, TurnSpent, UpdateState } from '../../shared/api'
import { fieldVisible, type FieldDef, type SectionDef } from '../../shared/schema'
import { ChatLog, costText } from '../shared/chat-log'
import { AttachmentTray, attachButton, wireFileInput } from '../shared/attachments'
import { UNIT_LABEL, UNIT_SECONDS, bestUnit, readSpan, writeSpan, type TimeUnit } from '../../shared/duration'
import { ImmersionBar } from '../shared/immersion-bar'
import { ExtendedBar, extendedPluginOn } from '../shared/extended-ui'
import { IMMERSION_SETTINGS_CSS } from './immersion-settings'
import { LIMITS_SETTINGS_CSS, buildLimitsSettings } from './limits-settings'
import { PLUGINS_VIEW_CSS, applyPluginsChange, renderPlugins } from './plugins-view'
import { EXTENDED_SETTINGS_CSS } from './extended-settings'
import { PLUGIN_UI_CSS, renderPluginControls, renderPluginWidget } from '../shared/plugin-ui'
import { PLUGIN_VIEWS_CSS, createPluginFrame, renderPluginFrameBlock, viewKey } from '../shared/plugin-views'
import type { PluginsView } from '../../shared/plugins'
import { LIMIT_LABELS, limitText, resetText } from '../../shared/limits'
import { findApiKey } from '../../shared/keys'
import { plural } from '../../shared/plural'

{
  const style = document.createElement('style')
  style.textContent = IMMERSION_SETTINGS_CSS + LIMITS_SETTINGS_CSS + PLUGINS_VIEW_CSS + EXTENDED_SETTINGS_CSS + PLUGIN_UI_CSS + PLUGIN_VIEWS_CSS
  document.head.append(style)
}
import { applyTheme, characterName, recallLast } from '../shared/ui'
import { bindTourMark } from '../shared/tour-mark'
import { onPhone } from '../shared/remote'

const content = document.getElementById('content') as HTMLDivElement
const statusLine = document.getElementById('statusLine') as HTMLDivElement
const brandName = document.getElementById('brandName') as HTMLDivElement
const brandLogo = document.getElementById('brandLogo') as HTMLDivElement
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'))
const wakeBtn = document.getElementById('wakeBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement
const compactBtn = document.getElementById('compactBtn') as HTMLButtonElement

let sections: SectionDef[] = []
let values: Record<string, string | number | boolean> = {}
/** Поиск по настройкам не пуст: видны все найденные поля, даже скрытые условием showIf. */
let settingsSearching = false
let currentView: PanelView = 'chat'
/** последний снимок состояния плагинов: «Погружение» показывает тумблер и секцию настроек только когда плагин включён */
let pluginsViewData: PluginsView | null = null
/** чат, открытый сейчас: для тумблера «Погружения», когда он появляется после включения плагина */
let currentSessionId: string | null = null
/** слот виджетов плагинов под полем ввода (host.ui.widget) */
let pluginWidgetsSlot: HTMLDivElement | null = null

let widgetRevision = 0
async function renderPluginWidgets(): Promise<void> {
  const slot = pluginWidgetsSlot
  if (!slot?.isConnected) return
  const revision = ++widgetRevision
  const ui = await window.deepe.pluginsUi()
  if (revision !== widgetRevision || !slot.isConnected) return
  // HTML-окна под полем ввода (слот composer) перерисовываются, только если их набор изменился:
  // иначе окно плагина теряло бы состояние при каждом обновлении блоков
  const views = ui.views.filter((v) => v.slot === 'composer')
  const key = viewKey(views)
  let frames = slot.querySelector<HTMLDivElement>(':scope > .plugin-frames')
  if (!frames || frames.dataset['key'] !== key) {
    frames = el('div', 'plugin-frames')
    frames.dataset['key'] = key
    frames.append(...views.map((v) => renderPluginFrameBlock(v, false)))
  }
  slot.replaceChildren(...ui.widgets.map(renderPluginWidget), frames)
}

function immersionPluginOn(): boolean {
  return Boolean(pluginsViewData?.installed.some((p) => p.id === 'deepe.immersion' && p.enabled && !p.error))
}

/** Строка «Расширенных возможностей» над полем ввода: по состоянию плагина, без перестройки чата. */
function syncExtendedBar(): void {
  const chatView = content.querySelector('.chat-view')
  const msgs = chatView?.querySelector<HTMLElement>('.messages')
  const wrap = chatView?.querySelector<HTMLElement>('.messages-wrap')
  if (!chatView || !msgs || !wrap) return
  const want = extendedPluginOn(pluginsViewData)
  if (want && !extendedBar) {
    extendedBar = makeExtendedBar(msgs, wrap)
    wrap.after(extendedBar.root)
    extendedBar.setSession(currentSessionId)
  } else if (!want && extendedBar) {
    extendedBar.destroy()
    extendedBar = null
  }
}

function makeExtendedBar(msgs: HTMLElement, wrap: HTMLElement): ExtendedBar {
  const bar = new ExtendedBar({
    messages: msgs,
    cardHost: wrap,
    compact: false,
    openSession: (id) => void loadSession(id ?? undefined).then(() => composerInput?.focus()),
    newMenuButton: newTemplateBtn ?? undefined
  })
  bar.root.classList.add('panel-ext')
  bar.setBusy(busy)
  return bar
}

/** Добавить или убрать тумблер «Погружения» под полем ввода — по состоянию плагина, без перестройки чата. */
function syncImmersionBar(): void {
  const chatView = content.querySelector('.chat-view')
  if (!chatView) return
  const want = immersionPluginOn()
  if (want && !immersionBar) {
    immersionBar = new ImmersionBar()
    immersionBar.root.classList.add('panel-immersion')
    immersionBar.setBusy(busy)
    chatView.querySelector('.composer')?.insertAdjacentElement('afterend', immersionBar.root)
    immersionBar.setSession(currentSessionId)
  } else if (!want && immersionBar) {
    immersionBar.root.remove()
    immersionBar = null
  }
}
let presence: Presence = 'asleep'
let pilotActive = false
let pilotPaused = false
document.addEventListener('keydown', () => window.deepe.activity())
document.addEventListener('pointerdown', () => window.deepe.activity())
document.addEventListener('input', () => window.deepe.activity())
let busy = false
/** растёт при каждой перерисовке: старые асинхронные рендеры не пишут в новый экран */
let renderToken = 0

let updateRenderer: ((state: UpdateState) => void) | null = null
window.deepe.onUpdate((state) => updateRenderer?.(state))

const timers = new Map<string, number>()

/* ----------------------------- общее ----------------------------- */

function statusText(p: Presence): string {
  if (pilotActive) return 'Управляет ПК · пауза по TAB'
  if (pilotPaused) return 'Пауза · ждёт «Продолжить»'
  if (busy) return 'Работает…'
  if (p === 'awake') return 'На экране'
  if (p === 'hidden') return 'Скрыта'
  return 'Дремлю'
}

function refreshStatus(): void {
  statusLine.textContent = statusText(presence)
}

function setPresence(p: Presence): void {
  presence = p
  refreshStatus()
  wakeBtn.title = p === 'awake' ? 'Усыпить' : 'Разбудить'
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function formatValue(field: FieldDef, value: string | number | boolean): string {
  if (typeof value !== 'number') return String(value)
  const step = field.step ?? 1
  const decimals = step < 0.01 ? 3 : step < 1 ? 2 : 0
  return `${value.toFixed(decimals)}${field.unit ? ` ${field.unit}` : ''}`
}

/**
 * Поля с условием (showIf) прячутся и появляются по текущим значениям: «Скин» только у облика «Дипи»,
 * подробности прогулок только при включённой ходьбе. next: значения, ещё не дошедшие до main.
 */
function syncFieldVisibility(next: Record<string, string | number | boolean> = values): void {
  const byKey = new Map(sections.flatMap((s) => s.fields).map((f) => [f.key, f]))
  for (const row of content.querySelectorAll<HTMLElement>('.field[data-field]')) {
    const field = byKey.get(row.dataset.field ?? '')
    if (field?.showIf) row.hidden = !settingsSearching && !fieldVisible(field, next)
  }
}

/**
 * Числа, поменявшиеся не из этого поля (большое окно растянули мышью, Дипи поменяла по просьбе), видны
 * в открытых настройках сразу. Поле, в котором сейчас курсор или ждёт сохранение, не трогается.
 */
function syncFieldValues(): void {
  const byKey = new Map(sections.flatMap((s) => s.fields).map((f) => [f.key, f]))
  for (const input of content.querySelectorAll<HTMLInputElement>('input[data-key]')) {
    const key = input.dataset.key ?? ''
    const value = values[key]
    const field = byKey.get(key)
    if (!field || typeof value !== 'number' || (input.type !== 'number' && input.type !== 'range')) continue
    if (input === document.activeElement || timers.has(key) || Number(input.value) === value) continue
    input.value = String(value)
    const out = input.parentElement?.querySelector('.val')
    if (out) out.textContent = formatValue(field, value)
  }
}

function commit(key: string, value: string | number | boolean, delay = 110): void {
  // поле, от которого зависят другие: они прячутся или появляются сразу, не дожидаясь main
  if (sections.some((s) => s.fields.some((f) => f.showIf?.some((c) => c.key === key)))) {
    syncFieldVisibility({ ...values, [key]: value })
  }
  const prev = timers.get(key)
  if (prev) window.clearTimeout(prev)
  timers.set(
    key,
    window.setTimeout(() => {
      timers.delete(key)
      void window.deepe.setSetting(key, value).then((bundle) => {
        values = bundle.values
        syncFieldVisibility()
        if (key.startsWith('hotkeys.')) void showHotkeyErrors()
      })
    }, delay)
  )
}

/** Перед закрытием окна сохраняем всё, что ещё ждёт в таймерах. */
function flushCommits(): void {
  for (const [key, timer] of timers) {
    window.clearTimeout(timer)
    timers.delete(key)
    const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[data-key="${key}"]`)
    if (!input) continue
    const value = input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input.value
    void window.deepe.setSetting(key, value)
  }
}

/* ----------------------------- обновления ----------------------------- */

function updateStatusText(state: UpdateState): string {
  switch (state.status) {
    case 'checking':
      return 'Проверяю обновления…'
    case 'available':
      return `Доступна версия ${state.version ?? ''}`
    case 'downloading':
      return `Скачиваю обновление… ${state.percent ?? 0}%`
    case 'downloaded':
      return `Версия ${state.version ?? ''} готова к установке`
    case 'none':
      return `Установлена последняя версия (v${state.currentVersion})`
    case 'error':
      return `Ошибка: ${state.message ?? 'не удалось проверить'}`
    case 'disabled':
      return state.message ?? 'Обновления доступны в установленной версии'
    default:
      return `Текущая версия v${state.currentVersion}`
  }
}

function buildUpdateBlock(): HTMLElement {
  const card = el('div', 'section update-card')
  const head = el('div', 'section-head')
  const badge = el('div', 'badge update-version', 'v…')
  head.append(el('div', 'section-title', 'Обновления'), badge)

  const body = el('div', 'update-body')
  const status = el('div', 'update-status')

  const progress = el('div', 'bar update-progress')
  const fill = el('div', 'bar-fill update-progress-fill')
  progress.append(fill)
  progress.style.display = 'none'

  const actions = el('div', 'update-actions')
  const checkBtn = el('button', 'tool-btn', 'Проверить')
  const downloadBtn = el('button', 'tool-btn', 'Скачать')
  const installBtn = el('button', 'tool-btn update-install', 'Перезапустить и обновить')
  checkBtn.addEventListener('click', () => {
    status.textContent = 'Проверяю обновления…'
    void window.deepe.updateCheck()
  })
  downloadBtn.addEventListener('click', () => void window.deepe.updateDownload())
  installBtn.addEventListener('click', () => window.deepe.updateInstall())
  actions.append(checkBtn, downloadBtn, installBtn)
  body.append(status, progress, actions)
  card.append(head, body)

  const render = (state: UpdateState): void => {
    badge.textContent = `v${state.currentVersion}`
    status.textContent = updateStatusText(state)
    downloadBtn.style.display = state.status === 'available' ? '' : 'none'
    installBtn.style.display = state.status === 'downloaded' ? '' : 'none'
    checkBtn.disabled = state.status === 'checking' || state.status === 'downloading'
    const showProgress = state.status === 'downloading'
    progress.style.display = showProgress ? '' : 'none'
    if (showProgress) fill.style.width = `${Math.max(2, state.percent ?? 0)}%`
  }
  updateRenderer = render
  void window.deepe.updateState().then(render)
  return card
}

/* ------------------------------ поля ------------------------------ */

/**
 * Поле «время»: число и единица (с, мин, ч); с «диапазоном» — «от … до» в одной единице, каждый раз случайное
 * значение из него; у полей с zeroLabel ещё «никогда». Сохраняется строкой в секундах (src/shared/duration.ts).
 */
function durationControl(field: FieldDef, value: string | number | boolean): HTMLElement {
  const box = el('div', 'dur')
  const span = readSpan(value) ?? readSpan(field.default) ?? { min: 60, max: 60 }
  const never = Boolean(field.zeroLabel) && span.max === 0
  const sample = never ? 60 : span.min
  // единица, в которой оба края целые: 3…7 мин, а не 180…420 с
  const units: TimeUnit[] = ['h', 'min', 's']
  const unit = units.find((u) => sample % UNIT_SECONDS[u] === 0 && span.max % UNIT_SECONDS[u] === 0 && UNIT_SECONDS[u] <= Math.max(1, sample)) ?? bestUnit(sample)
  const number = (v: number): HTMLInputElement => {
    const input = el('input', 'dur-num')
    input.type = 'number'
    input.min = '0'
    input.step = 'any'
    input.value = String(Number((v / UNIT_SECONDS[unit]).toFixed(2)))
    return input
  }
  const from = number(never ? 60 : span.min)
  const to = number(never ? 60 : span.max)
  const unitSel = el('select', 'dur-unit')
  for (const u of units.slice().reverse()) {
    const o = el('option', undefined, UNIT_LABEL[u])
    o.value = u
    unitSel.append(o)
  }
  unitSel.value = unit
  const fromLabel = el('span', 'dur-word', 'от')
  const toLabel = el('span', 'dur-word', 'до')
  const rangeBox = el('label', 'dur-flag')
  const rangeChk = el('input')
  rangeChk.type = 'checkbox'
  rangeChk.checked = !never && span.min !== span.max
  rangeBox.append(rangeChk, 'диапазон')
  rangeBox.title = 'Каждый раз случайное время между «от» и «до», чтобы Дипи была непредсказуемее'
  const neverBox = el('label', 'dur-flag')
  const neverChk = el('input')
  neverChk.type = 'checkbox'
  neverChk.checked = never
  if (field.zeroLabel) neverBox.append(neverChk, field.zeroLabel)

  const layout = (): void => {
    const ranged = rangeChk.checked && !neverChk.checked
    fromLabel.hidden = !ranged
    toLabel.hidden = !ranged
    to.hidden = !ranged
    from.disabled = neverChk.checked
    to.disabled = neverChk.checked
    unitSel.disabled = neverChk.checked
    rangeChk.disabled = neverChk.checked
  }
  const save = (): void => {
    layout()
    if (neverChk.checked) {
      commit(field.key, '0')
      return
    }
    const k = UNIT_SECONDS[unitSel.value as TimeUnit] ?? 1
    const a = Number(from.value.replace(',', '.')) * k
    const b = rangeChk.checked ? Number(to.value.replace(',', '.')) * k : a
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return
    commit(field.key, writeSpan({ min: Math.min(a, b), max: Math.max(a, b) }))
  }
  rangeChk.addEventListener('change', () => {
    // включили диапазон: «до» начинается с «от», дальше его двигает пользователь
    if (rangeChk.checked && Number(to.value) <= Number(from.value)) to.value = String(Number(from.value) * 2)
    save()
  })
  for (const input of [from, to]) input.addEventListener('change', save)
  unitSel.addEventListener('change', save)
  neverChk.addEventListener('change', save)
  box.append(fromLabel, from, toLabel, to, unitSel)
  if (field.range) box.append(rangeBox)
  if (field.zeroLabel) box.append(neverBox)
  layout()
  return box
}

function makeControl(field: FieldDef, value: string | number | boolean): HTMLElement {
  const wrap = el('div', 'field-control')
  switch (field.type) {
    case 'range': {
      const input = el('input')
      input.type = 'range'
      input.dataset.key = field.key
      input.min = String(field.min ?? 0)
      input.max = String(field.max ?? 1)
      input.step = String(field.step ?? 0.01)
      input.value = String(value)
      const out = el('span', 'val', formatValue(field, Number(value)))
      input.addEventListener('input', () => {
        const v = Number(input.value)
        out.textContent = formatValue(field, v)
        commit(field.key, v)
      })
      wrap.append(input, out)
      break
    }
    case 'number': {
      const input = el('input')
      input.type = 'number'
      input.dataset.key = field.key
      input.min = String(field.min ?? 0)
      input.max = String(field.max ?? 1000)
      input.step = String(field.step ?? 1)
      input.value = String(value)
      input.addEventListener('change', () => {
        commit(field.key, Number(input.value))
        // показываем значение после ограничения min/max
        window.setTimeout(() => {
          if (typeof values[field.key] === 'number') input.value = String(values[field.key])
        }, 300)
      })
      wrap.append(input)
      break
    }
    case 'duration': {
      wrap.append(durationControl(field, value))
      break
    }
    case 'boolean': {
      const input = el('input')
      input.type = 'checkbox'
      input.dataset.key = field.key
      input.checked = Boolean(value)
      input.addEventListener('change', () => commit(field.key, input.checked))
      wrap.append(input)
      break
    }
    case 'select': {
      const select = el('select')
      select.dataset.key = field.key
      for (const opt of field.options ?? []) {
        const o = el('option', undefined, opt.label)
        o.value = opt.value
        select.append(o)
      }
      select.value = String(value)
      select.addEventListener('change', () => commit(field.key, select.value))
      wrap.append(select)
      break
    }
    case 'color': {
      const color = el('input')
      color.type = 'color'
      color.dataset.key = field.key
      color.value = String(value)
      const hex = el('span', 'val', String(value).toUpperCase())
      color.addEventListener('input', () => {
        hex.textContent = color.value.toUpperCase()
        commit(field.key, color.value)
      })
      wrap.append(color, hex)
      break
    }
    case 'textarea': {
      const area = el('textarea')
      area.dataset.key = field.key
      area.value = String(value)
      area.rows = field.key === 'model.systemPrompt' || field.key === 'memory.notes' ? 6 : 3
      // сохраняем по ходу набора: закрытие окна не теряет текст
      area.addEventListener('input', () => commit(field.key, area.value, 600))
      area.addEventListener('change', () => commit(field.key, area.value, 0))
      wrap.append(area)
      break
    }
    case 'password': {
      const input = el('input')
      input.type = 'password'
      input.dataset.key = field.key
      input.value = String(value ?? '')
      input.placeholder = field.key === 'model.apiKey' ? 'sk-...' : 'github_pat_...'
      input.autocomplete = 'off'
      input.addEventListener('focus', () => {
        // маску не отправляем обратно: поле очищается, новое значение вводится целиком
        if (input.value === '••••••••') input.select()
      })
      input.addEventListener('change', () => commit(field.key, input.value.trim(), 0))
      wrap.append(input)
      if (String(value ?? '').length > 0) {
        const clear = el('button', 'tool-btn field-clear', 'Удалить')
        clear.title = 'Удалить сохранённое значение'
        clear.addEventListener('click', () => {
          input.value = ''
          commit(field.key, '', 0)
          clear.remove()
        })
        wrap.append(clear)
      }
      break
    }
    default: {
      const input = el('input')
      input.type = 'text'
      input.dataset.key = field.key
      input.value = String(value ?? '')
      // хоткей применяем, когда ввод закончен: «Control+Alt+» на полпути — не ошибка
      if (!field.key.startsWith('hotkeys.')) input.addEventListener('input', () => commit(field.key, input.value, 700))
      input.addEventListener('change', () => commit(field.key, input.value.trim(), 0))
      wrap.append(input)
    }
  }
  return wrap
}

function makeField(field: FieldDef): HTMLElement {
  // длинный текст (характер, память, папки) — поле во всю ширину под подписью
  const row = el('div', field.type === 'textarea' ? 'field wide' : 'field')
  row.dataset.field = field.key
  if (field.showIf) row.hidden = !settingsSearching && !fieldVisible(field, values)
  const value = values[field.key] ?? field.default
  row.append(el('div', 'field-label', field.label), makeControl(field, value))
  if (field.help) row.append(el('div', 'help', field.help))
  return row
}

async function showHotkeyErrors(): Promise<void> {
  const box = document.getElementById('hotkeyErrors')
  if (!box) return
  const errors = await window.deepe.hotkeyErrors()
  box.textContent = errors.join('\n')
  box.hidden = errors.length === 0
}

/* ---------------------------- настройки ---------------------------- */

function changeDuration(c: SettingChangeInfo): string {
  if (c.duration === 'task') return 'до конца задачи'
  if (c.duration === 'restart') return 'до перезапуска'
  if (c.duration === 'minutes' && c.until) {
    const left = Math.max(1, Math.round((c.until - Date.now()) / 60_000))
    return `ещё ${left} мин`
  }
  return 'навсегда'
}

/** Блок «Изменения Дипи»: настройка, было → стало, срок, кнопка «Вернуть». */
function fillChanges(card: HTMLElement, list: SettingChangeInfo[]): void {
  card.replaceChildren()
  card.hidden = list.length === 0
  if (list.length === 0) return
  const head = el('div', 'section-head')
  head.append(el('div', 'section-title', 'Изменения Дипи'), el('div', 'badge', String(list.length)))
  card.append(head)
  card.append(el('div', 'section-desc', 'Эти настройки поменяла Дипи. «Вернуть» ставит значение, которое было до неё.'))
  const status = el('div', 'pw-msg')
  const revert = (target: string | undefined, button: HTMLButtonElement): void => {
    button.disabled = true
    void window.deepe.revertSettings(target).then((text) => {
      status.textContent = text.replace(/\n- /g, ' · ').replace(/:\s*·/, ':')
    })
  }
  for (const c of list) {
    const row = el('div', 'change-row')
    const info = el('div', 'change-info')
    info.append(el('div', 'change-title', `${c.label}: ${c.before} → ${c.after}`))
    const when = new Date(c.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    info.append(el('div', 'change-meta', `${c.section} · ${changeDuration(c)} · ${when}${c.reason ? ` · ${c.reason}` : ''}`))
    const button = el('button', 'tool-btn', 'Вернуть')
    button.addEventListener('click', () => revert(c.id, button))
    row.append(info, button)
    card.append(row)
  }
  if (list.length > 1) {
    const all = el('button', 'tool-btn change-all', 'Вернуть всё как было')
    all.addEventListener('click', () => revert(undefined, all))
    card.append(all)
  }
  card.append(status)
}

window.deepe.onSettingsChanges((list) => {
  const card = content.querySelector<HTMLElement>('.changes-card')
  if (card) fillChanges(card, list)
  // значения поменялись (откат или новое изменение): перерисовать поля, если пользователь сейчас ничего не вводит
  const active = document.activeElement
  const typing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement
  if (currentView === 'settings' && !typing) {
    void window.deepe.getSettings().then((bundle) => {
      values = bundle.values
      sections = bundle.sections
      renderSettings()
    })
  }
})

/** Кнопки быстрых наборов раздела («Экономно», «Обычно», «Подробно»): совпадающий с текущими значениями подсвечен. */
function sectionPresets(section: SectionDef): HTMLElement {
  const row = el('div', 'preset-row section-presets')
  for (const preset of section.presets ?? []) {
    const button = el('button', 'tool-btn', preset.label)
    button.title = preset.hint
    const active = Object.entries(preset.values).every(([key, value]) => values[key] === value)
    if (active) button.classList.add('active')
    button.addEventListener('click', () => {
      void (async () => {
        let bundle: SettingsBundle | null = null
        for (const [key, value] of Object.entries(preset.values)) bundle = await window.deepe.setSetting(key, value)
        if (!bundle) return
        values = bundle.values
        const top = content.scrollTop
        renderSettings()
        content.scrollTop = top
        const card = content.querySelector<HTMLElement>(`[data-section="${CSS.escape(section.id)}"]`)
        const notice = el('div', 'preset-notice', `Режим «${preset.label}»: ${preset.hint.charAt(0).toLowerCase()}${preset.hint.slice(1)}`)
        card?.querySelector('.section-presets')?.after(notice)
        window.setTimeout(() => notice.remove(), 4000)
      })()
    })
    row.append(button)
  }
  return row
}

/** Настройки → Система: мастер первого запуска и обучение заново (src/main/welcome.ts). */
function welcomeRow(): HTMLDivElement {
  const row = el('div', 'section-presets welcome-row')
  const items: Array<[string, string, 'setup' | 'simple' | 'full']> = [
    ['Быстрая настройка', 'Окно первого запуска: ключ, облик, характер, лимит', 'setup'],
    ['Простое обучение', 'Подсказки по кнопкам, около минуты', 'simple'],
    ['Полное обучение', 'Обучение с заданиями, около 5 минут', 'full']
  ]
  for (const [label, title, mode] of items) {
    const b = el('button', 'tool-btn', label)
    b.title = title
    b.addEventListener('click', () => window.deepe.welcomeOpen(mode))
    row.append(b)
  }
  return row
}

function renderSettings(): void {
  content.innerHTML = ''

  const search = el('input', 'search')
  search.placeholder = 'Поиск по настройкам…'
  content.append(search)

  const presetRow = el('div', 'preset-row')
  presetRow.append(el('span', 'preset-label', 'Пресеты:'))
  const presets: Array<[string, string, string]> = [
    ['safe', 'Безопасно', 'Подтверждать всё, командная строка выключена, лимит $0.10 в день'],
    ['balanced', 'Баланс', 'Подтверждать опасное, только чтение в командной строке, лимит $1 в неделю'],
    ['max', 'Максимум', 'Полный доступ к командной строке, подтверждать опасное, лимиты выключены']
  ]
  for (const [id, label, hint] of presets) {
    const button = el('button', 'tool-btn', label)
    button.title = hint
    button.addEventListener('click', () => {
      void window.deepe.applyPreset(id).then((bundle) => {
        values = bundle.values
        sections = bundle.sections
        renderSettings()
        const notice = el('div', 'preset-notice', `Применён пресет «${label}»: ${hint.toLowerCase()}`)
        content.prepend(notice)
        window.setTimeout(() => notice.remove(), 3200)
      })
    })
    presetRow.append(button)
  }
  content.append(presetRow)
  // что Дипи поменяла сама: видно сверху, вернуть можно по одному или всё сразу
  const changesCard = el('div', 'section changes-card')
  changesCard.hidden = true
  content.append(changesCard)
  void window.deepe.settingsChanges().then((list) => fillChanges(changesCard, list))
  const updateCard = buildUpdateBlock()
  content.append(updateCard)

  const list = el('div')
  const rebuild = (query: string): void => {
    list.innerHTML = ''
    const q = query.trim().toLowerCase()
    settingsSearching = q.length > 0
    updateCard.style.display = q.length > 0 ? 'none' : ''
    let shown = 0
    for (const section of sections) {
      const sectionMatches =
        !q || section.title.toLowerCase().includes(q) || (section.description ?? '').toLowerCase().includes(q)
      const fields = sectionMatches
        ? section.fields
        : section.fields.filter(
            (f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q) || (f.help ?? '').toLowerCase().includes(q)
          )
      if (fields.length === 0) continue
      shown += fields.length

      if (section.id === 'limits') {
        // три лимита, замок паролем и сброс: своя карточка вместо полей схемы
        list.append(
          buildLimitsSettings(
            () => values,
            (key, value) => {
              values = { ...values, [key]: value }
              commit(key, value, 0)
            }
          )
        )
        continue
      }

      const card = el('div', 'section')
      card.dataset.section = section.id
      const head = el('div', 'section-head')
      head.append(el('div', 'section-title', section.title))
      if (section.badge) head.append(el('div', 'badge', section.badge))
      card.append(head)
      if (section.description) card.append(el('div', 'section-desc', section.description))
      if (section.presets && !q) card.append(sectionPresets(section))
      if (section.id === 'hotkeys') {
        const errors = el('div', 'hotkey-errors')
        errors.id = 'hotkeyErrors'
        errors.hidden = true
        card.append(errors)
      }
      // обучение идёт в окнах на ПК: на телефоне кнопок нет
      if (section.id === 'system' && !q && !onPhone()) card.append(welcomeRow())
      for (const field of fields) card.append(makeField(field))
      list.append(card)
    }

    if (shown === 0) list.append(el('div', 'empty-note', 'Ничего не найдено.'))

    const resetRow = el('div', 'reset-row')
    const exportBtn = el('button', 'tool-btn', 'Экспорт')
    exportBtn.title = 'Сохранить настройки в файл (без ключа API и токена)'
    exportBtn.addEventListener('click', () => {
      void window.deepe.settingsExport().then((res) => {
        if (res.ok && res.path) window.deepe.showItem(res.path)
        else ioStatus.textContent = res.error ?? 'Не удалось экспортировать'
      })
    })
    const importBtn = el('button', 'tool-btn', 'Импорт')
    importBtn.title = 'Загрузить настройки из файла экспорта'
    importBtn.addEventListener('click', () => {
      void window.deepe.settingsImport().then((res) => {
        if (res.canceled) return
        if (!res.ok || !res.bundle) {
          ioStatus.textContent = res.error ?? 'Не удалось импортировать'
          return
        }
        values = res.bundle.values
        sections = res.bundle.sections
        renderSettings()
        const notice = el('div', 'preset-notice', `Импортировано настроек: ${res.count ?? 0}`)
        content.prepend(notice)
        window.setTimeout(() => notice.remove(), 3200)
      })
    })
    const reset = el('button', 'btn-secondary', 'Сбросить все настройки')
    let armed = false
    const disarm = (): void => {
      armed = false
      reset.textContent = 'Сбросить все настройки'
    }
    reset.addEventListener('click', () => {
      if (!armed) {
        armed = true
        reset.textContent = 'Нажми ещё раз, чтобы сбросить'
        window.setTimeout(disarm, 3500)
        return
      }
      disarm()
      void window.deepe.resetSettings().then((bundle) => {
        values = bundle.values
        sections = bundle.sections
        renderSettings()
      })
    })
    const ioStatus = el('div', 'pw-msg')
    resetRow.append(exportBtn, importBtn, reset)
    list.append(resetRow, ioStatus)
    void showHotkeyErrors()
  }

  search.addEventListener('input', () => rebuild(search.value))
  rebuild('')
  content.append(list)
  void showHotkeyErrors()
}

/* ------------------------------- чат ------------------------------- */

let log: ChatLog | null = null
let immersionBar: ImmersionBar | null = null
let extendedBar: ExtendedBar | null = null
/** ▾ рядом с «＋ Новый»: новый чат по шаблону (видна, когда шаблоны есть) */
let newTemplateBtn: HTMLButtonElement | null = null
let composerInput: HTMLTextAreaElement | null = null
let sendBtn: HTMLButtonElement | null = null
/** «＋ Новый»: пока идёт задача, неактивна */
let newChatBtn: HTMLButtonElement | null = null
let stopBtn: HTMLButtonElement | null = null
let attachmentBar: HTMLDivElement | null = null
let historyOverlay: HTMLDivElement | null = null
let sessionTitle: HTMLSpanElement | null = null
let sessionSpent: HTMLSpanElement | null = null

/** Расход открытого чата у его названия: сумма строк расхода под ответами. Скрыт вместе с ними. */
function showSessionSpent(total: TurnSpent): void {
  if (!sessionSpent) return
  sessionSpent.hidden = total.calls < 1
  if (total.calls < 1) return
  const group = new Intl.NumberFormat('ru-RU')
  const cache = total.tokensIn > 0 ? Math.round((total.cacheHit / total.tokensIn) * 100) : 0
  sessionSpent.textContent = costText(total.costUsd)
  sessionSpent.title =
    `Расход этого чата: ${plural(total.calls, 'запрос', 'запроса', 'запросов')} к модели, ` +
    `${group.format(total.tokensIn)} → ${group.format(total.tokensOut)} токенов, кэш ${cache}%.\n` +
    'Сумма строк расхода под ответами. Все траты по дням: вкладка «Статистика».'
}
let attachmentInfo: { attached: boolean; items: ChatAttachmentInfo[] } = { attached: false, items: [] }
let attachmentTray: AttachmentTray | null = null

function applyBusyUi(): void {
  if (sendBtn) sendBtn.disabled = busy
  if (newChatBtn) {
    newChatBtn.disabled = busy
    newChatBtn.title = busy ? 'Дипи выполняет задачу. Новый чат можно начать после ответа или после «Остановить»' : 'Новый чат'
  }
  if (stopBtn) stopBtn.hidden = !busy
  if (composerInput) composerInput.disabled = busy
  refreshStatus()
}

function chatEmptyState(): HTMLElement {
  const empty = el('div', 'chat-empty')
  const hasKey = String(values['model.apiKey'] ?? '').length > 0
  const name = characterName(values)
  empty.append(
    el('div', 'hello', hasKey ? `Привет, я ${name}.` : 'Ключ ещё не вставлен.'),
    el(
      'div',
      'hello-sub',
      hasKey
        ? 'Спроси что угодно — я читаю файлы, ищу в интернете, смотрю на экран и умею управлять ПК.'
        : 'Чтобы я заговорила, вставь API-ключ DeepSeek прямо сюда, в поле ниже (или в Настройки → Модель).'
    )
  )
  const go = el('button', 'tool-btn', hasKey ? 'Начать диалог' : 'Открыть настройки')
  go.addEventListener('click', () => (hasKey ? composerInput?.focus() : setView('settings')))
  empty.append(go)
  return empty
}

function renderAttachment(): void {
  attachmentTray?.update(attachmentInfo.items)
}

async function loadSession(id?: string): Promise<void> {
  if (!log) return
  const token = renderToken
  const view = id ? await window.deepe.chatLoad(id) : await window.deepe.chatCurrent()
  if (token !== renderToken || !log) return
  busy = Boolean(view.busy)
  currentSessionId = view.meta?.id ?? null
  log.render(view.messages ?? [], busy, view.meta?.id ?? null)
  immersionBar?.setSession(view.meta?.id ?? null)
  extendedBar?.setSession(view.meta?.id ?? null)
  // посреди задачи: её шаги с начала, как их видело окно, открытое всё это время
  for (const e of view.live ?? []) {
    immersionBar?.handle(e.type, e.payload)
    log.handle(e.type, e.payload)
  }
  if (sessionTitle) sessionTitle.textContent = view.meta?.title ?? ''
  applyBusyUi()
}

function renderChat(): void {
  content.innerHTML = ''
  // прежняя строка ушла вместе с чатом: её карточка, пометки и подписки тоже
  extendedBar?.destroy()
  extendedBar = null
  const view = el('div', 'chat-view')

  const toolbar = el('div', 'chat-toolbar')
  const newBtn = el('button', 'tool-btn', '＋ Новый')
  newChatBtn = newBtn
  newBtn.addEventListener('click', () => {
    if (busy) return
    // текущий чат и так пустой: main оставляет его, курсор сразу в поле ввода
    void window.deepe.chatNew()
      .then((meta) => loadSession(meta.id))
      .then(() => composerInput?.focus())
  })
  const tplBtn = el('button', 'tool-btn tpl-btn', '▾')
  tplBtn.hidden = true
  tplBtn.setAttribute('aria-label', 'Новый чат по шаблону')
  newTemplateBtn = tplBtn
  const historyBtn = el('button', 'tool-btn', 'История')
  historyBtn.addEventListener('click', () => void toggleHistory(historyBtn))
  const saveBtn = el('button', 'tool-btn', 'Сохранить')
  saveBtn.title = 'Сохранить чат в файл Markdown: реплики, действия Дипи, имена файлов'
  saveBtn.addEventListener('click', () => {
    if (!currentSessionId || saveBtn.disabled) return
    saveBtn.disabled = true
    void window.deepe.chatExport(currentSessionId).then((res) => {
      saveBtn.disabled = false
      if (!res.ok) log?.addNotice(res.error ?? 'Не удалось сохранить чат')
      else if (!res.canceled) {
        saveBtn.textContent = '✓ Сохранено'
        saveBtn.title = res.path ?? ''
        window.setTimeout(() => {
          saveBtn.textContent = 'Сохранить'
          saveBtn.title = 'Сохранить чат в файл Markdown: реплики, действия Дипи, имена файлов'
        }, 2500)
      }
    })
  })
  sessionTitle = el('span', 'session-title')
  sessionSpent = el('span', 'session-spent')
  sessionSpent.hidden = true
  toolbar.append(newBtn, tplBtn, historyBtn, saveBtn, sessionTitle, sessionSpent)

  const msgs = el('div', 'messages')
  const msgsWrap = el('div', 'messages-wrap')
  msgsWrap.append(msgs)
  log = new ChatLog({
    container: msgs,
    compact: false,
    emptyState: chatEmptyState,
    onBusy: (value) => {
      busy = value
      immersionBar?.setBusy(value)
      extendedBar?.setBusy(value)
      applyBusyUi()
      if (!value) window.setTimeout(() => composerInput?.focus(), 0)
    },
    onSessionChange: () => void loadSession(),
    onSpent: showSessionSpent,
    onPin: (ts) => void extendedBar?.pinMessage(ts),
    onRender: () => extendedBar?.decorate()
  })

  // вложения следующего сообщения: миниатюры с крестиком (src/renderer/shared/attachments.ts)
  attachmentTray = new AttachmentTray()
  attachmentBar = attachmentTray.root
  renderAttachment()

  const composer = el('div', 'composer active')
  const eye = el('button', 'eye-btn', '👁')
  eye.title = 'Снять экран и приложить к сообщению'
  eye.addEventListener('click', () => window.deepe.chatCaptureScreen())
  const input = el('textarea')
  input.rows = 1
  const keySet = String(values['model.apiKey'] ?? '').length > 0
  input.placeholder = keySet ? `Сообщение для ${characterName(values)}…` : 'Вставь сюда API-ключ DeepSeek (sk-…)'
  log.hasKey = keySet
  const fit = (): void => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(110, input.scrollHeight)}px`
  }
  input.addEventListener('input', () => {
    fit()
    saveDraft(input.value)
    window.deepe.typing(input.value.trim().length > 0)
  })
  input.value = readDraft()
  if (input.value) requestAnimationFrame(fit)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      void doSend()
    } else if (log && recallLast(e, input, log.lastUserText)) e.preventDefault()
  })
  input.addEventListener('blur', () => window.deepe.typing(false))
  composerInput = input
  const send = el('button', 'send-btn', '↑')
  send.title = 'Отправить'
  send.addEventListener('click', () => void doSend())
  sendBtn = send
  const stop = el('button', 'stop-btn', '■')
  stop.title = 'Остановить'
  stop.hidden = true
  stop.addEventListener('click', () => window.deepe.chatStop())
  stopBtn = stop

  composer.append(attachButton('eye-btn'), eye, input, stop, send)
  wireFileInput(view, input)
  // «Расширенные возможности»: строка над полем ввода, только когда плагин включён
  if (extendedPluginOn(pluginsViewData)) extendedBar = makeExtendedBar(msgs, msgsWrap)
  // тумблер «Погружение» и строка статуса задачи — сразу под полем ввода, только когда плагин включён
  if (immersionPluginOn()) {
    immersionBar = new ImmersionBar()
    immersionBar.root.classList.add('panel-immersion')
    immersionBar.setBusy(busy)
    view.append(toolbar, msgsWrap, attachmentBar, composer, immersionBar.root)
  } else {
    immersionBar = null
    view.append(toolbar, msgsWrap, attachmentBar, composer)
  }
  if (extendedBar) msgsWrap.after(extendedBar.root)
  // виджеты плагинов (host.ui.widget) — под тумблером «Погружения»
  pluginWidgetsSlot = el('div', 'plugin-widgets')
  view.append(pluginWidgetsSlot)
  void renderPluginWidgets()
  content.append(view)
  applyBusyUi()
  void loadSession()
  // состояние плагинов могло ещё не прийти: добавим тумблер, когда придёт
  void window.deepe.pluginsList().then((v) => {
    pluginsViewData = v
    if (currentView === 'chat') {
      syncImmersionBar()
      syncExtendedBar()
    }
  })
}

async function toggleHistory(anchor: HTMLElement): Promise<void> {
  if (historyOverlay) {
    historyOverlay.remove()
    historyOverlay = null
    return
  }
  const sessions = await window.deepe.chatList()
  const overlay = el('div', 'history-overlay')
  overlay.append(el('div', 'history-head', 'История диалогов'))
  const filter = el('input', 'history-search')
  filter.placeholder = 'Поиск по названию…'
  overlay.append(filter)
  const listBox = el('div', 'history-list')
  overlay.append(listBox)

  const close = (): void => {
    overlay.remove()
    historyOverlay = null
    document.removeEventListener('mousedown', outside)
  }
  const outside = (e: MouseEvent): void => {
    if (!overlay.contains(e.target as Node)) close()
  }

  const fill = (q: string): void => {
    listBox.innerHTML = ''
    const query = q.trim().toLowerCase()
    const items = sessions.filter((s) => !query || s.title.toLowerCase().includes(query))
    for (const session of items) {
      const item = el('div', `history-item${session.id === log?.sessionId ? ' active' : ''}`)
      const title = el('div', 'history-title', session.title)
      const date = el('div', 'history-date', new Date(session.updatedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))
      const text = el('div', 'history-text')
      text.append(title, date)
      text.addEventListener('click', () => {
        if (busy && session.id !== log?.sessionId) return
        close()
        void loadSession(session.id)
      })
      const del = el('button', 'history-del', '×')
      del.title = 'Удалить'
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        if (busy && session.id === log?.sessionId) return
        void window.deepe.chatDelete(session.id).then(() => {
          sessions.splice(sessions.indexOf(session), 1)
          fill(filter.value)
          if (session.id === log?.sessionId) void loadSession()
        })
      })
      item.append(text, del)
      listBox.append(item)
    }
    if (items.length === 0) listBox.append(el('div', 'history-item', sessions.length === 0 ? 'Пока пусто' : 'Ничего не найдено'))
  }
  filter.addEventListener('input', () => fill(filter.value))
  fill('')

  const rect = anchor.getBoundingClientRect()
  overlay.style.left = `${Math.max(8, rect.left)}px`
  overlay.style.top = `${rect.bottom + 6}px`
  document.body.append(overlay)
  historyOverlay = overlay
  window.setTimeout(() => document.addEventListener('mousedown', outside), 0)
  filter.focus()
}

const DRAFT_KEY = 'deepe.panel.draft'

/** Недописанное сообщение: переживает переход на другие вкладки и закрытие окна. Ключ API не сохраняется. */
function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? ''
  } catch {
    return ''
  }
}

function saveDraft(text: string): void {
  try {
    // похожее на ключ (sk-… или один длинный токен) на диск не пишется
    if (text.trim() && !/\bsk-[A-Za-z0-9_-]{6,}/.test(text) && !findApiKey(text, false)) localStorage.setItem(DRAFT_KEY, text)
    else localStorage.removeItem(DRAFT_KEY)
  } catch {
    // хранилище недоступно: черновик живёт только до перехода на другую вкладку
  }
}

async function doSend(): Promise<void> {
  if (!composerInput || !log || busy) return
  const text = composerInput.value.trim()
  if (!text && !attachmentInfo.attached) return
  window.deepe.typing(false)
  composerInput.value = ''
  composerInput.style.height = 'auto'
  saveDraft('')
  if (text) log.echoUser(text, attachmentInfo.attached)
  const result = await window.deepe.chatSend(text)
  if (!result.ok) {
    log.cancelEcho()
    log.addError(result.error ?? 'Не удалось отправить сообщение')
    if (composerInput) composerInput.value = text
    saveDraft(text)
  }
}

/* ---------------------------- статистика ---------------------------- */

function statCard(label: string, value: string, hint?: string): HTMLElement {
  const card = el('div', 'stat-card')
  card.append(el('div', 'k', label), el('div', 'v', value))
  if (hint) card.append(el('div', 'stat-hint', hint))
  return card
}

function formatUsd(cost: number): string {
  if (cost === 0) return '$0.00'
  return cost >= 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(6)}`
}

function duration(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} с`
  const minutes = Math.round(ms / 60000)
  if (minutes < 60) return `${minutes} мин`
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
}

function limitRow(label: string, percent: number, spent: number, limit: number): HTMLElement {
  const row = el('div', 'limit-row')
  const top = el('div', 'limit-top')
  top.append(el('span', undefined, label), el('span', undefined, `${formatUsd(spent)} из $${limit.toFixed(2)} · осталось ${Math.round(percent)}%`))
  const bar = el('div', 'bar')
  const fill = el('div', 'bar-fill')
  fill.style.width = `${Math.max(0, Math.min(100, percent))}%`
  fill.style.background = percent < 10 ? '#f87171' : percent < 30 ? '#fbbf24' : '#a78bfa'
  bar.append(fill)
  row.append(top, bar)
  return row
}

function sectionCard(title: string, extra?: HTMLElement): { card: HTMLElement; head: HTMLElement } {
  const card = el('div', 'section')
  const head = el('div', 'section-head')
  head.append(el('div', 'section-title', title))
  if (extra) head.append(extra)
  card.append(head)
  return { card, head }
}

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

function heatmapCard(data: HeatmapData): HTMLElement {
  const { card } = sectionCard(`Активность по часам · ${plural(data.requests.days, 'день', 'дня', 'дней')}`)
  const grid = el('div', 'heatmap')
  grid.append(el('div', 'hm-corner'))
  for (let h = 0; h < 24; h++) grid.append(el('div', 'hm-hour', h % 3 === 0 ? String(h) : ''))
  const max = Math.max(1, data.requests.max)
  for (let d = 0; d < 7; d++) {
    grid.append(el('div', 'hm-day', WEEKDAYS[d]))
    for (let h = 0; h < 24; h++) {
      const count = data.requests.cells[d]?.[h] ?? 0
      const cell = el('div', 'hm-cell')
      const level = count === 0 ? 0 : Math.max(0.18, count / max)
      cell.style.setProperty('--level', String(level))
      cell.title = `${WEEKDAYS[d]}, ${String(h).padStart(2, '0')}:00 — ${count} запр. · ${formatUsd(data.requests.costs[d]?.[h] ?? 0)}`
      grid.append(cell)
    }
  }
  // строка «на экране»: среднее время бодрствования в этот час
  grid.append(el('div', 'hm-day', 'Экран'))
  const awakeMax = Math.max(60_000, ...data.awake)
  for (let h = 0; h < 24; h++) {
    const ms = data.awake[h] ?? 0
    const cell = el('div', 'hm-cell awake')
    cell.style.setProperty('--level', String(ms === 0 ? 0 : Math.max(0.18, ms / awakeMax)))
    cell.title = `${String(h).padStart(2, '0')}:00 — в среднем ${duration(ms)} на экране`
    grid.append(cell)
  }
  card.append(grid, el('div', 'heatmap-note', 'Цвет — сколько запросов к модели было в этот час; нижняя строка — сколько Deepe была на экране.'))
  return card
}

async function renderStats(): Promise<void> {
  const token = ++renderToken
  content.innerHTML = ''
  content.append(el('div', 'empty-note', 'Считаю…'))
  // строки «Погружения» в статистике зависят от плагина: подтягиваем его состояние
  if (!pluginsViewData) {
    try {
      pluginsViewData = await window.deepe.pluginsList()
    } catch {
      /* ignore */
    }
  }

  const [data, balance, activity, daily, heatmap] = await Promise.all([
    window.deepe.statsSummary(),
    window.deepe.getBalance(),
    window.deepe.statsActivity(),
    window.deepe.statsDaily(14),
    window.deepe.statsHeatmap(28)
  ])
  // пока считали, пользователь мог уйти на другую вкладку
  if (token !== renderToken || currentView !== 'stats') return
  content.innerHTML = ''

  const grid = el('div', 'stat-grid')
  const avg = data.month.requests > 0 ? data.month.cost / data.month.requests : 0
  grid.append(
    statCard('Потрачено сегодня', formatUsd(data.today.cost), plural(data.today.requests, 'запрос', 'запроса', 'запросов')),
    statCard('За неделю', formatUsd(data.week.cost), plural(data.week.requests, 'запрос', 'запроса', 'запросов')),
    statCard('За месяц', formatUsd(data.month.cost), avg > 0 ? `≈ ${formatUsd(avg)} за запрос` : undefined),
    statCard('За всё время', formatUsd(data.all.cost), plural(data.all.requests, 'запрос', 'запроса', 'запросов')),
    statCard(
      'Баланс DeepSeek',
      balance.ok ? `${balance.total} ${balance.currency}` : '—',
      balance.ok ? (balance.available ? 'доступен' : 'недостаточно средств') : balance.error === 'no-key' ? 'ключ не задан' : 'нет связи или ключ неверный'
    ),
    statCard('На экране сегодня', duration(activity.awakeMs), `${plural(activity.wakeups, 'пробуждение', 'пробуждения', 'пробуждений')} · ПК ${duration(activity.pilotMs)}`)
  )
  content.append(grid)

  const exportStatus = el('div', 'pw-msg')
  const exportBtn = el('button', 'tool-btn', 'Экспорт CSV')
  exportBtn.addEventListener('click', () => {
    void window.deepe.statsExport().then((res) => {
      if (res.ok && res.path) {
        exportStatus.textContent = `Сохранено ${res.rows ?? 0} записей — открываю папку`
        window.deepe.showItem(res.path)
      } else {
        exportStatus.textContent = res.error ?? 'Не удалось экспортировать'
      }
    })
  })
  const { card: chartCard } = sectionCard('Траты за 14 дней', exportBtn)
  const chart = el('div', 'chart')
  const maxCost = Math.max(0.0000001, ...daily.map((d) => d.cost))
  for (const day of daily) {
    const col = el('div', 'chart-col')
    const bar = el('div', 'chart-bar')
    bar.style.height = `${day.cost > 0 ? Math.max(3, Math.round((day.cost / maxCost) * 78)) : 2}px`
    if (day.cost === 0) bar.classList.add('zero')
    bar.title = `${day.date}: ${formatUsd(day.cost)} · ${day.requests} запр.`
    col.append(bar)
    chart.append(col)
  }
  const labels = el('div', 'chart-labels')
  labels.append(el('span', undefined, daily[0]?.date ?? ''), el('span', undefined, daily[daily.length - 1]?.date ?? ''))
  chartCard.append(chart, labels, exportStatus)
  content.append(chartCard)

  if (data.modes && data.modes.immersion.requests > 0 && immersionPluginOn()) {
    // каждая запись входит в общую сумму и ровно в один режим
    const { card: immCard } = sectionCard('Обычный чат и «Погружение»')
    const table = el('div', 'mode-table')
    const head = el('div', 'mode-row mode-head')
    head.append(el('span', undefined, ''), el('span', undefined, 'Сегодня'), el('span', undefined, 'Неделя'), el('span', undefined, 'Всего'))
    table.append(head)
    const rows: Array<[keyof NonNullable<typeof data.modes>, string]> = [
      ['all', 'Вся статистика'],
      ['chat', 'Обычный чат'],
      ['immersion', '«Погружение»']
    ]
    for (const [key, label] of rows) {
      // «Погружение» — только когда включён его плагин: выключенный режим не тратит
      if (key === 'immersion' && !immersionPluginOn()) continue
      const r = data.modes[key]
      const row = el('div', 'mode-row')
      row.append(el('span', 'mode-label', label), el('span', undefined, formatUsd(r.today)), el('span', undefined, formatUsd(r.week)), el('span', undefined, formatUsd(r.total)))
      table.append(row)
    }
    immCard.append(table, el('div', 'section-desc', 'Стоимость оценочная: рассчитана по тарифу DeepSeek.'))
    content.append(immCard)
  }

  const anyExceeded = data.limits.limits.some((l) => l.enabled && l.exceeded)
  const badge = data.limits.enabled ? el('div', 'badge', anyExceeded ? 'исчерпан' : 'включены') : undefined
  const setup = el('button', 'tool-btn', 'Настроить')
  setup.title = 'Настройки → Лимиты: суммы, окна, пароль и сброс'
  setup.addEventListener('click', () => window.deepe.openSettings('limits'))
  const head = el('div', 'limits-head-actions')
  if (badge) head.append(badge)
  head.append(setup)
  const { card: limitsCard } = sectionCard('Лимиты', head)
  // лимит «Погружения» — только когда включён его плагин (на карточке плагина)
  const on = data.limits.limits.filter((l) => l.enabled && (l.id !== 'immersion' || immersionPluginOn()))
  if (!data.limits.enabled) {
    limitsCard.append(el('div', 'section-desc', 'Лимиты выключены. Включаются в Настройках → Лимиты.'))
  } else if (on.length === 0) {
    limitsCard.append(el('div', 'section-desc', 'Лимиты включены, но ни один не задан.'))
  } else {
    const body = el('div', 'limits-body')
    for (const l of on) {
      const row = limitRow(`${LIMIT_LABELS[l.id]} · ${limitText(l)}`, l.percent, l.spent, l.usd)
      const when = l.kind === 'rolling' ? `за последние ${l.windowText}` : l.idle ? 'окно откроет первый запрос' : l.resetsAt ? `обнулится ${resetText(l.resetsAt)}` : ''
      if (when) row.append(el('div', 'limit-when', when))
      body.append(row)
    }
    limitsCard.append(body)
  }
  content.append(limitsCard)

  content.append(heatmapCard(heatmap))

  if (data.byModel.length > 0) {
    const { card: models } = sectionCard('Расход по моделям за месяц')
    for (const row of data.byModel) {
      const line = el('div', 'model-row')
      line.append(el('span', undefined, row.model), el('span', undefined, `${formatUsd(row.cost)} · ${row.requests} запр.`))
      models.append(line)
    }
    content.append(models)
  }

  if (data.recent.length > 0) {
    const { card: recentCard } = sectionCard('Последние запросы')
    for (const entry of data.recent) {
      const line = el('div', 'model-row')
      const when = new Date(entry.ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      const kind = entry.label === 'compact' ? 'сжатие' : entry.kind === 'vision' ? 'зрение' : 'чат'
      line.append(
        el('span', undefined, `${when} · ${kind}`),
        el('span', undefined, `${formatUsd(entry.costUsd)} · ${entry.tokensIn}→${entry.tokensOut} ток.`)
      )
      recentCard.append(line)
    }
    content.append(recentCard)
  }

  content.append(
    el(
      'div',
      'empty-note',
      'Траты считаются по фактическим токенам из ответов API и локальной таблице цен (час пик / вне пика). Сброс лимита не стирает историю.'
    )
  )
}

/* ------------------------------ каркас ------------------------------ */

function render(): void {
  renderToken += 1
  historyOverlay?.remove()
  historyOverlay = null
  if (currentView !== 'chat') {
    log = null
    composerInput = null
    sendBtn = null
    stopBtn = null
    attachmentBar = null
  }
  if (currentView !== 'settings') updateRenderer = null
  if (currentView === 'settings') renderSettings()
  else if (currentView === 'stats') void renderStats().catch((err) => console.error('[panel] stats failed', err))
  else if (currentView === 'plugins') void renderPlugins(content, () => currentView !== 'plugins').catch((err) => console.error('[panel] plugins failed', err))
  else if (String(currentView).startsWith('plugin:')) void renderPluginTab(String(currentView))
  else if (String(currentView).startsWith('pluginview:')) void renderPluginViewTab(String(currentView))
  else renderChat()
}

function setView(view: PanelView): void {
  if (currentView === 'settings' && view !== 'settings') flushCommits()
  const same = view === currentView && content.childElementCount > 0
  currentView = view
  for (const tab of document.querySelectorAll<HTMLElement>('.tab[data-view]')) tab.classList.toggle('active', tab.dataset.view === view)
  // полное обучение ждёт перехода на вкладку «Плагины» (src/shared/welcome.ts)
  if (view === 'plugins') window.deepe.welcomeEvent('view:plugins')
  // повторный переход на ту же вкладку чата не сбрасывает набранный текст
  if (same && view === 'chat') return
  render()
}

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    const view = tab.dataset.view as PanelView | undefined
    if (view) setView(view)
  })
}

wakeBtn.addEventListener('click', () => {
  if (presence === 'awake') window.deepe.sleep()
  else window.deepe.wake()
})

closeBtn.addEventListener('click', () => {
  flushCommits()
  window.deepe.closePanel()
})

// в маленькое окно с тем же чатом; большое закрывается
compactBtn.addEventListener('click', () => {
  flushCommits()
  window.deepe.switchChatWindow('popup')
})

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !historyOverlay) {
    flushCommits()
    window.deepe.closePanel()
  }
})
window.addEventListener('blur', () => flushCommits())

window.deepe.onPanelView((view) => setView(view))

/** Изменения в плагинах (установка, настройки, каталог): вкладка «Плагины» перерисовывается сразу. */
window.deepe.onPluginsChanged((next) => {
  pluginsViewData = next
  applyPluginsChange(next)
  // «Погружение» как плагин: тумблер под полем ввода и секция настроек появляются/исчезают с плагином
  if (currentView === 'chat') {
    syncImmersionBar()
    syncExtendedBar()
  } else if (currentView === 'settings') renderSettings()
  else if (currentView === 'stats') void renderStats()
  void renderPluginWidgets()
  syncPluginTabs()
})

/** Плагин сам обновил свой интерфейс (host.ui.refresh или вызов контрола). */
window.deepe.onPluginsUiChanged(() => {
  if (currentView === 'chat') void renderPluginWidgets()
  else if (String(currentView).startsWith('plugin:')) void renderPluginTab(String(currentView))
  syncPluginTabs()
})
let tabListRevision = 0
syncPluginTabs()

/** Вкладки панели от плагинов (host.ui.panelTab): рядом с Чат/Плагины/Настройки/Статистика. */
function syncPluginTabs(): void {
  const revision = ++tabListRevision
  const bar = tabs[0]?.parentElement
  if (!bar) return
  void window.deepe.pluginsUi().then((ui) => {
    if (revision !== tabListRevision) return
    for (const old of bar.querySelectorAll('.tab[data-plugin]')) old.remove()
    const entries = [
      ...ui.tabs.map((t) => ({ view: `plugin:${t.pluginId}:${t.id}`, pluginId: t.pluginId, title: t.title })),
      ...ui.views.filter((v) => v.slot === 'tab').map((v) => ({ view: `pluginview:${v.pluginId}:${v.id}`, pluginId: v.pluginId, title: v.title }))
    ]
    for (const tab of entries) {
      const btn = el('button', 'tab')
      btn.dataset.view = tab.view
      btn.dataset.plugin = tab.pluginId
      btn.textContent = tab.title
      btn.classList.toggle('active', currentView === btn.dataset.view)
      btn.addEventListener('click', () => setView(tab.view as PanelView))
      bar.append(btn)
    }
    // открытая вкладка исчезла вместе с плагином — возвращаемся в чат
    const open = String(currentView)
    if ((open.startsWith('plugin:') || open.startsWith('pluginview:')) && !entries.some((t) => t.view === open)) setView('chat')
  })
}

/** Содержимое вкладки плагина: заголовок и его контролы. */
async function renderPluginTab(view: string): Promise<void> {
  const revision = ++renderToken
  const ui = await window.deepe.pluginsUi()
  if (revision !== renderToken || currentView !== view) return
  const tab = ui.tabs.find(t => 'plugin:' + t.pluginId + ':' + t.id === view)
  content.innerHTML = ''
  if (!tab) {
    setView('chat')
    return
  }
  const box = el('div', 'plugin-tab-view')
  const head = el('div', 'section-head')
  head.append(el('div', 'section-title', tab.title))
  box.append(head)
  box.append(renderPluginControls(tab.controls, (id, op, value) => window.deepe.pluginsUiCall(tab.pluginId, id, op, value), () => undefined))
  content.append(box)
}

/** Вкладка с HTML-окном плагина: фрейм на всю ширину, высота по содержимому окна. */
async function renderPluginViewTab(view: string): Promise<void> {
  const revision = ++renderToken
  const ui = await window.deepe.pluginsUi()
  if (revision !== renderToken || currentView !== view) return
  const info = ui.views.find((v) => v.slot === 'tab' && `pluginview:${v.pluginId}:${v.id}` === view)
  content.innerHTML = ''
  if (!info) {
    setView('chat')
    return
  }
  const box = el('div', 'plugin-tab-view plugin-tab-frame')
  box.append(createPluginFrame(info))
  content.append(box)
}

/** «Открой настройки памяти»: прокрутить к разделу и подсветить его. Настройки рисуются асинхронно, поэтому ждём карточку. */
window.deepe.onPanelSection((id) => {
  const started = Date.now()
  const find = (): void => {
    const card = content.querySelector<HTMLElement>(`[data-section="${CSS.escape(id)}"]`)
    if (!card) {
      if (Date.now() - started < 2500) window.setTimeout(find, 80)
      return
    }
    card.scrollIntoView({ block: 'start', behavior: 'smooth' })
    card.classList.add('flash')
    window.setTimeout(() => card.classList.remove('flash'), 1600)
  }
  find()
})
window.deepe.onPresence((p) => setPresence(p))
window.deepe.onPilot((state) => {
  pilotActive = state.active
  pilotPaused = Boolean(state.paused)
  refreshStatus()
})
window.deepe.onChatEvent((event) => {
  const payload = event.payload
  if (event.type === 'attachment') {
    attachmentInfo = {
      attached: Boolean(payload.attached),
      items: Array.isArray(payload.items) ? (payload.items as ChatAttachmentInfo[]) : []
    }
    renderAttachment()
    return
  }
  if (event.type === 'start') busy = true
  if (event.type === 'done' || event.type === 'error') busy = false
  immersionBar?.handle(event.type, payload)
  if (log) log.handle(event.type, payload)
  else refreshStatus()
  extendedBar?.handle(event.type, payload)
  if (event.type === 'session' || event.type === 'user') {
    void window.deepe.chatList().then((list) => {
      const current = list.find((s) => s.id === log?.sessionId)
      if (current && sessionTitle) sessionTitle.textContent = current.title
    })
  }
})

function applyBundle(bundle: SettingsBundle): void {
  values = bundle.values
  sections = bundle.sections
  applyTheme(values)
  const name = characterName(values)
  brandName.textContent = name
  brandLogo.textContent = name.slice(0, 1).toUpperCase()
  document.title = name
  // ключ вставили прямо в чат: поле ввода и маскирование сразу знают об этом
  const keySet = String(values['model.apiKey'] ?? '').length > 0
  if (log) log.hasKey = keySet
  if (composerInput) composerInput.placeholder = keySet ? `Сообщение для ${name}…` : 'Вставь сюда API-ключ DeepSeek (sk-…)'
}

window.deepe.onSettings((bundle) => {
  const themeBefore = values['ui.theme']
  applyBundle(bundle)
  // облик сменили в меню у часов или Дипи по просьбе: зависимые поля открытых настроек следуют за ним
  if (currentView === 'settings') {
    syncFieldVisibility()
    syncFieldValues()
  }
  if (themeBefore !== bundle.values['ui.theme'] && currentView === 'stats') render()
})

void window.deepe.getSettings().then((bundle: SettingsBundle) => {
  applyBundle(bundle)
  if (currentView === 'settings') renderSettings()
})

void window.deepe.getStatus().then((status) => {
  setPresence(status.presence)
  pilotActive = status.pilot
  pilotPaused = status.pilotPaused
  busy = status.busy
  refreshStatus()
})

setView('chat')

// подсветка элемента на шаге обучения (src/main/welcome.ts)
bindTourMark()
