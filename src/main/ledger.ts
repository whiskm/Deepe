import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type SpendKind = 'chat' | 'vision' | 'tool'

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
}

function readMonth(date: Date): SpendEntry[] {
  try {
    const file = join(dir(), `${monthKey(date)}.jsonl`)
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SpendEntry)
      .filter((entry) => Number.isFinite(entry.costUsd))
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

export function entriesSince(since: number): SpendEntry[] {
  const now = new Date()
  const months: Date[] = [new Date(now.getFullYear(), now.getMonth(), 1)]
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  months.push(prev)
  const all = months.flatMap((m) => readMonth(m))
  return all.filter((entry) => entry.ts >= since).sort((a, b) => a.ts - b.ts)
}

export function totalsSince(since: number): PeriodTotals {
  const totals = emptyTotals()
  for (const entry of entriesSince(since)) {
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
      date: `${String(day.getMonth() + 1).padStart(2, '0')}.${String(day.getDate()).padStart(2, '0')}`,
      cost: Number(cost.toFixed(6)),
      requests
    })
  }
  return out
}

export function exportCsv(filePath: string): number {
  const entries = entriesSince(0)
  const header = 'ts,iso,model,kind,tokens_in,tokens_out,cache_hit,cost_usd'
  const lines = entries.map((entry) =>
    [
      entry.ts,
      new Date(entry.ts).toISOString(),
      entry.model,
      entry.kind,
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
