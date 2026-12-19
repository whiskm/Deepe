/**
 * «Экономия»: счётчик сэкономленного. Лежит отдельно от ledger (траты не меняются):
 * userData/economy/stats.json — сегодня, этот месяц и всего; по каждой мере отдельно.
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addToBucket, emptyBucket, type EconomyBucket, type EconomySaved } from './economy'

export interface EconomyStats {
  /** день и месяц, к которым относятся today и thisMonth (YYYY-MM-DD, YYYY-MM) */
  day: string
  month: string
  today: EconomyBucket
  thisMonth: EconomyBucket
  total: EconomyBucket
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function dir(): string {
  const path = join(app.getPath('userData'), 'economy')
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
  return path
}

function file(): string {
  return join(dir(), 'stats.json')
}

function bucketFrom(raw: unknown): EconomyBucket {
  const b = emptyBucket()
  if (!raw || typeof raw !== 'object') return b
  const r = raw as Partial<EconomyBucket>
  b.savedChars = Math.max(0, Number(r.savedChars) || 0)
  b.savedUsd = Math.max(0, Number(r.savedUsd) || 0)
  b.requests = Math.max(0, Number(r.requests) || 0)
  if (r.by && typeof r.by === 'object') {
    for (const k of Object.keys(b.by) as Array<keyof EconomySaved>) b.by[k] = Math.max(0, Number((r.by as Partial<EconomySaved>)[k]) || 0)
  }
  if (r.models && typeof r.models === 'object') {
    for (const [k, v] of Object.entries(r.models)) if (Number.isFinite(Number(v))) b.models[k] = Math.max(0, Math.round(Number(v)))
  }
  return b
}

/** Свежие счётчики: день и месяц сдвинулись — старое обнуляется (в «всего» остаётся). */
function rolled(st: EconomyStats, at: Date): EconomyStats {
  const day = dayKey(at)
  const month = monthKey(at)
  return {
    day,
    month,
    today: st.day === day ? st.today : emptyBucket(),
    thisMonth: st.month === month ? st.thisMonth : emptyBucket(),
    total: st.total
  }
}

let cache: EconomyStats | null = null

export function readEconomyStats(at = new Date()): EconomyStats {
  if (!cache) {
    let raw: Partial<EconomyStats> = {}
    try {
      if (existsSync(file())) raw = JSON.parse(readFileSync(file(), 'utf8')) as Partial<EconomyStats>
    } catch {
      raw = {}
    }
    cache = {
      day: String(raw.day ?? ''),
      month: String(raw.month ?? ''),
      today: bucketFrom(raw.today),
      thisMonth: bucketFrom(raw.thisMonth),
      total: bucketFrom(raw.total)
    }
  }
  cache = rolled(cache, at)
  return cache
}

/** Записать один запрос к модели: сэкономленные символы по мерам и модель. */
export function recordEconomy(saved: Partial<EconomySaved>, model: string, at = new Date()): void {
  const st = readEconomyStats(at)
  const name = model || 'deepseek-flash'
  const next: EconomyStats = {
    ...st,
    today: addToBucket(st.today, saved, name, at),
    thisMonth: addToBucket(st.thisMonth, saved, name, at),
    total: addToBucket(st.total, saved, name, at)
  }
  cache = next
  try {
    writeFileSync(file(), JSON.stringify(next), 'utf8')
  } catch (err) {
    console.error('[economy] cannot write stats', err)
  }
}

export function resetEconomyStats(at = new Date()): EconomyStats {
  cache = { day: dayKey(at), month: monthKey(at), today: emptyBucket(), thisMonth: emptyBucket(), total: emptyBucket() }
  try {
    writeFileSync(file(), JSON.stringify(cache), 'utf8')
  } catch (err) {
    console.error('[economy] cannot write stats', err)
  }
  return cache
}
