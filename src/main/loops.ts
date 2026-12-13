/**
 * Защита от циклов в одном ходе: одинаковые вызовы, пара действий по кругу, снимки без действий,
 * действия без видимой реакции.
 *
 * Слабая модель часто повторяет один и тот же шаг: кликает в ту же точку, перечитывает тот же файл,
 * делает снимок за снимком. До вызова LoopWatch.before решает, выполнять ли его; после вызова
 * LoopWatch.after добавляет к ответу инструмента подсказку, что делать дальше.
 */

/** Инструменты, которые только смотрят: повтор снимка не действие. */
const LOOK_TOOLS = new Set(['screen_capture', 'screen_text', 'window_list', 'window_elements', 'get_time', 'wait'])

/** Повтор этих действий обычен: листать страницу, стрелкой идти по списку, ждать вывод фоновой команды. Им порог выше. */
const REPEATABLE = new Set(['ui_scroll', 'ui_key', 'shell_job'])

/** Действия браузера Дипи (инструмент browser), которые только смотрят на страницу или листают её. */
const BROWSER_LOOKS = new Set(['read', 'text', 'tabs', 'screenshot'])
const BROWSER_REPEATABLE = new Set(['scroll', 'key'])

function browserAction(name: string, rawArgs: string): string {
  if (name !== 'browser') return ''
  try {
    const args: unknown = JSON.parse(rawArgs || '{}')
    return args && typeof args === 'object' && !Array.isArray(args) ? String((args as Record<string, unknown>).action ?? '') : ''
  } catch {
    return ''
  }
}

/** Вызов только смотрит: снимок, список окон, чтение страницы в браузере. */
export function looksOnly(name: string, rawArgs: string): boolean {
  return LOOK_TOOLS.has(name) || BROWSER_LOOKS.has(browserAction(name, rawArgs))
}

function repeatable(name: string, rawArgs: string): boolean {
  return REPEATABLE.has(name) || BROWSER_REPEATABLE.has(browserAction(name, rawArgs))
}

/** Точки кликов сравниваются с допуском: клики в 12 пикселях друг от друга считаются одним кликом. */
const POINT_TOLERANCE = 12

const HINT_AT = 3
const BLOCK_AT = 5
const REPEATABLE_BLOCK_AT = 10
const LOOKS_HINT_AT = 3
const LOOKS_BLOCK_AT = 6
const NO_EFFECT_HINT_AT = 3

export interface LoopVerdict {
  /** вызов не выполнять: этот текст уходит модели ответом инструмента */
  block?: string
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) out[key] = canonical((value as Record<string, unknown>)[key])
    return out
  }
  return value
}

/** Подпись вызова: имя и аргументы без порядка ключей. Координаты x и y отдельно: они сравниваются с допуском. */
export interface CallSignature {
  key: string
  x?: number
  y?: number
}

export function callSignature(name: string, rawArgs: string): CallSignature {
  let args: unknown = {}
  try {
    args = rawArgs.trim() ? JSON.parse(rawArgs) : {}
  } catch {
    return { key: `${name}:${rawArgs.trim()}` }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { key: `${name}:${JSON.stringify(args)}` }
  const copy = { ...(args as Record<string, unknown>) }
  const x = Number(copy.x)
  const y = Number(copy.y)
  const point = Number.isFinite(x) && Number.isFinite(y)
  if (point) {
    delete copy.x
    delete copy.y
  }
  // force и if_changed не меняют суть действия
  delete copy.force
  delete copy.if_changed
  const key = `${name}:${JSON.stringify(canonical(copy))}`
  return point ? { key, x, y } : { key }
}

/** Тот же вызов: те же аргументы, точка в пределах POINT_TOLERANCE. */
export function sameCall(a: CallSignature, b: CallSignature): boolean {
  if (a.key !== b.key) return false
  if (a.x === undefined || a.y === undefined || b.x === undefined || b.y === undefined) return a.x === b.x && a.y === b.y
  return Math.abs(a.x - b.x) <= POINT_TOLERANCE && Math.abs(a.y - b.y) <= POINT_TOLERANCE
}

/** Ответ инструмента говорит, что действие не изменило экран или не выполнено. */
export function noVisibleEffect(output: string): boolean {
  return /Видимой реакции нет|НЕ выполнено|не дали видимой реакции/.test(output)
}

interface Entry {
  signature: CallSignature
  /** повтор этого вызова считается циклом: действие без видимой реакции или не управление ПК */
  counts: boolean
}

export class LoopWatch {
  private entries: Entry[] = []
  private looks = 0
  private noEffect = 0
  private blocks = 0

  /**
   * Решение до вызова. Смотрящие инструменты блокируются только длинной серией без действий.
   * ui: вызов управляет ПК. Клик с видимой реакцией (кнопка «Далее» в мастере) повтором не считается.
   */
  before(name: string, rawArgs: string): LoopVerdict {
    if (looksOnly(name, rawArgs)) {
      if (this.looks + 1 >= LOOKS_BLOCK_AT) {
        return this.block(
          `Не выполнено: это ${this.looks + 1}-й просмотр подряд без единого действия. Экран не меняется от того, что ты на него смотришь. ` +
            'Выбери действие по последнему снимку или ответь пользователю, что видишь и что мешает.'
        )
      }
      return {}
    }
    const signature = callSignature(name, rawArgs)
    const same = this.repeats(signature) + 1
    const limit = repeatable(name, rawArgs) ? REPEATABLE_BLOCK_AT : BLOCK_AT
    if (same >= limit) {
      return this.block(
        `Не выполнено: это ${same}-й одинаковый вызов ${name} с теми же аргументами в этой задаче. Повтор даёт тот же результат. ` +
          'Сделай по-другому: другой элемент или координаты по свежему снимку, клавиатура вместо мыши, window_click_element, другая команда. ' +
          'Если другого способа нет, остановись и коротко объясни пользователю, что не получается.'
      )
    }
    return {}
  }

  /** После вызова: запомнить и вернуть подсказку для модели (пустая строка, если всё в порядке). */
  after(name: string, rawArgs: string, output: string, ui: boolean): string {
    if (looksOnly(name, rawArgs)) {
      this.looks += 1
      if (this.looks === LOOKS_HINT_AT) {
        return `Это ${this.looks}-й просмотр подряд без действий. Хватит смотреть: выбери действие или ответь пользователю.`
      }
      return ''
    }
    this.looks = 0
    const signature = callSignature(name, rawArgs)
    const missed = noVisibleEffect(output)
    this.entries.push({ signature, counts: !ui || missed })
    if (this.entries.length > 40) this.entries.shift()
    const hints: string[] = []
    const same = this.repeats(signature)
    const limit = repeatable(name, rawArgs) ? REPEATABLE_BLOCK_AT : BLOCK_AT
    if (same >= HINT_AT && !repeatable(name, rawArgs)) {
      hints.push(
        `Ты уже ${same} раза вызвала ${name} с теми же аргументами. На ${limit}-й раз вызов не выполнится. Если результат не тот, смени подход.`
      )
    } else if (this.cycling()) {
      hints.push('Последние действия повторяют одну и ту же пару шагов по кругу. Остановись и выбери другой путь или спроси пользователя.')
    }
    if (missed) {
      this.noEffect += 1
      if (this.noEffect >= NO_EFFECT_HINT_AT && name === 'browser') {
        hints.push(
          `${this.noEffect} действия подряд без видимой реакции. Проверь по свежему списку (browser read), тот ли это элемент; ` +
            'посмотри страницу снимком (browser screenshot); попробуй клавиатуру (key) или другой элемент.'
        )
      } else if (this.noEffect >= NO_EFFECT_HINT_AT) {
        hints.push(
          `${this.noEffect} действия подряд без видимой реакции. Проверь: то ли окно активно (window_list), не закрывает ли точку другое окно, ` +
            'не промахиваешься ли (screen_capture с zoom на нужную область). Попробуй клавиатуру или window_click_element.'
        )
      }
    } else {
      this.noEffect = 0
    }
    return hints.join(' ')
  }

  /** Сколько вызовов в этой задаче остановлено защитой. */
  get blocked(): number {
    return this.blocks
  }

  private block(text: string): LoopVerdict {
    this.blocks += 1
    return { block: text }
  }

  private repeats(signature: CallSignature): number {
    return this.entries.filter((e) => e.counts && sameCall(e.signature, signature)).length
  }

  /** Последние 6 действий: A B A B A B или A B C A B C. */
  private cycling(): boolean {
    const s = this.entries.map((e) => e.signature)
    if (s.length < 6) return false
    const tail = s.slice(-6)
    for (const period of [2, 3]) {
      const head = tail.slice(0, period)
      // в периоде разные шаги: A A A A A A это повтор, его считает repeats
      if (head.some((a, i) => head.some((b, j) => i < j && sameCall(a, b)))) continue
      if (tail.every((v, i) => sameCall(v, tail[i % period]))) return true
    }
    return false
  }
}
