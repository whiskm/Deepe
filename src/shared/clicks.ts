/**
 * «Расширенные возможности» → «Настройка кликов»: правила «триггер → цепочка действий».
 *
 * Триггер — серия кликов по Дипи (1…10, с зажатыми Ctrl / Alt / Shift) или глобальная горячая клавиша.
 * Действия цепочки — возможности Дипи (встроенные и плагинов, shared/abilities.ts) и анимации персонажа.
 * Правила хранятся одной настройкой clicks.rules (JSON-строка), поэтому их можно экспортировать и
 * переносить вместе с остальными настройками.
 */

export const MAX_CLICKS = 10

export type ClickMod = 'ctrl' | 'alt' | 'shift'
export const CLICK_MODS: ClickMod[] = ['ctrl', 'alt', 'shift']
export const CLICK_MOD_LABELS: Record<ClickMod, string> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' }

/** Модификаторы, зажатые в момент клика (приходят из окна персонажа). */
export interface ClickMods {
  ctrl?: boolean
  alt?: boolean
  shift?: boolean
}

export interface ClickRuleAction {
  /** ability — возможность Дипи (в т. ч. плагина), animation — показать анимацию персонажа */
  type: 'ability' | 'animation'
  name: string
  /** аргументы возможности (как у app_control) */
  args?: Record<string, unknown>
  /** для анимации: сколько секунд показывать (необязательно) */
  seconds?: number
}

export interface ClickTriggerClicks {
  kind: 'clicks'
  /** сколько кликов подряд нужно (1…MAX_CLICKS) */
  count: number
  /** какие клавиши зажаты: пусто — обычный клик */
  mods: ClickMod[]
}

export interface ClickTriggerHotkey {
  kind: 'hotkey'
  /** сочетание в формате Electron: Control+Alt+D */
  accelerator: string
}

export type ClickTrigger = ClickTriggerClicks | ClickTriggerHotkey

export interface ClickRule {
  id: string
  enabled: boolean
  trigger: ClickTrigger
  actions: ClickRuleAction[]
}

/** Состояние счётчика кликов над персонажем; null — спрятать. */
export interface ClickCounterState {
  count: number
  /** сколько кликов ещё нужно до ближайшего правила (для «2 / 3»); null — правил дальше нет */
  target: number | null
  mods: ClickMod[]
}

/** Каталог действий и анимаций для выбора в настройках (приходит из main: там же плагины). */
export interface ClickAbilityInfo {
  name: string
  title: string
  group: string
  plugin: boolean
  params: string[]
}

export interface ClickAnimationInfo {
  name: string
  ru: string
  kind: string
}

export interface ClicksCatalog {
  abilities: ClickAbilityInfo[]
  animations: ClickAnimationInfo[]
}

export function makeClickRuleId(): string {
  return 'r' + Math.random().toString(36).slice(2, 9)
}

function parseTrigger(raw: unknown): ClickTrigger | null {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Record<string, unknown>
  if (t.kind === 'clicks') {
    const count = Math.round(Number(t.count))
    if (!Number.isFinite(count) || count < 1 || count > MAX_CLICKS) return null
    const modsRaw = Array.isArray(t.mods) ? (t.mods as unknown[]) : []
    const mods = CLICK_MODS.filter((m) => modsRaw.includes(m))
    return { kind: 'clicks', count, mods }
  }
  if (t.kind === 'hotkey') {
    const accelerator = String(t.accelerator ?? '').trim().slice(0, 80)
    if (!accelerator) return null
    return { kind: 'hotkey', accelerator }
  }
  return null
}

function parseActions(raw: unknown): ClickRuleAction[] {
  if (!Array.isArray(raw)) return []
  const out: ClickRuleAction[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    const type = a.type === 'animation' ? 'animation' : a.type === 'ability' ? 'ability' : null
    const name = String(a.name ?? '').trim()
    if (!type || !name) continue
    const action: ClickRuleAction = { type, name }
    if (a.args && typeof a.args === 'object' && !Array.isArray(a.args)) {
      action.args = a.args as Record<string, unknown>
    }
    if (type === 'animation') {
      const seconds = Number(a.seconds)
      if (Number.isFinite(seconds) && seconds > 0) action.seconds = Math.min(60, seconds)
    }
    out.push(action)
  }
  return out
}

/** Разобрать настройку clicks.rules: битые и неполные правила пропускаются, строки не ломают всё. */
export function parseClickRules(raw: unknown): ClickRule[] {
  let data: unknown = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return []
    try {
      data = JSON.parse(raw) as unknown
    } catch {
      return []
    }
  }
  if (!Array.isArray(data)) return []
  const out: ClickRule[] = []
  const ids = new Set<string>()
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const trigger = parseTrigger(r.trigger)
    const actions = parseActions(r.actions)
    if (!trigger || actions.length === 0) continue
    let id = String(r.id ?? '').trim() || makeClickRuleId()
    while (ids.has(id)) id = makeClickRuleId()
    ids.add(id)
    out.push({ id, enabled: r.enabled !== false, trigger, actions })
  }
  return out
}

/** Записать правила в настройку. */
export function serializeClickRules(rules: ClickRule[]): string {
  return JSON.stringify(rules)
}

export function modsOf(mods: ClickMods): ClickMod[] {
  return CLICK_MODS.filter((m) => Boolean(mods[m]))
}

export function modsKey(mods: ClickMod[]): string {
  return CLICK_MODS.filter((m) => mods.includes(m)).join('+')
}

/** Есть ли включённые правила на клики: без них клик работает по-старому (ui.clickOpens). */
export function hasClickRules(rules: ClickRule[]): boolean {
  return rules.some((r) => r.enabled && r.trigger.kind === 'clicks')
}

/**
 * Правило для серии кликов: точное число, иначе ближайшее с меньшим числом (кликнул 5, есть 1 и 3 → 3).
 * Модификаторы должны совпасть полностью.
 */
export function findClickRule(rules: ClickRule[], mods: ClickMod[], count: number): ClickRule | null {
  const key = modsKey(mods)
  const clicks = rules.filter(
    (r): r is ClickRule & { trigger: ClickTriggerClicks } =>
      r.enabled && r.trigger.kind === 'clicks' && modsKey(r.trigger.mods) === key
  )
  const exact = clicks.find((r) => r.trigger.count === count)
  if (exact) return exact
  let best: (ClickRule & { trigger: ClickTriggerClicks }) | null = null
  for (const r of clicks) {
    if (r.trigger.count < count && (!best || r.trigger.count > best.trigger.count)) best = r
  }
  return best
}

/** Ближайшее число кликов, которое ещё ждёт пользователя (для счётчика «2 / 3»). */
export function nextClickTarget(rules: ClickRule[], mods: ClickMod[], count: number): number | null {
  const key = modsKey(mods)
  let best: number | null = null
  for (const r of rules) {
    if (!r.enabled || r.trigger.kind !== 'clicks' || modsKey(r.trigger.mods) !== key) continue
    const n = r.trigger.count
    if (n >= count && (best === null || n < best)) best = n
  }
  return best
}

/** Короткая подпись правила: «2 клика · Ctrl+Shift» или «Control+Alt+D». */
export function describeClickTrigger(trigger: ClickTrigger): string {
  if (trigger.kind === 'hotkey') return trigger.accelerator
  const mods = trigger.mods.length ? trigger.mods.map((m) => CLICK_MOD_LABELS[m]).join('+') + ' + ' : ''
  const n = trigger.count
  const word = n === 1 ? 'клик' : n >= 2 && n <= 4 ? 'клика' : 'кликов'
  return `${mods}${n} ${word}`
}

/** Собрать сочетание из события клавиатуры в формате Electron (Control+Alt+D). */
export function acceleratorFromEvent(e: {
  key: string
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}): string | null {
  const key = normalizeAcceleratorKey(e.key, e.code)
  if (!key) return null
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Control')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Super')
  parts.push(key)
  return parts.join('+')
}

const CODE_KEYS: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Return',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Escape',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`'
}

function normalizeAcceleratorKey(key: string, code: string): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS'].includes(key)) return null
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key
  if (/^Key([A-Z])$/.test(code)) return code.slice(3)
  if (/^Digit([0-9])$/.test(code)) return code.slice(5)
  if (/^Numpad([0-9])$/.test(code)) return 'num' + code.slice(6)
  if (CODE_KEYS[code]) return CODE_KEYS[code]
  if (key.length === 1) return key.toUpperCase()
  return null
}

/** Разобрать «key=value, key2=7» в аргументы возможности (числа и true/false сами становятся числами и флагами). */
export function parseArgsText(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const part of text.split(/[,;\n]/)) {
    const m = part.match(/^\s*([a-zA-Z_][\w]*)\s*=\s*(.*?)\s*$/)
    if (!m) continue
    const raw = m[2]
    if (/^(true|да)$/i.test(raw)) out[m[1]] = true
    else if (/^(false|нет)$/i.test(raw)) out[m[1]] = false
    else if (raw !== '' && Number.isFinite(Number(raw.replace(',', '.')))) out[m[1]] = Number(raw.replace(',', '.'))
    else out[m[1]] = raw
  }
  return out
}

/** Обратно в текст для поля «Аргументы». */
export function argsToText(args: Record<string, unknown> | undefined): string {
  if (!args) return ''
  return Object.entries(args)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : String(v)}`)
    .join(', ')
}
