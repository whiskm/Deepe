import type { BrowserWindow } from 'electron'
import { screen } from 'electron'
import { boxOf, px, roomFor } from '../shared/layout'

/**
 * Дипи и окна приложения: большое окно (диалог, настройки, статистика) и маленький диалог.
 *
 * Порядок. Окна приложения закрывают Дипи. Маленький диалог «поверх всех», как и Дипи; он поднимается
 * над ней. Большое окно обычное: пока Дипи заходит под него, она перестаёт быть «поверх всех» и встаёт
 * в стопке окон сразу под ним (moveAbove дважды: остальные окна не двигаются, фокус не меняется).
 * Выйдя из-под окна, она снова «поверх всех». Пока её держат мышкой, она поверх всего.
 *
 * Выход. Если окна закрывают больше COVERED её силуэта дольше HIDDEN_MS, она уходит на ближайшее
 * место, где окна её не закрывают (по горизонтали охотнее, чем по вертикали).
 */

/** Окна закрывают столько силуэта или больше: Дипи «за окном». */
const COVERED = 0.35
/** Столько времени подряд за окном, и она выходит. */
const HIDDEN_MS = 5000
/** Место считается свободным, если окна закрывают не больше этой доли силуэта. */
const FREE = 0.02
/** Зазор между Дипи и краем окна, на которое она вышла посмотреть. */
const GAP = 16
/** Зазор между рамкой персонажа и рабочей областью монитора при обходе окна. */
const SCREEN_INSET = 32
/** Меньше этой доли силуэта под краем окна: порядок не меняем, чтобы не мигать на кромке. */
const TOUCH = 0.01
const TICK_MS = 250
/** Сетка точек по силуэту для оценки, сколько его закрыто. */
const GRID = 14

type Rect = { x: number; y: number; width: number; height: number }

export interface CoverHost {
  chibi(): BrowserWindow | null
  /** окна приложения, которые могут закрыть Дипи: большое окно и маленький диалог */
  windows(): Array<BrowserWindow | null>
  /** Дипи держат мышкой: она поверх всего */
  dragging(): boolean
  /** можно уйти из-за окна сейчас: проснулась, стоит, не управляет ПК, выход включён в настройках */
  canLeave(): boolean
  /** уйти: to — угол окна персонажа */
  leave(to: { x: number; y: number }): void
  /** окна, которые всегда выше Дипи, но не считаются закрывающими её (меню правого клика) */
  overlays?(): Array<BrowserWindow | null>
}

let host: CoverHost | null = null
let timer: NodeJS.Timeout | null = null
/** последняя расстановка: под каким окном Дипи и какие окна «поверх всех» над ней (id окон) */
let layout = ''
let coveredSince: number | null = null

function alive(w: BrowserWindow | null): w is BrowserWindow {
  return Boolean(w && !w.isDestroyed())
}

/** Окна приложения, которые сейчас видны на экране. */
function shown(): BrowserWindow[] {
  if (!host) return []
  return host.windows().filter((w): w is BrowserWindow => alive(w) && w.isVisible() && !w.isMinimized())
}

/** Точки силуэта Дипи: эллипс в рамке персонажа, как у попадания курсора (overChibi в index.ts). */
function silhouette(box: Rect): Array<{ x: number; y: number }> {
  const cx = box.x + box.width / 2
  const cy = box.y + box.height * 0.52
  const rx = box.width * 0.45
  const ry = box.height * 0.47
  const out: Array<{ x: number; y: number }> = []
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const nx = ((i + 0.5) / GRID) * 2 - 1
      const ny = ((j + 0.5) / GRID) * 2 - 1
      if (nx * nx + ny * ny <= 1) out.push({ x: cx + nx * rx, y: cy + ny * ry })
    }
  }
  return out
}

function inside(p: { x: number; y: number }, r: Rect): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height
}

/** Какая доля силуэта Дипи (рамка box) под этими окнами, 0…1. */
export function coveredShare(box: Rect, rects: Rect[]): number {
  if (rects.length === 0) return 0
  const points = silhouette(box)
  let hit = 0
  for (const p of points) if (rects.some((r) => inside(p, r))) hit += 1
  return points.length ? hit / points.length : 0
}

/** Пределы для левого верхнего угла рамки. На тесном экране уменьшаем отступ симметрично. */
export function avoidanceArea(box: Rect, work: Rect) {
  const dx = work.width - box.width
  const dy = work.height - box.height
  const insetX = Math.min(SCREEN_INSET, Math.floor(dx / 2))
  const insetY = Math.min(SCREEN_INSET, Math.floor(dy / 2))
  return { minX: work.x + insetX, maxX: work.x + dx - insetX, minY: work.y + insetY, maxY: work.y + dy - insetY }
}

/**
 * Ближайшее место для рамки Дипи (box), где окна её не закрывают: слева или справа от окна на той же высоте,
 * над ним или под ним, в пределах рабочей области. Шаг по вертикали «дороже» в 1.6 раза. null — места нет.
 */
export function freeSpot(box: Rect, rects: Rect[], area: ReturnType<typeof avoidanceArea>): { x: number; y: number } | null {
  const clamp = (x: number, y: number): { x: number; y: number } => ({
    x: Math.min(Math.max(x, area.minX), area.maxX),
    y: Math.min(Math.max(y, area.minY), area.maxY)
  })
  const around = (from: { x: number; y: number }): Array<{ x: number; y: number }> =>
    rects.flatMap((r) => [
      { x: r.x - GAP - box.width, y: from.y },
      { x: r.x + r.width + GAP, y: from.y },
      { x: from.x, y: r.y - GAP - box.height },
      { x: from.x, y: r.y + r.height + GAP }
    ])
  // второй круг: место у одного окна попало под другое — обходим и его
  const first = around(box).map((p) => clamp(p.x, p.y))
  const candidates = [...first, ...first.flatMap((p) => around(p).map((q) => clamp(q.x, q.y)))]
  let best: { x: number; y: number } | null = null
  let bestCost = Infinity
  for (const c of candidates) {
    if (coveredShare({ ...box, x: c.x, y: c.y }, rects) > FREE) continue
    const cost = Math.abs(c.x - box.x) + 1.6 * Math.abs(c.y - box.y)
    if (cost < bestCost) {
      bestCost = cost
      best = c
    }
  }
  return best ? { x: px(best.x), y: px(best.y) } : null
}

/**
 * Окна над Дипи: обычное окно, под которым она встаёт в стопке (under), и окна «поверх всех» (top),
 * которые её задевают. Пока её держат мышкой, над ней ничего нет.
 */
function coverOf(box: Rect, wins: BrowserWindow[]): { under: BrowserWindow | null; top: BrowserWindow[]; key: string } {
  if (host?.dragging()) return { under: null, top: [], key: 'drag' }
  const touching = wins.filter((w) => coveredShare(box, [w.getBounds()]) > TOUCH)
  const under = touching.find((w) => !w.isAlwaysOnTop()) ?? null
  const top = touching.filter((w) => w.isAlwaysOnTop())
  return { under, top, key: `${under?.id ?? ''}|${top.map((w) => w.id).join(',')}` }
}

/**
 * Расставить окна: Дипи под обычным окном, которое её задевает, иначе «поверх всех»;
 * окна «поверх всех» (маленький диалог) над ней. Вызывается при смене окна, по фокусу и раз в 5 с.
 */
export function restack(): void {
  const chibi = host?.chibi() ?? null
  if (!alive(chibi) || !chibi.isVisible()) return
  const box = boxOf(chibi.getBounds())
  const cover = coverOf(box, shown())
  try {
    if (cover.under) {
      if (chibi.isAlwaysOnTop()) chibi.setAlwaysOnTop(false)
      // Дипи сразу над окном, потом окно сразу над ней: она прямо под окном, другие окна на своих местах
      chibi.moveAbove(cover.under.getMediaSourceId())
      cover.under.moveAbove(chibi.getMediaSourceId())
    } else if (cover.top.length === 0 || !chibi.isAlwaysOnTop()) {
      // над ней окно «поверх всех»: Дипи не поднимаем, чтобы она не мелькала над ним до moveTop
      chibi.setAlwaysOnTop(true, 'screen-saver')
    }
    // окна «поверх всех» (маленький диалог, большое окно с «Панель поверх окон») поднимаются над ней
    for (const w of cover.top) w.moveTop()
    // меню правого клика открыто над Дипи: setAlwaysOnTop выше поднимает её, меню возвращаем наверх
    for (const w of host?.overlays?.() ?? []) if (alive(w) && w.isVisible()) w.moveTop()
  } catch (err) {
    // moveAbove недоступен (Wayland) или окно закрылось между проверкой и вызовом
    if (process.env['DEEPE_DEBUG_WINDOWS']) console.warn('[cover] restack failed', err)
  }
  layout = cover.key
  if (process.env['DEEPE_DEBUG_WINDOWS']) {
    const where = cover.under ? `под окном ${cover.under.id}` : 'поверх всех'
    console.log('[cover] restack', where, cover.top.length ? `, над ней окна «поверх всех» ${cover.top.map((w) => w.id).join(', ')}` : '')
  }
}

/**
 * Курсор над окном приложения, которое закрывает Дипи: наведение на неё не считается.
 * Закрывает — значит перекрывает её силуэт (больше TOUCH: с такой долей restack уже ставит окно над ней
 * или её под окно). Окно, которое лишь стоит рядом или задевает край силуэта, Дипи не закрывает:
 * клик в этом месте должен доставаться ей, а не проваливаться в окно.
 */
export function coversPoint(p: Electron.Point): boolean {
  const chibi = host?.chibi() ?? null
  if (!alive(chibi) || !chibi.isVisible()) return false
  const box = boxOf(chibi.getBounds())
  return shown().some((w) => {
    const r = w.getBounds()
    return inside(p, r) && coveredShare(box, [r]) > TOUCH
  })
}

function check(): void {
  const chibi = host?.chibi() ?? null
  if (!host || !alive(chibi) || !chibi.isVisible()) {
    coveredSince = null
    return
  }
  const box = boxOf(chibi.getBounds())
  const wins = shown()
  const cover = coverOf(box, wins)
  if (cover.key !== layout || (cover.under === null && !chibi.isAlwaysOnTop())) restack()

  const rects = wins.map((w) => w.getBounds())
  if (coveredShare(box, rects) < COVERED || !host.canLeave()) {
    coveredSince = null
    return
  }
  const now = Date.now()
  coveredSince ??= now
  if (now - coveredSince < HIDDEN_MS) return
  coveredSince = null
  const b = chibi.getBounds()
  const display = screen.getDisplayNearestPoint({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
  const spot = freeSpot(box, rects, avoidanceArea(box, display.workArea))
  if (!spot) return
  const r = roomFor(b.width, b.height)
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[cover] выхожу из-за окна', JSON.stringify(box), '→', JSON.stringify(spot))
  host.leave({ x: px(spot.x - r.left), y: px(spot.y - r.top) })
}

/** Следить за окнами приложения. Повторный вызов заменяет хозяина. */
export function initCover(h: CoverHost): void {
  host = h
  if (timer) clearInterval(timer)
  timer = setInterval(check, TICK_MS)
}

export function stopCover(): void {
  if (timer) clearInterval(timer)
  timer = null
}
