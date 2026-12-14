/**
 * «Размер текста»: общий множитель ui.fontScale и отдельный ползунок у каждой части Deepe.
 * Итоговый масштаб части = общий × часть% (× телефон% на сайте телефона), но не меньше 0.5 и не больше 2:
 * мельче буквы не читаются, крупнее не помещаются в окна. Стили пишут размер шрифта как
 * calc(12px * var(--font-scale, 1)); applyTheme (renderer/shared/ui.ts) ставит --font-scale окна
 * и --fs-<часть> для частей внутри окна.
 */

type Values = Record<string, string | number | boolean>

export const TEXT_SCALE_KEY = 'ui.fontScale'
export const TEXT_PHONE_KEY = 'ui.fontPhone'
export const TEXT_SCALE_MIN = 0.5
export const TEXT_SCALE_MAX = 2

/** Части с отдельным ползунком: ключ настройки в процентах. */
export const TEXT_AREAS = {
  chat: 'ui.fontChat',
  popup: 'ui.fontPopup',
  mini: 'ui.fontMini',
  settings: 'ui.fontSettings',
  stats: 'ui.fontStats',
  plugins: 'ui.fontPlugins',
  windows: 'ui.fontWindows',
  welcome: 'ui.fontWelcome'
} as const

export type TextArea = keyof typeof TEXT_AREAS

export const TEXT_AREA_LIST = Object.keys(TEXT_AREAS) as TextArea[]

function num(values: Values, key: string, fallback: number): number {
  const n = Number(values[key] ?? fallback)
  return Number.isFinite(n) ? n : fallback
}

/** Множитель букв части окна: 1.25 при общем 1 и части 125%. */
export function textScale(values: Values, area: TextArea, phone = false): number {
  const global = Math.min(2, Math.max(0.05, num(values, TEXT_SCALE_KEY, 1)))
  const part = Math.min(200, Math.max(50, num(values, TEXT_AREAS[area], 100))) / 100
  const device = phone ? Math.min(200, Math.max(50, num(values, TEXT_PHONE_KEY, 100))) / 100 : 1
  const scale = Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, global * part * device))
  return Math.round(scale * 1000) / 1000
}

/**
 * Прежний «Размер текста» хранился в процентах (80…150). Множитель не больше 2, поэтому число больше 2
 * это старые проценты: 125 становится 1.25 (шаг ползунка 0.05).
 */
export function migrateTextScale(stored: unknown): number | null {
  const n = Number(stored)
  if (!Number.isFinite(n) || n <= 2) return null
  return Math.min(2, Math.max(0.05, Math.round(n / 5) / 20))
}
