/**
 * Поле «время» в настройках: число с единицей (с, мин, ч) или диапазон «от … до», из которого каждый раз
 * берётся случайное значение. Хранится строкой в секундах: «420» или «180-420». «0» у поля с zeroLabel
 * значит «никогда».
 *
 * Модуль без Electron: проверяется юнит-тестом.
 */

export interface Span {
  /** секунды; min === max — точное время */
  min: number
  max: number
}

export type TimeUnit = 's' | 'min' | 'h'
export const UNIT_SECONDS: Record<TimeUnit, number> = { s: 1, min: 60, h: 3600 }
export const UNIT_LABEL: Record<TimeUnit, string> = { s: 'с', min: 'мин', h: 'ч' }

/** «420» или «180-420» → секунды. Неверная строка → null. */
export function readSpan(stored: unknown): Span | null {
  const text = String(stored ?? '').trim()
  const m = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?$/.exec(text)
  if (!m) return null
  const a = Number(m[1])
  const b = m[2] === undefined ? a : Number(m[2])
  return { min: Math.min(a, b), max: Math.max(a, b) }
}

/** Секунды → строка хранения. */
export function writeSpan(span: Span): string {
  const a = Math.round(span.min)
  const b = Math.round(span.max)
  return a === b ? String(a) : `${a}-${b}`
}

/** Сколько секунд ждать на этот раз: точное время или случайное из диапазона. */
export function pickSeconds(span: Span, random: () => number = Math.random): number {
  return span.min + (span.max - span.min) * random()
}

/** Самая крупная единица, в которой число целое: 90 → 90 с, 120 → 2 мин, 7200 → 2 ч. */
export function bestUnit(seconds: number): TimeUnit {
  if (seconds > 0 && seconds % 3600 === 0) return 'h'
  if (seconds > 0 && seconds % 60 === 0) return 'min'
  return 's'
}

/** «90 с», «2 мин», «1,5 ч». */
export function secondsText(seconds: number): string {
  const unit = bestUnit(seconds)
  const n = seconds / UNIT_SECONDS[unit]
  return `${String(Number(n.toFixed(2))).replace('.', ',')} ${UNIT_LABEL[unit]}`
}

/** Значение словами: «7 мин», «от 3 до 7 мин», «никогда». */
export function spanText(span: Span | null, zeroLabel?: string): string {
  if (!span) return '?'
  if (span.max === 0 && zeroLabel) return zeroLabel
  if (span.min === span.max) return secondsText(span.min)
  const unit = bestUnit(span.min) === bestUnit(span.max) ? bestUnit(span.min) : null
  if (unit) {
    const f = (v: number): string => String(Number((v / UNIT_SECONDS[unit]).toFixed(2))).replace('.', ',')
    return `от ${f(span.min)} до ${f(span.max)} ${UNIT_LABEL[unit]}`
  }
  return `от ${secondsText(span.min)} до ${secondsText(span.max)}`
}

const UNIT_RE: Array<[RegExp, number]> = [
  [/^(с|сек|секунд[аы]?|s|sec|seconds?)$/i, 1],
  [/^(м|мин|минут[аы]?|m|min|minutes?)$/i, 60],
  [/^(ч|час|часа|часов|h|hours?)$/i, 3600]
]

/** «30 с», «2 мин», «1,5 ч», «45» (секунды) → секунды. null — не понять. */
function readOne(text: string, fallbackUnit = 1): number | null {
  const m = /^(\d+(?:[.,]\d+)?)\s*([a-zа-яё]*)\.?$/i.exec(text.trim())
  if (!m) return null
  const n = Number(m[1].replace(',', '.'))
  if (!m[2]) return n * fallbackUnit
  const unit = UNIT_RE.find(([re]) => re.test(m[2]))
  return unit ? n * unit[1] : null
}

/**
 * Время словами (от модели в set_setting или из поля ввода) → диапазон в секундах.
 * «30 с», «2 мин», «30 с…1 мин», «от 30 с до 1 мин», «30-60 с», «никогда» (0). Число без единицы — секунды.
 */
export function parseSpan(raw: string): Span | null {
  const text = raw.trim().toLowerCase().replace(/^от\s+/, '')
  if (/^(никогда|не|выкл|off|never)$/.test(text)) return { min: 0, max: 0 }
  const parts = text.split(/\s*(?:…|\.\.\.|\s-\s|-|–|\sдо\s)\s*/).filter(Boolean)
  if (parts.length === 1) {
    const v = readOne(parts[0])
    return v === null ? null : { min: v, max: v }
  }
  if (parts.length !== 2) return null
  // «30-60 с»: единица второй части относится и к первой
  const unitOfSecond = /([a-zа-яё]+)\.?$/i.exec(parts[1])?.[1]
  const secondFactor = unitOfSecond ? UNIT_RE.find(([re]) => re.test(unitOfSecond))?.[1] ?? 1 : 1
  const a = readOne(parts[0], secondFactor)
  const b = readOne(parts[1])
  if (a === null || b === null) return null
  return { min: Math.min(a, b), max: Math.max(a, b) }
}

/** Привести диапазон к пределам поля (секунды). 0 остаётся, если у поля есть «никогда». */
export function clampSpan(span: Span, min: number, max: number, allowZero: boolean): Span {
  const fit = (v: number): number => (allowZero && v === 0 ? 0 : Math.min(max, Math.max(min, Math.round(v))))
  const a = fit(span.min)
  const b = fit(span.max)
  // «никогда» не смешивается с числом: 0…60 значит 60
  if (allowZero && (a === 0) !== (b === 0)) return { min: Math.max(a, b), max: Math.max(a, b) }
  return { min: Math.min(a, b), max: Math.max(a, b) }
}
