import { BrowserWindow, screen } from 'electron'
import type { Pace, Target } from '../shared/abilities'
import { boxOf, px, roomFor } from '../shared/layout'

/**
 * Ходьба и бег: окно персонажа едет по экрану, рендерер в это время играет walk/run.
 *
 * Скорость задаёт плеер: он знает длину шага и присылает walkVelocity() (px/с) через
 * chibi:walk-speed. Окно едет ровно с этой скоростью, поэтому ноги не скользят, а пока Дипи
 * трогается с места или разворачивается (скорость 0), окно стоит.
 * Если плеер скорость не прислал (запасная картинка без WebGL), окно едет со скоростью SPEED.
 */

/** Ширин рамки Дипи в секунду при шаге 1×: столько же даёт плеер с текущими кадрами ходьбы. */
const SPEED: Record<Pace, number> = { walk: 0.47, run: 0.83 }
/** Сколько ждать первую скорость от плеера, прежде чем ехать со SPEED. */
const WAIT_MS = 1500
/** Быстрее этого шаг не ускоряем, даже если цель далеко. */
const MAX_RATE = 2.6

/** Сколько ширин окна проходит прогулка «куда-нибудь» (Настройки → Прогулки → Как далеко уходить). */
export const WANDER_DISTANCE: Record<string, [number, number]> = { near: [0.6, 1.4], medium: [0.9, 2.6], far: [2.2, 6] }
/** Дольше этого одна прогулка не длится: дальние цели проходятся быстрее. */
const MAX_MS = 20_000
/** Сколько обычно занимает «тронуться с места» в плеере, мс: для оценки длительности. */
const START_MS = 300
const TICK_MS = 16

/** То же, что WalkState в shared/api: что сообщаем окну персонажа. */
export interface WalkInfo {
  active: boolean
  pace?: Pace
  /** -1 влево, 1 вправо */
  dir?: -1 | 1
  /** множитель скорости шага: настройка «Скорость ходьбы» и ускорение на дальних прогулках */
  rate?: number
}

export type StopReason = 'arrived' | 'stopped' | 'drag' | 'sleep' | 'hide' | 'pilot' | 'gone'

interface Walk {
  win: BrowserWindow
  from: { x: number; y: number }
  to: { x: number; y: number }
  pace: Pace
  /** длина пути для скорости: по горизонтали, чтобы шаг совпадал с движением окна */
  span: number
  /** пройденная доля пути, 0…1 */
  k: number
  /** px/с от плеера; null — ещё не прислал */
  speed: number | null
  fallback: number
  waitUntil: number
  last: number
  timer: NodeJS.Timeout
  onEnd: (reason: StopReason) => void
}

let current: Walk | null = null

export function isWalking(): boolean {
  return current !== null
}

/** Где может стоять рамка Дипи (width × height — её размер): почти целиком на рабочей области монитора. */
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
    x: px(Math.min(Math.max(x, area.minX), area.maxX)),
    y: px(Math.min(Math.max(y, area.minY), area.maxY))
  }
}

/**
 * Точка назначения окна персонажа (bounds — его границы) для цели. Для left/right — несколько шагов в сторону,
 * для random — короткая прогулка туда, где больше места. Считается по рамке Дипи, окно сдвигается вместе с ней.
 */
export function targetPoint(
  target: Target,
  win: Electron.Rectangle,
  display: Electron.Display,
  cursor?: Electron.Point,
  wander: [number, number] = WANDER_DISTANCE.medium
): { x: number; y: number } {
  const r = roomFor(win.width, win.height)
  const p = boxTarget(target, boxOf(win), display, cursor, wander)
  return { x: px(p.x - r.left), y: px(p.y - r.top) }
}

function boxTarget(
  target: Target,
  bounds: Electron.Rectangle,
  display: Electron.Display,
  cursor: Electron.Point | undefined,
  wander: [number, number]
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
  // по горизонтали окно едет со скоростью шага; почти вертикальный путь идём как по диагонали
  const span = Math.max(Math.abs(to.x - b.x), dist * 0.8)
  let rate = Math.min(2, Math.max(0.5, speedFactor || 1))
  const boxW = boxOf(b).width
  const expected = SPEED[pace] * boxW * rate
  // дальняя цель: шагаем чаще, чтобы уложиться в MAX_MS
  const plain = (span / expected) * 1000 + START_MS
  if (plain > MAX_MS) rate = Math.min(MAX_RATE, rate * (plain / MAX_MS))
  const fallback = SPEED[pace] * boxW * rate
  const ms = Math.round((span / fallback) * 1000 + START_MS)
  const dir: -1 | 1 = to.x < b.x ? -1 : 1
  const now = Date.now()
  const walk: Walk = {
    win,
    from: { x: b.x, y: b.y },
    to,
    pace,
    span,
    k: 0,
    speed: null,
    fallback,
    waitUntil: now + WAIT_MS,
    last: now,
    onEnd,
    timer: setInterval(() => tick(), TICK_MS)
  }
  current = walk
  send(win, { active: true, pace, dir, rate: Math.round(rate * 100) / 100 })
  return ms
}

/**
 * Скорость от плеера (px/с, со знаком). supported=false — плеер ходить не умеет
 * (запасная картинка): едем с расчётной скоростью.
 */
export function setWalkSpeed(win: BrowserWindow, velocity: number, supported: boolean): void {
  const walk = current
  if (!walk || walk.win !== win) return
  if (!supported) {
    walk.speed = walk.fallback
    return
  }
  const v = Math.abs(Number(velocity) || 0)
  // чужие числа из рендерера: не быстрее 4 ширин окна в секунду
  walk.speed = Math.min(v, win.getBounds().width * 4)
}

function tick(): void {
  const walk = current
  if (!walk) return
  if (walk.win.isDestroyed() || !walk.win.isVisible()) {
    stopWalk('gone')
    return
  }
  const now = Date.now()
  const dt = Math.min(100, now - walk.last)
  walk.last = now
  if (walk.speed === null && now >= walk.waitUntil) walk.speed = walk.fallback
  if (!walk.speed) return
  walk.k = Math.min(1, walk.k + (walk.speed * dt) / 1000 / walk.span)
  const k = walk.k
  // px(): Math.round(-0.3) даёт -0, и setPosition падает с «conversion failure» (было у левого края экрана)
  const x = px(walk.from.x + (walk.to.x - walk.from.x) * k)
  const y = px(walk.from.y + (walk.to.y - walk.from.y) * k)
  const b = walk.win.getBounds()
  try {
    if (x !== b.x || y !== b.y) walk.win.setPosition(x, y)
  } catch (err) {
    // ошибка в таймере стала бы окном «JavaScript error in the main process»: останавливаемся
    console.error('[walk] setPosition failed', x, y, err)
    stopWalk('stopped')
    return
  }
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
