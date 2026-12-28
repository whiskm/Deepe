import { plural } from './plural'

export type ScheduleRule =
  | { kind: 'once'; at: string }
  | { kind: 'daily'; time: string; days?: number[] }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'monthly'; time: string; day: number }
  | { kind: 'interval'; minutes: number; from?: string; to?: string }

export interface ScheduleRun {
  at: number
  status: 'ok' | 'error' | 'skipped' | 'denied'
  sessionId?: string
  note?: string
}

export interface ScheduleDraft {
  title: string
  prompt: string
  rule: ScheduleRule
  enabled: boolean
  catchUp: 'once' | 'skip'
  profileId?: string
  projectDir?: string
  /** Каждый запуск в новом чате; false или нет поля — задача работает в одном чате, где её создали. */
  newChat?: boolean
}

export interface ScheduleTask extends ScheduleDraft {
  id: string
  createdBy: 'user' | 'agent'
  createdAt: number
  /** Чат задачи: где её создали (или где прошёл первый запуск). Не используется при newChat. */
  sessionId?: string
  /** Нижняя граница после правки правила, паузы или уже принятого запуска. */
  checkedAt?: number
  lastRun?: ScheduleRun
  history: ScheduleRun[]
}

export type ScheduleResult = { ok: true; id: string } | { ok: false; error: string; field?: keyof ScheduleDraft }
export type SchedulePatch = Partial<ScheduleDraft>
export const week = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']
export const validTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const range = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi
export function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function localDate(s: string): Date | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:[0-5]\d(\.\d{1,3})?)?$/.test(s) || !validTime(s.slice(11, 16))) return null
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  if (y < 1000 || !range(m, 1, 12) || !range(d, 1, new Date(y, m, 0).getDate())) return null
  return new Date(s)
}

export function ruleFromUnknown(v: unknown): ScheduleRule | null {
  if (!record(v)) return null
  const { kind, time, at, day, minutes, from, to } = v
  if (kind === 'once') return typeof at === 'string' && localDate(at) ? { kind, at } : null
  if (kind === 'interval') {
    if (!range(minutes, 15, 10080)) return null
    if (from === undefined && to === undefined) return { kind, minutes }
    return validTime(from) && validTime(to) && from !== to ? { kind, minutes, from, to } : null
  }
  if (!validTime(time)) return null
  if (kind === 'monthly' && range(day, 1, 31)) return { kind, day, time }
  if (kind === 'daily' && v.days === undefined) return { kind, time }
  if (kind !== 'daily' && kind !== 'weekly') return null
  if (!Array.isArray(v.days) || !v.days.length || v.days.length > 7 || !v.days.every(d => range(d, 1, 7))) return null
  return { kind, time, days: [...new Set<number>(v.days)].sort((a, b) => a - b) }
}

/** Не принимаем из окна или от модели автора, историю, время проверки и служебные поля. */
export function patchFromUnknown(v: unknown): SchedulePatch | null {
  if (!record(v)) return null
  const patch: SchedulePatch = {}
  for (const [key, max] of [['title', 120], ['prompt', 16000], ['profileId', 160], ['projectDir', 4096]] as const) {
    const raw = v[key]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || raw.length > max || raw.includes('\0') || (key !== 'prompt' && /[\r\n]/.test(raw))) return null
    const clean = raw.trim()
    if (!clean && (key === 'title' || key === 'prompt')) return null
    patch[key] = clean || undefined
  }
  if (v.rule !== undefined) {
    const rule = ruleFromUnknown(v.rule)
    if (!rule) return null
    patch.rule = rule
  }
  if (v.enabled !== undefined) {
    if (typeof v.enabled !== 'boolean') return null
    patch.enabled = v.enabled
  }
  if (v.catchUp !== undefined) {
    if (v.catchUp !== 'once' && v.catchUp !== 'skip') return null
    patch.catchUp = v.catchUp
  }
  if (v.newChat !== undefined) {
    if (typeof v.newChat !== 'boolean') return null
    patch.newChat = v.newChat
  }
  return Object.keys(patch).length ? patch : null
}

export function draftFromUnknown(v: unknown, fallback: ScheduleDraft['catchUp'] = 'once'): ScheduleDraft | null {
  const patch = patchFromUnknown(v)
  if (!patch?.title || !patch.prompt || !patch.rule) return null
  return { enabled: true, catchUp: fallback, ...patch, title: patch.title, prompt: patch.prompt, rule: patch.rule }
}

const MIN = 60000
const DAY = 1440
const minute = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
/** Шкала местного календаря без смещений UTC. Обратно строим Date в локальной зоне:
 * пропущенный час сдвигается вперёд, у повторённого часа выбирается первый экземпляр. */
function wall(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) / MIN
}
function local(value: number): Date {
  const d = new Date(value * MIN)
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes())
}

type Timetable = { rule: ScheduleRule; createdAt: number; enabled?: boolean }
function intervalAt(rule: Extract<ScheduleRule, { kind: 'interval' }>, createdAt: number, from: Date): Date | null {
  const { minutes, from: start, to: end } = rule
  const anchor = wall(new Date(createdAt))
  const now = wall(from)
  const midnight = Math.floor(now / DAY) * DAY
  // В день перевода часов смотрим с начала дня: например, 02:30 может оказаться позже 03:10.
  const changed = local(midnight).getTimezoneOffset() !== local(midnight + DAY).getTimezoneOffset()
  const lower = changed ? midnight : now
  let best: Date | null = null
  const consider = (value: number): void => {
    const d = local(value)
    // Без окна первый интервал отсчитывается от момента создания вплоть до миллисекунд.
    if (!start) d.setTime(+d + createdAt % MIN)
    if (d > from && (!best || d < best)) best = d
  }
  if (!start || !end) {
    let value = anchor + Math.max(1, Math.ceil((lower - anchor) / minutes)) * minutes
    for (; value <= now + minutes + DAY; value += minutes) {
      consider(value)
      if (best && (!changed || value >= midnight + DAY)) break
    }
    return best
  }
  const open = minute(start)
  const length = (minute(end) - open + DAY) % DAY
  // Длинные интервалы идут от первого открытия окна. Когда очередной срок
  // уже вне окна, новый цикл начинается на следующем открытии.
  if (minutes >= DAY) {
    const first = Math.floor((anchor - open) / DAY) * DAY + open + DAY
    const shift = minutes % DAY
    const count = shift ? Math.ceil(length / shift) : 1
    const cycle = Math.ceil(count * minutes / DAY) * DAY
    const base = first + Math.max(0, Math.floor((lower - first) / cycle)) * cycle
    const i = Math.max(0, Math.ceil((lower - base) / minutes))
    if (i < count) consider(base + i * minutes)
    if (!best) consider(i + 1 < count ? base + (i + 1) * minutes : base + cycle)
    return best
  }
  // Окна полуоткрытые. Ночное окно могло начаться вчера.
  for (let offset = -1; offset <= 1; offset++) {
    const first = midnight + offset * DAY + open
    for (let t = first + Math.max(0, Math.ceil((lower - first) / minutes)) * minutes; t < first + length; t += minutes) {
      consider(t)
      if (best && !changed) return best
    }
    if (best && offset >= 0) break
  }
  return best
}

/** Строго после from. Дату календаря двигаем по дням, а не прибавлением 24 часов. */
export function nextRunAt(task: Timetable, from: Date): Date | null {
  if (task.enabled === false || !Number.isFinite(+from)) return null
  if (+from < task.createdAt) from = new Date(task.createdAt)
  const r = task.rule
  if (r.kind === 'once') {
    const at = localDate(r.at)
    return at && at > from ? at : null
  }
  if (r.kind === 'interval') return intervalAt(r, task.createdAt, from)
  const [h, m] = r.time.split(':').map(Number)
  const y = from.getFullYear(), month = from.getMonth()
  if (r.kind === 'monthly') {
    for (let i = 0; i <= 1; i++) {
      const last = new Date(y, month + i + 1, 0).getDate()
      const at = new Date(y, month + i, Math.min(last, r.day), h, m)
      if (at > from) return at
    }
  } else {
    for (let i = 0; i <= 7; i++) {
      const at = new Date(y, month, from.getDate() + i, h, m)
      if (at > from && (!r.days || r.days.includes(at.getDay() || 7))) return at
    }
  }
  return null
}

export function missedRuns(task: Timetable, lastCheck: Date, now: Date): number {
  let count = 0
  for (let d = nextRunAt(task, lastCheck); d && d <= now; d = nextRunAt(task, d)) count++
  return count
}

export function dueAction(task: Timetable & Pick<ScheduleDraft, 'catchUp'>, last: number, now: number, resumed: boolean): 'run' | 'skip' | 'old' | null {
  const first = nextRunAt(task, new Date(last))
  if (!first || +first > now) return null
  if (!resumed || +first === now) return 'run'
  // Проверка даже многолетнего перерыва занимает не больше двух поисков.
  const recent = nextRunAt(task, new Date(Math.max(last, now - 86400000 - 1)))
  if (!recent || +recent > now) return 'old'
  return task.catchUp === 'once' ? 'run' : 'skip'
}

export function describeRule(r: ScheduleRule): string {
  switch (r.kind) {
    case 'once': return `один раз ${localDate(r.at)?.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} в ${r.at.slice(11, 16)}`
    case 'monthly': return `${r.day}-го числа в ${r.time}`
    case 'interval': {
      const n = r.minutes
      const period = n === 60 ? 'каждый час' : n % 60 === 0 ? `каждые ${plural(n / 60, 'час', 'часа', 'часов')}` : `каждые ${plural(n, 'минуту', 'минуты', 'минут')}`
      return period + (r.from && r.to ? ` с ${r.from} до ${r.to}` : '')
    }
    default: {
      const days = !r.days || r.days.length === 7 ? 'каждый день' : r.days.join() === '1,2,3,4,5' ? 'по будням' : r.days.map(d => week[d - 1]).join(', ')
      return `${days} в ${r.time}`
    }
  }
}

export function formatTime(at: number | Date): string {
  return new Date(at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
}
