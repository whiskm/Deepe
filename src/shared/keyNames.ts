/**
 * Клавиши по именам для ui_key: «enter», «ctrl+c», «alt+f4», «shift+tab».
 * Модель путает виртуальные коды Windows (13, 27, 0x56), а имена пишет без ошибок.
 */

export const MODIFIERS = ['ctrl', 'alt', 'shift', 'win'] as const
export type Modifier = (typeof MODIFIERS)[number]

const MODIFIER_NAMES: Record<string, Modifier> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  ctl: 'ctrl',
  alt: 'alt',
  shift: 'shift',
  win: 'win',
  windows: 'win',
  meta: 'win',
  cmd: 'win',
  super: 'win'
}

const NAMED: Record<string, number> = {
  enter: 13,
  return: 13,
  esc: 27,
  escape: 27,
  tab: 9,
  space: 32,
  spacebar: 32,
  backspace: 8,
  bksp: 8,
  delete: 46,
  del: 46,
  insert: 45,
  ins: 45,
  home: 36,
  end: 35,
  pageup: 33,
  pgup: 33,
  pagedown: 34,
  pgdn: 34,
  up: 38,
  down: 40,
  left: 37,
  right: 39,
  arrowup: 38,
  arrowdown: 40,
  arrowleft: 37,
  arrowright: 39,
  capslock: 20,
  printscreen: 44,
  prtsc: 44,
  menu: 93,
  apps: 93,
  contextmenu: 93,
  pause: 19,
  numlock: 144,
  scrolllock: 145,
  volumeup: 175,
  volumedown: 174,
  volumemute: 173,
  mute: 173,
  playpause: 179,
  medianext: 176,
  mediaprev: 177,
  // знаки на основных клавишах (раскладка США)
  ';': 186,
  '=': 187,
  plus: 187,
  ',': 188,
  comma: 188,
  '-': 189,
  minus: 189,
  '.': 190,
  period: 190,
  '/': 191,
  '`': 192,
  '[': 219,
  '\\': 220,
  ']': 221,
  "'": 222
}

export interface ParsedKey {
  vk: number
  modifiers: Modifier[]
}

/** Виртуальный код одной клавиши по имени: буква, цифра, f1..f24, имя из NAMED. null: не знаю такой. */
export function keyCode(name: string): number | null {
  const key = name.trim().toLowerCase().replace(/[\s_]/g, '')
  if (!key) return null
  if (/^[a-z]$/.test(key)) return key.toUpperCase().charCodeAt(0)
  if (/^[0-9]$/.test(key)) return key.charCodeAt(0)
  const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(key)
  if (f) return 111 + Number(f[1])
  if (Object.hasOwn(NAMED, key)) return NAMED[key]
  if (Object.hasOwn(MODIFIER_NAMES, key)) return { ctrl: 17, alt: 18, shift: 16, win: 91 }[MODIFIER_NAMES[key]]
  return null
}

/**
 * «ctrl+shift+t» в код клавиши и модификаторы. Последняя часть: клавиша, остальные: модификаторы.
 * Одиночный модификатор («win») нажимается как обычная клавиша. Ошибка: строка с объяснением.
 */
export function parseKey(text: string): ParsedKey | string {
  const raw = text.trim()
  if (!raw) return 'Пустое имя клавиши.'
  // «ctrl++» и «ctrl+plus»: плюс как клавиша
  const parts = raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '='] : raw.split('+')
  const names = parts.map((p) => p.trim()).filter(Boolean)
  if (names.length === 0) return `Не понимаю клавишу «${raw}».`
  const keyName = names[names.length - 1]
  const modifiers: Modifier[] = []
  for (const part of names.slice(0, -1)) {
    const m = MODIFIER_NAMES[part.toLowerCase()]
    if (!m) return `«${part}» не модификатор. Модификаторы: ctrl, alt, shift, win. Пример: ctrl+shift+t.`
    if (!modifiers.includes(m)) modifiers.push(m)
  }
  const vk = keyCode(keyName)
  if (vk === null) {
    return `Не знаю клавишу «${keyName}». Примеры: enter, esc, tab, space, backspace, delete, up, down, left, right, home, end, pageup, pagedown, f1..f12, a..z, 0..9.`
  }
  return { vk, modifiers }
}
