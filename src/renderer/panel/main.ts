import { voiceInstall, voiceTune } from './voice-settings'
import { VoiceComposer } from '../shared/voice'
import { askLongConfirm, longConfirmOpen } from '../shared/long-confirm'
import { longConfirmLimit, longConfirmNeeded } from '../../shared/longConfirm'
import type { ChatAttachmentInfo, ChatFolder, ChatProject, ChatSessionMeta, HeatmapData, PanelView, Presence, SettingChangeInfo, SettingsBundle, TurnSpent, UpdateState } from '../../shared/api'
import { fieldVisible, type FieldDef, type SectionDef } from '../../shared/schema'
import { ChatLog, costText } from '../shared/chat-log'
import { AttachmentTray, attachButton, wireFileInput } from '../shared/attachments'
import { UNIT_LABEL, UNIT_SECONDS, bestUnit, readSpan, writeSpan, type TimeUnit } from '../../shared/duration'
import { ImmersionBar } from '../shared/immersion-bar'
import { ExtendedBar, extendedPluginOn } from '../shared/extended-ui'
import { IMMERSION_SETTINGS_CSS } from './immersion-settings'
import { LIMITS_SETTINGS_CSS, buildLimitsSettings } from './limits-settings'
import { PLUGINS_VIEW_CSS, applyPluginsChange, closePluginOverlays, renderPlugins } from './plugins-view'
import { EXTENDED_SETTINGS_CSS } from './extended-settings'
import { SCHEDULE_CSS, buildScheduleSettings } from './schedule-settings'
import { ECONOMY_SETTINGS_CSS, buildEconomySettings } from './economy-settings'
import { EXPERIENCE_SETTINGS_CSS, buildExperienceSettings, type ExperienceSettingsHandle } from './experience-settings'
import { CLICKS_SETTINGS_CSS, buildClicksSettings } from './clicks-settings'
import { MCP_SETTINGS_CSS, buildMcpSettings, type McpSettingsHandle } from './mcp-settings'
import { PLUGIN_UI_CSS, renderPluginControls, renderPluginWidget } from '../shared/plugin-ui'
import { PLUGIN_VIEWS_CSS, createPluginFrame, renderPluginFrameBlock, viewKey } from '../shared/plugin-views'
import type { PluginsView } from '../../shared/plugins'
import { LIMIT_LABELS, limitText, resetText } from '../../shared/limits'
import { findApiKey } from '../../shared/keys'
import { plural } from '../../shared/plural'

{
  const style = document.createElement('style')
  style.textContent = IMMERSION_SETTINGS_CSS + LIMITS_SETTINGS_CSS + PLUGINS_VIEW_CSS + EXTENDED_SETTINGS_CSS + MCP_SETTINGS_CSS + SCHEDULE_CSS + ECONOMY_SETTINGS_CSS + EXPERIENCE_SETTINGS_CSS + CLICKS_SETTINGS_CSS + PLUGIN_UI_CSS + PLUGIN_VIEWS_CSS
  document.head.append(style)
}
import { applyTheme, characterName, recallLast } from '../shared/ui'
import { bindTourMark } from '../shared/tour-mark'
import { onPhone } from '../shared/remote'
import { icon, mountIcons, setIcon, type IconName } from '../shared/icons'
import { EffortChip, autosize } from '../shared/composer'
import { openPopmenu, type PopmenuItem } from '../shared/popmenu'
import { installSelectMenus } from '../shared/select-menu'

// открытые списки <select> в стиле окна, а не системные
installSelectMenus()

mountIcons(document.body)

const content = document.getElementById('content') as HTMLDivElement
const statusLine = document.getElementById('statusLine') as HTMLDivElement
const brandName = document.getElementById('brandName') as HTMLDivElement
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'))
const wakeBtn = document.getElementById('wakeBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement
const compactBtn = document.getElementById('compactBtn') as HTMLButtonElement
const appBtn = document.getElementById('appBtn') as HTMLButtonElement
/** Окно приложения «На весь экран» (адрес ?shell=app): обои, вкладки в шапке, колонка истории чатов. */
const appShell = new URLSearchParams(window.location.search).get('shell') === 'app'

let sections: SectionDef[] = []

function panelSections(schema: SectionDef[]): SectionDef[] {
  if (!onPhone()) return schema
  // На телефоне большой карточки «Опыт» нет, но её переключатели не теряются: они остаются в «Памяти»
  const expFields = schema.find(section => section.id === 'experience')?.fields ?? []
  return schema
    .filter(section => section.id !== 'voice' && section.id !== 'experience')
    .map(section =>
      section.id === 'hotkeys' ? { ...section, fields: section.fields.filter(field => field.key !== 'voice.hotkey') }
        : section.id === 'memory' && expFields.length > 0 ? { ...section, fields: [...section.fields, ...expFields] }
          : section)
}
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

/** Цвет точки у состояния: зелёная на экране, синяя за работой, жёлтая на паузе. */
function statusState(): string {
  if (pilotPaused) return 'wait'
  if (pilotActive || busy) return 'busy'
  return presence === 'awake' ? 'awake' : 'idle'
}

function refreshStatus(): void {
  statusLine.textContent = statusText(presence)
  statusLine.dataset['state'] = statusState()
}

function setPresence(p: Presence): void {
  presence = p
  refreshStatus()
  // кнопка показывает, что будет по нажатию: луна усыпит, солнце разбудит
  const label = p === 'awake' ? 'Усыпить' : 'Разбудить'
  wakeBtn.title = label
  wakeBtn.setAttribute('aria-label', label)
  setIcon(wakeBtn, p === 'awake' ? 'moon' : 'sun', 17)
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
  // множитель пишется перед числом: ×1.05
  if (field.unit === '×') return `×${value.toFixed(decimals)}`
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

function commit(key: string, value: string | number | boolean, delay = 110, saved?: () => void): void {
  // поле, от которого зависят другие: они прячутся или появляются сразу, не дожидаясь main
  if (sections.some((s) => s.fields.some((f) => f.showIf?.some((c) => c.key === key)))) {
    syncFieldVisibility({ ...values, [key]: value })
  }
  if (key === 'voice.model' || key === 'voice.enabled') delay = 0
  const prev = timers.get(key)
  if (prev) window.clearTimeout(prev)
  timers.set(
    key,
    window.setTimeout(() => {
      timers.delete(key)
      void window.deepe.setSetting(key, value).then((bundle) => {
        values = bundle.values
        syncFieldVisibility()
        if (key === 'voice.hotkey' || key.startsWith('hotkeys.') || key === 'clicks.rules') void showHotkeyErrors()
        saved?.()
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

/** Строка «Обновления» в «Служебном»: версия, состояние и одна кнопка под состояние. */
function buildUpdateRow(): HTMLElement {
  const row = navRow({ icon: 'refresh', title: 'Обновления', sub: 'Текущая версия…' })
  const badge = el('span', 'badge update-version', 'v…')
  row.title.append(badge)
  const progress = el('div', 'bar update-progress')
  const fill = el('div', 'bar-fill update-progress-fill')
  progress.append(fill)
  progress.hidden = true
  row.text.append(progress)

  const checkBtn = el('button', 'tool-btn', 'Проверить')
  const downloadBtn = el('button', 'tool-btn', 'Скачать')
  const installBtn = el('button', 'tool-btn update-install', 'Перезапустить и обновить')
  checkBtn.addEventListener('click', () => {
    row.sub.textContent = 'Проверяю обновления…'
    void window.deepe.updateCheck()
  })
  downloadBtn.addEventListener('click', () => void window.deepe.updateDownload())
  installBtn.addEventListener('click', () => window.deepe.updateInstall())
  row.side.append(checkBtn, downloadBtn, installBtn)

  const render = (state: UpdateState): void => {
    badge.textContent = `v${state.currentVersion}`
    row.sub.textContent = updateStatusText(state)
    row.sub.title = row.sub.textContent
    row.root.classList.toggle('bad', state.status === 'error')
    downloadBtn.hidden = state.status !== 'available'
    installBtn.hidden = state.status !== 'downloaded'
    checkBtn.hidden = state.status === 'available' || state.status === 'downloaded'
    checkBtn.disabled = state.status === 'checking' || state.status === 'downloading' || state.status === 'disabled'
    progress.hidden = state.status !== 'downloading'
    if (!progress.hidden) fill.style.width = `${Math.max(2, state.percent ?? 0)}%`
  }
  updateRenderer = render
  void window.deepe.updateState().then(render)
  return row.root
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
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
      // пустое поле или 0: в поле снова то, что сохранено, иначе оно расходится с настройкой
      from.value = lastFrom
      to.value = lastTo
      unitSel.value = lastUnit
      return
    }
    lastFrom = from.value
    lastTo = to.value
    lastUnit = unitSel.value
    commit(field.key, writeSpan({ min: Math.min(a, b), max: Math.max(a, b) }))
  }
  let lastFrom = from.value
  let lastTo = to.value
  let lastUnit = unitSel.value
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
        // пустое поле не значит «минимум»: возвращаем то, что было
        if (input.value.trim() === '' || !Number.isFinite(Number(input.value))) {
          input.value = String(values[field.key] ?? field.default)
          return
        }
        // после сохранения поле показывает значение, которое main оставил после ограничения min/max
        commit(field.key, Number(input.value), 110, () => {
          if (typeof values[field.key] === 'number') input.value = String(values[field.key])
        })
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
      if (field.key !== 'voice.hotkey' && !field.key.startsWith('hotkeys.')) input.addEventListener('input', () => commit(field.key, input.value, 700))
      input.addEventListener('change', () => commit(field.key, input.value.trim(), 0))
      wrap.append(input)
    }
  }
  return wrap
}

/** Строка поля. compact: подсказка во всплывающем тексте, а не строкой под полем (карточка «Быстрые»). */
function makeField(field: FieldDef, compact = false): HTMLElement {
  // длинный текст (характер, память, папки) — поле во всю ширину под подписью
  const row = el('div', field.type === 'textarea' ? 'field wide' : 'field')
  row.dataset.field = field.key
  if (field.showIf) row.hidden = !settingsSearching && !fieldVisible(field, values)
  const value = values[field.key] ?? field.default
  row.append(el('div', 'field-label', field.label), makeControl(field, value))
  if (field.help && compact) row.title = field.help
  else if (field.help) row.append(el('div', 'help', field.help))
  // обои: своя картинка выбирается окном Windows, на телефоне её не выбрать
  if (field.key === 'ui.wallpaper' && !onPhone()) {
    const pick = el('button', 'tool-btn wall-pick')
    pick.type = 'button'
    pick.append(icon('folder', 14), el('span', '', 'Выбрать картинку…'))
    pick.addEventListener('click', () => void pickWallpaper())
    row.append(pick)
  }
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
      sections = panelSections(bundle.sections)
      renderSettings()
    })
  }
})

/* ---------------------- страницы настроек ---------------------- */

/**
 * Открытая страница настроек: null означает главную (поиск, пресеты, «Быстрые», «Все разделы», «Служебное»),
 * иначе id раздела схемы или служебной страницы (WELCOME_PAGE).
 */
let experienceHandle: ExperienceSettingsHandle | null = null
let pendingExperienceCardId: string | null = null
let settingsPage: string | null = null
const WELCOME_PAGE = 'service:welcome'

/** Значки разделов в списке «Все разделы». */
const SECTION_ICONS: Record<string, IconName> = {
  character: 'user',
  presence: 'moon',
  walk: 'walk',
  hotkeys: 'keyboard',
  clicks: 'sparkles',
  voice: 'mic',
  model: 'cpu',
  tokens: 'coins',
  economy: 'chart',
  memory: 'bookmark',
  experience: 'sparkles',
  agent: 'shield',
  limits: 'gauge',
  vision: 'eye',
  files: 'paperclip',
  interface: 'layout',
  text: 'type',
  system: 'monitor',
  plugins: 'plugins',
  schedule: 'clock',
  mcp: 'zap'
}

/** Карточка «Быстрые»: то, что меняют чаще всего, без захода в раздел. */
const QUICK_KEYS = ['ui.theme', 'ui.clickOpens', 'walk.enabled', 'walk.wander', 'ui.toasts', 'system.autostart']

interface NavRow {
  root: HTMLElement
  title: HTMLElement
  sub: HTMLElement
  text: HTMLElement
  side: HTMLElement
}

/**
 * Строка списка: значок, название, строка под ним, справа кнопки или ›. С onOpen строка работает как кнопка перехода,
 * без него это строка с действиями справа.
 */
function navRow(opts: { icon: IconName; title: string; sub?: string; onOpen?: () => void }): NavRow {
  const root = el(opts.onOpen ? 'button' : 'div', opts.onOpen ? 'nav-row' : 'nav-row static')
  if (root instanceof HTMLButtonElement) root.type = 'button'
  const badge = el('span', 'nav-icon')
  badge.append(icon(opts.icon, 16))
  const text = el('div', 'nav-text')
  const title = el('div', 'nav-title')
  title.append(el('span', undefined, opts.title))
  const sub = el('div', 'nav-sub', opts.sub ?? '')
  text.append(title, sub)
  const side = el('div', 'nav-side')
  root.append(badge, text, side)
  if (opts.onOpen) {
    const open = opts.onOpen
    const chevron = icon('chevron-right', 16)
    chevron.classList.add('nav-chevron')
    root.append(chevron)
    root.addEventListener('click', open)
  }
  return { root, title, sub, text, side }
}

/** Что внутри раздела: первые поля через точку («Имя · Облик · Скин»). */
function sectionSummary(section: SectionDef): string {
  if (section.id === 'limits') return 'Обычный чат · Неделя · Пароль'
  if (section.id === 'economy') return 'Меры экономии · Пресеты · Сколько сэкономила'
  if (section.id === 'experience') return 'Обзор · База знаний · Предложения · Отчёты · Архив'
  if (section.id === 'clicks') return 'Настройка кликов, горячих клавиш и счётчика'
  if (section.id === 'schedule') return 'Напоминания, повторяющиеся задачи и история запусков'
  if (section.id === 'mcp') return 'GitHub, Notion, Google Календарь и Gmail'
  const labels = section.fields.filter((f) => fieldVisible(f, values)).map((f) => f.label.replace(/,.*$/, ''))
  const unique = [...new Set(labels)]
  return unique.slice(0, 3).join(' · ') + (unique.length > 3 ? ' …' : '')
}

function openSettingsPage(page: string | null): void {
  flushCommits()
  settingsPage = page
  renderSettings()
  content.scrollTop = 0
}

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

/** Сообщение вверху настроек на 3 секунды: применён пресет, импортированы настройки. */
function settingsNotice(text: string, ms = 3200): void {
  const notice = el('div', 'preset-notice', text)
  const search = content.querySelector('.search')
  if (search) search.after(notice)
  else content.prepend(notice)
  window.setTimeout(() => notice.remove(), ms)
}

/** Открытая карточка «Серверы MCP»: событие mcp:changed обновляет её на месте. */
let mcpCard: McpSettingsHandle | null = null
let scheduleCard: ReturnType<typeof buildScheduleSettings> | undefined
window.deepe.onScheduleChanged(tasks => {
  if (scheduleCard?.root.isConnected) scheduleCard.update(tasks)
})
window.deepe.onMcpChanged((view) => {
  if (mcpCard?.root.isConnected) mcpCard.update(view)
})

/** Карточка раздела схемы. withHead: своё название сверху (результаты поиска); на странице раздела название в шапке страницы. */
function settingsCard(section: SectionDef, fields: FieldDef[], withHead: boolean, query: string): HTMLElement {
  if (section.id === 'clicks' && !query) {
    // «Расширенные возможности»: вкладка «Настройка кликов» (конструктор правил)
    return buildClicksSettings(
      () => values,
      (key, value) => {
        values = { ...values, [key]: value }
        commit(key, value, 0)
      },
      withHead
    )
  }
  if (section.id === 'schedule' && !query) {
    const wrap = el('div')
    scheduleCard = buildScheduleSettings(() => values['schedule.catchUp'] === 'skip' ? 'skip' : 'once')
    wrap.append(scheduleCard.root)
    if (!onPhone()) wrap.append(fieldsCard(section, fields, withHead, query))
    return wrap
  }
  if (section.id === 'mcp' && !query) {
    // список серверов, форма и импорт; под ними обычные поля раздела (ожидание ответа)
    const wrap = el('div', 'mcp-page')
    mcpCard = buildMcpSettings(withHead)
    const rest = fieldsCard({ ...section, description: undefined }, fields, false, query)
    const more = el('details', 'mcp-more')
    const summary = el('summary', '', 'Дополнительные настройки')
    summary.prepend(icon('settings'))
    summary.append(icon('chevron-down'))
    more.append(summary, rest)
    wrap.append(mcpCard.root, more)
    return wrap
  }
  if (section.id === 'limits') {
    // три лимита, замок паролем и сброс: своя карточка вместо полей схемы
    return buildLimitsSettings(
      () => values,
      (key, value) => {
        values = { ...values, [key]: value }
        commit(key, value, 0)
      },
      withHead
    )
  }
  if (section.id === 'economy' && !query) {
    // поля раздела (тумблер, меры) + карточка «Сколько сэкономила» под ними
    const wrap = el('div')
    wrap.append(fieldsCard(section, fields, withHead, query), buildEconomySettings().root)
    return wrap
  }
  if (section.id === 'experience' && !query) {
    experienceHandle?.destroy()
    experienceHandle = buildExperienceSettings(
      () => values,
      (key, value) => {
        values = { ...values, [key]: value }
        commit(key, value, 0)
      },
      withHead
    )
    if (pendingExperienceCardId) {
      const targetId = pendingExperienceCardId
      pendingExperienceCardId = null
      experienceHandle.openCard(targetId)
    }
    return experienceHandle.root
  }
  return fieldsCard(section, fields, withHead, query)
}

/** Карточка из полей схемы: название, описание, пресеты, поля. */
function fieldsCard(section: SectionDef, fields: FieldDef[], withHead: boolean, query: string): HTMLElement {
  const card = el('div', withHead ? 'section' : 'section page-card')
  card.dataset.section = section.id
  if (withHead) {
    const head = el('div', 'section-head')
    head.append(el('div', 'section-title', section.title))
    if (section.badge) head.append(el('div', 'badge', section.badge))
    card.append(head)
  }
  if (section.description) card.append(el('div', 'section-desc', section.description))
  if (section.presets && !query) card.append(sectionPresets(section))
  if (section.id === 'hotkeys') {
    const errors = el('div', 'hotkey-errors')
    errors.id = 'hotkeyErrors'
    errors.hidden = true
    card.append(errors)
  }
  // микрофон выбирается в своём блоке «Проверка микрофона» под полями раздела
  for (const field of fields) if (field.key !== 'voice.micId') card.append(makeField(field))
  if (section.id === 'voice' && !onPhone()) card.append(voiceInstall(), voiceTune())
  return card
}

/** Шапка страницы: «‹ Настройки» и название. */
function pageHead(title: string, badge?: string): HTMLElement {
  const head = el('div', 'page-head')
  const back = el('button', 'page-back')
  back.type = 'button'
  back.title = 'Назад к списку разделов (Esc)'
  back.append(icon('chevron-left', 16), el('span', undefined, 'Настройки'))
  back.addEventListener('click', () => openSettingsPage(null))
  head.append(back, el('div', 'page-title', title))
  if (badge) head.append(el('div', 'badge', badge))
  return head
}

/** Страница одного раздела или «Знакомства». */
function renderSettingsPage(page: string): void {
  if (page === WELCOME_PAGE) {
    content.append(pageHead('Знакомство'))
    const list = el('div', 'nav-list')
    const items: Array<[IconName, string, string, 'setup' | 'simple' | 'full']> = [
      ['sparkles', 'Быстрая настройка', 'Окно первого запуска: ключ, облик, характер, лимит', 'setup'],
      ['info', 'Простое обучение', 'Подсказки по кнопкам, около минуты', 'simple'],
      ['check-circle', 'Полное обучение', 'Обучение с заданиями, около 5 минут', 'full']
    ]
    for (const [name, title, sub, mode] of items) list.append(navRow({ icon: name, title, sub, onOpen: () => window.deepe.welcomeOpen(mode) }).root)
    content.append(list)
    return
  }
  if (!sections.length) return
  const section = sections.find((s) => s.id === page)
  if (!section) {
    settingsPage = null
    renderSettings()
    return
  }
  content.append(pageHead(section.title, section.badge), settingsCard(section, section.fields, false, ''))
  void showHotkeyErrors()
}

/** Главная страница настроек. */
function renderSettings(): void {
  settingsSearching = false
  if (settingsPage !== 'experience') {
    experienceHandle?.destroy()
    experienceHandle = null
  }
  content.innerHTML = ''
  if (settingsPage) {
    renderSettingsPage(settingsPage)
    return
  }

  const search = el('input', 'search')
  search.type = 'text'
  search.placeholder = 'Поиск по настройкам…'
  search.setAttribute('aria-label', 'Поиск по настройкам')
  content.append(search)

  const home = el('div', 'settings-home')
  const results = el('div', 'settings-results')
  results.hidden = true

  // общие пресеты: одна полоса из трёх частей
  const presetRow = el('div', 'preset-row')
  presetRow.append(el('span', 'preset-label', 'Пресет'))
  const seg = el('div', 'preset-seg')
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
        sections = panelSections(bundle.sections)
        renderSettings()
        settingsNotice(`Применён пресет «${label}»: ${hint.toLowerCase()}`)
      })
    })
    seg.append(button)
  }
  presetRow.append(seg)
  home.append(presetRow)

  // что Дипи поменяла сама: видно сверху, вернуть можно по одному или всё сразу
  const changesCard = el('div', 'section changes-card')
  changesCard.hidden = true
  changesCard.style.marginTop = '12px'
  home.append(changesCard)
  void window.deepe.settingsChanges().then((list) => fillChanges(changesCard, list))

  // «Быстрые»
  const byKey = new Map(sections.flatMap((s) => s.fields).map((f) => [f.key, f]))
  const quickFields = QUICK_KEYS.map((key) => byKey.get(key)).filter((f): f is FieldDef => Boolean(f))
  if (quickFields.length > 0) {
    home.append(el('div', 'group-label', 'Быстрые'))
    const quick = el('div', 'section quick-card')
    for (const field of quickFields) quick.append(makeField(field, true))
    home.append(quick)
  }

  // «Все разделы»: строка на раздел, по клику страница раздела
  home.append(el('div', 'group-label', 'Все разделы'))
  const list = el('div', 'nav-list')
  for (const section of sections) {
    const row = navRow({
      icon: SECTION_ICONS[section.id] ?? 'settings',
      title: section.id === 'mcp' ? 'Подключения MCP' : section.title,
      sub: sectionSummary(section),
      onOpen: () => openSettingsPage(section.id)
    })
    // обучение подсвечивает строки разделов (src/shared/welcome.ts: limits, hotkeys)
    row.root.dataset.section = section.id
    if (section.badge) row.title.append(el('span', 'badge', section.badge))
    list.append(row.root)
  }
  home.append(list)

  // «Служебное»
  home.append(el('div', 'group-label', 'Служебное'))
  const service = el('div', 'nav-list')
  service.append(buildUpdateRow())
  // обучение идёт в окнах на ПК: на телефоне строки нет
  if (!onPhone()) {
    service.append(navRow({ icon: 'sparkles', title: 'Знакомство', sub: 'Быстрая настройка и обучение заново', onOpen: () => openSettingsPage(WELCOME_PAGE) }).root)
  }
  const transfer = navRow({ icon: 'download', title: 'Перенос настроек', sub: 'Файл без API-ключа и токена' })
  const transferNote = (text: string): void => {
    transfer.sub.textContent = text
    transfer.root.classList.add('bad')
    window.setTimeout(() => {
      transfer.sub.textContent = 'Файл без API-ключа и токена'
      transfer.root.classList.remove('bad')
    }, 5000)
  }
  const exportBtn = el('button', 'tool-btn', 'Экспорт')
  exportBtn.title = 'Сохранить настройки в файл (без ключа API и токена)'
  exportBtn.addEventListener('click', () => {
    void window.deepe.settingsExport().then((res) => {
      if (res.ok && res.path) window.deepe.showItem(res.path)
      else if (!res.ok) transferNote(res.error ?? 'Не удалось экспортировать')
    })
  })
  const importBtn = el('button', 'tool-btn', 'Импорт')
  importBtn.title = 'Загрузить настройки из файла экспорта'
  importBtn.addEventListener('click', () => {
    void window.deepe.settingsImport().then((res) => {
      if (res.canceled) return
      if (!res.ok || !res.bundle) {
        transferNote(res.error ?? 'Не удалось импортировать')
        return
      }
      values = res.bundle.values
      sections = panelSections(res.bundle.sections)
      renderSettings()
      const skipped = res.skipped ?? 0
      settingsNotice(`Импортировано настроек: ${res.count ?? 0}${skipped > 0 ? `. Защищённых не изменено: ${skipped}` : ''}`, 3000)
    })
  })
  transfer.side.append(exportBtn, importBtn)
  service.append(transfer.root)

  // полный файл: не только поля схемы, но и отдельные хранилища (расписание, MCP, плагины, «Погружение», обои)
  const ALL_NOTE = 'Всё сразу: настройки, расписание, MCP, плагины, «Погружение», обои'
  const transferAll = navRow({ icon: 'file', title: 'Полный перенос', sub: ALL_NOTE })
  const fullNote = (text: string): void => {
    transferAll.sub.textContent = text
    transferAll.root.classList.add('bad')
    window.setTimeout(() => {
      transferAll.sub.textContent = ALL_NOTE
      transferAll.root.classList.remove('bad')
    }, 5000)
  }
  const exportAllBtn = el('button', 'tool-btn', 'Экспорт всего')
  exportAllBtn.title = 'Сохранить в один файл все настройки, расписание, серверы MCP, настройки плагинов, «Погружение» и обои (без ключа API и секретов MCP)'
  exportAllBtn.addEventListener('click', () => {
    void window.deepe.settingsExportAll().then((res) => {
      if (res.ok && res.path) window.deepe.showItem(res.path)
      else if (!res.ok) fullNote(res.error ?? 'Не удалось экспортировать')
    })
  })
  const importAllBtn = el('button', 'tool-btn', 'Импорт всего')
  importAllBtn.title = 'Загрузить полный файл и применить всё из него'
  importAllBtn.addEventListener('click', () => {
    void window.deepe.settingsImportAll().then((res) => {
      if (res.canceled) return
      if (!res.ok || !res.bundle) {
        fullNote(res.error ?? 'Не удалось импортировать')
        return
      }
      values = res.bundle.values
      sections = panelSections(res.bundle.sections)
      renderSettings()
      wallRevision = Date.now()
      wallShown = ''
      applyWallpaper()
      const p = res.parts
      const details = p
        ? ` Расписание: ${p.schedules}, MCP: ${p.mcpServers}, плагины: ${p.plugins}, профили: ${p.profiles}${p.wallpaper ? ', обои' : ''}.`
        : ''
      const skipped = res.skipped ?? 0
      const warnings = res.warnings && res.warnings.length > 0 ? ` Замечания: ${res.warnings.join('; ')}` : ''
      settingsNotice(
        `Импортировано настроек: ${res.count ?? 0}${skipped > 0 ? `. Защищённых не изменено: ${skipped}` : ''}.${details}${warnings}`,
        warnings ? 9000 : 5000
      )
    })
  })
  transferAll.side.append(exportAllBtn, importAllBtn)
  service.append(transferAll.root)

  const resetRow = navRow({ icon: 'undo', title: 'Сброс', sub: 'Все настройки вернутся к значениям по умолчанию' })
  const reset = el('button', 'btn-secondary', 'Сбросить')
  let armed = false
  const disarm = (): void => {
    armed = false
    reset.textContent = 'Сбросить'
  }
  reset.addEventListener('click', () => {
    if (!armed) {
      armed = true
      reset.textContent = 'Точно сбросить?'
      window.setTimeout(disarm, 3500)
      return
    }
    disarm()
    void window.deepe.resetSettings().then((bundle) => {
      values = bundle.values
      sections = panelSections(bundle.sections)
      renderSettings()
      settingsNotice('Настройки сброшены к значениям по умолчанию')
    })
  })
  resetRow.side.append(reset)
  service.append(resetRow.root)
  home.append(service)

  // поиск: карточки разделов с подходящими полями вместо главной страницы
  const rebuild = (query: string): void => {
    const q = query.trim().toLowerCase()
    settingsSearching = q.length > 0
    home.hidden = settingsSearching
    results.hidden = !settingsSearching
    results.innerHTML = ''
    if (!settingsSearching) return
    let shown = 0
    for (const section of sections) {
      const sectionMatches = section.title.toLowerCase().includes(q) || (section.description ?? '').toLowerCase().includes(q)
      if (section.id === 'mcp' && (sectionMatches ||
        (sectionSummary(section) + ' почта подключения сервисы гитхаб ноушен').toLowerCase().includes(q))) {
        const group = el('div', 'nav-list')
        const link = navRow({
          icon: SECTION_ICONS.mcp, title: 'Подключения MCP', sub: sectionSummary(section),
          onOpen: () => openSettingsPage('mcp')
        })
        link.root.dataset.section = 'mcp'
        group.append(link.root)
        results.append(group)
        shown++
        continue
      }
      const fields = (sectionMatches
        ? section.fields
        : section.fields.filter((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q) || (f.help ?? '').toLowerCase().includes(q))
      ).filter((f) => f.key !== 'clicks.rules' && f.key !== 'voice.micId')
      if (fields.length === 0) continue
      shown += fields.length
      results.append(settingsCard(section, fields, true, q))
    }
    if (shown === 0) results.append(el('div', 'empty-note', 'Ничего не найдено. Попробуйте другое слово.'))
    void showHotkeyErrors()
  }
  search.addEventListener('input', () => rebuild(search.value))
  content.append(home, results)
}

/* ------------------------------- чат ------------------------------- */

let log: ChatLog | null = null
let immersionBar: ImmersionBar | null = null
let extendedBar: ExtendedBar | null = null
/** ▾ рядом с «＋ Новый»: новый чат по шаблону (видна, когда шаблоны есть) */
let newTemplateBtn: HTMLButtonElement | null = null
const voiceInput = new VoiceComposer(() => setView('chat'))
let composerInput: HTMLTextAreaElement | null = null
let sendBtn: HTMLButtonElement | null = null
/** «＋ Новый»: пока идёт задача, неактивна */
let newChatBtn: HTMLButtonElement | null = null
let stopBtn: HTMLButtonElement | null = null
let attachmentBar: HTMLDivElement | null = null
let historyOverlay: HTMLDivElement | null = null
let sessionTitle: HTMLSpanElement | null = null
let sessionSpent: HTMLSpanElement | null = null
/** кнопка «Папка проекта» в строке чата и папка открытого чата */
let projectBtn: HTMLButtonElement | null = null
let currentProject: ChatProject | null = null
/** Усилие размышления у поля ввода: одна на окно, каждый новый экран чата ставит её в свою строку кнопок. */
const effortChip = new EffortChip()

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
  const mark = el('div', 'hello-mark')
  mark.append(icon('logo', 24))
  empty.append(
    mark,
    el('div', 'hello', hasKey ? `Привет, я ${name}.` : 'Ключ ещё не вставлен.'),
    el(
      'div',
      'hello-sub',
      hasKey
        ? 'Спроси что угодно — я читаю файлы, ищу в интернете, смотрю на экран и умею управлять ПК.'
        : 'Чтобы я заговорила, вставь API-ключ DeepSeek прямо сюда, в поле ниже (или в Настройки → Модель).'
    )
  )
  const go = el('button', 'tool-btn primary', hasKey ? 'Начать диалог' : 'Открыть настройки')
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
  log.render(view.messages ?? [], busy, view.meta?.id ?? null, view.changes)
  immersionBar?.setSession(view.meta?.id ?? null)
  extendedBar?.setSession(view.meta?.id ?? null)
  // посреди задачи: её шаги с начала, как их видело окно, открытое всё это время
  for (const e of view.live ?? []) {
    immersionBar?.handle(e.type, e.payload)
    log.handle(e.type, e.payload)
  }
  if (sessionTitle) sessionTitle.textContent = view.meta?.title ?? ''
  showProject(view.project ?? null)
  applyBusyUi()
  void historyColumn?.refresh()
}

/** Кнопка «Папка проекта»: значок папки и имя, если папка выбрана. */
function showProject(project: ChatProject | null): void {
  currentProject = project
  const btn = projectBtn
  if (!btn) return
  btn.replaceChildren(icon('folder', 15))
  btn.classList.toggle('set', Boolean(project))
  if (project) {
    const name = el('span', 'project-name')
    name.textContent = project.name
    btn.append(name)
    btn.title = `Папка проекта: ${project.dir}${project.notes ? `\nЗаметки: ${project.notes}` : '\nЗаметок DEEPE.md пока нет'}`
    btn.setAttribute('aria-label', `Папка проекта ${project.name}`)
  } else {
    btn.title = 'Папка проекта: команды и код Дипи идут в ней, правила из DEEPE.md всегда у неё перед глазами'
    btn.setAttribute('aria-label', 'Выбрать папку проекта')
  }
}

function openProjectMenu(anchor: HTMLButtonElement): void {
  const run = (op: 'pick' | 'show' | 'clear'): void => {
    void window.deepe.chatProject(op).then((res) => {
      showProject(res.project)
      if (!res.ok && res.error) log?.addNotice(res.error)
    })
  }
  const project = currentProject
  if (!project) {
    run('pick')
    return
  }
  openPopmenu(anchor, [
    { label: 'Открыть в Проводнике', icon: 'external', onSelect: () => run('show') },
    { label: 'Выбрать другую папку', icon: 'folder', onSelect: () => run('pick') },
    { label: 'Убрать папку проекта', icon: 'x', onSelect: () => run('clear') }
  ])
}

function renderChat(): void {
  content.innerHTML = ''
  // прежняя строка ушла вместе с чатом: её карточка, пометки и подписки тоже
  extendedBar?.destroy()
  extendedBar = null
  const view = el('div', 'chat-view')

  const toolbar = el('div', 'chat-toolbar')
  // название чата открывает историю
  const historyBtn = el('button', 'history-btn')
  historyBtn.type = 'button'
  historyBtn.title = 'История чатов'
  historyBtn.setAttribute('aria-haspopup', 'dialog')
  sessionTitle = el('span', 'session-title')
  historyBtn.append(icon('history', 15), sessionTitle, icon('chevron-down', 13))
  historyBtn.addEventListener('click', () => void toggleHistory(historyBtn))
  sessionSpent = el('span', 'session-spent')
  sessionSpent.hidden = true
  const saveTitle = 'Сохранить чат в файл Markdown: реплики, действия Дипи, имена файлов'
  const saveBtn = el('button', 'icon-btn')
  saveBtn.type = 'button'
  saveBtn.title = saveTitle
  saveBtn.setAttribute('aria-label', 'Сохранить чат в файл')
  saveBtn.append(icon('download', 16))
  saveBtn.addEventListener('click', () => {
    if (!currentSessionId || saveBtn.disabled) return
    saveBtn.disabled = true
    void window.deepe.chatExport(currentSessionId).then((res) => {
      saveBtn.disabled = false
      if (!res.ok) log?.addNotice(res.error ?? 'Не удалось сохранить чат')
      else if (!res.canceled) {
        saveBtn.classList.add('done')
        setIcon(saveBtn, 'check', 16)
        saveBtn.title = `Сохранено: ${res.path ?? ''}`
        window.setTimeout(() => {
          saveBtn.classList.remove('done')
          setIcon(saveBtn, 'download', 16)
          saveBtn.title = saveTitle
        }, 2500)
      }
    })
  })
  const newBtn = el('button', 'icon-btn')
  newBtn.type = 'button'
  newBtn.setAttribute('aria-label', 'Новый чат')
  newBtn.append(icon('plus', 17))
  newChatBtn = newBtn
  newBtn.addEventListener('click', () => {
    if (busy) return
    // текущий чат и так пустой: main оставляет его, курсор сразу в поле ввода
    void window.deepe.chatNew()
      .then((meta) => loadSession(meta.id))
      .then(() => composerInput?.focus())
  })
  const tplBtn = el('button', 'icon-btn tpl-btn')
  tplBtn.type = 'button'
  tplBtn.hidden = true
  tplBtn.setAttribute('aria-label', 'Новый чат по шаблону')
  tplBtn.append(icon('chevron-down', 14))
  newTemplateBtn = tplBtn
  // папку проекта выбирает диалог Windows на ПК: с телефона кнопки нет
  projectBtn = onPhone() ? null : el('button', 'project-btn')
  if (projectBtn) {
    const btn = projectBtn
    btn.type = 'button'
    btn.setAttribute('aria-haspopup', 'menu')
    btn.addEventListener('click', () => openProjectMenu(btn))
    showProject(currentProject)
  }
  toolbar.append(historyBtn, ...(projectBtn ? [projectBtn] : []), el('span', 'spacer'), sessionSpent, saveBtn, newBtn, tplBtn)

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
  const input = el('textarea')
  input.rows = 1
  const keySet = String(values['model.apiKey'] ?? '').length > 0
  input.placeholder = keySet ? `Сообщение для ${characterName(values)}…` : 'Вставь сюда API-ключ DeepSeek (sk-…)'
  log.hasKey = keySet
  const fit = (): void => autosize(input, 180)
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

  const bar = el('div', 'composer-bar')
  const eye = el('button', 'icon-btn')
  eye.type = 'button'
  eye.title = 'Снять экран и приложить к сообщению'
  eye.setAttribute('aria-label', 'Снять экран')
  eye.append(icon('eye', 17))
  eye.addEventListener('click', () => window.deepe.chatCaptureScreen())
  const send = el('button', 'send-btn')
  send.type = 'button'
  send.title = 'Отправить (Enter)'
  send.setAttribute('aria-label', 'Отправить')
  send.append(icon('arrow-up', 17))
  send.addEventListener('click', () => void doSend())
  sendBtn = send
  const stop = el('button', 'stop-btn')
  stop.type = 'button'
  stop.title = 'Остановить'
  stop.setAttribute('aria-label', 'Остановить')
  stop.append(icon('stop', 13))
  stop.hidden = true
  stop.addEventListener('click', () => window.deepe.chatStop())
  stopBtn = stop
  bar.append(attachButton('icon-btn'), eye, effortChip.root, el('span', 'composer-spacer'), stop, send)
  composer.append(input, bar)
  voiceInput.attach(input, send, doSend)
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
  if (appShell) {
    // окно приложения: колонка истории слева (видна от 1100 px, см. style.css), чат справа
    historyColumn = buildHistoryColumn()
    const layout = el('div', 'chat-layout')
    layout.append(historyColumn.root, view)
    content.append(layout)
    void historyColumn.refresh()
  } else {
    historyColumn = null
    content.append(view)
  }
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

/** Группа чата в списке истории по дню последней реплики. */
function historyGroup(at: number): string {
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  if (at >= day.getTime()) return 'Сегодня'
  if (at >= day.getTime() - 86_400_000) return 'Вчера'
  if (at >= day.getTime() - 6 * 86_400_000) return 'На этой неделе'
  return 'Раньше'
}

/** Данные списка чатов: сами чаты и папки проектов. */
interface HistoryData {
  sessions: ChatSessionMeta[]
  folders: ChatFolder[]
}

async function loadHistory(): Promise<HistoryData> {
  const [sessions, folders] = await Promise.all([window.deepe.chatList(), window.deepe.chatFolders()])
  return { sessions, folders }
}

/** Свой тип перетаскивания: чат несут к папке (файлы из проводника так не примутся). */
const DRAG_CHAT = 'application/x-deepe-chat'

/**
 * Поле ввода на месте подписи: Enter — сохранить, Esc — отмена, уход фокуса — тоже сохранить.
 * Ставить его можно только вместо кнопки целиком, не внутрь <button>: пробел в поле внутри кнопки
 * Chromium считает нажатием кнопки (чат открывается, папка сворачивается).
 */
function inlineEdit(
  value: string,
  placeholder: string,
  max: number,
  className: string,
  onDone: (text: string | null) => void
): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'text'
  input.className = `history-edit ${className}`
  input.value = value
  input.placeholder = placeholder
  input.maxLength = max
  input.spellcheck = false
  let finished = false
  const finish = (commit: boolean): void => {
    if (finished) return
    finished = true
    const text = input.value.replace(/\s+/g, ' ').trim()
    onDone(commit && text ? text : null)
  }
  input.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Enter') {
      e.preventDefault()
      finish(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finish(false)
    }
  })
  input.addEventListener('blur', () => finish(true))
  for (const type of ['click', 'dblclick', 'mousedown']) {
    input.addEventListener(type, (e) => e.stopPropagation())
  }
  window.setTimeout(() => {
    if (input.isConnected) {
      input.focus()
      input.select()
    }
  }, 0)
  return input
}

interface ConfirmDialogOptions {
  title: string
  text?: string
  /** подпись флажка; без неё флажка нет */
  checkbox?: string
  confirmLabel?: string
  /** Enter отменяет (фокус на «Отмене»): защита от случайного удаления, удаляет только клик по красной кнопке */
  enterCancels?: boolean
}

/** Окно подтверждения в стиле окна: «Отмена», подтверждение и необязательный флажок. */
function confirmDialog(opts: ConfirmDialogOptions): Promise<{ ok: boolean; checked: boolean }> {
  return new Promise((resolve) => {
    const back = el('div', 'dlg-backdrop')
    const card = el('div', 'dlg')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.append(el('div', 'dlg-title', opts.title))
    if (opts.text) card.append(el('div', 'dlg-text', opts.text))
    const chk = document.createElement('input')
    chk.type = 'checkbox'
    if (opts.checkbox) {
      const line = el('label', 'dlg-check')
      line.append(chk, el('span', '', opts.checkbox))
      card.append(line)
    }
    const actions = el('div', 'dlg-actions')
    const cancel = el('button', 'dlg-btn', 'Отмена')
    cancel.type = 'button'
    const ok = el('button', 'dlg-btn danger', opts.confirmLabel ?? 'Удалить')
    ok.type = 'button'
    let done = false
    const close = (result: boolean): void => {
      if (done) return
      done = true
      document.removeEventListener('keydown', onKey, true)
      back.remove()
      resolve({ ok: result, checked: chk.checked })
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(false)
      } else if (e.key === 'Enter' && document.activeElement !== chk) {
        if (opts.enterCancels && document.activeElement !== ok) {
          e.preventDefault()
          close(false)
          return
        }
        e.preventDefault()
        close(true)
      }
    }
    cancel.addEventListener('click', () => close(false))
    ok.addEventListener('click', () => close(true))
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) close(false)
    })
    actions.append(cancel, ok)
    card.append(actions)
    back.append(card)
    document.body.append(back)
    document.addEventListener('keydown', onKey, true)
    if (opts.enterCancels) cancel.focus()
    else ok.focus()
  })
}

/**
 * Список чатов: папки проектов (и папки внутри них), чаты по дням, поиск, переименование,
 * перенос перетаскиванием и удаление. Общий для всплывающего списка у названия чата и колонки истории.
 * onPick вызывается перед переходом в выбранный чат, reload — перечитать список после изменения.
 */
function fillHistory(
  listBox: HTMLElement,
  data: HistoryData,
  q: string,
  onPick: () => void,
  reload: () => void | Promise<void>
): void {
  listBox.innerHTML = ''
  const query = q.trim().toLowerCase()
  const { sessions, folders } = data
  const activeId = log?.sessionId

  const when = (at: number): string => {
    const group = historyGroup(at)
    return new Date(at).toLocaleString(
      'ru-RU',
      group === 'Сегодня' || group === 'Вчера'
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }
    )
  }

  const renameChat = (item: HTMLElement, session: ChatSessionMeta): void => {
    const text = item.querySelector<HTMLElement>('.history-text')
    if (!text) return
    const input = inlineEdit(session.title || '', 'Название чата', 80, 'history-edit-title', (name) => {
      if (!name || name === (session.title || '')) {
        void reload()
        return
      }
      void window.deepe.chatRename(session.id, name).then((meta) => {
        if (meta && activeId === session.id && sessionTitle) sessionTitle.textContent = meta.title
        return reload()
      })
    })
    text.replaceWith(input)
  }

  /** Второй уровень меню: куда перенести чат. */
  const moveMenu = (anchor: HTMLElement, session: ChatSessionMeta): void => {
    const pick = (folderId: string | null): void => {
      void window.deepe.chatMove(session.id, folderId).then(() => reload())
    }
    const items: PopmenuItem[] = [{ label: 'Без папки', icon: 'x', active: !session.folderId, onSelect: () => pick(null) }]
    for (const folder of folders) {
      const parent = folder.parentId ? folders.find((f) => f.id === folder.parentId) : undefined
      items.push({
        label: folder.name,
        icon: 'folder',
        hint: parent?.name,
        active: session.folderId === folder.id,
        onSelect: () => pick(folder.id)
      })
    }
    openPopmenu(anchor, items)
  }

  const chatRow = (session: ChatSessionMeta): HTMLElement => {
    const item = el('div', `history-item${session.id === activeId ? ' active' : ''}`)
    item.dataset['sessionId'] = session.id
    const title = el('div', 'history-title', session.title || 'Новый чат')
    const date = el('div', 'history-date', session.count > 0
      ? `${when(session.updatedAt)} · ${plural(session.count, 'сообщение', 'сообщения', 'сообщений')}`
      : when(session.updatedAt))
    const text = el('button', 'history-text')
    text.type = 'button'
    text.append(title, date)
    text.addEventListener('click', () => {
      if (busy && session.id !== activeId) return
      onPick()
      void loadSession(session.id)
    })
    const rename = el('button', 'history-act history-rename')
    rename.type = 'button'
    rename.title = 'Переименовать чат'
    rename.setAttribute('aria-label', `Переименовать чат «${session.title || 'Новый чат'}»`)
    rename.append(icon('pencil', 14))
    rename.addEventListener('click', (e) => {
      e.stopPropagation()
      renameChat(item, session)
    })
    const del = el('button', 'history-act history-del')
    del.type = 'button'
    del.title = 'Удалить чат'
    del.setAttribute('aria-label', `Удалить чат «${session.title || 'Новый чат'}»`)
    del.append(icon('trash', 14))
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      if (busy && session.id === activeId) return
      // удаление без случайного нажатия: сначала спросить, Enter — отмена
      const name = session.title || 'Новый чат'
      const what = session.count > 0
        ? `Чат «${name}» и ${plural(session.count, 'сообщение', 'сообщения', 'сообщений')} будут удалены. Это нельзя отменить.`
        : `Чат «${name}» будет удалён. Это нельзя отменить.`
      void confirmDialog({ title: 'Удалить чат?', text: what, confirmLabel: 'Удалить', enterCancels: true }).then((res) => {
        if (!res.ok) return
        return window.deepe.chatDelete(session.id).then(() => {
          if (session.id === activeId) void loadSession()
          return reload()
        })
      })
    })
    item.append(text, rename, del)

    // перетаскивание чата в папку
    item.draggable = true
    item.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData(DRAG_CHAT, session.id)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      item.classList.add('dragging')
    })
    item.addEventListener('dragend', () => item.classList.remove('dragging'))
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const menu: PopmenuItem[] = [{ label: 'Переименовать', icon: 'pencil', onSelect: () => renameChat(item, session) }]
      if (folders.length > 0) menu.push({ label: 'Переместить в папку…', icon: 'folder', onSelect: () => moveMenu(item, session) })
      menu.push({ label: 'Удалить', icon: 'trash', onSelect: () => del.click() })
      openPopmenu(item, menu)
    })
    return item
  }

  /** Папка и «Без папки» принимают чат, перетащенный из списка. */
  const acceptDrop = (target: HTMLElement, folderId: string | null): void => {
    target.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(DRAG_CHAT)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      target.classList.add('drop-hover')
    })
    target.addEventListener('dragleave', (e) => {
      if (!target.contains(e.relatedTarget as Node | null)) target.classList.remove('drop-hover')
    })
    target.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData(DRAG_CHAT)
      target.classList.remove('drop-hover')
      if (!id) return
      e.preventDefault()
      void window.deepe.chatMove(id, folderId).then(() => reload())
    })
  }

  if (query) {
    const found = sessions.filter((s) => (s.title || '').toLowerCase().includes(query))
    let group = ''
    for (const session of found) {
      const next = historyGroup(session.updatedAt)
      if (next !== group) {
        group = next
        listBox.append(el('div', 'history-group', group))
      }
      listBox.append(chatRow(session))
    }
    if (found.length === 0) listBox.append(el('div', 'history-empty', sessions.length === 0 ? 'Пока пусто' : 'Ничего не найдено'))
    return
  }

  const folderIds = new Set(folders.map((f) => f.id))
  const inside = new Map<string, ChatSessionMeta[]>()
  const loose: ChatSessionMeta[] = []
  for (const session of sessions) {
    const id = session.folderId && folderIds.has(session.folderId) ? session.folderId : null
    if (!id) {
      loose.push(session)
      continue
    }
    const list = inside.get(id) ?? []
    list.push(session)
    inside.set(id, list)
  }
  const countIn = (folder: ChatFolder): number => {
    let n = (inside.get(folder.id) ?? []).length
    for (const kid of folders) if (kid.parentId === folder.id) n += (inside.get(kid.id) ?? []).length
    return n
  }

  /** Строка «новая папка» с полем ввода: Enter — создать, Esc или пустое имя — отмена. */
  const newFolderRow = (host: HTMLElement, parentId: string | null, atTop: boolean): void => {
    const row = el('div', 'history-folder history-folder-new')
    row.append(icon('folder', 15))
    const input = inlineEdit('', parentId ? 'Название папки' : 'Название проекта', 60, 'history-edit-folder', (name) => {
      if (!name) {
        void reload()
        return
      }
      void window.deepe.chatFolderCreate(name, parentId).then((res) => {
        if (!res.ok && res.error) log?.addNotice(res.error)
        return reload()
      })
    })
    row.append(input)
    if (atTop) host.prepend(row)
    else host.append(row)
  }

  const openFolderMenu = (anchor: HTMLElement, folder: ChatFolder, count: number, kids: number): void => {
    const startRename = (): void => {
      const row = anchor.closest<HTMLElement>('.history-folder')
      // поле встаёт на место всей кнопки, а не подписи внутри неё: в input внутри button пробел нажимает
      // кнопку — папка сворачивается, список перерисовывается и поле пропадает
      const body = row?.querySelector<HTMLElement>('.history-folder-body')
      if (!body) return
      const input = inlineEdit(folder.name, 'Название папки', 60, 'history-edit-folder', (name) => {
        if (!name || name === folder.name) {
          void reload()
          return
        }
        void window.deepe.chatFolderRename(folder.id, name).then((res) => {
          if (!res.ok && res.error) log?.addNotice(res.error)
          return reload()
        })
      })
      body.replaceWith(input)
    }
    const addInside = async (): Promise<void> => {
      if (folder.collapsed) {
        await window.deepe.chatFolderCollapse(folder.id, false)
        await reload()
      }
      const host = listBox.querySelector<HTMLElement>(`[data-folder-children="${folder.id}"]`)
      if (!host) return
      host.querySelector('.history-folder-empty')?.remove()
      newFolderRow(host, folder.id, true)
    }
    const remove = async (): Promise<void> => {
      const res = await confirmDialog({
        title: 'Удалить папку?',
        text: `Папка «${folder.name}»${kids > 0 ? ' и папки внутри' : ''} будет удалена.`
          + (count > 0 ? ' Чаты, которые не отмечены, останутся в общем списке.' : ''),
        checkbox: count > 0 ? `Удалить чаты внутри (${count})` : undefined,
        confirmLabel: 'Удалить',
        enterCancels: true
      })
      if (!res.ok) return
      const done = await window.deepe.chatFolderDelete(folder.id, res.checked)
      if (!done.ok && done.error) log?.addNotice(done.error)
      await reload()
    }
    const addChat = async (): Promise<void> => {
      if (busy) return
      // свёрнутую папку раскрываем: новый чат сразу виден в списке, а не прячется внутри
      if (folder.collapsed) await window.deepe.chatFolderCollapse(folder.id, false)
      const meta = await window.deepe.chatNew(folder.id)
      await loadSession(meta.id)
      composerInput?.focus()
    }
    const items: PopmenuItem[] = [{ label: 'Новый чат', icon: 'plus', onSelect: () => void addChat() }]
    if (!folder.parentId) items.push({ label: 'Создать папку внутри', icon: 'plus', onSelect: () => void addInside() })
    items.push({ label: 'Переименовать', icon: 'pencil', onSelect: startRename })
    items.push({ label: 'Удалить папку', icon: 'trash', onSelect: () => void remove() })
    openPopmenu(anchor, items)
  }

  const folderRow = (folder: ChatFolder): HTMLElement => {
    const kids = folders.filter((f) => f.parentId === folder.id)
    const count = countIn(folder)
    const collapsed = Boolean(folder.collapsed)
    const wrap = el('div', 'history-folder-wrap')
    const row = el('div', `history-folder${collapsed ? ' collapsed' : ''}`)
    row.dataset['folderId'] = folder.id
    const toggle = el('button', 'history-folder-toggle')
    toggle.type = 'button'
    toggle.title = collapsed ? 'Развернуть' : 'Свернуть'
    toggle.setAttribute('aria-expanded', String(!collapsed))
    toggle.append(icon(collapsed ? 'chevron-right' : 'chevron-down', 13))
    const body = el('button', 'history-folder-body')
    body.type = 'button'
    body.append(
      icon(collapsed ? 'folder' : 'folder-open', 15),
      el('span', 'history-folder-name', folder.name),
      el('span', 'history-folder-count', count > 0 ? String(count) : '')
    )
    const flip = (): void => {
      void window.deepe.chatFolderCollapse(folder.id, !collapsed).then(() => reload())
    }
    toggle.addEventListener('click', (e) => {
      e.stopPropagation()
      flip()
    })
    body.addEventListener('click', () => flip())
    const more = el('button', 'history-act history-folder-more')
    more.type = 'button'
    more.title = 'Действия с папкой'
    more.setAttribute('aria-label', `Действия с папкой «${folder.name}»`)
    more.append(icon('more', 15))
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      openFolderMenu(more, folder, count, kids.length)
    })
    row.append(toggle, body, more)
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      openFolderMenu(row, folder, count, kids.length)
    })
    acceptDrop(row, folder.id)
    wrap.append(row)
    if (!collapsed) {
      const children = el('div', 'history-children')
      children.dataset['folderChildren'] = folder.id
      for (const session of inside.get(folder.id) ?? []) children.append(chatRow(session))
      for (const kid of kids) children.append(folderRow(kid))
      if (children.childElementCount === 0) children.append(el('div', 'history-folder-empty', 'Пусто'))
      wrap.append(children)
    }
    return wrap
  }

  const head = el('div', 'history-projects')
  head.append(el('span', 'history-projects-title', 'Проекты'))
  const add = el('button', 'history-folder-add')
  add.type = 'button'
  add.title = 'Новая папка проекта'
  add.setAttribute('aria-label', 'Новая папка проекта')
  add.append(icon('plus', 14))
  head.append(add)
  const foldersBox = el('div', 'history-projects-list')
  add.addEventListener('click', () => newFolderRow(foldersBox, null, false))
  listBox.append(head, foldersBox)
  for (const folder of folders.filter((f) => !f.parentId)) foldersBox.append(folderRow(folder))

  if (folders.length > 0) {
    const caption = el('div', 'history-group history-loose', 'Без папки')
    caption.title = 'Перетащите сюда чат, чтобы вынуть его из папки'
    acceptDrop(caption, null)
    listBox.append(caption)
  }
  let group = ''
  for (const session of loose) {
    const next = historyGroup(session.updatedAt)
    if (next !== group) {
      group = next
      listBox.append(el('div', 'history-group', group))
    }
    listBox.append(chatRow(session))
  }
  if (sessions.length === 0 && folders.length === 0) listBox.append(el('div', 'history-empty', 'Пока пусто'))
}

/** Закрыть список истории: снять подписку на клик мимо и подсветку кнопки. */
let closeHistory: (() => void) | null = null

async function toggleHistory(anchor: HTMLElement): Promise<void> {
  // окно приложения шире 1100 px: история и так в колонке слева, курсор в её поиск
  if (historyColumn && window.matchMedia('(min-width: 1100px)').matches) {
    historyColumn.root.querySelector<HTMLInputElement>('.history-search')?.focus()
    return
  }
  if (historyOverlay) {
    closeHistory?.()
    return
  }
  let data = await loadHistory()
  const overlay = el('div', 'history-overlay')
  overlay.append(el('div', 'history-head', 'История диалогов'))
  const filter = el('input', 'history-search')
  filter.type = 'text'
  filter.placeholder = 'Поиск по названию…'
  overlay.append(filter)
  const listBox = el('div', 'history-list')
  overlay.append(listBox)

  const close = (): void => {
    overlay.remove()
    historyOverlay = null
    closeHistory = null
    anchor.classList.remove('open')
    document.removeEventListener('mousedown', outside)
  }
  closeHistory = close
  const outside = (e: MouseEvent): void => {
    // клик по самой кнопке истории закрывает список её обработчиком
    if (!overlay.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
  }

  const refresh = async (): Promise<void> => {
    data = await loadHistory()
    fill()
  }
  const fill = (): void => fillHistory(listBox, data, filter.value, close, refresh)
  filter.addEventListener('input', fill)
  fill()

  const rect = anchor.getBoundingClientRect()
  overlay.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 340))}px`
  overlay.style.top = `${rect.bottom + 6}px`
  document.body.append(overlay)
  historyOverlay = overlay
  anchor.classList.add('open')
  window.setTimeout(() => document.addEventListener('mousedown', outside), 0)
  filter.focus()
}

/** Колонка истории слева от чата в окне приложения шире 1100 px (уже: кнопка с названием чата). */
let historyColumn: { root: HTMLElement; refresh: () => Promise<void> } | null = null

function buildHistoryColumn(): { root: HTMLElement; refresh: () => Promise<void> } {
  const col = el('aside', 'history-col')
  col.setAttribute('aria-label', 'История чатов')
  const add = el('button', 'tool-btn history-new')
  add.type = 'button'
  add.append(icon('plus', 15), el('span', '', 'Новый чат'))
  add.addEventListener('click', () => newChatBtn?.click())
  const search = el('input', 'history-search')
  search.type = 'text'
  search.placeholder = 'Поиск по чатам'
  search.setAttribute('aria-label', 'Поиск по чатам')
  const list = el('div', 'history-list')
  col.append(add, search, list)
  let data: HistoryData = { sessions: [], folders: [] }
  let revision = 0
  const fill = (): void => fillHistory(list, data, search.value, () => undefined, () => refresh())
  search.addEventListener('input', fill)
  const refresh = async (): Promise<void> => {
    const mine = ++revision
    const next = await loadHistory()
    if (mine !== revision) return
    data = next
    fill()
  }
  return { root: col, refresh }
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
  if (!voiceInput.canSend()) return
  if (!composerInput || !log || busy) return
  // окно проверки длинного сообщения уже открыто: Enter и клик по отправке его не дублируют
  if (longConfirmOpen()) return
  let text = composerInput.value.trim()
  if (!text && !attachmentInfo.attached) return
  if (text && !voiceInput.isVoiced() && longConfirmNeeded(text, values)) {
    const answer = await askLongConfirm(text, longConfirmLimit(values))
    // «Вернуть в поле» (или пустой текст): правки из окна возвращаются в поле, ничего не ушло
    if (!answer.send || !answer.text.trim() || busy) {
      composerInput.value = answer.text
      autosize(composerInput, 180)
      saveDraft(answer.text)
      composerInput.focus()
      composerInput.setSelectionRange(answer.text.length, answer.text.length)
      return
    }
    text = answer.text.trim()
  }
  window.deepe.typing(false)
  composerInput.value = ''
  composerInput.style.height = 'auto'
  saveDraft('')
  if (text) log.echoUser(text, attachmentInfo.attached)
  const result = await window.deepe.chatSend(text, voiceInput.consumeVoice())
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
  fill.style.background = percent < 10 ? 'rgb(var(--bad))' : percent < 30 ? 'rgb(var(--warn))' : 'var(--accent)'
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

  const [data, balance, activity, daily, heatmap, economy] = await Promise.all([
    window.deepe.statsSummary(),
    window.deepe.getBalance(),
    window.deepe.statsActivity(),
    window.deepe.statsDaily(14),
    window.deepe.statsHeatmap(28),
    window.deepe.economyStats().catch(() => null)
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

  // «Экономия»: одна строка, сколько сэкономлено (подробно — Настройки → Экономия → «Сколько сэкономила»)
  if (economy && values['economy.enabled'] === true && values['economy.stats'] !== false && economy.total.savedChars > 0) {
    const { card: ecoCard } = sectionCard('Экономия: сэкономлено')
    const ecoText = el('div', 'section-desc')
    const chars = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)} млн` : n >= 10_000 ? `${Math.round(n / 1000)} тыс.` : String(n))
    const money = (v: number): string => (v >= 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(6)}`)
    ecoText.textContent =
      `Сегодня ${money(economy.today.savedUsd)} (${chars(economy.today.savedChars)} симв.), ` +
      `за месяц ${money(economy.thisMonth.savedUsd)} (${chars(economy.thisMonth.savedChars)} симв.), ` +
      `всего ${money(economy.total.savedUsd)}. Подробно по мерам — Настройки → Экономия.`
    ecoCard.append(ecoText)
    content.append(ecoCard)
  }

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
      const kind =
        entry.label === 'compact'
          ? 'сжатие'
          : entry.kind === 'vision'
            ? 'зрение'
            : entry.kind === 'tool'
              ? entry.label === 'web-fetch' ? 'страница' : entry.label === 'deep-research' ? 'глубокий поиск' : 'поиск'
              : 'чат'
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
  voiceInput.cancel()
  renderToken += 1
  closeHistory?.()
  if (currentView !== 'settings') {
    experienceHandle?.destroy()
    experienceHandle = null
  }
  if (currentView !== 'chat') {
    historyColumn = null
    log = null
    composerInput = null
    sendBtn = null
    stopBtn = null
    attachmentBar = null
  }
  if (currentView !== 'settings') updateRenderer = null
  // по data-view вкладка берёт свой «Размер текста» (panel/style.css, --fs-<часть>)
  const view = String(currentView)
  content.dataset.view = view.startsWith('plugin') ? 'plugins' : view
  if (currentView === 'settings') renderSettings()
  else if (currentView === 'stats') void renderStats().catch((err) => console.error('[panel] stats failed', err))
  else if (currentView === 'plugins') void renderPlugins(content, () => currentView !== 'plugins').catch((err) => console.error('[panel] plugins failed', err))
  else if (String(currentView).startsWith('plugin:')) void renderPluginTab(String(currentView))
  else if (String(currentView).startsWith('pluginview:')) void renderPluginViewTab(String(currentView))
  else renderChat()
}

function setView(view: PanelView): void {
  if (currentView === 'settings' && view !== 'settings') flushCommits()
  // диалог настроек плагина закрывает всё окно; вкладку сменили снаружи (чат от Дипи, трей): набранное сохраняется
  if (currentView === 'plugins' && view !== 'plugins') closePluginOverlays()
  const same = view === currentView && content.childElementCount > 0
  currentView = view
  for (const tab of document.querySelectorAll<HTMLElement>('.tab[data-view]')) tab.classList.toggle('active', tab.dataset.view === view)
  syncMoreTab()
  // полное обучение ждёт перехода на вкладку «Плагины» (src/shared/welcome.ts)
  if (view === 'plugins') window.deepe.welcomeEvent('view:plugins')
  // повторный переход на ту же вкладку чата не сбрасывает набранный текст
  if (same && view === 'chat') return
  render()
}

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    const view = tab.dataset.view as PanelView | undefined
    if (!view) return
    // повторный клик по «Настройкам» возвращает со страницы раздела на главную
    if (view === 'settings' && currentView === 'settings') settingsPage = null
    setView(view)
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

// окно у Дипи: в маленькое окно с тем же чатом; окно приложения: «Вернуть в окно» у Дипи
compactBtn.addEventListener('click', () => {
  flushCommits()
  if (appShell) shellSwitch('float')
  else window.deepe.switchChatWindow('popup')
})
appBtn.addEventListener('click', () => shellSwitch('app'))

/** Сменить оболочку большого окна на той же вкладке и той же странице настроек. */
function shellSwitch(shell: 'float' | 'app'): void {
  flushCommits()
  window.deepe.switchPanelShell(shell, currentView, currentView === 'settings' ? settingsPage : null)
}

/* ---------------------- окно приложения и обои ---------------------- */

/** Встроенные обои «Вечернее море» лежат рядом с окнами (src/renderer/public/wallpaper). */
const SEA_WALLPAPER = new URL('../wallpaper/sea.webp', window.location.href).href
/** Номер своей картинки: после «Выбрать картинку…» адрес новый, и окно не берёт старую из кэша. */
let wallRevision = Date.now()
let wallShown = ''

/** Обои и затемнение из настроек «Обои окна» и «Затемнение обоев». */
function applyWallpaper(): void {
  if (!appShell) return
  const root = document.documentElement
  const mode = String(values['ui.wallpaper'] ?? 'sea')
  const dim = Math.min(80, Math.max(0, Number(values['ui.wallpaperDim'] ?? 25)))
  root.style.setProperty('--wall-dim', String(dim / 100))
  root.dataset.wall = mode === 'none' ? 'none' : 'image'
  if (mode === 'none') return
  const url = mode === 'custom' ? `deepe://wallpaper/custom?v=${wallRevision}` : SEA_WALLPAPER
  if (url === wallShown) return
  wallShown = url
  const show = (src: string): void => {
    if (wallShown === url) root.style.setProperty('--wall-image', `url("${src}")`)
  }
  if (mode !== 'custom') return show(url)
  // своей картинки нет (настройки перенесли с другого ПК, файл удалили): встроенные обои
  const probe = new Image()
  probe.onload = () => show(url)
  probe.onerror = () => show(SEA_WALLPAPER)
  probe.src = url
}

/** Короткая надпись внизу окна приложения: ошибка выбора картинки. */
function shellToast(text: string): void {
  document.querySelector('.shell-toast')?.remove()
  const toast = el('div', 'shell-toast', text)
  toast.setAttribute('role', 'status')
  document.body.append(toast)
  window.setTimeout(() => toast.remove(), 4000)
}

async function pickWallpaper(): Promise<void> {
  const res = await window.deepe.wallpaperPick()
  if (res.ok) {
    wallRevision = Date.now()
    wallShown = ''
    if (res.bundle) applyBundle(res.bundle)
  } else if (res.error) shellToast(res.error)
}

function openWallpaperMenu(anchor: HTMLElement): void {
  const mode = String(values['ui.wallpaper'] ?? 'sea')
  const choose = (value: string): void => void window.deepe.setSetting('ui.wallpaper', value)
  openPopmenu(anchor, [
    { label: 'Вечернее море', icon: 'image', active: mode === 'sea', onSelect: () => choose('sea') },
    { label: 'Своя картинка…', icon: 'folder', active: mode === 'custom', hint: 'JPG, PNG, WebP', onSelect: () => void pickWallpaper() },
    { label: 'Без обоев', icon: 'layout', active: mode === 'none', onSelect: () => choose('none') },
    {
      label: 'Затемнение и тема',
      icon: 'settings',
      onSelect: () => {
        settingsPage = 'interface'
        setView('settings')
      }
    }
  ])
}

if (appShell) {
  document.documentElement.dataset.shell = 'app'
  // вкладки в шапке между названием и кнопками, как у обычного приложения
  const titlebar = document.querySelector<HTMLElement>('.titlebar')
  const nav = document.querySelector<HTMLElement>('.tabs')
  const actions = titlebar?.querySelector<HTMLElement>('.actions')
  if (titlebar && nav && actions) titlebar.insertBefore(nav, actions)
  // свернуть, развернуть и закрыть: родные кнопки Windows справа от шапки
  closeBtn.hidden = true
  compactBtn.title = 'Вернуть в окно'
  compactBtn.setAttribute('aria-label', 'Вернуть в окно')
  setIcon(compactBtn, 'window', 16)
  const wallBtn = el('button', 'icon-btn wall-btn')
  wallBtn.type = 'button'
  wallBtn.title = 'Обои'
  wallBtn.setAttribute('aria-label', 'Обои')
  wallBtn.setAttribute('aria-haspopup', 'menu')
  wallBtn.append(icon('image', 17))
  wallBtn.addEventListener('click', () => openWallpaperMenu(wallBtn))
  actions?.prepend(wallBtn)
} else {
  appBtn.hidden = false
}

// Esc по шагам: закрыть список истории, выйти со страницы раздела, потом закрыть окно у Дипи.
// Диалоги плагинов и полей сами ловят Esc и ставят defaultPrevented.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  if (historyOverlay) {
    closeHistory?.()
    return
  }
  if (currentView === 'settings' && settingsPage) {
    openSettingsPage(null)
    return
  }
  flushCommits()
  // окно приложения Esc не закрывает: оно обычное окно, закрывают его крестиком Windows
  if (!appShell) window.deepe.closePanel()
})
window.addEventListener('blur', () => flushCommits())

window.deepe.onPanelView((view) => {
  // вкладку открыли извне (меню, обучение): настройки с главной страницы, там строки всех разделов
  if (view === 'settings') settingsPage = null
  setView(view)
})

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

/**
 * Вкладки плагинов, которым не хватает места, уходят в «Ещё»: основные вкладки сжимаются до обрезанной
 * подписи, тогда вкладки плагинов прячутся с конца, пока подписи не влезут.
 */
const moreTab = document.querySelector<HTMLButtonElement>('.tab-more')
let fitFrame = 0

function labelsCut(bar: HTMLElement): boolean {
  // свои вкладки не уже названия: им тесно, когда вся полоса шире окна
  if (bar.scrollWidth > bar.clientWidth + 1) return true
  for (const label of bar.querySelectorAll<HTMLElement>('.tab:not([hidden]) .tab-label')) {
    if (label.scrollWidth > label.clientWidth + 1) return true
  }
  return false
}

function fitTabs(): void {
  const bar = moreTab?.parentElement
  if (!bar || !moreTab) return
  const more = moreTab
  const plugin = [...bar.querySelectorAll<HTMLElement>('.tab[data-plugin]')]
  const place = (): void => {
    for (const tab of plugin) tab.hidden = false
    more.hidden = true
    if (plugin.length > 0 && labelsCut(bar)) {
      more.hidden = false
      for (let i = plugin.length - 1; i >= 0 && labelsCut(bar); i--) plugin[i].hidden = true
    }
  }
  bar.classList.remove('icons-only')
  place()
  // крупные буквы в узком окне: подписи своих вкладок не влезают и без вкладок плагинов, остаются значки
  if (labelsCut(bar)) {
    bar.classList.add('icons-only')
    place()
  }
  syncMoreTab()
}

/** «Ещё» подсвечена, если открыта спрятанная в неё вкладка. */
function syncMoreTab(): void {
  if (!moreTab) return
  const hiddenActive = [...document.querySelectorAll<HTMLElement>('.tab[data-plugin][hidden]')].some((t) => t.dataset.view === currentView)
  moreTab.classList.toggle('active', hiddenActive)
}

moreTab?.addEventListener('click', () => {
  const items = [...document.querySelectorAll<HTMLElement>('.tab[data-plugin][hidden]')].map((tab) => ({
    label: tab.title,
    icon: 'plugins' as const,
    active: tab.dataset.view === currentView,
    onSelect: () => setView(tab.dataset.view as PanelView)
  }))
  if (items.length > 0) openPopmenu(moreTab, items)
})

{
  const bar = moreTab?.parentElement
  if (bar) {
    new ResizeObserver(() => {
      if (fitFrame) return
      fitFrame = requestAnimationFrame(() => {
        fitFrame = 0
        fitTabs()
      })
    }).observe(bar)
  }
}

/** Вкладки панели от плагинов (host.ui.panelTab): рядом с Чат/Плагины/Настройки/Статистика. */
function syncPluginTabs(): void {
  const revision = ++tabListRevision
  const bar = tabs[0]?.parentElement
  if (!bar) return
  void window.deepe.pluginsUi().then((ui) => {
    if (revision !== tabListRevision) return
    for (const old of bar.querySelectorAll('.tab[data-plugin]')) old.remove()
    const more = bar.querySelector<HTMLElement>('.tab-more')
    const entries = [
      ...ui.tabs.map((t) => ({ view: `plugin:${t.pluginId}:${t.id}`, pluginId: t.pluginId, title: t.title })),
      ...ui.views.filter((v) => v.slot === 'tab').map((v) => ({ view: `pluginview:${v.pluginId}:${v.id}`, pluginId: v.pluginId, title: v.title }))
    ]
    for (const tab of entries) {
      const btn = el('button', 'tab')
      btn.type = 'button'
      btn.dataset.view = tab.view
      btn.dataset.plugin = tab.pluginId
      btn.title = tab.title
      btn.append(icon('plugins', 15), el('span', 'tab-label', tab.title))
      btn.classList.toggle('active', currentView === btn.dataset.view)
      btn.addEventListener('click', () => setView(tab.view as PanelView))
      bar.insertBefore(btn, more)
    }
    fitTabs()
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

/**
 * «Открой настройки памяти»: страница раздела, подсвеченная на миг. Для карточек вне схемы (профили
 * «Погружения») прокрутка к ней и подсветка. Настройки рисуются асинхронно, поэтому ждём карточку.
 */
window.deepe.onExperienceChanged(() => {
  if (experienceHandle?.root.isConnected) experienceHandle.refresh()
})
window.deepe.onExperienceReviewProgress((progress) => {
  if (experienceHandle?.root.isConnected) experienceHandle.updateProgress(progress)
})

window.deepe.onPanelSection((rawId) => {
  let id = rawId
  if (rawId.startsWith('experience:card:')) {
    pendingExperienceCardId = rawId.slice('experience:card:'.length)
    id = 'experience'
  }
  if (id === 'voice' || sections.some((s) => s.id === id)) {
    settingsPage = id
    if (currentView === 'settings') {
      if (id === 'experience' && pendingExperienceCardId && experienceHandle?.root.isConnected) {
        const cid = pendingExperienceCardId
        pendingExperienceCardId = null
        experienceHandle.openCard(cid)
      } else {
        renderSettings()
      }
    }
  }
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
  if (event.type === 'history') { void historyColumn?.refresh(); return }
  if (event.type === 'attachment') {
    attachmentInfo = {
      attached: Boolean(payload.attached),
      items: Array.isArray(payload.items) ? (payload.items as ChatAttachmentInfo[]) : []
    }
    renderAttachment()
    return
  }
  if (event.type === 'project') {
    if (payload.sessionId === currentSessionId) showProject((payload.project as ChatProject | null | undefined) ?? null)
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
    void historyColumn?.refresh()
  }
})

function applyBundle(bundle: SettingsBundle): void {
  values = bundle.values
  sections = panelSections(bundle.sections)
  applyTheme(values)
  applyWallpaper()
  const name = characterName(values)
  brandName.textContent = name
  document.title = name
  effortChip.apply(values)
  // размер букв мог поменяться: вкладки плагинов заново решают, влезают ли они
  requestAnimationFrame(() => fitTabs())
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
