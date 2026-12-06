import type { BrowserWindow } from 'electron'
import { screen } from 'electron'
import { boxOf, px, roomFor } from '../shared/layout'
import { avoidanceArea, coveredShare, freeSpot } from './cover'
import type { ForegroundInfo } from './watcher'

/**
 * «Не мешать работе» (Прогулки → walk.keepAway). Когда пользователь переходит в окно другой программы,
 * а Дипи стоит на нём, она через «Задержку перед уходом» отходит за пределы окна.
 * Если там нет места (например, окно на весь экран), встаёт сбоку с отступом от края экрана.
 * Дипи остаётся поверх всех окон и всегда видна: она отходит в сторону, под чужие окна не заходит.
 * Сама прогулка не заводит её в активное окно (blocksWander).
 */

/** Окно закрывает больше этой доли силуэта: Дипи стоит на нём и мешает. */
const IN_THE_WAY = 0.05
/** Пока Дипи занята (идёт, задача, диалог), проверить снова через столько мс. */
const RETRY_MS = 1500

type Rect = { x: number; y: number; width: number; height: number }

export interface KeepAwayHost {
  chibi(): BrowserWindow | null
  enabled(): boolean
  /** можно отходить сейчас: проснулась, ничего не делает, её не держат, диалог закрыт */
  canMove(): boolean
  /** сколько ждать после смены окна, мс (случайное из диапазона настройки) */
  delayMs(): number
  /** пойти (или перепрыгнуть) так, чтобы окно персонажа встало в to */
  go(to: { x: number; y: number }): void
}

let host: KeepAwayHost | null = null
let timer: NodeJS.Timeout | null = null
/** активное окно другой программы в координатах экрана (DIP); null — активно окно Дипи или рабочий стол */
let active: Rect | null = null

function debug(...args: unknown[]): void {
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[keepAway]', ...args)
}

/** Рамка окна от helper (физические пиксели) → координаты экрана Electron. */
function toDip(rect: Rect): Rect {
  return process.platform === 'win32' ? screen.screenToDipRect(null, rect) : rect
}

/** Куда отойти окну персонажа (координаты окна), или null — она не мешает и стоит на месте. */
export function awayPoint(win: Rect, rect: Rect): { x: number; y: number } | null {
  const box = boxOf(win)
  if (coveredShare(box, [rect]) <= IN_THE_WAY) return null
  const display = screen.getDisplayNearestPoint({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
  const area = avoidanceArea(box, display.workArea)
  const spot = freeSpot(box, [rect], area) ?? {
    x: box.x - area.minX < area.maxX - box.x ? area.minX : area.maxX,
    y: Math.max(area.minY, Math.min(box.y, area.maxY))
  }
  if (spot.x === box.x && spot.y === box.y) return null
  const r = roomFor(win.width, win.height)
  return { x: px(spot.x - r.left), y: px(spot.y - r.top) }
}

function act(): void {
  timer = null
  const chibi = host?.chibi() ?? null
  if (!host || !active || !chibi || chibi.isDestroyed() || !chibi.isVisible()) return
  if (!host.enabled()) return
  if (!host.canMove()) {
    // идёт, занята задачей, держат мышкой, открыт диалог: решение откладывается, а не теряется
    debug('пока не отхожу: занята, проверю через', RETRY_MS, 'мс')
    timer = setTimeout(act, RETRY_MS)
    return
  }
  const to = awayPoint(chibi.getBounds(), active)
  if (!to) {
    debug('не мешаю, стою')
    return
  }
  debug('отхожу', JSON.stringify(active), '→', JSON.stringify(to))
  host.go(to)
}

/** Сменилось активное окно (src/main/watcher.ts). */
export function onActiveWindow(info: ForegroundInfo): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (!info.rect || info.own || info.rect.width <= 0 || info.rect.height <= 0) {
    active = null
    return
  }
  active = toDip(info.rect)
  if (!host?.enabled()) return
  timer = setTimeout(act, Math.max(0, host.delayMs()))
}

/** Прогулка сама не заводит Дипи в активное окно: окно персонажа в to закрыто им. */
export function blocksWander(win: Rect, to: { x: number; y: number }): boolean {
  if (!host?.enabled() || !active) return false
  return coveredShare(boxOf({ ...win, x: to.x, y: to.y }), [active]) > IN_THE_WAY
}

export function initKeepAway(h: KeepAwayHost): void {
  host = h
}

export function stopKeepAway(): void {
  if (timer) clearTimeout(timer)
  timer = null
}
