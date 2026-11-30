/**
 * Лимиты трат: общие типы и чистые функции для main и окон.
 *
 * Три лимита, у каждого своя сумма, окно и реакция на исчерпание:
 *   chat      — обычный чат за N часов (1–24); запросы «Погружения» сюда не входят;
 *   week      — общий предел за N дней (по умолчанию неделя): обычный чат и «Погружение» вместе;
 *   immersion — только «Погружение» за N часов или дней, плюс необязательный предел на одну задачу.
 * Обычный запрос проверяет chat и week, запрос «Погружения» — week и immersion.
 */

export type LimitId = 'chat' | 'week' | 'immersion'
/** session — окно открывает первый запрос, через N обнуляется (как у Claude); rolling — последние N; calendar — от 00:00 / понедельника. */
export type LimitWindowKind = 'session' | 'rolling' | 'calendar'
export type LimitMode = 'hard' | 'soft' | 'warn'
export type LimitUnit = 'hours' | 'days'

export const LIMIT_IDS: LimitId[] = ['chat', 'week', 'immersion']

/** Имя лимита для фраз в кавычках: лимит «Обычный чат», лимит «Погружение». */
export const LIMIT_TITLES: Record<LimitId, string> = {
  chat: 'Обычный чат',
  week: 'Общий недельный',
  immersion: 'Погружение'
}

/** Заголовок карточки лимита в окнах. */
export const LIMIT_LABELS: Record<LimitId, string> = {
  chat: 'Обычный чат',
  week: 'Общий недельный',
  immersion: '«Погружение»'
}

/** Настройка одного лимита (из плоских ключей limits.<id>.*). */
export interface LimitConfig {
  id: LimitId
  enabled: boolean
  usd: number
  amount: number
  unit: LimitUnit
  kind: LimitWindowKind
  mode: LimitMode
  /** только «Погружение»: предел на одну задачу, null — без него */
  taskUsd: number | null
}

/** Состояние одного лимита для окон и модели. */
export interface LimitInfo {
  id: LimitId
  title: string
  enabled: boolean
  usd: number
  spent: number
  /** остаток в процентах, 0…100 */
  percent: number
  exceeded: boolean
  mode: LimitMode
  kind: LimitWindowKind
  /** «2 ч», «7 дней» */
  windowText: string
  /** начало текущего окна */
  since: number
  /** когда обнулится; null — скользящее окно или окно ещё не открыто первым запросом */
  resetsAt: number | null
  /** окно «с первого запроса» ещё не открыто */
  idle: boolean
  taskUsd: number | null
}

type Values = Record<string, string | number | boolean>

const HOUR = 3_600_000
const DAY = 86_400_000

function num(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function oneOf<T extends string>(v: unknown, list: readonly T[], fallback: T): T {
  return list.includes(v as T) ? (v as T) : fallback
}

const KINDS = ['session', 'rolling', 'calendar'] as const
const MODES = ['hard', 'soft', 'warn'] as const

/** Лимит из значений настроек. */
export function limitConfig(id: LimitId, values: Values): LimitConfig {
  const k = (name: string): unknown => values[`limits.${id}.${name}`]
  const base = {
    id,
    enabled: k('enabled') === true,
    usd: num(k('usd'), 1, 0.01, 100000),
    kind: oneOf(k('window'), KINDS, id === 'week' ? 'calendar' : 'session'),
    mode: oneOf(k('mode'), MODES, 'hard'),
    taskUsd: null as number | null
  }
  if (id === 'chat') return { ...base, amount: Math.round(num(k('hours'), 2, 1, 24)), unit: 'hours' }
  if (id === 'week') return { ...base, amount: Math.round(num(k('days'), 7, 1, 31)), unit: 'days' }
  const unit = k('unit') === 'days' ? 'days' : 'hours'
  const task = Number(k('taskUsd'))
  return {
    ...base,
    amount: Math.round(num(k('period'), 24, 1, unit === 'days' ? 31 : 168)),
    unit,
    taskUsd: Number.isFinite(task) && task > 0 ? task : null
  }
}

export function windowMs(cfg: Pick<LimitConfig, 'amount' | 'unit'>): number {
  return cfg.amount * (cfg.unit === 'days' ? DAY : HOUR)
}

/** «2 ч», «1 день», «7 дней». */
export function windowText(cfg: Pick<LimitConfig, 'amount' | 'unit'>): string {
  const n = cfg.amount
  if (cfg.unit === 'hours') return `${n} ч`
  const m10 = n % 10
  const m100 = n % 100
  const word = m10 === 1 && m100 !== 11 ? 'день' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'дня' : 'дней'
  return `${n} ${word}`
}

/** Понедельник, от которого считаются календарные окна в днях (для 7 дней — с понедельника). */
const ANCHOR = new Date(2024, 0, 1)

/**
 * Начало и конец календарного окна, в котором лежит now: часы отсчитываются от 00:00
 * (окно 2 ч: 00–02, 02–04 …; последнее окно суток заканчивается в полночь), дни — от понедельника.
 */
export function calendarWindow(cfg: Pick<LimitConfig, 'amount' | 'unit'>, now: number): { since: number; until: number } {
  const d = new Date(now)
  if (cfg.unit === 'hours') {
    const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
    const block = Math.floor((now - midnight) / (cfg.amount * HOUR))
    const since = midnight + block * cfg.amount * HOUR
    return { since, until: Math.min(nextMidnight, since + cfg.amount * HOUR) }
  }
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const days = Math.round((today.getTime() - ANCHOR.getTime()) / DAY)
  const start = Math.floor(days / cfg.amount) * cfg.amount
  const since = new Date(ANCHOR.getFullYear(), ANCHOR.getMonth(), ANCHOR.getDate() + start).getTime()
  const until = new Date(ANCHOR.getFullYear(), ANCHOR.getMonth(), ANCHOR.getDate() + start + cfg.amount).getTime()
  return { since, until }
}

/**
 * Текущее окно лимита. sessionStart — когда первый запрос открыл окно «с первого запроса» (null — не открыто),
 * resetAt — когда лимит сбросили паролем: траты до сброса не считаются.
 */
export function currentWindow(
  cfg: Pick<LimitConfig, 'amount' | 'unit' | 'kind'>,
  now: number,
  sessionStart: number | null,
  resetAt: number
): { since: number; resetsAt: number | null; idle: boolean } {
  const len = windowMs(cfg)
  let since: number
  let resetsAt: number | null
  let idle = false
  if (cfg.kind === 'rolling') {
    since = now - len
    resetsAt = null
  } else if (cfg.kind === 'calendar') {
    const w = calendarWindow(cfg, now)
    since = w.since
    resetsAt = w.until
  } else if (sessionStart !== null && now < sessionStart + len) {
    since = sessionStart
    resetsAt = sessionStart + len
  } else {
    // окно ещё не открыто: тратить пока нечего
    since = now
    resetsAt = null
    idle = true
  }
  return { since: Math.max(since, resetAt), resetsAt, idle }
}

/** Запись расхода входит в лимит: chat — всё, кроме «Погружения»; immersion — только оно; week — всё. */
export function countsToward(id: LimitId, mode: string | undefined): boolean {
  if (id === 'week') return true
  return id === 'immersion' ? mode === 'immersion' : mode !== 'immersion'
}

/** Лимиты, которые проверяет запрос: обычный — chat и week, «Погружения» — week и immersion. */
export function limitsFor(scope: 'chat' | 'immersion'): LimitId[] {
  return scope === 'chat' ? ['chat', 'week'] : ['week', 'immersion']
}

export function usd(v: number): string {
  return `$${v >= 0.01 || v === 0 ? v.toFixed(2) : v.toFixed(4)}`
}

/** «$0.10 за 2 ч», «$1.00 за 7 дней». */
export function limitText(info: Pick<LimitInfo, 'usd' | 'windowText'>): string {
  return `${usd(info.usd)} за ${info.windowText}`
}

/** Когда обнулится, словами: «в 14:30», «30.11 в 09:00». */
export function resetText(at: number | null, now = Date.now()): string {
  if (at === null) return ''
  const d = new Date(at)
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const n = new Date(now)
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  return sameDay ? `в ${time}` : `${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} в ${time}`
}

export const WINDOW_KIND_LABELS: Record<LimitWindowKind, string> = {
  session: 'С первого запроса',
  rolling: 'Скользящее',
  calendar: 'Календарное'
}

export const LIMIT_MODE_LABELS: Record<LimitMode, string> = {
  hard: 'Останавливаться',
  soft: 'Спрашивать разрешение',
  warn: 'Только предупреждать'
}

/** Самая строгая реакция: hard важнее soft, soft важнее warn. */
export function strictest(modes: LimitMode[]): LimitMode | null {
  if (modes.includes('hard')) return 'hard'
  if (modes.includes('soft')) return 'soft'
  return modes.includes('warn') ? 'warn' : null
}

/** Ключи настроек лимитов: меняются только с паролем, если он задан. */
export function isLimitKey(key: string): boolean {
  return key === 'limits.enabled' || key.startsWith('limits.')
}
