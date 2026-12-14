import type { ChibiMenuEntry, ChibiMenuIcon } from '../../shared/api'
import { applyTheme } from '../shared/ui'

/**
 * Меню по правому клику на модельке в стиле окон диалога. Пункты присылает main (showChibiMenu),
 * окно подгоняется под размер меню. Выбор: клик, Enter или стрелки; Escape и клик мимо закрывают.
 */

/** Значки 24×24 линией: эмодзи в Windows цветные и разного размера. */
const ICONS: Record<ChibiMenuIcon, string> = {
  quick: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
  chat: '<path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>',
  window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  stats: '<path d="M4 20h16M7 16v-5M12 16V6M17 16v-8"/>',
  plugins: '<path d="M9 3a2 2 0 0 1 2 2v.6a2 2 0 0 0 1 3.4h.2a2 2 0 0 1 2 1.8V12h2a2 2 0 0 1 2 2v1h.6a2 2 0 0 1 0 4H18.2a2 2 0 0 0-3.4 1v.2a2 2 0 0 1-1.8 2H11a2 2 0 0 1-2-2v-.6a2 2 0 0 0-1-3.4h-.2A2 2 0 0 1 6 14.4V12H4a2 2 0 0 1-2-2V9h.6a2 2 0 0 1 0-4h.2A2 2 0 0 0 4.2 3.2 2 2 0 0 1 6 3z"/>',
  sleep: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  wake: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  hide: '<path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a16 16 0 0 1-2.6 3.2M6.6 6.6C4.3 8.1 3 12 3 12s4 6 9 6a8.7 8.7 0 0 0 4.4-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>'
}

function iconSvg(name: ChibiMenuIcon): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'icon')
  svg.innerHTML = ICONS[name]
  return svg
}

const menuEl = document.getElementById('menu') as HTMLDivElement
let buttons: HTMLButtonElement[] = []
let active = -1
/** Тема и «Размер текста» стоят: от них зависит размер меню. */
const themed = window.deepe.getSettings().then(
  (b) => applyTheme(b.values),
  () => undefined
)

function setActive(index: number): void {
  active = index
  buttons.forEach((b, i) => b.classList.toggle('active', i === index))
  buttons[index]?.focus()
}

function render(items: ChibiMenuEntry[]): void {
  menuEl.replaceChildren()
  buttons = []
  active = -1
  for (const item of items) {
    if ('separator' in item) {
      const sep = document.createElement('div')
      sep.className = 'sep'
      menuEl.append(sep)
      continue
    }
    const btn = document.createElement('button')
    btn.className = item.danger ? 'item danger' : 'item'
    btn.setAttribute('role', 'menuitem')
    const icon = iconSvg(item.icon)
    const label = document.createElement('span')
    label.textContent = item.label
    btn.append(icon, label)
    const index = buttons.length
    btn.addEventListener('mouseenter', () => setActive(index))
    btn.addEventListener('click', () => window.deepe.menuPick(item.id))
    buttons.push(btn)
    menuEl.append(btn)
  }
  // размер меню вместе с полями под тень (padding body); мерить после темы и «Размера текста»
  void themed.then(() =>
    requestAnimationFrame(() => {
      const r = menuEl.getBoundingClientRect()
      window.deepe.menuReady(Math.ceil(r.width) + 20, Math.ceil(r.height) + 20)
    })
  )
}

// мышь ушла с пунктов: подсветка гаснет, как у системного меню
menuEl.addEventListener('mouseleave', () => setActive(-1))

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.menuClose()
  else if (e.key === 'ArrowDown') setActive((active + 1) % buttons.length)
  else if (e.key === 'ArrowUp') setActive(active < 0 ? buttons.length - 1 : (active - 1 + buttons.length) % buttons.length)
  else if ((e.key === 'Enter' || e.key === ' ') && active >= 0) buttons[active]?.click()
  else return
  e.preventDefault()
})

// клик по прозрачным полям вокруг меню
document.body.addEventListener('mousedown', (e) => {
  if (e.target === document.body) window.deepe.menuClose()
})

window.deepe.onMenuItems(render)
window.deepe.onSettings((b) => applyTheme(b.values))
