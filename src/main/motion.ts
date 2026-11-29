import { BrowserWindow, screen } from 'electron'
import type { Pace, Target } from '../shared/abilities'

/**
 * Ходьба и бег: окно персонажа едет по экрану, рендерер в это время играет walk/run.
 * Скорость считается в ширинах окна в секунду, поэтому на любом масштабе шаги выглядят одинаково.
 */

/** Ширин окна в секунду. */
const SPEED: Record<Pace, number> = { walk: 0.5, run: 1.45 }

/** Сколько ширин окна проходит прогулка «куда-нибудь» (Настройки → Прогулки → Как далеко уходить). */
export const WANDER_DISTANCE: Record<string, [number, number]> = { near: [0.6, 1.4], medium: [0.9, 2.6], far: [2.2, 6] }
/** Дольше этого одна прогулка не длится: дальние цели проходятся быстрее. */
const MAX_MS = 20_000
/** Разгон и торможение, мс. */
const EASE_MS = 260
const TICK_MS = 16

/** То же, что WalkState в shared/api: что сообщаем окну персонажа. */
export interface WalkInfo {
  active: boolean
  pace?: Pace
  /** -1 влево, 1 вправо */
  dir?: -1 | 1
}

export type StopReason = 'arrived' | 'stopped' | 'drag' | 'sleep' | 'hide' | 'pilot' | 'gone'

interface Walk {
  win: BrowserWindow
  from: { x: number; y: number }
  to: { x: number; y: number }
  pace: Pace
  startedAt: number
  ms: number
  timer: NodeJS.Timeout
  onEnd: (reason: StopReason) => void
}

let current: Walk | null = null

export function isWalking(): boolean {
  return current !== null
}

/** Где окну можно стоять: почти целиком на рабочей области монитора (без панели задач). */
export function walkArea(display: Electron.Display, width: number, height: number): { minX: number; maxX: number; minY: number; maxY: number } {
  const wa = display.workArea
  return {
    minX: wa.x - Math.round(width * 0.12),
    maxX: wa.x + wa.width - Math.round(width * 0.88),
    minY: wa.y - Math.round(height * 0.08),
    maxY: wa.y + wa.height - height
  }
}

function clampTo(area: ReturnType<typeof walkArea>, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round(Math.min(Math.max(x, area.minX), area.maxX)),
    y: Math.round(Math.min(Math.max(y, area.minY), area.maxY))
  }
}

/**
 * Точка назначения окна для цели. Для left/right — несколько шагов в сторону,
 * для random — короткая прогулка туда, где больше места.
 */
export function targetPoint(
  target: Target,
  bounds: Electron.Rectangle,
  display: Electron.Display,
  cursor?: Electron.Point,
  wander: [number, number] = WANDER_DISTANCE.medium
): { x: number; y: number } {
  const { width: w, height: h } = bounds
  const area = walkArea(display, w, h)
  const step = w * 2.2
  const cx = (area.minX + area.maxX) / 2
  const cy = (area.minY + area.maxY) / 2
  switch (target) {
    case 'left':
      return clampTo(area, bounds.x - step, bounds.y)
    case 'right':
      return clampTo(area, bounds.x + step, bounds.y)
    case 'left-edge':
      return clampTo(area, area.minX, bounds.y)
    case 'right-edge':
      return clampTo(area, area.maxX, bounds.y)
    case 'center':
      return clampTo(area, cx, cy)
    case 'bottom-left':
      return clampTo(area, area.minX, area.maxY)
    case 'bottom-right':
    case 'home':
      return clampTo(area, area.maxX - 24, area.maxY - 8)
    case 'top-left':
      return clampTo(area, area.minX, area.minY)
    case 'top-right':
      return clampTo(area, area.maxX, area.minY)
    case 'cursor': {
      // встаём рядом с курсором, а не на него: со стороны, откуда пришли
      const c = cursor ?? screen.getCursorScreenPoint()
      const side = c.x >= bounds.x + w / 2 ? -1 : 1
      return clampTo(area, c.x - w / 2 + side * w * 0.55, c.y - h * 0.55)
    }
    case 'random':
    default: {
      const roomLeft = bounds.x - area.minX
      const roomRight = area.maxX - bounds.x
      const dir = roomRight + roomLeft === 0 ? 1 : Math.random() * (roomLeft + roomRight) < roomRight ? 1 : -1
      const distance = w * (wander[0] + Math.random() * (wander[1] - wander[0]))
      return clampTo(area, bounds.x + dir * distance, bounds.y)
    }
  }
}

function send(win: BrowserWindow, info: WalkInfo): void {
  if (!win.isDestroyed()) win.webContents.send('chibi:walk', info)
}

function ease(elapsed: number, total: number): number {
  // плавный разгон и торможение, середина пути с постоянной скоростью
  if (total <= 0) return 1
  const e = Math.min(EASE_MS, total / 3)
  const v = 1 / (total - e)
  if (elapsed <= 0) return 0
  if (elapsed >= total) return 1
  if (elapsed < e) return (v * elapsed * elapsed) / (2 * e)
  if (elapsed > total - e) {
    const left = total - elapsed
    return 1 - (v * left * left) / (2 * e)
  }
  return v * (elapsed - e / 2)
}

/**
 * Идти к точке. Возвращает длительность прогулки в мс (0 — уже на месте).
 * onEnd вызывается один раз: дошла, остановили, взяли мышкой и т.д.
 */
export function walkTo(win: BrowserWindow, to: { x: number; y: number }, pace: Pace, onEnd: (reason: StopReason) => void, speedFactor = 1): number {
  stopWalk('stopped')
  const b = win.getBounds()
  const dist = Math.hypot(to.x - b.x, to.y - b.y)
  if (dist < 4) {
    onEnd('arrived')
    return 0
  }
  const speed = SPEED[pace] * b.width * Math.min(2, Math.max(0.5, speedFactor || 1))
  const ms = Math.round(Math.min(MAX_MS, (dist / speed) * 1000 + EASE_MS))
  const dir: -1 | 1 = to.x < b.x ? -1 : 1
  const walk: Walk = {
    win,
    from: { x: b.x, y: b.y },
    to,
    pace,
    startedAt: Date.now(),
    ms,
    onEnd,
    timer: setInterval(() => tick(), TICK_MS)
  }
  current = walk
  send(win, { active: true, pace, dir })
  return ms
}

function tick(): void {
  const walk = current
  if (!walk) return
  if (walk.win.isDestroyed() || !walk.win.isVisible()) {
    stopWalk('gone')
    return
  }
  const k = ease(Date.now() - walk.startedAt, walk.ms)
  const x = Math.round(walk.from.x + (walk.to.x - walk.from.x) * k)
  const y = Math.round(walk.from.y + (walk.to.y - walk.from.y) * k)
  const b = walk.win.getBounds()
  if (x !== b.x || y !== b.y) walk.win.setPosition(x, y)
  if (k >= 1) stopWalk('arrived')
}

/** Остановиться. Безопасно вызывать, когда никто не идёт. */
export function stopWalk(reason: StopReason): void {
  const walk = current
  if (!walk) return
  current = null
  clearInterval(walk.timer)
  send(walk.win, { active: false })
  walk.onEnd(reason)
}
