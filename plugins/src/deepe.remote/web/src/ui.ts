/** Мелкие помощники DOM оболочки сайта. */

export type Child = Node | string | null | undefined | false

/** Элемент с атрибутами и детьми; строки становятся текстом, а не HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
  for (const child of children) if (child !== null && child !== undefined && child !== false) el.append(child)
  return el
}

export function button(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const el = h('button', { type: 'button', class: cls }, label)
  el.addEventListener('click', onClick)
  return el
}

export function byId<T extends HTMLElement>(id: string, kind: { new (): T }): T {
  const el = document.getElementById(id)
  if (!(el instanceof kind)) throw new Error(`Нет элемента #${id}`)
  return el
}

/** Сайт открыт с главного экрана (как приложение), а не во вкладке браузера. */
export function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean }
  return nav.standalone === true || matchMedia('(display-mode: standalone)').matches
}
