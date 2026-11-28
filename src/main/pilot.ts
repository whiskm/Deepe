import { BrowserWindow, screen } from 'electron'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { get } from './settings'
import { input } from './input'
import { pilotStart, pilotStop } from './activity'

export interface PilotState {
  active: boolean
  reason?: string
}

let active = false
let watchdog: NodeJS.Timeout | null = null
let shield: BrowserWindow | null = null

type StateListener = (state: PilotState) => void
const listeners: StateListener[] = []

export function onPilotChange(cb: StateListener): void {
  listeners.push(cb)
}

export function isPilotActive(): boolean {
  return active
}

function notify(state: PilotState): void {
  for (const cb of listeners) cb(state)
}

function logPilot(entry: Record<string, unknown>): void {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'pilot.log'), `${JSON.stringify({ ts: Date.now(), ...entry })}\n`, 'utf8')
  } catch {
    /* ignore */
  }
}

function setShieldWindow(win: BrowserWindow | null): void {
  shield = win
}

export function attachShield(win: BrowserWindow): void {
  setShieldWindow(win)
}

function autoReturnMs(): number {
  return Math.max(10, Number(get<number>('agent.autoReturnSec') ?? 60)) * 1000
}

export function touchWatchdog(): void {
  if (!active) return
  if (watchdog) clearTimeout(watchdog)
  watchdog = setTimeout(() => exitPilot('timeout'), autoReturnMs())
}

export async function enterPilot(reason = 'agent'): Promise<boolean> {
  if (active) {
    touchWatchdog()
    return true
  }
  const ok = await input.start()
  if (!ok) {
    logPilot({ event: 'enter-failed', reason })
    return false
  }
  await input.block(true)
  active = true
  touchWatchdog()

  if (shield && !shield.isDestroyed()) {
    const display = screen.getPrimaryDisplay()
    shield.setBounds(display.bounds)
    shield.showInactive()
    shield.webContents.send('shield:state', { active: true })
  }

  input.onEvent((event) => {
    if (event.event === 'tab' && active) exitPilot('tab')
  })

  logPilot({ event: 'enter', reason })
  pilotStart()
  notify({ active: true, reason })
  return true
}

export function exitPilot(reason = 'user'): void {
  if (!active) return
  active = false
  if (watchdog) {
    clearTimeout(watchdog)
    watchdog = null
  }
  input.block(false).catch(() => undefined)
  if (shield && !shield.isDestroyed()) {
    shield.hide()
    shield.webContents.send('shield:state', { active: false })
  }
  logPilot({ event: 'exit', reason })
  pilotStop()
  notify({ active: false, reason })
}

export function togglePilot(): void {
  if (active) exitPilot('toggle')
  else void enterPilot('toggle')
}

export function shutdownPilot(): void {
  exitPilot('shutdown')
  input.stop()
}
