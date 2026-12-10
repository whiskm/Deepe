/**
 * Сетка координат на снимке экрана: тонкие линии и подписи чисел.
 *
 * Модель плохо оценивает координаты точки на глаз: промахивается на десятки пикселей по мелким кнопкам.
 * С сеткой она читает ближайшие подписи («кнопка правее линии 400 и ниже линии 300») и попадает точнее.
 * На увеличенном фрагменте подписи показывают координаты полного снимка: ui_click всегда берёт числа
 * в одной системе, какой бы снимок модель ни смотрела.
 *
 * Работа идёт прямо по байтам картинки (BGRA из nativeImage.toBitmap): без зависимостей и шрифтов.
 * Цвета симметричны по красному и синему (пурпурный, чёрный, белый), поэтому порядок каналов не важен.
 */

/** Цифры 5×7: по строке на ряд, 1 значит пиксель закрашен. */
const DIGITS: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100']
}

const GLYPH_W = 5
const GLYPH_H = 7

export interface Bitmap {
  /** BGRA или RGBA, 4 байта на пиксель */
  data: Buffer
  width: number
  height: number
}

/** Подпись сетки: где её поставить на картинке и какое число написать. */
export interface GridLine {
  /** позиция линии на картинке, пиксели */
  at: number
  /** число на подписи: координата полного снимка */
  value: number
}

export interface GridSpec {
  vertical: GridLine[]
  horizontal: GridLine[]
}

function blend(img: Bitmap, x: number, y: number, rgb: [number, number, number], alpha: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return
  const o = (y * img.width + x) * 4
  // r и b одинаковы у всех цветов модуля: каналы 0 и 2 получают одно значение
  img.data[o] = Math.round(img.data[o] * (1 - alpha) + rgb[2] * alpha)
  img.data[o + 1] = Math.round(img.data[o + 1] * (1 - alpha) + rgb[1] * alpha)
  img.data[o + 2] = Math.round(img.data[o + 2] * (1 - alpha) + rgb[0] * alpha)
  img.data[o + 3] = 255
}

const LINE: [number, number, number] = [255, 0, 255]
const LABEL_BG: [number, number, number] = [0, 0, 0]
const LABEL_FG: [number, number, number] = [255, 255, 255]

/** Размер подписи из n цифр при увеличении scale. */
export function labelSize(digits: number, scale: number): { w: number; h: number } {
  return { w: digits * (GLYPH_W + 1) * scale + scale * 2, h: GLYPH_H * scale + scale * 2 }
}

/** Число в прямоугольнике: чёрный фон, белые цифры. x, y: левый верхний угол. */
export function drawLabel(img: Bitmap, x: number, y: number, text: string, scale: number): void {
  const { w, h } = labelSize(text.length, scale)
  const left = Math.max(0, Math.min(img.width - w, x))
  const top = Math.max(0, Math.min(img.height - h, y))
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) blend(img, left + xx, top + yy, LABEL_BG, 0.72)
  let cx = left + scale
  for (const ch of text) {
    const glyph = DIGITS[ch]
    if (glyph) {
      for (let gy = 0; gy < GLYPH_H; gy++) {
        for (let gx = 0; gx < GLYPH_W; gx++) {
          if (glyph[gy][gx] !== '1') continue
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) blend(img, cx + gx * scale + sx, top + scale + gy * scale + sy, LABEL_FG, 1)
        }
      }
    }
    cx += (GLYPH_W + 1) * scale
  }
}

/** Красивый шаг сетки: ближайшее сверху из 5, 10, 20, 25, 50, 100, 200. */
export function niceStep(raw: number): number {
  for (const s of [5, 10, 20, 25, 50, 100, 200, 250, 500]) if (s >= raw) return s
  return 1000
}

/**
 * Линии сетки для области [from, from + span) полного снимка, показанной на size пикселях картинки.
 * Шаг выбирается так, чтобы линии шли примерно через каждые 100 пикселей картинки.
 */
export function gridLines(from: number, span: number, size: number): GridLine[] {
  const zoom = size / Math.max(1, span)
  const step = niceStep(100 / zoom)
  const out: GridLine[] = []
  for (let v = Math.ceil(from / step) * step; v < from + span; v += step) {
    const at = Math.round((v - from) * zoom)
    if (at <= 0 || at >= size) continue
    out.push({ at, value: v })
  }
  return out
}

/**
 * Нарисовать сетку: полупрозрачные пурпурные линии и подписи. Подписи X идут вдоль верхнего и нижнего края
 * и через каждые 4 горизонтальные линии; подписи Y вдоль левого и правого края и через каждые 4 вертикальные.
 * Так у любой точки рядом есть число по обеим осям.
 */
export function drawGrid(img: Bitmap, spec: GridSpec): void {
  // увеличенный фрагмент шириной 1024 тоже с крупными цифрами: мелкие модель читает с ошибками
  const scale = img.width >= 900 ? 2 : 1
  for (const line of spec.vertical) for (let y = 0; y < img.height; y++) blend(img, line.at, y, LINE, 0.38)
  for (const line of spec.horizontal) for (let x = 0; x < img.width; x++) blend(img, x, line.at, LINE, 0.38)
  const h = labelSize(1, scale).h
  // внутренние подписи X ниже подписей Y той же линии: на пересечениях числа не накладываются
  const rowsForX = [0, img.height - h, ...spec.horizontal.filter((_, i) => i % 4 === 3).map((l) => l.at + Math.ceil(h / 2) + 2)]
  const colsForY = spec.vertical.filter((_, i) => i % 4 === 3).map((l) => l.at + 2)
  for (const line of spec.vertical) {
    const text = String(line.value)
    const w = labelSize(text.length, scale).w
    for (const y of rowsForX) drawLabel(img, line.at - Math.round(w / 2), y, text, scale)
  }
  for (const line of spec.horizontal) {
    const text = String(line.value)
    const w = labelSize(text.length, scale).w
    for (const x of [0, img.width - w, ...colsForY]) drawLabel(img, x, line.at - Math.round(h / 2), text, scale)
  }
}
