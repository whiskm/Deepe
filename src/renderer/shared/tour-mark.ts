/**
 * Подсветка элемента для обучения (src/shared/welcome.ts): пульсирующая рамка поверх окна.
 *
 * main шлёт `tour:mark` окну, где сейчас шаг: селекторы через запятую, первый найденный элемент
 * обводится. Элемент может появиться позже (вкладка плагинов грузится), поэтому рамка ищет его
 * и следит за его местом, пока подсветка не снята: на прокрутке и изменении размера в тот же кадр,
 * остальное раз в 250 мс. Рамка не ловит мышь и обрезается по видимой части прокручиваемого списка.
 */
import { orbCircle } from '../../shared/layout'
import type { TourMark } from '../../shared/welcome'

const CSS = `
.tour-ring {
  position: fixed;
  z-index: 2147483000;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 12px;
  border: 2px solid var(--accent-soft);
  box-shadow: 0 0 0 4px rgba(var(--tint-soft), 0.28), 0 0 22px rgba(var(--tint-soft), 0.55);
  animation: tourPulse 1.6s ease-in-out infinite;
}
.tour-ring.round { border-radius: 50%; }
@keyframes tourPulse {
  0%, 100% { box-shadow: 0 0 0 4px rgba(var(--tint-soft), 0.22), 0 0 16px rgba(var(--tint-soft), 0.45); }
  50% { box-shadow: 0 0 0 8px rgba(var(--tint-soft), 0.1), 0 0 28px rgba(var(--tint-soft), 0.7); }
}
:root[data-theme='light'] .tour-ring { border-color: var(--accent-strong); }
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

type Box = { left: number; top: number; right: number; bottom: number }

/** Видимая часть элемента: пересечение с прокручиваемыми родителями и окном. null: элемент прокручен из вида. */
function visiblePart(node: Element, r: Box): Box | null {
  const out = { ...r }
  for (let p = node.parentElement; p && p !== document.body; p = p.parentElement) {
    const style = getComputedStyle(p)
    if (!/(auto|scroll)/.test(style.overflowY + style.overflowX)) continue
    const c = p.getBoundingClientRect()
    out.left = Math.max(out.left, c.left)
    out.top = Math.max(out.top, c.top)
    out.right = Math.min(out.right, c.right)
    out.bottom = Math.min(out.bottom, c.bottom)
  }
  out.left = Math.max(out.left, 2)
  out.top = Math.max(out.top, 2)
  out.right = Math.min(out.right, window.innerWidth - 2)
  out.bottom = Math.min(out.bottom, window.innerHeight - 2)
  return out.right - out.left > 4 && out.bottom - out.top > 4 ? out : null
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
  let box: Box | null
  if (current.round) {
    // сфера: круг по её геометрии, а не овал по рамке персонажа
    const o = orbCircle({ x: r.left, y: r.top, width: r.width, height: r.height })
    const radius = o.r + PAD
    box = { left: o.x - radius, top: o.y - radius, right: o.x + radius, bottom: o.y + radius }
  } else {
    // рамка не выходит за окно и за видимую часть списка: у края её срезало бы, над шапкой она висела бы
    box = visiblePart(node, { left: r.left - PAD, top: r.top - PAD, right: r.right + PAD, bottom: r.bottom + PAD })
  }
  if (!box) {
    ring.hidden = true
    return
  }
  Object.assign(ring.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px` })
  ring.classList.toggle('round', Boolean(current.round))
  ring.hidden = false
}

let frame = 0

/** Прокрутка или новый размер окна: рамка встаёт на место в ближайший кадр, без скачков и опозданий. */
function placeSoon(): void {
  if (frame || !current) return
  frame = requestAnimationFrame(() => {
    frame = 0
    place()
  })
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
  // место элемента меняется и без прокрутки: вкладка дорисовалась, карточки плагинов загрузились
  timer = window.setInterval(place, 250)
}

/** Подписка окна на подсветку обучения. */
export function bindTourMark(): void {
  window.deepe.onTourMark((mark) => showTourMark(mark))
  // прокрутка любого списка (capture: событие scroll не всплывает) и размер окна
  window.addEventListener('scroll', placeSoon, { capture: true, passive: true })
  window.addEventListener('resize', placeSoon, { passive: true })
}
