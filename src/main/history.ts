/**
 * Какую часть переписки видит модель.
 *
 * Окно считается в репликах: сообщения пользователя и ответы Дипи с текстом. Шаги инструментов в счёт
 * не идут. Раньше окно было «30 последних сообщений» вместе с шагами инструментов: задача из 15 вызовов
 * занимала всё окно, и Дипи забывала разговор до неё.
 *
 * Начало окна сдвигается ступенями по нескольку ходов. Пока оно стоит на месте, начало запроса совпадает
 * с прошлым запросом, и DeepSeek считает эту часть по цене кэша: в 50 раз дешевле обычной.
 *
 * В прошлых ходах рассуждения убираются, а шаги инструментов сжимаются по настройке: модель видит, что
 * делала, и не оплачивает полные ответы инструментов в каждом следующем запросе.
 */
import type { StoredMessage } from './chat'
import { dedupePast } from './economy.ts'

/** Шаги инструментов прошлых ходов: полностью, с сокращёнными ответами или только названия инструментов. */
export type PastTools = 'full' | 'brief' | 'none'

export interface HistoryOptions {
  /** сколько реплик видит модель (не меньше; окно берёт ходы целиком) */
  replies: number
  pastTools: PastTools
  /** до скольких символов сокращать ответ и аргументы инструмента прошлого хода (pastTools = brief) */
  pastToolChars: number
  /** «Экономия»: одинаковые результаты инструментов в прошлых ходах остаются только последними */
  dedupe?: boolean
  dedupeMinChars?: number
  dedupeKeepShots?: number
}

/** Сколько символов сэкономлено при сборке истории («Экономия»): заполняет historyFor. */
export interface HistorySavings {
  dedupe?: number
}

export function isPastTools(value: unknown): value is PastTools {
  return value === 'full' || value === 'brief' || value === 'none'
}

/** Реплика: сообщение пользователя или ответ Дипи с текстом. Служебные пометки ленты не считаются. */
export function isReply(m: StoredMessage): boolean {
  if (m.notice) return false
  return m.role === 'user' || (m.role === 'assistant' && m.content.trim() !== '')
}

/** На сколько ходов за раз сдвигается начало окна: около трети окна (окно из N реплик это около N/2 ходов). */
export function windowStep(replies: number): number {
  return Math.max(1, Math.round(replies / 6))
}

/**
 * Индекс в all, с которого модель видит переписку. Окно набирает не меньше replies реплик целыми ходами
 * (ход начинается с сообщения пользователя) и начинается с сообщения пользователя или с начала чата.
 */
export function windowStart(all: StoredMessage[], replies: number): number {
  const starts: number[] = []
  all.forEach((m, i) => {
    if (m.role === 'user' && !m.notice) starts.push(i)
  })
  if (starts.length === 0) return 0
  let count = 0
  let first = starts.length - 1
  for (let t = starts.length - 1; t >= 0; t--) {
    const end = t + 1 < starts.length ? starts[t + 1] : all.length
    for (let i = starts[t]; i < end; i++) if (isReply(all[i])) count += 1
    first = t
    if (count >= replies) break
  }
  const step = windowStep(replies)
  const stepped = Math.floor(first / step) * step
  // окно дошло до первого хода: показываем и то, что было до него (приветствие, вопрос «Любопытства»)
  return stepped === 0 ? 0 : starts[stepped]
}

/** Длинный текст: начало и конец с пометкой, сколько вырезано. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.round(max * 0.7)
  return `${text.slice(0, head)}\n[…сокращено ${text.length - max} символов…]\n${text.slice(text.length - (max - head))}`
}

/** Длинные аргументы вызова: валидный JSON с началом аргументов (API разбирает аргументы как JSON). */
function clipArgs(args: string, max: number): string {
  if (args.length <= max) return args
  return JSON.stringify({ note: `аргументы сокращены, было ${args.length} символов`, start: args.slice(0, Math.min(200, max)) })
}

function withoutReasoning(m: StoredMessage): StoredMessage {
  if (m.reasoning === undefined) return m
  const copy = { ...m }
  delete copy.reasoning
  return copy
}

/** Один прошлый ход для режима none: реплики без шагов, в конце список инструментов хода. */
function bareTurn(turn: StoredMessage[]): StoredMessage[] {
  const out: StoredMessage[] = []
  const used = new Set<string>()
  for (const m of turn) {
    if (m.role === 'tool') continue
    if (m.role === 'assistant' && m.tool_calls) for (const call of m.tool_calls) used.add(call.function.name)
    if (!m.content.trim()) continue
    const last = out[out.length - 1]
    if (m.role === 'assistant' && last?.role === 'assistant') {
      out[out.length - 1] = { ...last, content: `${last.content}\n\n${m.content}` }
      continue
    }
    const copy = withoutReasoning(m)
    if (copy.role === 'assistant' && copy.tool_calls) {
      const plain = { ...copy }
      delete plain.tool_calls
      out.push(plain)
    } else {
      out.push(copy)
    }
  }
  if (used.size > 0) {
    const note = `(в этом ответе использованы инструменты: ${[...used].join(', ')})`
    const last = out[out.length - 1]
    if (last?.role === 'assistant') out[out.length - 1] = { ...last, content: `${last.content}\n${note}` }
    else out.push({ role: 'assistant', content: note, out: null, ts: turn[turn.length - 1]?.ts ?? Date.now() })
  }
  return out
}

/** Прошлые ходы для модели: без рассуждений, шаги инструментов по настройке pastTools. */
export function pastTurns(messages: StoredMessage[], o: HistoryOptions): StoredMessage[] {
  if (o.pastTools === 'none') {
    const out: StoredMessage[] = []
    let turn: StoredMessage[] = []
    for (const m of messages) {
      if (m.role === 'user' && turn.length > 0) {
        out.push(...bareTurn(turn))
        turn = []
      }
      turn.push(m)
    }
    out.push(...bareTurn(turn))
    return out
  }
  return messages.map((m) => {
    const copy = withoutReasoning(m)
    if (o.pastTools === 'full') return copy
    if (copy.role === 'tool') return { ...copy, content: clipText(copy.content, o.pastToolChars) }
    if (copy.role === 'assistant' && copy.tool_calls) {
      return { ...copy, tool_calls: copy.tool_calls.map((c) => ({ ...c, function: { ...c.function, arguments: clipArgs(c.function.arguments, o.pastToolChars) } })) }
    }
    return copy
  })
}

/**
 * Переписка для запроса. current = 'last-user': ход с последним сообщением пользователя идёт целиком
 * (идёт сейчас), остальное сжимается. current = 'none': вся переписка прошлая.
 * start: начало окна, если его задаёт плагин «Расширенные возможности» (слои памяти).
 */
export function historyFor(all: StoredMessage[], o: HistoryOptions, current: 'last-user' | 'none', start = windowStart(all, o.replies), info?: HistorySavings): StoredMessage[] {
  const visible = all.slice(start).filter((m) => !m.notice)
  let split = visible.length
  if (current === 'last-user') {
    for (let i = visible.length - 1; i >= 0; i--) {
      if (visible[i].role === 'user') {
        split = i
        break
      }
    }
  }
  const original = visible.slice(0, split)
  let past = pastTurns(original, o)
  if (o.dedupe) {
    const r = dedupePast(past, { minChars: o.dedupeMinChars ?? 300, keepShots: o.dedupeKeepShots ?? 1 }, o.pastTools === 'none' ? past : original)
    past = r.messages
    if (info) info.dedupe = (info.dedupe ?? 0) + r.saved
  }
  return [...past, ...visible.slice(split)]
}
