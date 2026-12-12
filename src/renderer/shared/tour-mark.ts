/**
 * Подсветка элемента для обучения (src/shared/welcome.ts): пульсирующая рамка поверх окна.
 *
 * main шлёт `tour:mark` окну, где сейчас шаг: селекторы через запятую, первый найденный элемент
 * обводится. Элемент может появиться позже (вкладка плагинов грузится), поэтому рамка ищет его
 * и следит за его местом, пока подсветка не снята. Рамка не ловит мышь.
 */
import type { TourMark } from '../../shared/welcome'

const CSS = `
.tour-ring {
  position: fixed;
  z-index: 2147483000;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 12px;
  border: 2px solid #c4b5fd;
  box-shadow: 0 0 0 4px rgba(167, 139, 250, 0.28), 0 0 22px rgba(167, 139, 250, 0.55);
  animation: tourPulse 1.6s ease-in-out infinite;
  transition: left 0.18s ease, top 0.18s ease, width 0.18s ease, height 0.18s ease;
}
.tour-ring.round { border-radius: 50%; }
@keyframes tourPulse {
  0%, 100% { box-shadow: 0 0 0 4px rgba(167, 139, 250, 0.22), 0 0 16px rgba(167, 139, 250, 0.45); }
  50% { box-shadow: 0 0 0 8px rgba(167, 139, 250, 0.1), 0 0 28px rgba(167, 139, 250, 0.7); }
}
:root[data-theme='light'] .tour-ring { border-color: #7c5cff; }
`

/** Запас вокруг элемента, px. */
const PAD = 5

let ring: HTMLDivElement | null = null
let current: TourMark | null = null
let timer = 0
let scrolled: Element | null = null

function ensureRing(): HTMLDivElement {
  if (ring) return ring
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
  ring = document.createElement('div')
  ring.className = 'tour-ring'
  ring.hidden = true
  document.body.append(ring)
  return ring
}

function find(target: string): Element | null {
  for (const selector of target.split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      const node = document.querySelector(selector)
      if (node && node.getClientRects().length > 0) return node
    } catch {
      // неверный селектор шага: пропускаем
    }
  }
  return null
}

function place(): void {
  if (!current || !ring) return
  const node = find(current.target)
  if (!node) {
    ring.hidden = true
    return
  }
  if (scrolled !== node) {
    scrolled = node
    node.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  const r = node.getBoundingClientRect()
  const pad = current.round ? 0 : PAD
  // рамка не выходит за окно: у края её срезало бы
  const left = Math.max(2, r.left - pad)
  const top = Math.max(2, r.top - pad)
  const right = Math.min(window.innerWidth - 2, r.right + pad)
  const bottom = Math.min(window.innerHeight - 2, r.bottom + pad)
  Object.assign(ring.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` })
  ring.classList.toggle('round', Boolean(current.round))
  ring.hidden = false
}

export function showTourMark(mark: TourMark | null): void {
  // та же подсветка ещё раз (окно заново попросило шаг): рамка остаётся на месте
  if (mark && current && mark.target === current.target && Boolean(mark.round) === Boolean(current.round)) return
  current = mark
  scrolled = null
  window.clearInterval(timer)
  timer = 0
  if (!mark) {
    if (ring) ring.hidden = true
    return
  }
  ensureRing()
  place()
  // место элемента меняется: вкладка дорисовалась, окно прокрутили или изменили размер
  timer = window.setInterval(place, 250)
}

/** Подписка окна на подсветку обучения. */
export function bindTourMark(): void {
  window.deepe.onTourMark((mark) => showTourMark(mark))
}
