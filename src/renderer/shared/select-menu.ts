/**
 * Открытый список у <select> в стиле Deepe. Системный список Windows рисует открытым по-своему (белая рамка,
 * голубая подсветка) и не знает про тему окна, поэтому открытие перехватывается: нажатие мыши по полю и клавиши
 * открытия (пробел, F4, Alt+↓, Alt+↑) показывают своё меню у поля. Само поле остаётся настоящим
 * <select>: value, disabled, hidden, пункты и событие change работают во всём коде окна как раньше, а меню
 * читает пункты при каждом открытии. Выбор пункта ставит selectedIndex и шлёт input и change, как родной список.
 * Стрелки на закрытом поле меняют значение сами, как в Windows. Списки с multiple или size больше 1 не трогаются.
 * Стили: base.css (.selmenu).
 */
import { icon } from './icons'

interface Open {
  select: HTMLSelectElement
  menu: HTMLDivElement
  items: { option: HTMLOptionElement; row: HTMLDivElement }[]
  active: number
  typed: string
  typedAt: number
  frame: number
}

let open: Open | null = null
let installed = false
let seq = 0

function eligible(target: EventTarget | null): HTMLSelectElement | null {
  if (!(target instanceof HTMLSelectElement)) return null
  // панель на телефоне (remote.ts): у телефона свой список на весь экран под палец, он остаётся
  if (document.documentElement.dataset['remote'] === 'phone') return null
  if (target.multiple || target.size > 1 || target.disabled) return null
  return target
}

/** Пункты, которые видно в меню: без hidden и без пунктов внутри скрытой группы. */
function visibleOptions(select: HTMLSelectElement): HTMLOptionElement[] {
  return Array.from(select.options).filter((o) => !o.hidden && !(o.parentElement instanceof HTMLOptGroupElement && o.parentElement.hidden))
}

function enabled(o: HTMLOptionElement): boolean {
  return !o.disabled && !(o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled)
}

/** Открытое меню (окно не закрывается по Esc и не уходит со вкладки, пока оно открыто). */
export function selectMenuOpen(): boolean {
  return open !== null
}

export function closeSelectMenu(): void {
  close(false)
}

function close(refocus: boolean): void {
  const state = open
  if (!state) return
  open = null
  cancelAnimationFrame(state.frame)
  state.menu.remove()
  state.select.removeAttribute('aria-expanded')
  state.select.removeAttribute('aria-controls')
  if (refocus && state.select.isConnected) state.select.focus({ preventScroll: true })
}

function setActive(state: Open, index: number): void {
  if (index < 0 || index >= state.items.length) return
  state.items[state.active]?.row.classList.remove('active')
  state.active = index
  const row = state.items[index].row
  row.classList.add('active')
  state.menu.setAttribute('aria-activedescendant', row.id)
  const top = row.offsetTop
  const bottom = top + row.offsetHeight
  if (top < state.menu.scrollTop) state.menu.scrollTop = top - 5
  else if (bottom > state.menu.scrollTop + state.menu.clientHeight) state.menu.scrollTop = bottom - state.menu.clientHeight + 5
}

/** Следующий доступный пункт от index в сторону step (без прокрутки по кругу, как у родного списка). */
function step(state: Open, from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < state.items.length; i += dir) if (enabled(state.items[i].option)) return i
  return state.active
}

function choose(state: Open, index: number): void {
  const item = state.items[index]
  if (!item || !enabled(item.option)) return
  const { select } = state
  close(true)
  if (select.selectedIndex === item.option.index) return
  select.selectedIndex = item.option.index
  select.dispatchEvent(new Event('input', { bubbles: true }))
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

/** Под полем или над ним, где больше места; не уже поля и не шире окна. */
function place(state: Open): void {
  const { select, menu } = state
  const margin = 6
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  const anchor = select.closest<HTMLElement>('.chip-select') ?? select
  const a = anchor.getBoundingClientRect()
  menu.style.minWidth = `${Math.min(Math.max(a.width, 150), vw - margin * 2)}px`
  menu.style.maxWidth = `${Math.max(150, Math.min(340, vw - margin * 2))}px`
  const below = vh - a.bottom - margin - 4
  const above = a.top - margin - 4
  const natural = menu.scrollHeight
  const up = natural > below && above > below
  menu.style.maxHeight = `${Math.max(80, Math.floor(up ? above : below))}px`
  menu.classList.toggle('up', up)
  const height = Math.min(natural, up ? above : below)
  menu.style.top = `${up ? Math.max(margin, a.top - 4 - height) : a.bottom + 4}px`
  const width = menu.offsetWidth
  menu.style.left = `${Math.min(Math.max(margin, a.left), vw - width - margin)}px`
}

function build(select: HTMLSelectElement): Open {
  const menu = document.createElement('div')
  menu.className = 'selmenu'
  menu.id = `selmenu-${++seq}`
  menu.setAttribute('role', 'listbox')
  const label = select.getAttribute('aria-label') || select.title
  if (label) menu.setAttribute('aria-label', label)
  const state: Open = { select, menu, items: [], active: -1, typed: '', typedAt: 0, frame: 0 }
  let group: HTMLOptGroupElement | null = null
  for (const option of visibleOptions(select)) {
    const parent = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null
    if (parent && parent !== group) {
      const head = document.createElement('div')
      head.className = 'selmenu-group'
      head.textContent = parent.label
      menu.append(head)
    }
    group = parent
    const row = document.createElement('div')
    row.className = 'selmenu-item'
    row.id = `${menu.id}-${state.items.length}`
    row.setAttribute('role', 'option')
    const chosen = option.index === select.selectedIndex
    row.setAttribute('aria-selected', String(chosen))
    if (chosen) row.classList.add('chosen')
    if (!enabled(option)) {
      row.classList.add('disabled')
      row.setAttribute('aria-disabled', 'true')
    }
    if (parent) row.classList.add('nested')
    const mark = document.createElement('span')
    mark.className = 'selmenu-mark'
    if (chosen) mark.append(icon('check', 14))
    const text = document.createElement('span')
    text.className = 'selmenu-text'
    const name = document.createElement('span')
    name.className = 'selmenu-label'
    name.textContent = option.label || option.text
    text.append(name)
    // подсказка пункта (title) второй строкой: у уровней размышления это цена и скорость
    if (option.title) {
      const hint = document.createElement('span')
      hint.className = 'selmenu-hint'
      hint.textContent = option.title
      text.append(hint)
    }
    row.append(mark, text)
    const index = state.items.length
    row.addEventListener('mousemove', () => {
      if (open === state && state.active !== index && enabled(option)) setActive(state, index)
    })
    row.addEventListener('click', () => choose(state, index))
    menu.append(row)
    state.items.push({ option, row })
  }
  // нажатие внутри меню не уводит фокус с поля
  menu.addEventListener('mousedown', (e) => e.preventDefault())
  return state
}

function show(select: HTMLSelectElement): void {
  close(false)
  const state = build(select)
  if (state.items.length === 0) return
  document.body.append(state.menu)
  open = state
  select.setAttribute('aria-expanded', 'true')
  select.setAttribute('aria-controls', state.menu.id)
  place(state)
  const current = state.items.findIndex((i) => i.option.index === select.selectedIndex)
  setActive(state, current >= 0 ? current : step(state, -1, 1))
  // поле уехало, спряталось или пропало из окна: меню закрывается; сдвинулось: меню идёт за ним
  let last = ''
  const watch = (): void => {
    if (open !== state) return
    if (!select.isConnected || select.disabled || select.getClientRects().length === 0) return close(false)
    const r = select.getBoundingClientRect()
    const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}`
    if (key !== last) {
      last = key
      place(state)
    }
    state.frame = requestAnimationFrame(watch)
  }
  state.frame = requestAnimationFrame(watch)
}

function onMouseDown(e: MouseEvent): void {
  const target = e.target as Element | null
  if (open && target && open.menu.contains(target)) return
  const chip = target instanceof Element ? target.closest('.chip-select') : null
  const select = eligible(target) ?? eligible(chip?.querySelector('select') ?? null)
  if (!select || e.button !== 0) {
    close(false)
    return
  }
  e.preventDefault()
  const again = open?.select === select
  close(false)
  select.focus({ preventScroll: true })
  if (!again) show(select)
}

function onKeyDown(e: KeyboardEvent): void {
  const state = open
  if (!state) {
    const select = eligible(e.target)
    if (!select) return
    // Enter на закрытом поле список не открывает, как в Windows: в диалогах он сохраняет и закрывает диалог
    const opens = e.key === ' ' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))
    if (!opens) return
    e.preventDefault()
    e.stopImmediatePropagation()
    show(select)
    return
  }
  if (e.target !== state.select && !state.menu.contains(e.target as Node)) {
    close(false)
    return
  }
  const last = state.items.length - 1
  switch (e.key) {
    case 'ArrowDown':
      if (e.altKey) return choose(state, state.active)
      setActive(state, step(state, state.active, 1))
      break
    case 'ArrowUp':
      if (e.altKey) return choose(state, state.active)
      setActive(state, step(state, state.active, -1))
      break
    case 'Home':
      setActive(state, step(state, -1, 1))
      break
    case 'End':
      setActive(state, step(state, last + 1, -1))
      break
    case 'PageDown':
      setActive(state, Math.min(last, state.active + 8))
      break
    case 'PageUp':
      setActive(state, Math.max(0, state.active - 8))
      break
    case 'Enter':
    case ' ':
    case 'F4':
      choose(state, state.active)
      break
    case 'Escape':
      close(true)
      break
    case 'Tab':
      close(false)
      return
    default:
      // поиск по первым буквам, как у родного списка
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return
      state.typed = Date.now() - state.typedAt > 700 ? e.key.toLowerCase() : state.typed + e.key.toLowerCase()
      state.typedAt = Date.now()
      {
        const found = state.items.findIndex((i) => enabled(i.option) && (i.option.label || i.option.text).toLowerCase().startsWith(state.typed))
        if (found >= 0) setActive(state, found)
      }
  }
  e.preventDefault()
  e.stopImmediatePropagation()
}

/** Один раз на окно: перехват открытия всех <select> окна, и тех, что появятся позже. */
export function installSelectMenus(): void {
  if (installed) return
  installed = true
  document.addEventListener('mousedown', onMouseDown, true)
  // клавиши раньше всех: Esc и Enter открытого списка не доходят до диалогов и окна (у них свой Esc)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('blur', () => close(false))
  window.addEventListener('resize', () => close(false))
  // прокрутка страницы под меню: меню идёт за полем (watch), прокрутка самого меню его не закрывает
  document.addEventListener(
    'wheel',
    (e) => {
      if (open && !open.menu.contains(e.target as Node)) close(false)
    },
    { capture: true, passive: true }
  )
}
