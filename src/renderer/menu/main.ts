import type { ChibiMenuEntry, ChibiMenuIcon } from '../../shared/api'
import { applyTheme } from '../shared/ui'
import { icon, type IconName } from '../shared/icons'

/**
 * Меню по правому клику на модельке в стиле окон диалога. Пункты присылает main (showChibiMenu),
 * окно подгоняется под размер меню. Выбор: клик, Enter или стрелки; Escape и клик мимо закрывают.
 */

/** Значки пунктов: общий набор окон (../shared/icons.ts). Эмодзи в Windows цветные и разного размера. */
const ICONS: Record<ChibiMenuIcon, IconName> = {
  quick: 'zap',
  chat: 'chat',
  window: 'window',
  settings: 'settings',
  stats: 'chart',
  plugins: 'plugins',
  sleep: 'moon',
  wake: 'sun',
  hide: 'eye-off',
  stop: 'stop'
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
    const mark = icon(ICONS[item.icon], 16)
    const label = document.createElement('span')
    label.textContent = item.label
    btn.append(mark, label)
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
