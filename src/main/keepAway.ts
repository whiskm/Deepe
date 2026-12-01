import type { BrowserWindow } from 'electron'
import { screen } from 'electron'
import { boxOf, px, roomFor } from '../shared/layout'
import type { Target } from '../shared/abilities'
import { coveredShare, freeSpot } from './cover'
import { targetPoint, walkArea } from './motion'
import type { ForegroundInfo } from './watcher'

/**
 * «Не мешать работе» (Прогулки → walk.keepAway). Когда пользователь переходит в окно другой программы,
 * а Дипи стоит на нём, она через «Задержку перед уходом» отходит:
 * - окно развёрнуто или во весь экран: в ближайший нижний угол экрана;
 * - окно обычное: рядом с ним снаружи (слева или справа охотнее, чем сверху или снизу), иначе в нижний угол.
 * Дипи остаётся поверх всех окон и всегда видна: она отходит в сторону, под чужие окна не заходит.
 * Сама прогулка не заводит её в активное окно (blocksWander).
 */

/** Окно закрывает больше этой доли силуэта: Дипи стоит на нём и мешает. */
const IN_THE_WAY = 0.05
/** Пока Дипи занята (идёт, задача, диалог), проверить снова через столько мс. */
const RETRY_MS = 1500
/** Ближе этого к углу экрана (px): Дипи уже в углу, второй раз не идёт. */
const CORNER_SLACK = 48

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
let active: { rect: Rect; wide: boolean } | null = null

function debug(...args: unknown[]): void {
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[keepAway]', ...args)
}

/** Рамка окна от helper (физические пиксели) → координаты экрана Electron. */
function toDip(rect: Rect): Rect {
  return process.platform === 'win32' ? screen.screenToDipRect(null, rect) : rect
}

/** Окно на весь экран: развёрнуто, во весь экран или закрывает почти всю рабочую область. */
function isWide(info: ForegroundInfo, rect: Rect): boolean {
  if (info.maximized || info.fullscreen) return true
  const wa = screen.getDisplayMatching(rect).workArea
  return rect.width * rect.height >= wa.width * wa.height * 0.9
}

/** Куда отойти окну персонажа (координаты окна), или null — она не мешает и стоит на месте. */
export function awayPoint(win: Rect, rect: Rect, wide: boolean): { x: number; y: number } | null {
  const box = boxOf(win)
  const display = screen.getDisplayNearestPoint({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
  if (coveredShare(box, [rect]) <= IN_THE_WAY) return null
  const corner = (): { x: number; y: number } | null => {
    const wa = display.workArea
    const side: Target = box.x + box.width / 2 < wa.x + wa.width / 2 ? 'bottom-left' : 'bottom-right'
    const p = targetPoint(side, win, display)
    return Math.abs(p.x - win.x) <= CORNER_SLACK && Math.abs(p.y - win.y) <= CORNER_SLACK ? null : p
  }
  if (wide) return corner()
  const spot = freeSpot(box, [rect], walkArea(display, box.width, box.height))
  if (!spot) return corner()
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
  const to = awayPoint(chibi.getBounds(), active.rect, active.wide)
  if (!to) {
    debug('не мешаю, стою')
    return
  }
  debug('отхожу', JSON.stringify(active.rect), active.wide ? 'на весь экран' : '', '→', JSON.stringify(to))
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
  const rect = toDip(info.rect)
  active = { rect, wide: isWide(info, rect) }
  if (!host?.enabled()) return
  timer = setTimeout(act, Math.max(0, host.delayMs()))
}

/** Прогулка сама не заводит Дипи в активное окно: окно персонажа в to закрыто им. */
export function blocksWander(win: Rect, to: { x: number; y: number }): boolean {
  if (!host?.enabled() || !active) return false
  return coveredShare(boxOf({ ...win, x: to.x, y: to.y }), [active.rect]) > IN_THE_WAY
}

export function initKeepAway(h: KeepAwayHost): void {
  host = h
}

export function stopKeepAway(): void {
  if (timer) clearTimeout(timer)
  timer = null
}
