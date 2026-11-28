import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface DayActivity {
  awakeMs: number
  pilotMs: number
  wakeups: number
}

interface ActivityFile {
  days: Record<string, DayActivity>
}

let data: ActivityFile = { days: {} }
let loaded = false
let awakeSince: number | null = null
let pilotSince: number | null = null

function todayKey(date = new Date()): string {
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
      const parsed = JSON.parse(readFileSync(filePath(), 'utf8').replace(/^\uFEFF/, '')) as ActivityFile
      if (parsed && typeof parsed === 'object' && parsed.days) data = parsed
    }
  } catch (err) {
    console.error('[activity] load failed', err)
  }
}

function day(): DayActivity {
  load()
  const key = todayKey()
  if (!data.days[key]) data.days[key] = { awakeMs: 0, pilotMs: 0, wakeups: 0 }
  return data.days[key]
}

export function persist(): void {
  try {
    load()
    mkdirSync(dirname(filePath()), { recursive: true })
    writeFileSync(filePath(), JSON.stringify(data, null, 2), 'utf8')
  } catch (err) {
    console.error('[activity] persist failed', err)
  }
}

export function wakeUp(): void {
  load()
  if (awakeSince === null) {
    awakeSince = Date.now()
    day().wakeups += 1
  }
}

export function fallAsleep(): void {
  load()
  if (awakeSince !== null) {
    day().awakeMs += Date.now() - awakeSince
    awakeSince = null
  }
  persist()
}

export function pilotStart(): void {
  load()
  if (pilotSince === null) pilotSince = Date.now()
}

export function pilotStop(): void {
  load()
  if (pilotSince !== null) {
    day().pilotMs += Date.now() - pilotSince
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
  const current = day()
  const awake = current.awakeMs + (awakeSince !== null ? Date.now() - awakeSince : 0)
  const pilot = current.pilotMs + (pilotSince !== null ? Date.now() - pilotSince : 0)
  return { awakeMs: awake, pilotMs: pilot, wakeups: current.wakeups }
}
