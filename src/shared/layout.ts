/**
 * Окно персонажа = рамка персонажа + прозрачные поля вокруг.
 *
 * Рамка персонажа (BASE_W × BASE_H при масштабе 1) — место, где Дипи стоит в обычной позе.
 * Поля нужны, чтобы при перетаскивании (качание до 20°), прыжках, поднятых руках и наведении
 * (увеличение на 6%) картинка не обрезалась краем окна. Сквозь поля клики проходят на рабочий стол:
 * main делает их прозрачными для мыши (см. overChibi в src/main/index.ts).
 *
 * Модуль без Electron: его используют и main, и окно персонажа.
 */

/** Базовый размер рамки персонажа при масштабе 1. */
export const BASE_W = 240
export const BASE_H = 262

/** Поля в долях рамки персонажа: по бокам от ширины, сверху и снизу от высоты. */
export const ROOM = { side: 0.25, top: 0.14, bottom: 0.04 }

/** Размер окна для рамки персонажа. */
export function windowForBox(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.round(width * (1 + 2 * ROOM.side)),
    height: Math.round(height * (1 + ROOM.top + ROOM.bottom))
  }
}

/** Поля в пикселях для окна этого размера. */
export function roomFor(width: number, height: number): { left: number; top: number; right: number; bottom: number } {
  const boxW = width / (1 + 2 * ROOM.side)
  const boxH = height / (1 + ROOM.top + ROOM.bottom)
  const left = Math.round(boxW * ROOM.side)
  const top = Math.round(boxH * ROOM.top)
  return { left, top, right: width - left - Math.round(boxW), bottom: height - top - Math.round(boxH) }
}

/** Рамка персонажа внутри окна с такими границами (в координатах экрана). */
export function boxOf(win: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const r = roomFor(win.width, win.height)
  return { x: win.x + r.left, y: win.y + r.top, width: win.width - r.left - r.right, height: win.height - r.top - r.bottom }
}

/** Поля в долях окна: для CSS окна персонажа. */
export function roomFractions(): { side: number; top: number; bottom: number } {
  const h = 1 + ROOM.top + ROOM.bottom
  return { side: ROOM.side / (1 + 2 * ROOM.side), top: ROOM.top / h, bottom: ROOM.bottom / h }
}

/**
 * Отступы плеера DeepeMascot (в его логических единицах, верх-право-низ-лево), при которых
 * персонаж в окне с полями того же размера, что раньше в окне без полей.
 * 632 — логическая ширина рамки: 600 + поля 16 + 16; высоту плеер вписывает по ширине.
 */
export function mascotPadding(): [number, number, number, number] {
  const unitW = 632
  const unitH = (unitW * BASE_H) / BASE_W
  const side = 16 + ROOM.side * unitW
  return [10 + ROOM.top * unitH, side, 4 + ROOM.bottom * unitH, side]
}

/**
 * Облик «Сфера» (character.form = 'orb'): центр в долях рамки персонажа, радиус в долях её высоты.
 * Диаметр 84% высоты рамки: сфера ростом с Дипи. Окно то же, что у модельки, свечение уходит в поля.
 */
export const ORB = { cx: 0.5, cy: 0.5, r: 0.42 }

/** Настройка размера для облика: у сферы свой размер (character.orbScale), у модельки character.scale. */
export function scaleKeyFor(form: unknown): 'character.scale' | 'character.orbScale' {
  return form === 'orb' ? 'character.orbScale' : 'character.scale'
}

/** Круг сферы в рамке персонажа box (в тех же координатах, что и рамка). */
export function orbCircle(box: { x: number; y: number; width: number; height: number }): { x: number; y: number; r: number } {
  return {
    x: box.x + box.width * ORB.cx,
    y: box.y + box.height * ORB.cy,
    r: Math.min(box.height * ORB.r, box.width * 0.48)
  }
}

/** Целое число пикселей для setPosition/setBounds: Electron падает на -0, NaN и дробных. */
export function px(value: number): number {
  return Math.round(value) || 0
}
