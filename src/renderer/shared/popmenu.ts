/**
 * Всплывающее меню у кнопки (вкладка «Ещё», история в окне приложения): пункты со значками,
 * закрывается кликом мимо, Esc, потерей фокуса окна и выбором пункта. Стили: base.css (.popmenu).
 */
import { icon, type IconName } from './icons'

export interface PopmenuItem {
  label: string
  icon?: IconName
  hint?: string
  active?: boolean
  onSelect: () => void
}

let current: { menu: HTMLElement; close: () => void } | null = null

/** Открыто ли меню (окно не закрывается по Esc, пока оно открыто). */
export function popmenuOpen(): boolean {
  return current !== null
}

export function closePopmenu(): void {
  current?.close()
}

/** Меню под кнопкой, по правому краю, если справа нет места. Повторный вызов для той же кнопки закрывает его. */
export function openPopmenu(anchor: HTMLElement, items: PopmenuItem[]): void {
  const reopen = current?.menu.dataset['anchor'] === anchor.dataset['menuId']
  closePopmenu()
  if (reopen && anchor.dataset['menuId']) return
  anchor.dataset['menuId'] ||= String(Math.random()).slice(2)

  const menu = document.createElement('div')
  menu.className = 'popmenu'
  menu.setAttribute('role', 'menu')
  menu.dataset['anchor'] = anchor.dataset['menuId']
  for (const item of items) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = item.active ? 'popmenu-item active' : 'popmenu-item'
    row.setAttribute('role', 'menuitem')
    if (item.icon) row.append(icon(item.icon, 15))
    const label = document.createElement('span')
    label.textContent = item.label
    row.append(label)
    if (item.hint) {
      const hint = document.createElement('span')
      hint.className = 'popmenu-hint'
      hint.textContent = item.hint
      row.append(hint)
    }
    row.addEventListener('click', () => {
      close()
      item.onSelect()
    })
    menu.append(row)
  }

  const outside = (e: MouseEvent): void => {
    if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // стрелки ходят по пунктам, как в меню Windows, с переходом через край
      const rows = [...menu.querySelectorAll<HTMLElement>('.popmenu-item')]
      const at = rows.indexOf(document.activeElement as HTMLElement)
      const next = (at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length
      rows[at < 0 ? 0 : next]?.focus()
      e.preventDefault()
      return
    }
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    close()
    anchor.focus()
  }
  const close = (): void => {
    menu.remove()
    anchor.setAttribute('aria-expanded', 'false')
    document.removeEventListener('mousedown', outside, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', close)
    if (current?.menu === menu) current = null
  }

  document.body.append(menu)
  const rect = anchor.getBoundingClientRect()
  const width = menu.offsetWidth
  const left = rect.left + width > window.innerWidth - 8 ? rect.right - width : rect.left
  menu.style.left = `${Math.max(8, left)}px`
  menu.style.top = `${rect.bottom + 6}px`
  // много вкладок плагинов в «Ещё» или низкое окно: меню прокручивается внутри окна
  menu.style.maxHeight = `${Math.max(120, window.innerHeight - rect.bottom - 14)}px`
  anchor.setAttribute('aria-expanded', 'true')
  document.addEventListener('mousedown', outside, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', close)
  current = { menu, close }
  menu.querySelector<HTMLElement>('.popmenu-item')?.focus()
}
