/**
 * Иконки окон Deepe: свои SVG в линейном стиле (сетка 24×24, линия 1.8, скруглённые концы).
 * Цвет берут из currentColor, размер из атрибутов width/height или из CSS.
 *
 * Разметка постоянная и не содержит данных пользователя, поэтому её можно вставлять через innerHTML.
 * В HTML окна кнопке достаточно атрибута data-icon="имя": mountIcons() вставит иконку перед текстом.
 */

const ICONS = {
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-up': '<path d="m6 15 6-6 6 6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  'arrow-up': '<path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/>',
  'arrow-down': '<path d="M12 5v14M18.5 12.5 12 19l-6.5-6.5"/>',
  'arrow-left': '<path d="M19 12H5M11.5 5.5 5 12l6.5 6.5"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.4" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="m3 3 18 18"/><path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.7 16.7 0 0 1-2.7 3.4M6.6 6.6C4 8.3 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.4-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  paperclip: '<path d="M20 11.5 12.3 19.2a5.2 5.2 0 0 1-7.4-7.4l7.9-7.9a3.5 3.5 0 0 1 4.9 4.9l-7.9 7.9a1.75 1.75 0 0 1-2.5-2.5l7.3-7.3"/>',
  camera: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.8l1.5-2h4.4l1.5 2h1.8A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5Z"/><circle cx="12" cy="12.5" r="3.3"/>',
  /** в большое окно */
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  /** в маленькое окно */
  shrink: '<path d="M4 14h6v6M20 10h-6V4M14 10l6.5-6.5M10 14l-6.5 6.5"/>',
  /** во весь экран: окно приложения */
  fullscreen: '<path d="M8 3.5H5.5a2 2 0 0 0-2 2V8M20.5 8V5.5a2 2 0 0 0-2-2H16M3.5 16v2.5a2 2 0 0 0 2 2H8M16 20.5h2.5a2 2 0 0 0 2-2V16"/>',
  /** вернуть из окна приложения в окно у Дипи */
  window: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9h17"/>',
  pin: '<path d="M9.5 3.5h5l-.9 5.2 3.4 3.3v2h-10v-2l3.4-3.3Z"/><path d="M12 14v6.5"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  chart: '<path d="M4 20h16"/><path d="M7 16.5V12M12 16.5V7.5M17 16.5v-6"/>',
  plugins: '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/><path d="M16.5 4v7M13 7.5h7"/>',
  chat: '<path d="M20 15a2.5 2.5 0 0 1-2.5 2.5H9.5L5 21V6.5A2.5 2.5 0 0 1 7.5 4h10A2.5 2.5 0 0 1 20 6.5Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8"/><path d="M12 7.5V12l3 2"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  upload: '<path d="M12 15.5v-11M7 9l5-5 5 5M5 20h14"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  'check-circle': '<circle cx="12" cy="12" r="8.5"/><path d="m8.3 12.3 2.6 2.6 4.9-5.2"/>',
  trash: '<path d="M4.5 7h15M10 11v5.5M14 11v5.5M6.5 7l.9 11.6a2 2 0 0 0 2 1.9h5.2a2 2 0 0 0 2-1.9L17.5 7M9.5 7V4.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
  moon: '<path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7Z"/>',
  sun: '<circle cx="12" cy="12" r="3.8"/><path d="M12 3v2M12 19v2M5.6 5.6 7 7M17 17l1.4 1.4M3 12h2M19 12h2M5.6 18.4 7 17M17 7l1.4-1.4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-4.6-4.6L7 19.5"/>',
  file: '<path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9Z"/><path d="M13.5 3.5V9H19"/>',
  folder: '<path d="M3.5 7.5a2.5 2.5 0 0 1 2.5-2.5h3.5l2 2.5H18a2.5 2.5 0 0 1 2.5 2.5v6.5A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5Z"/>',
  'folder-open': '<path d="M3.5 8a2.5 2.5 0 0 1 2.5-2.5h3.5l2 2.5H17a2.5 2.5 0 0 1 2.5 2.5v.5H5.6a1.5 1.5 0 0 0-1.44 1.08L3.5 15.5Z"/><path d="M4.2 15.5 6 10.2a1.5 1.5 0 0 1 1.42-1h11.3a1 1 0 0 1 .96 1.27l-1.5 5.6a2 2 0 0 1-1.94 1.43H5.4a1.6 1.6 0 0 1-1.2-2.5Z"/>',
  pencil: '<path d="M4 20h4.2l9.4-9.4a2.1 2.1 0 0 0 0-3l-1.2-1.2a2.1 2.1 0 0 0-3 0L4 15.8Z"/><path d="m13.6 7.2 3.2 3.2"/>',
  sparkles: '<path d="m11 4 1.7 4.6L17.3 10l-4.6 1.7L11 16.3l-1.7-4.6L4.7 10l4.6-1.4Z"/><path d="m18 14.5.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z"/>',
  more: '<circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  alert: '<path d="M10.3 4.3 2.8 17.6A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-2.9L13.7 4.3a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  external: '<path d="M14 4h6v6M20 4l-8.5 8.5"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  key: '<circle cx="8" cy="15.5" r="3.8"/><path d="m10.8 12.8 8.7-8.7M16.5 7l2.5 2.5M14 9.5l2 2"/>',
  zap: '<path d="M13 3 5 13.5h6.5L11 21l8-10.5h-6.5Z"/>',
  user: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
  walk: '<circle cx="13.5" cy="4.8" r="1.8"/><path d="m9 21 2.5-6 2.5 2V21M8 11.5l2.6-3.6 3.6.4 2.3 3.2 2.5.5M10.6 7.9 9 13.5"/>',
  keyboard: '<rect x="3" y="6" width="18" height="12" rx="2.4"/><path d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M8 14h8"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2.2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3"/>',
  coins: '<ellipse cx="9" cy="7" rx="5.5" ry="2.5"/><path d="M3.5 7v4.5C3.5 12.9 6 14 9 14s5.5-1.1 5.5-2.5V7"/><path d="M9.5 16.9c.9.4 2.1.6 3.5.6 3 0 5.5-1.1 5.5-2.5V10.5c0-1-1.2-1.8-3-2.2"/>',
  bookmark: '<path d="M6.5 4.5A1.5 1.5 0 0 1 8 3h8a1.5 1.5 0 0 1 1.5 1.5V21L12 17.3 6.5 21Z"/>',
  shield: '<path d="M12 3.5 5 6v5.5c0 4.4 3 7.7 7 9 4-1.3 7-4.6 7-9V6Z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  gauge: '<path d="M4.3 17a8.5 8.5 0 1 1 15.4 0"/><path d="m12 13 3.5-4.5"/><circle cx="12" cy="13.5" r="1.3"/>',
  layout: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M9.5 9.5v10"/>',
  type: '<path d="M4 19 9 5h1.5l5 14M6 14.5h7.5"/><path d="M16 12.5a2.6 2.6 0 0 1 4.5 1.8V19M20.5 16.6c-.6-.5-1.4-.7-2.2-.7-1.5 0-2.6.8-2.6 1.6s.9 1.6 2.2 1.6c1.2 0 2.6-.8 2.6-2.5"/>',
  monitor: '<rect x="3" y="4" width="18" height="12.5" rx="2.2"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  bell: '<path d="M6.5 16V11a5.5 5.5 0 0 1 11 0v5l1.5 2H5Z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  waves: '<path d="M3 9c2.2 0 2.2-1.8 4.5-1.8S9.8 9 12 9s2.2-1.8 4.5-1.8S18.8 9 21 9"/><path d="M3 14c2.2 0 2.2-1.8 4.5-1.8S9.8 14 12 14s2.2-1.8 4.5-1.8S18.8 14 21 14"/><path d="M3 19c2.2 0 2.2-1.8 4.5-1.8S9.8 19 12 19s2.2-1.8 4.5-1.8S18.8 19 21 19"/>',
  loader: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5"/>',
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
  /** знак Deepe: хвост кита и искра */
  logo:
    '<path d="M12 20.5c0-3.8-.9-6.4-3.6-8.1C6 10.9 4.4 9.3 4 6.6c2.4.3 4.6 1.4 6 3.2.8 1 1.4 2.3 2 3.8.6-1.5 1.2-2.8 2-3.8 1.4-1.8 3.6-2.9 6-3.2-.4 2.7-2 4.3-4.4 5.8-2.7 1.7-3.6 4.3-3.6 8.1Z" fill="currentColor" stroke="none"/>' +
    '<path d="m18.6 1.8.55 1.5 1.5.55-1.5.55-.55 1.5-.55-1.5-1.5-.55 1.5-.55Z" fill="currentColor" stroke="none"/>'
} as const

export type IconName = keyof typeof ICONS

export function isIconName(name: string): name is IconName {
  return Object.prototype.hasOwnProperty.call(ICONS, name)
}

/** Разметка иконки: <svg> с классом icon. */
export function iconSvg(name: IconName, size = 16): string {
  return (
    `<svg class="icon icon-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`
  )
}

/** Иконка элементом. */
export function icon(name: IconName, size = 16): SVGSVGElement {
  const box = document.createElement('span')
  box.innerHTML = iconSvg(name, size)
  return box.firstElementChild as SVGSVGElement
}

/** Заменить иконку элемента (первый <svg class="icon">) или вставить её первой. */
export function setIcon(target: Element, name: IconName, size?: number): void {
  const old = target.querySelector(':scope > svg.icon')
  const fresh = icon(name, size ?? Number(old?.getAttribute('width') ?? 16))
  if (old) old.replaceWith(fresh)
  else target.prepend(fresh)
}

/** Кнопка с иконкой и, если есть, подписью. */
export function iconButton(name: IconName, options: { className?: string; title?: string; label?: string; size?: number } = {}): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  if (options.className) button.className = options.className
  if (options.title) {
    button.title = options.title
    if (!options.label) button.setAttribute('aria-label', options.title)
  }
  button.append(icon(name, options.size ?? 16))
  if (options.label) {
    const text = document.createElement('span')
    text.className = 'btn-label'
    text.textContent = options.label
    button.append(text)
  }
  return button
}

/** Иконки по атрибуту data-icon (и data-icon-size) у элементов внутри root. */
export function mountIcons(root: ParentNode = document): void {
  for (const node of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    const name = node.dataset['icon'] ?? ''
    if (!isIconName(name)) continue
    if (node.querySelector(':scope > svg.icon')) continue
    node.prepend(icon(name, Number(node.dataset['iconSize'] ?? 16)))
  }
}
