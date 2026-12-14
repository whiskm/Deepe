/**
 * Выбор профиля погружения у поля ввода (мини-чат и панель). Виден, пока тумблер «Погружение» включён.
 *
 * Свой список вместо <select>: нативный список Windows рисует в стиле ОС, и пункт «Управлять профилями…»
 * в нём был бы ещё одним выбираемым значением. Меню — role="menu": профили — menuitemradio с отметкой,
 * «Управлять профилями…» — menuitem после разделителя. Меню крепится к body с position: fixed, чтобы его
 * не обрезали контейнеры окна, и открывается туда, где больше места (мини-чат — 380 px в ширину).
 */

export interface PickerProfile {
  id: string
  name: string
}

export interface PickerHandlers {
  onPick: (id: string) => void
  onManage: () => void
}

const CSS = `
.imm-pp { display: inline-flex; flex: 0 1 auto; min-width: 0; max-width: 0; opacity: 0; overflow: hidden; padding: 2px; margin: -2px -2px -2px -10px; transform: translateX(-6px); transition: max-width 0.22s ease, opacity 0.16s ease, transform 0.22s ease, margin 0.22s ease; }
.imm-pp.shown { max-width: 172px; opacity: 1; transform: none; margin: -2px; }
.imm-pp-btn { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 168px; height: 20px; padding: 0 6px 0 7px; border-radius: 7px; border: 1px solid rgba(var(--tint), 0.35); background: rgba(var(--tint), 0.12); color: var(--text-hi); font: inherit; font-size: calc(10.5px * var(--font-scale, 1)); cursor: pointer; transition: background 0.12s, border-color 0.12s; }
.imm-pp-btn:hover, .imm-pp-btn[aria-expanded='true'] { background: rgba(var(--tint), 0.22); border-color: rgba(var(--tint-soft), 0.6); }
.imm-pp-btn:focus-visible { outline: 2px solid rgba(var(--tint-soft), 0.8); outline-offset: 1px; }
.imm-pp-btn:disabled { opacity: 0.55; cursor: default; }
.imm-pp-icon { flex: 0 0 auto; width: 11px; height: 11px; color: var(--accent); }
.imm-pp-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-pp-chev { flex: 0 0 auto; width: 8px; height: 8px; color: var(--text-2); transition: transform 0.16s ease; }
.imm-pp-btn[aria-expanded='true'] .imm-pp-chev { transform: rotate(180deg); }
.imm-pp-menu { position: fixed; z-index: 1000; display: flex; flex-direction: column; padding: 4px; border-radius: 10px; background: var(--popover); border: 1px solid rgba(var(--tint), 0.45); box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45); overflow-y: auto; scrollbar-width: thin; font-size: calc(11.5px * var(--font-scale, 1)); color: var(--text); opacity: 0; transform: translateY(-4px) scale(0.98); transform-origin: top left; transition: opacity 0.14s ease, transform 0.14s ease; }
.imm-pp-menu.up { transform: translateY(4px) scale(0.98); transform-origin: bottom left; }
.imm-pp-menu.open { opacity: 1; transform: none; }
.imm-pp-head { padding: 4px 8px 5px; font-size: calc(9.5px * var(--font-scale, 1)); font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--muted); }
.imm-pp-item { display: flex; align-items: center; gap: 7px; padding: 6px 8px; border-radius: 7px; cursor: pointer; outline: none; white-space: nowrap; }
.imm-pp-item:hover, .imm-pp-item:focus { background: rgba(var(--tint), 0.2); }
.imm-pp-item[aria-checked='true'] { color: #fff; font-weight: 600; }
.imm-pp-mark { flex: 0 0 12px; width: 12px; text-align: center; color: var(--accent); }
.imm-pp-item .imm-pp-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.imm-pp-sep { height: 1px; margin: 4px 6px; background: rgba(var(--tint), 0.25); flex: 0 0 auto; }
.imm-pp-item.manage { color: var(--accent-soft); }
@media (prefers-reduced-motion: reduce) { .imm-pp, .imm-pp-menu, .imm-pp-chev { transition: none; } }
:root[data-theme='light'] .imm-pp-btn { color: var(--accent-text); background: rgba(var(--tint-strong), 0.07); border-color: rgba(var(--tint-strong), 0.3); }
:root[data-theme='light'] .imm-pp-icon, :root[data-theme='light'] .imm-pp-mark { color: var(--accent-deep); }
:root[data-theme='light'] .imm-pp-menu { background: #fff; color: var(--text); border-color: rgba(var(--tint-strong), 0.3); box-shadow: 0 10px 28px rgba(var(--shade), 0.18); }
:root[data-theme='light'] .imm-pp-item[aria-checked='true'] { color: var(--text); }
:root[data-theme='light'] .imm-pp-item:hover, :root[data-theme='light'] .imm-pp-item:focus { background: rgba(var(--tint-strong), 0.1); }
:root[data-theme='light'] .imm-pp-item.manage { color: var(--accent-deep); }
`

const ICON =
  '<svg class="imm-pp-icon" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1 11 3.5 6 6 1 3.5Z" fill="currentColor" opacity=".9"/><path d="M1.6 6.2 6 8.4l4.4-2.2M1.6 8.6 6 10.8l4.4-2.2" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const CHEVRON = '<svg class="imm-pp-chev" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 2.6 4 5.6 7 2.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>'

let styled = false
let menuSeq = 0

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

export class ProfilePicker {
  readonly root: HTMLDivElement
  private readonly button: HTMLButtonElement
  private readonly nameEl: HTMLSpanElement
  private readonly menuId = `imm-pp-menu-${++menuSeq}`
  private menu: HTMLDivElement | null = null
  private profiles: PickerProfile[] = []
  private selected = ''
  private shown = false

  constructor(private readonly handlers: PickerHandlers) {
    if (!styled) {
      styled = true
      const style = document.createElement('style')
      style.textContent = CSS
      document.head.append(style)
    }
    this.root = el('div', 'imm-pp')
    this.button = el('button', 'imm-pp-btn')
    this.button.type = 'button'
    this.button.setAttribute('aria-haspopup', 'menu')
    this.button.setAttribute('aria-expanded', 'false')
    this.button.setAttribute('aria-controls', this.menuId)
    this.button.insertAdjacentHTML('afterbegin', ICON)
    this.nameEl = el('span', 'imm-pp-name')
    this.button.append(this.nameEl)
    this.button.insertAdjacentHTML('beforeend', CHEVRON)
    this.button.addEventListener('click', () => (this.menu ? this.close(true) : this.open('selected')))
    this.button.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        this.open(e.key === 'ArrowDown' ? 'selected' : 'last')
      }
    })
    this.root.append(this.button)
    this.setShown(false)
  }

  /** Список профилей из настроек. Выбранный, которого больше нет, ждёт ответа main (там он уже «Стандартный»). */
  setProfiles(list: PickerProfile[]): void {
    this.profiles = list.map((p) => ({ id: p.id, name: p.name }))
    this.renderButton()
    if (this.menu) this.fillMenu(this.menu, 'keep')
  }

  setSelected(id: string): void {
    this.selected = id
    this.renderButton()
    if (this.menu) this.fillMenu(this.menu, 'keep')
  }

  has(id: string): boolean {
    return this.profiles.some((p) => p.id === id)
  }

  /** Показать вместе с тумблером «Погружение» (плавно раскрывается) или спрятать. */
  setShown(shown: boolean): void {
    this.shown = shown
    this.root.classList.toggle('shown', shown)
    this.root.inert = !shown
    this.root.setAttribute('aria-hidden', String(!shown))
    if (!shown) this.close(false)
  }

  private current(): PickerProfile | undefined {
    return this.profiles.find((p) => p.id === this.selected)
  }

  private renderButton(): void {
    const name = this.current()?.name ?? ''
    this.nameEl.textContent = name
    this.button.disabled = !name
    this.button.title = name ? `Профиль погружения этого чата: «${name}». Новый выбор действует со следующего сообщения.` : ''
    this.button.setAttribute('aria-label', name ? `Профиль погружения: ${name}` : 'Профиль погружения')
  }

  private items(menu: HTMLElement): HTMLElement[] {
    return Array.from(menu.querySelectorAll<HTMLElement>('.imm-pp-item'))
  }

  private fillMenu(menu: HTMLDivElement, focus: 'selected' | 'last' | 'keep'): void {
    const focusedId = (document.activeElement as HTMLElement | null)?.dataset?.id
    menu.replaceChildren(el('div', 'imm-pp-head', 'Профиль погружения'))
    for (const p of this.profiles) {
      const item = el('div', 'imm-pp-item')
      item.setAttribute('role', 'menuitemradio')
      item.setAttribute('aria-checked', String(p.id === this.selected))
      item.tabIndex = -1
      item.dataset.id = p.id
      item.append(el('span', 'imm-pp-mark', p.id === this.selected ? '✓' : ''), el('span', 'imm-pp-label', p.name))
      item.title = p.name
      item.addEventListener('click', () => this.pick(p.id))
      menu.append(item)
    }
    const sep = el('div', 'imm-pp-sep')
    sep.setAttribute('role', 'separator')
    const manage = el('div', 'imm-pp-item manage')
    manage.setAttribute('role', 'menuitem')
    manage.tabIndex = -1
    manage.dataset.id = '__manage'
    manage.append(el('span', 'imm-pp-mark', '⚙'), el('span', 'imm-pp-label', 'Управлять профилями…'))
    manage.addEventListener('click', () => {
      this.close(false)
      this.handlers.onManage()
    })
    menu.append(sep, manage)
    const items = this.items(menu)
    const target =
      focus === 'keep'
        ? items.find((i) => i.dataset.id === focusedId)
        : focus === 'last'
          ? items[items.length - 1]
          : (items.find((i) => i.getAttribute('aria-checked') === 'true') ?? items[0])
    target?.focus()
  }

  private open(focus: 'selected' | 'last'): void {
    if (this.menu || !this.shown || this.profiles.length === 0) return
    const menu = el('div', 'imm-pp-menu')
    menu.id = this.menuId
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', 'Профиль погружения')
    menu.addEventListener('keydown', (e) => this.onMenuKey(e, menu))
    document.body.append(menu)
    this.menu = menu
    this.place(menu)
    this.fillMenu(menu, focus)
    this.button.setAttribute('aria-expanded', 'true')
    window.requestAnimationFrame(() => menu.classList.add('open'))
    document.addEventListener('pointerdown', this.onOutside, true)
    window.addEventListener('blur', this.onBlur)
    window.addEventListener('resize', this.onBlur)
  }

  /** Под кнопкой или над ней — где больше места; ширина не меньше 200 px и не шире окна. */
  private place(menu: HTMLDivElement): void {
    const r = this.button.getBoundingClientRect()
    const margin = 8
    const vw = window.innerWidth
    const vh = window.innerHeight
    const width = Math.min(Math.max(r.width, 200), vw - margin * 2)
    menu.style.width = `${width}px`
    menu.style.left = `${Math.min(Math.max(margin, r.left), vw - width - margin)}px`
    // высота по числу пунктов: шапка, профили, разделитель, «Управлять профилями…»
    const natural = 30 + (this.profiles.length + 1) * 28 + 9 + 10
    const below = vh - r.bottom - margin - 4
    const above = r.top - margin - 4
    const up = natural > below && above > below
    menu.style.maxHeight = `${Math.max(90, up ? above : below)}px`
    if (up) {
      menu.classList.add('up')
      menu.style.bottom = `${vh - r.top + 4}px`
    } else {
      menu.style.top = `${r.bottom + 4}px`
    }
  }

  private onMenuKey(e: KeyboardEvent, menu: HTMLDivElement): void {
    const items = this.items(menu)
    const i = items.indexOf(document.activeElement as HTMLElement)
    const go = (n: number): void => items[(n + items.length) % items.length]?.focus()
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        go(i + 1)
        break
      case 'ArrowUp':
        e.preventDefault()
        go(i < 0 ? items.length - 1 : i - 1)
        break
      case 'Home':
        e.preventDefault()
        go(0)
        break
      case 'End':
        e.preventDefault()
        go(items.length - 1)
        break
      case 'Enter':
      case ' ':
        e.preventDefault()
        if (i >= 0) items[i].click()
        break
      case 'Escape':
        e.preventDefault()
        this.close(true)
        break
      case 'Tab':
        this.close(false)
        break
    }
  }

  private pick(id: string): void {
    this.close(true)
    if (id === this.selected) return
    this.setSelected(id)
    this.handlers.onPick(id)
  }

  private readonly onOutside = (e: PointerEvent): void => {
    const target = e.target as Node | null
    if (target && (this.menu?.contains(target) || this.button.contains(target))) return
    this.close(false)
  }

  private readonly onBlur = (): void => this.close(false)

  private close(returnFocus: boolean): void {
    const menu = this.menu
    if (!menu) return
    this.menu = null
    this.button.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', this.onOutside, true)
    window.removeEventListener('blur', this.onBlur)
    window.removeEventListener('resize', this.onBlur)
    menu.classList.remove('open')
    window.setTimeout(() => menu.remove(), 150)
    if (returnFocus) this.button.focus()
  }
}
