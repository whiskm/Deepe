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
  /** TAB во время задачи: ввод отпущен, задача ждёт «Продолжить» */
  paused?: boolean
}

let active = false
let entering: Promise<boolean> | null = null
let watchdog: NodeJS.Timeout | null = null
let shield: BrowserWindow | null = null
let helperListenerAttached = false
/** Когда пользователь сам забрал управление (TAB, хоткей, кнопка). Агент не должен перехватывать его обратно. */
let reclaimedAt = 0
/** Идёт задача чата: TAB в это время ставит паузу, а не забирает управление насовсем. */
let taskRunning = false
/** Когда началась пауза по TAB. 0: паузы нет. */
let pausedAt = 0
/** Когда началась последняя пауза, даже уже законченная. 0: пауз ещё не было. */
let lastPauseAt = 0
/** Чат закрывает карточку паузы: хоткей управления ПК во время паузы значит «Продолжить». */
let resumeHandler: (() => void) | null = null

const USER_REASONS = new Set(['tab', 'panic', 'user', 'toggle'])

type StateListener = (state: PilotState) => void
const listeners: StateListener[] = []
let panicHandler: (() => void) | null = null

export function onPilotChange(cb: StateListener): void {
  listeners.push(cb)
}

/** Вызывается, когда helper поймал аварийную комбинацию во время блокировки ввода. */
export function onPanic(cb: () => void): void {
  panicHandler = cb
}

export function isPilotActive(): boolean {
  return active
}

/** true, если пользователь вернул себе управление после момента `since`. */
export function reclaimedSince(since: number): boolean {
  return reclaimedAt >= since
}

/** Задача чата началась или закончилась. Конец задачи снимает паузу. */
export function setPilotTask(running: boolean): void {
  taskRunning = running
  if (!running) endPause(false, 'turn-end')
}

export function isPilotPaused(): boolean {
  return pausedAt > 0
}

/** true, если пауза по TAB идёт и началась после `since`. */
export function pausedSince(since: number): boolean {
  return pausedAt > 0 && pausedAt >= since
}

/**
 * true, если после `since` была пауза по TAB, идёт она ещё или уже решена. Действие, которое TAB прервал,
 * возвращается позже события TAB (helper ещё проверяет реакцию экрана), и пользователь мог успеть ответить.
 */
export function pauseBegunSince(since: number): boolean {
  return lastPauseAt > 0 && lastPauseAt >= since
}

export function onResumeRequest(cb: () => void): void {
  resumeHandler = cb
}

/**
 * Пауза закончилась. resumed: пользователь нажал «Продолжить», следующий инструмент снова включит режим.
 * Иначе управление в этой задаче закончено так же, как раньше после TAB.
 */
export function endPause(resumed: boolean, reason = resumed ? 'resume' : 'pause-stop'): void {
  if (pausedAt === 0) return
  pausedAt = 0
  if (!resumed) reclaimedAt = Date.now()
  logPilot({ event: 'pause-end', reason })
  notify({ active: false, reason, paused: false })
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

export function attachShield(win: BrowserWindow): void {
  shield = win
}

/** Рамка управления ПК создаётся при входе в режим и закрывается через минуту после выхода. */
let shieldFactory: (() => BrowserWindow) | null = null
let shieldRelease: NodeJS.Timeout | null = null
const SHIELD_RELEASE_MS = 60_000

export function setShieldFactory(factory: () => BrowserWindow): void {
  shieldFactory = factory
}

function autoReturnMs(): number {
  return Math.max(10, Number(get<number>('agent.autoReturnSec') ?? 60)) * 1000
}

export function touchWatchdog(): void {
  if (!active) return
  if (watchdog) clearTimeout(watchdog)
  watchdog = setTimeout(() => exitPilot('timeout'), autoReturnMs())
}

function attachHelperListener(): void {
  if (helperListenerAttached) return
  helperListenerAttached = true
  input.onEvent((event) => {
    if (!active) return
    if (event.event === 'tab') exitPilot(taskRunning ? 'pause' : 'tab')
    else if (event.event === 'panic') {
      exitPilot('panic')
      panicHandler?.()
    }
  })
  input.onExit(() => {
    // helper упал или закрыт: блокировки больше нет, значит и режим управления закончился
    if (active) exitPilot('helper-exit')
  })
}

function showShield(): void {
  if (shieldRelease) clearTimeout(shieldRelease)
  shieldRelease = null
  if ((!shield || shield.isDestroyed()) && shieldFactory) shield = shieldFactory()
  if (!shield || shield.isDestroyed()) return
  // щит закрывает все мониторы: прямоугольник, охватывающий их целиком
  const displays = screen.getAllDisplays()
  const left = Math.min(...displays.map((d) => d.bounds.x))
  const top = Math.min(...displays.map((d) => d.bounds.y))
  const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width))
  const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height))
  shield.setBounds({ x: left, y: top, width: right - left, height: bottom - top })
  // щит не должен ловить клики, в том числе синтетические: прозрачность для мыши ставим при каждом показе
  shield.setIgnoreMouseEvents(true)
  shield.showInactive()
  shield.setAlwaysOnTop(true, 'screen-saver')
  shield.webContents.send('shield:state', { active: true })
}

export async function enterPilot(reason = 'agent'): Promise<boolean> {
  if (pausedAt > 0) {
    // пауза: агент ждёт «Продолжить», команда пользователя и есть «Продолжить»
    if (reason !== 'agent') resumeHandler?.()
    return false
  }
  if (active) {
    touchWatchdog()
    return true
  }
  if (entering) return entering
  entering = (async () => {
    attachHelperListener()
    const ok = await input.start()
    if (!ok) {
      logPilot({ event: 'enter-failed', reason })
      return false
    }
    input.setPanic(String(get<string>('hotkeys.panic') ?? ''))
    const blocked = await input.block(true)
    if (!blocked.ok) {
      // хуки не встали (антивирус, политика) или helper старый: пользователь сможет мешать мышью и клавиатурой
      logPilot({ event: 'block-failed', reason, result: blocked.result })
      console.warn('[pilot] input block not confirmed:', blocked.result?.reason)
    }
    active = true
    touchWatchdog()
    showShield()
    logPilot({ event: 'enter', reason })
    pilotStart()
    notify({ active: true, reason })
    return true
  })().finally(() => {
    entering = null
  })
  return entering
}

export function exitPilot(reason = 'user'): void {
  if (!active) return
  active = false
  if (USER_REASONS.has(reason)) reclaimedAt = Date.now()
  // TAB во время задачи: ввод отпущен, задача ждёт решения пользователя (карточка в чате)
  if (reason === 'pause') pausedAt = lastPauseAt = Date.now()
  if (watchdog) {
    clearTimeout(watchdog)
    watchdog = null
  }
  input.block(false).catch(() => undefined)
  if (shield && !shield.isDestroyed()) {
    shield.hide()
    shield.webContents.send('shield:state', { active: false })
    if (shieldRelease) clearTimeout(shieldRelease)
    shieldRelease = setTimeout(() => {
      shieldRelease = null
      if (!active && shield && !shield.isDestroyed()) shield.destroy()
      if (!active) shield = null
    }, SHIELD_RELEASE_MS)
  }
  logPilot({ event: 'exit', reason })
  pilotStop()
  notify({ active: false, reason, paused: pausedAt > 0 })
}

/** Выполнить действие со спрятанным щитом (клик попал в окно Deepe). Щит возвращается, если pilot ещё идёт. */
export async function withShieldHidden<T>(fn: () => Promise<T>): Promise<T> {
  const visible = Boolean(shield && !shield.isDestroyed() && shield.isVisible())
  if (visible) shield!.hide()
  try {
    if (visible) await new Promise((resolve) => setTimeout(resolve, 80))
    return await fn()
  } finally {
    if (visible && active) showShield()
  }
}

export function togglePilot(): void {
  if (pausedAt > 0) resumeHandler?.()
  else if (active) exitPilot('toggle')
  else void enterPilot('toggle')
}

export function shutdownPilot(): void {
  exitPilot('shutdown')
  input.stop()
}
