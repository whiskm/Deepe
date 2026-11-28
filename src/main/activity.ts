import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface DayActivity {
  awakeMs: number
  pilotMs: number
  wakeups: number
  /** время на экране по часам суток, мс (24 значения) */
  hours?: number[]
}

interface ActivityFile {
  days: Record<string, DayActivity>
}

const KEEP_DAYS = 400

let data: ActivityFile = { days: {} }
let loaded = false
let awakeSince: number | null = null
let pilotSince: number | null = null
let flushTimer: NodeJS.Timeout | null = null

function dayKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function filePath(): string {
  return join(app.getPath('userData'), 'activity.json')
}

function load(): void {
  if (loaded) return
  loaded = true
  try {
    if (existsSync(filePath())) {
      const parsed = JSON.parse(readFileSync(filePath(), 'utf8').replace(/^﻿/, '')) as ActivityFile
      if (parsed && typeof parsed === 'object' && parsed.days) data = parsed
    }
  } catch (err) {
    console.error('[activity] load failed', err)
  }
}

function dayOf(date: Date): DayActivity {
  load()
  const key = dayKey(date)
  if (!data.days[key]) data.days[key] = { awakeMs: 0, pilotMs: 0, wakeups: 0 }
  return data.days[key]
}

/**
 * Раскладывает интервал по дням и часам: раньше всё время сна-бодрствования
 * записывалось в день засыпания, даже если Дипи не спала с вечера.
 */
function addInterval(from: number, to: number, field: 'awakeMs' | 'pilotMs'): void {
  let cursor = from
  while (cursor < to) {
    const date = new Date(cursor)
    const hourEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours() + 1).getTime()
    const end = Math.min(to, hourEnd)
    const day = dayOf(date)
    day[field] += end - cursor
    if (field === 'awakeMs') {
      if (!day.hours || day.hours.length !== 24) day.hours = new Array<number>(24).fill(0)
      day.hours[date.getHours()] += end - cursor
    }
    cursor = end
  }
}

function prune(): void {
  const keys = Object.keys(data.days).sort()
  for (const key of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete data.days[key]
}

export function persist(): void {
  try {
    load()
    // текущие открытые интервалы тоже сохраняем, чтобы падение не стирало день
    const now = Date.now()
    if (awakeSince !== null) {
      addInterval(awakeSince, now, 'awakeMs')
      awakeSince = now
    }
    if (pilotSince !== null) {
      addInterval(pilotSince, now, 'pilotMs')
      pilotSince = now
    }
    prune()
    mkdirSync(dirname(filePath()), { recursive: true })
    writeFileSync(filePath(), JSON.stringify(data, null, 2), 'utf8')
  } catch (err) {
    console.error('[activity] persist failed', err)
  }
}

function ensureFlushTimer(): void {
  if (flushTimer) return
  flushTimer = setInterval(() => {
    if (awakeSince !== null || pilotSince !== null) persist()
  }, 5 * 60_000)
  flushTimer.unref?.()
}

export function wakeUp(): void {
  load()
  ensureFlushTimer()
  if (awakeSince === null) {
    awakeSince = Date.now()
    dayOf(new Date()).wakeups += 1
  }
}

export function fallAsleep(): void {
  load()
  if (awakeSince !== null) {
    addInterval(awakeSince, Date.now(), 'awakeMs')
    awakeSince = null
  }
  persist()
}

export function pilotStart(): void {
  load()
  ensureFlushTimer()
  if (pilotSince === null) pilotSince = Date.now()
}

export function pilotStop(): void {
  load()
  if (pilotSince !== null) {
    addInterval(pilotSince, Date.now(), 'pilotMs')
    pilotSince = null
  }
  persist()
}

export interface ActivityStats {
  awakeMs: number
  pilotMs: number
  wakeups: number
}

export function stats(): ActivityStats {
  load()
  const current = dayOf(new Date())
  const awake = current.awakeMs + (awakeSince !== null ? Date.now() - Math.max(awakeSince, startOfToday()) : 0)
  const pilot = current.pilotMs + (pilotSince !== null ? Date.now() - Math.max(pilotSince, startOfToday()) : 0)
  return { awakeMs: awake, pilotMs: pilot, wakeups: current.wakeups }
}

function startOfToday(): number {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
}

/** Среднее время на экране по часам суток за последние `days` дней, мс. */
export function hourly(days = 28): number[] {
  load()
  const totals = new Array<number>(24).fill(0)
  const now = new Date()
  for (let i = 0; i < days; i++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const day = data.days[dayKey(date)]
    if (day?.hours) for (let h = 0; h < 24; h++) totals[h] += day.hours[h] ?? 0
  }
  if (awakeSince !== null) {
    // незакрытый интервал: добавляем вручную, не трогая сохранённые данные
    let cursor = Math.max(awakeSince, now.getTime() - days * 86_400_000)
    const end = now.getTime()
    while (cursor < end) {
      const d = new Date(cursor)
      const hourEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime()
      totals[d.getHours()] += Math.min(end, hourEnd) - cursor
      cursor = Math.min(end, hourEnd)
    }
  }
  return totals.map((ms) => Math.round(ms / days))
}

