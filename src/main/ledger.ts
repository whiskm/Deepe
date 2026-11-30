import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type SpendKind = 'chat' | 'vision' | 'tool'

/** Режим, в котором потрачено: обычный чат или «Погружение». Старые записи без метки — обычный чат. */
export type SpendMode = 'chat' | 'immersion'
/** Профиль расходов «Погружения»: shared — общий бюджет, own — свой, none — без денежного лимита. */
export type SpendProfileTag = 'shared' | 'own' | 'none'

export interface SpendEntry {
  ts: number
  model: string
  kind: SpendKind
  tokensIn: number
  tokensOut: number
  cacheHit: number
  costUsd: number
  sessionId?: string
  label?: string
  mode?: SpendMode
  profile?: SpendProfileTag
  /** задача «Погружения» */
  taskId?: string
  /** участник: А1, П1.1, Дипи; снимок, сжатие */
  participant?: string
  /** уровень размышления запроса (для оценки резерва по средней) */
  effort?: string
}

/** Запись входит в общий бюджет: обычный чат и «Погружение» с общим профилем (и старые записи без метки). */
export function inSharedBudget(entry: SpendEntry): boolean {
  return !entry.profile || entry.profile === 'shared'
}

export function isImmersion(entry: SpendEntry): boolean {
  return entry.mode === 'immersion'
}

/** Слушатели новых записей: окна статистики и строки статуса обновляются сразу. */
const spendListeners: Array<(entry: SpendEntry) => void> = []
export function onSpend(cb: (entry: SpendEntry) => void): void {
  spendListeners.push(cb)
}

function dir(): string {
  const path = join(app.getPath('userData'), 'ledger')
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
  return path
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

export function recordSpend(entry: SpendEntry): void {
  try {
    const file = join(dir(), `${monthKey(new Date(entry.ts))}.jsonl`)
    writeFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' })
  } catch (err) {
    console.error('[ledger] cannot write', err)
  }
  for (const cb of spendListeners) {
    try {
      cb(entry)
    } catch (err) {
      console.error('[ledger] listener failed', err)
    }
  }
}

function readMonth(date: Date): SpendEntry[] {
  try {
    const file = join(dir(), `${monthKey(date)}.jsonl`)
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        // одна битая строка (например, после сбоя питания) не должна прятать весь месяц
        try {
          return JSON.parse(line) as SpendEntry
        } catch {
          return null
        }
      })
      .filter((entry): entry is SpendEntry => Boolean(entry) && Number.isFinite(entry!.costUsd))
  } catch {
    return []
  }
}

export interface PeriodTotals {
  cost: number
  requests: number
  tokensIn: number
  tokensOut: number
}

function emptyTotals(): PeriodTotals {
  return { cost: 0, requests: 0, tokensIn: 0, tokensOut: 0 }
}

/** Месяцы, файлы которых нужно прочитать, чтобы покрыть период с `since` до сейчас. */
function monthsSince(since: number): Date[] {
  const now = new Date()
  let from: Date
  if (since > 0) {
    // запас в один день: запись могла попасть в файл предыдущего месяца по локальному времени
    const s = new Date(since - 86_400_000)
    from = new Date(s.getFullYear(), s.getMonth(), 1)
  } else {
    // «за всё время»: начинаем с самого раннего файла леджера
    let earliest = new Date(now.getFullYear(), now.getMonth(), 1)
    try {
      for (const name of readdirSync(dir())) {
        const m = /^(\d{4})-(\d{2})\.jsonl$/.exec(name)
        if (!m) continue
        const d = new Date(Number(m[1]), Number(m[2]) - 1, 1)
        if (d < earliest) earliest = d
      }
    } catch {
      /* ignore */
    }
    from = earliest
  }
  const months: Date[] = []
  const cursor = new Date(from.getFullYear(), from.getMonth(), 1)
  const last = new Date(now.getFullYear(), now.getMonth(), 1)
  while (cursor <= last && months.length < 600) {
    months.push(new Date(cursor))
    cursor.setMonth(cursor.getMonth() + 1)
  }
  return months
}

export function entriesSince(since: number): SpendEntry[] {
  const all = monthsSince(since).flatMap((m) => readMonth(m))
  return all.filter((entry) => entry.ts >= since).sort((a, b) => a.ts - b.ts)
}

/**
 * Распределение запросов по дням недели и часам за последние `days` дней.
 * cells[weekday][hour], weekday: 0 = понедельник.
 */
export function hourlyHeatmap(days = 28): { cells: number[][]; costs: number[][]; max: number; days: number } {
  const cells = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  const costs = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  const since = dayStart() - (days - 1) * 86_400_000
  let max = 0
  for (const entry of entriesSince(since)) {
    const d = new Date(entry.ts)
    const weekday = (d.getDay() + 6) % 7
    const hour = d.getHours()
    cells[weekday][hour] += 1
    costs[weekday][hour] += entry.costUsd
    if (cells[weekday][hour] > max) max = cells[weekday][hour]
  }
  return { cells, costs, max, days }
}

export function totalsSince(since: number, filter?: (entry: SpendEntry) => boolean): PeriodTotals {
  const totals = emptyTotals()
  for (const entry of entriesSince(since)) {
    if (filter && !filter(entry)) continue
    totals.cost += entry.costUsd
    totals.requests += 1
    totals.tokensIn += entry.tokensIn
    totals.tokensOut += entry.tokensOut
  }
  totals.cost = Number(totals.cost.toFixed(6))
  return totals
}

export function dayStart(now = new Date()): number {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  return start.getTime()
}

export function weekStart(now = new Date()): number {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  const day = (start.getDay() + 6) % 7 // Monday = 0
  start.setDate(start.getDate() - day)
  return start.getTime()
}

export function monthStart(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
}

export interface SpendSummary {
  today: PeriodTotals
  week: PeriodTotals
  month: PeriodTotals
  all: PeriodTotals
}

export function summary(now = new Date()): SpendSummary {
  const todayStart = dayStart(now)
  const week = weekStart(now)
  const month = monthStart(now)
  const entries = entriesSince(0)
  const totals = (from: number): PeriodTotals => {
    const t = emptyTotals()
    for (const entry of entries) {
      if (entry.ts < from) continue
      t.cost += entry.costUsd
      t.requests += 1
      t.tokensIn += entry.tokensIn
      t.tokensOut += entry.tokensOut
    }
    t.cost = Number(t.cost.toFixed(6))
    return t
  }
  return { today: totals(todayStart), week: totals(week), month: totals(month), all: totals(0) }
}

/**
 * Расходы по режимам и бюджетам: каждая запись входит в общую сумму ровно один раз,
 * в «Погружение» — записи с mode=immersion, в общий бюджет — обычный чат и профиль shared
 * (старые записи без метки тоже), в свой бюджет — профиль own, в «без лимита» — none.
 */
export function modeBreakdown(now = new Date()): Record<'all' | 'immersion' | 'shared' | 'own' | 'none', { today: number; week: number; total: number; requests: number }> {
  const today = dayStart(now)
  const week = weekStart(now)
  const rows = { all: 0, immersion: 0, shared: 0, own: 0, none: 0 } as const
  const out = Object.fromEntries(Object.keys(rows).map((k) => [k, { today: 0, week: 0, total: 0, requests: 0 }])) as Record<keyof typeof rows, { today: number; week: number; total: number; requests: number }>
  for (const entry of entriesSince(0)) {
    const keys: Array<keyof typeof rows> = ['all']
    if (isImmersion(entry)) keys.push('immersion')
    if (inSharedBudget(entry)) keys.push('shared')
    else if (entry.profile === 'own') keys.push('own')
    else if (entry.profile === 'none') keys.push('none')
    for (const k of keys) {
      const row = out[k]
      row.total += entry.costUsd
      row.requests += 1
      if (entry.ts >= today) row.today += entry.costUsd
      if (entry.ts >= week) row.week += entry.costUsd
    }
  }
  for (const row of Object.values(out)) {
    row.today = Number(row.today.toFixed(6))
    row.week = Number(row.week.toFixed(6))
    row.total = Number(row.total.toFixed(6))
  }
  return out
}

export function byModel(since: number): Array<{ model: string; cost: number; requests: number }> {
  const map = new Map<string, { model: string; cost: number; requests: number }>()
  for (const entry of entriesSince(since)) {
    const row = map.get(entry.model) ?? { model: entry.model, cost: 0, requests: 0 }
    row.cost = Number((row.cost + entry.costUsd).toFixed(6))
    row.requests += 1
    map.set(entry.model, row)
  }
  return Array.from(map.values()).sort((a, b) => b.cost - a.cost)
}

export function recent(n = 5): SpendEntry[] {
  return entriesSince(0).slice(-n).reverse()
}

export interface DailyTotal {
  date: string
  cost: number
  requests: number
}

export function dailyTotals(days = 14): DailyTotal[] {
  const entries = entriesSince(0)
  const now = new Date()
  const out: DailyTotal[] = []
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const start = day.getTime()
    const end = start + 86_400_000
    let cost = 0
    let requests = 0
    for (const entry of entries) {
      if (entry.ts >= start && entry.ts < end) {
        cost += entry.costUsd
        requests += 1
      }
    }
    out.push({
      date: `${String(day.getDate()).padStart(2, '0')}.${String(day.getMonth() + 1).padStart(2, '0')}`,
      cost: Number(cost.toFixed(6)),
      requests
    })
  }
  return out
}

export function exportCsv(filePath: string): number {
  const entries = entriesSince(0)
  const header = 'ts,iso,model,kind,label,mode,profile,task,participant,tokens_in,tokens_out,cache_hit,cost_usd'
  const cell = (value: unknown): string => {
    const text = String(value ?? '')
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const lines = entries.map((entry) =>
    [
      entry.ts,
      new Date(entry.ts).toISOString(),
      cell(entry.model),
      cell(entry.kind),
      cell(entry.label ?? ''),
      cell(entry.mode ?? 'chat'),
      cell(entry.profile ?? (entry.mode === 'immersion' ? '' : 'shared')),
      cell(entry.taskId ?? ''),
      cell(entry.participant ?? ''),
      entry.tokensIn,
      entry.tokensOut,
      entry.cacheHit,
      entry.costUsd
    ].join(',')
  )
  writeCsv(filePath, [header, ...lines].join('\n'))
  return entries.length
}

function writeCsv(filePath: string, content: string): void {
  writeFileSync(filePath, content, 'utf8')
}
