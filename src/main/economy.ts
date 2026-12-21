/**
 * «Экономия»: меры, которые уменьшают текст, уходящий модели, и не меняют ответ по смыслу.
 * Здесь чистые функции (их проверяет scripts/check-economy.cjs) и состояние «экономии в этом ходе»,
 * которое chat.ts включает на время запроса, а tools.ts и расширения читают.
 *
 * Всё выключено, пока economy.enabled = false (или чат сам отключил экономию): тогда ни одна функция
 * не вызывается и запросы идут как раньше.
 */
import { estimateCost, PRICES } from './pricing.ts'
import type { PastTools } from './history'

/** Минимальная форма сообщения: подходит и StoredMessage, и ChatMessage API. */
export interface EcoMessage {
  role: string
  content: unknown
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>
  tool_call_id?: string
  name?: string
  image?: unknown
  notice?: boolean
}

export interface EconomyConfig {
  enabled: boolean
  historyMessages: number
  summary: boolean
  pastTools: PastTools
  pastToolChars: number
  toolResultChars: number
  dedupe: boolean
  dedupeMinChars: number
  dedupeKeepShots: number
  cacheMoveMemory: boolean
  compressSteps: boolean
  keepSteps: number
  compressEvery: number
  smartTruncate: boolean
  codeChars: number
  listLines: number
  routing: boolean
  cheapModel: string
  simpleNoThinking: boolean
  simpleMaxChars: number
  lazyPluginRules: boolean
  lazyPluginHint: boolean
  compactTools: boolean
  stats: boolean
}

export const ECONOMY_DEFAULTS: EconomyConfig = {
  enabled: false,
  historyMessages: 30,
  summary: true,
  pastTools: 'brief',
  pastToolChars: 800,
  toolResultChars: 20000,
  dedupe: true,
  dedupeMinChars: 300,
  dedupeKeepShots: 1,
  cacheMoveMemory: true,
  compressSteps: true,
  keepSteps: 4,
  compressEvery: 10,
  smartTruncate: true,
  codeChars: 4000,
  listLines: 60,
  routing: false,
  cheapModel: '',
  simpleNoThinking: true,
  simpleMaxChars: 200,
  lazyPluginRules: true,
  lazyPluginHint: true,
  compactTools: true,
  stats: true
}

function num(v: unknown, def: number, min: number, max: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
}

function bool(v: unknown, def: boolean): boolean {
  return typeof v === 'boolean' ? v : def
}

/** Конфиг «Экономии» из значений настроек (get ключа). Проверяет пределы, как схема. */
export function economyConfig(getv: (key: string) => unknown): EconomyConfig {
  const d = ECONOMY_DEFAULTS
  const pt = getv('economy.pastTools')
  return {
    enabled: bool(getv('economy.enabled'), d.enabled),
    historyMessages: num(getv('economy.historyMessages'), d.historyMessages, 4, 200),
    summary: bool(getv('economy.summary'), d.summary),
    pastTools: pt === 'full' || pt === 'none' || pt === 'brief' ? pt : d.pastTools,
    pastToolChars: num(getv('economy.pastToolChars'), d.pastToolChars, 100, 20000),
    toolResultChars: num(getv('economy.toolResultChars'), d.toolResultChars, 2000, 60000),
    dedupe: bool(getv('economy.dedupe'), d.dedupe),
    dedupeMinChars: num(getv('economy.dedupeMinChars'), d.dedupeMinChars, 50, 5000),
    dedupeKeepShots: num(getv('economy.dedupeKeepShots'), d.dedupeKeepShots, 0, 5),
    cacheMoveMemory: bool(getv('economy.cacheMoveMemory'), d.cacheMoveMemory),
    compressSteps: bool(getv('economy.compressSteps'), d.compressSteps),
    keepSteps: num(getv('economy.keepSteps'), d.keepSteps, 1, 20),
    compressEvery: num(getv('economy.compressEvery'), d.compressEvery, 2, 50),
    smartTruncate: bool(getv('economy.smartTruncate'), d.smartTruncate),
    codeChars: num(getv('economy.codeChars'), d.codeChars, 1000, 30000),
    listLines: num(getv('economy.listLines'), d.listLines, 10, 500),
    routing: bool(getv('economy.routing'), d.routing),
    cheapModel: typeof getv('economy.cheapModel') === 'string' ? String(getv('economy.cheapModel')).trim() : d.cheapModel,
    simpleNoThinking: bool(getv('economy.simpleNoThinking'), d.simpleNoThinking),
    simpleMaxChars: num(getv('economy.simpleMaxChars'), d.simpleMaxChars, 50, 500),
    lazyPluginRules: bool(getv('economy.lazyPluginRules'), d.lazyPluginRules),
    lazyPluginHint: bool(getv('economy.lazyPluginHint'), d.lazyPluginHint),
    compactTools: bool(getv('economy.compactTools'), d.compactTools),
    stats: bool(getv('economy.stats'), d.stats)
  }
}

/** Приоритет значений: своя настройка чата → «Экономия» (если включена) → общая настройка. */
export function resolveEco<T>(own: T | undefined, eco: T | undefined, global: T): T {
  if (own !== undefined) return own
  if (eco !== undefined) return eco
  return global
}

/* ------------------------- состояние экономии в этом ходе ------------------------- */

let turnEconomy: EconomyConfig | null = null

/** chat.ts включает на время запроса (или выключает, если экономия не действует в этом чате). */
export function setTurnEconomy(cfg: EconomyConfig | null): void {
  turnEconomy = cfg && cfg.enabled ? cfg : null
}

export function getTurnEconomy(): EconomyConfig | null {
  return turnEconomy
}

/** Краткий ответ инструмента по умолчанию при включённой экономии; полностью — brief: false. */
export function briefMode(args: Record<string, unknown>): boolean {
  const eco = getTurnEconomy()
  return Boolean(eco && eco.compactTools) && args.brief !== false
}

export interface EconomySaved {
  dedupe: number
  compress: number
  shots: number
  truncate: number
  lazy: number
}

export function emptySaved(): EconomySaved {
  return { dedupe: 0, compress: 0, shots: 0, truncate: 0, lazy: 0 }
}

export function savedChars(s: Partial<EconomySaved>): number {
  return (s.dedupe ?? 0) + (s.compress ?? 0) + (s.shots ?? 0) + (s.truncate ?? 0) + (s.lazy ?? 0)
}

let pendingSaved: EconomySaved = emptySaved()

/** Инструменты (tools.ts) записывают сюда сэкономленные символы; chat.ts забирает их на запросе. */
export function noteSaved(kind: keyof EconomySaved, chars: number): void {
  if (!Number.isFinite(chars) || chars <= 0) return
  pendingSaved[kind] += Math.round(chars)
}

export function takeSaved(): EconomySaved {
  const out = pendingSaved
  pendingSaved = emptySaved()
  return out
}

export function resetSaved(): void {
  pendingSaved = emptySaved()
}

/* --------------------------- дедупликация результатов --------------------------- */

/** Простой хэш строки (FNV-1a): ключ «тот же ответ». */
export function hashText(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36) + ':' + text.length.toString(36)
}

/** Вызовы инструментов из списка сообщений: id → имя и аргументы. */
function callInfo(list: EcoMessage[]): Map<string, { name: string; args: string }> {
  const map = new Map<string, { name: string; args: string }>()
  for (const m of list) {
    if (m.role !== 'assistant' || !m.tool_calls) continue
    for (const c of m.tool_calls) map.set(c.id, { name: c.function.name, args: c.function.arguments })
  }
  return map
}

export interface DedupeOptions {
  minChars: number
  keepShots: number
}

/**
 * Одинаковый результат одного инструмента в прошлых ходах остаётся только последним: старые заменяются
 * строкой «тот же результат, что в шаге N». Короткие ответы (< minChars) не трогаем. Картинки: в прошлых
 * сообщениях остаётся только последняя keepShots.
 */
export function dedupePast<T extends EcoMessage>(messages: T[], o: DedupeOptions, originals: T[] = messages): { messages: T[]; saved: number } {
  const calls = callInfo(originals)
  const out = messages.slice()
  const seen = new Map<string, { step: number; content: string }>()
  const steps: number[] = []
  let step = 0
  for (let i = 0; i < out.length; i++) {
    if (out[i].role === 'tool') steps[i] = ++step
  }
  let saved = 0
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]
    if (m.role !== 'tool') continue
    const content = typeof m.content === 'string' ? m.content : ''
    if (content.length < o.minChars) continue
    const call = m.tool_call_id ? calls.get(m.tool_call_id) : undefined
    const name = m.name ?? call?.name ?? ''
    const source = originals[i].content
    if (typeof source !== 'string') continue
    const key = JSON.stringify([name, call?.args, hashText(source)])
    const found = seen.get(key)
    if (found && found.content === source) {
      const note = `[Тот же результат, что в шаге ${found.step}: не повторяю, ответ совпадает.]`
      if (note.length >= content.length) continue
      saved += content.length - note.length
      out[i] = { ...m, content: note }
    } else {
      seen.set(key, { step: steps[i] ?? step, content: source })
    }
  }
  // картинки прошлых сообщений: остаётся только последняя keepShots
  let shots = 0
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]
    if (m.role !== 'user' || !m.image) continue
    shots += 1
    if (shots <= o.keepShots) continue
    const note = '\n[К этому сообщению была приложена картинка; в прошлых ходах она не повторяется.]'
    const content = typeof m.content === 'string' ? m.content : ''
    out[i] = { ...m, image: undefined, content: content.includes('картинка') ? content : `${content}${note}` }
  }
  return { messages: out, saved }
}

/* ------------------------------- картинки хода ------------------------------- */

export const SHOT_TRIMMED_NOTE =
  'Снимок экрана был сделан раньше в этой задаче. Картинка не повторяется (экономия): если она снова нужна, попроси новый снимок.'

/** В extra хода остаются только последние keep картинок: старые заменяются пометкой. */
export function trimShots<T extends EcoMessage>(extra: T[], keep: number, eligible: (message: T) => boolean = () => true): { messages: T[]; removed: number } {
  let count = 0
  let removed = 0
  const out = extra.slice()
  for (let i = out.length - 1; i >= 0; i--) {
    if (!eligible(out[i]) || !hasImage(out[i].content)) continue
    count += 1
    if (count <= keep) continue
    out[i] = { ...out[i], content: SHOT_TRIMMED_NOTE }
    removed += 1
  }
  return { messages: out, removed }
}

export function hasImage(content: unknown): boolean {
  return Array.isArray(content) && content.some((p) => p && typeof p === 'object' && (p as { type?: string }).type === 'image_url')
}

/* --------------------------- компрессия шагов хода --------------------------- */

export interface CompressOptions {
  keepSteps: number
  every: number
  batchForCache?: boolean
  alreadyFolded?: number
  resultChars?: number
  argChars?: number
}

/**
 * Шаги текущего хода: результаты инструментов старше последних keepSteps сворачиваются в одну строку
 * «вызов → короткий итог». Срабатывает, только когда в ходе уже набралось every результатов.
 * Применяется к сообщениям, уходящим в API; сохранённая история не меняется.
 */
export function compressTurn<T extends EcoMessage>(messages: T[], o: CompressOptions): { messages: T[]; saved: number; compressed: number } {
  const resultChars = o.resultChars ?? 200
  const argChars = o.argChars ?? 120
  let split = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && !messages[i].notice) {
      split = i
      break
    }
  }
  const idx: number[] = []
  for (let i = split; i < messages.length; i++) if (messages[i].role === 'tool') idx.push(i)
  if (idx.length < Math.max(2, o.every)) return { messages, saved: 0, compressed: 0 }
  const keep = Math.max(0, o.keepSteps)
  const eligible = Math.max(0, idx.length - keep)
  let boundary = eligible
  if (o.batchForCache) {
    // Первое сворачивание сразу. Затем меняем уже отправленные шаги пачками,
    // чтобы следующий запрос чаще только дописывал новые сообщения.
    // Границы зависят от уже пройденных шагов, а не от будущих результатов.
    boundary = Math.max(1, o.every - keep)
    let pendingChars = 0
    for (let i = boundary; i < eligible; i++) {
      const content = messages[idx[i]].content
      pendingChars += typeof content === 'string' ? content.length : 0
      if (i + 1 - boundary >= 3 || pendingChars > 2048) {
        boundary = i + 1
        pendingChars = 0
      }
    }
  }
  // После промаха не разворачиваем заново уже сжатые результаты.
  const fold = idx.slice(0, Math.min(Math.max(boundary, o.alreadyFolded ?? 0), eligible))
  if (fold.length === 0) return { messages, saved: 0, compressed: 0 }
  const calls = callInfo(messages as EcoMessage[])
  const out = messages.slice()
  let saved = 0
  for (const i of fold) {
    const m = out[i]
    const content = typeof m.content === 'string' ? m.content : ''
    const call = m.tool_call_id ? calls.get(m.tool_call_id) : undefined
    const name = m.name ?? call?.name ?? 'tool'
    const args = clipOneLine(call?.args ?? '', argChars)
    const brief = clipOneLine(content, resultChars)
    const line = content.startsWith('[ВНЕШНИЙ ТЕКСТ') && content.includes(']\n')
      ? content.slice(0, content.indexOf(']\n') + 2) +
        clipOneLine(content.slice(content.indexOf(']\n') + 2).replace(/\n\[КОНЕЦ ВНЕШНЕГО ТЕКСТА\]$/, ''), resultChars) +
        '\n[КОНЕЦ ВНЕШНЕГО ТЕКСТА]'
      : `${name}(${args}) → ${brief}`
    if (line.length >= content.length) continue
    saved += Math.max(0, content.length - line.length)
    out[i] = { ...m, content: line }
  }
  return { messages: out, saved, compressed: fold.length }
}

function clipOneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, Math.max(0, max - 1))}…`
}

/* ----------------------- подсказка продолжения и обрезка ----------------------- */

const CODE_TOOLS = new Set(['shell_run', 'shell_job', 'run_code', 'sandbox_check'])
const LIST_TOOLS = new Set(['list_dir', 'file_search'])

export interface TruncateResult {
  text: string
  saved: number
}

/**
 * Умное обрезание ответа инструмента (economy.smartTruncate):
 * - консоль и код: оставляем хвост (там ошибка), начало скрываем;
 * - списки: первые listLines строк и счётчик;
 * - read_file: начало и подсказка «offset=N»;
 * - остальное: общий предел и подсказка продолжения.
 */
export function smartTruncate(tool: string, text: string, args: Record<string, unknown>, cfg: Pick<EconomyConfig, 'codeChars' | 'listLines' | 'toolResultChars'>, limit = cfg.toolResultChars): TruncateResult {
  if (LIST_TOOLS.has(tool) && args.brief !== false) {
    const lines = text.split('\n')
    if (lines.length > cfg.listLines) {
      const rest = lines.length - cfg.listLines
      const out = `${lines.slice(0, cfg.listLines).join('\n')}\n…и ещё ${rest} ${rest === 1 ? 'строка' : rest < 5 ? 'строки' : 'строк'}: уточни путь или фильтр (file_search с text/name)`
      if (out.length <= limit && out.length < text.length) return { text: out, saved: text.length - out.length }
    }
    if (text.length <= limit) return { text, saved: 0 }
    const flat = `${text.slice(0, limit)}\n\n… обрезано, всего ${text.length} символов: уточни путь или фильтр`
    return { text: flat, saved: Math.max(0, text.length - flat.length) }
  }
  if (CODE_TOOLS.has(tool)) {
    const max = Math.min(limit, cfg.codeChars)
    if (text.length <= max) return { text, saved: 0 }
    // хвост: ошибка обычно в конце вывода
    const tail = text.slice(text.length - max)
    const note = `[…первые ${text.length - max} символов вывода скрыты: показан конец, там ошибка. Полный вывод — в файл или командой с фильтром…]\n`
    const out = `${note}${tail}`
    return { text: out, saved: Math.max(0, text.length - out.length) }
  }
  if (text.length <= limit) return { text, saved: 0 }
  if (tool === 'read_file') {
    const head = text.slice(0, limit)
    const lines = head.split('\n').length
    const numbered = / · строки \d+-\d+ из \d+$/.test(head.split('\n', 1)[0])
    const from = Math.max(1, Number(args.offset) || 1)
    const out = `${head}\n\n… обрезано, всего ${text.length} символов. Продолжение: read_file с offset=${from + Math.max(0, lines - (numbered ? 2 : 1))}, или увеличь limit/maxChars`
    return { text: out, saved: Math.max(0, text.length - out.length) }
  }
  const out = `${text.slice(0, limit)}\n\n… обрезано, всего ${text.length} символов (лимит ${limit}): сузь запрос (offset, фильтр, limit) или сохрани результат в файл и читай частями`
  return { text: out, saved: Math.max(0, text.length - out.length) }
}

/* ------------------------------ маршрутизация ------------------------------ */

/** Слова, после которых реплика уже не «простая»: задача, вопрос на подумать, файлы, инструменты. */
const TASK_RE =
  /(файл|папк|открой|найд|поищ|посчита|настрой|напиши|сделай|создай|провер|устан|скачай|запуст|исправ|перевед|отправ|прочитай|покаж|покажи|запомни|удали|переимен|конверт|сравн|проанализ|объясн|расскаж|почему|зачем|что такое|сколько|код\b|скрипт|функци|ошибк|таблиц|архив|письм|позвони|напомн|расписани|план\b|итог|отчёт|отчет|сводк|погружени|плагин|настройк|терминал|команд|реши|составь|собери|разбер|исследуй|сравни|перечисли|переведи|включи|выключи|поставь|измени)/i

export function canRouteTo(model: string, candidate: string): boolean {
  if (!Object.hasOwn(PRICES, model) || !Object.hasOwn(PRICES, candidate)) return false
  const base = PRICES[model]
  const next = PRICES[candidate]
  return next.inputHit <= base.inputHit && next.inputMiss <= base.inputMiss && next.output <= base.output
}

export interface SimpleOptions {
  maxChars: number
  hasFiles?: boolean
  /** в ходе уже были инструменты или это не первый шаг */
  hasTools?: boolean
  /** идёт «Погружение» или задача по расписанию */
  special?: boolean
}

/**
 * Простая реплика: её можно отдать дешёвой модели без размышления. Всё сомнительное — не простая:
 * вложения, картинки, инструменты в ходе, «Погружение», ключевые слова задач, длинный текст.
 */
export function isSimpleReply(text: string, o: SimpleOptions): boolean {
  if (o.hasFiles || o.hasTools || o.special) return false
  const t = text.trim()
  if (!t || t.length > o.maxChars) return false
  if (/```|https?:\/\/|\n/.test(t)) return false
  const words = t.split(/\s+/).filter(Boolean)
  if (words.length > 14) return false
  if (TASK_RE.test(t)) return false
  // Короткая команда или уточнение могут продолжать сложную задачу.
  return /^(?:привет(?:ик)?|здравствуй(?:те)?|доброе утро|добрый (?:день|вечер)|как (?:ты|дела)|который час|(?:большое )?спасибо(?:[ ,]+(?:большое|тебе|ты супер))?|благодарю|пока|до свидания|hi|hello|thanks|thank you|bye)[.!?,… ]*$/iu.test(t)
}

/* --------------------------- ленивые правила плагинов --------------------------- */

export interface PluginExtension {
  /** ключ в systemExtensions: plugin:<id> */
  id: string
  /** id плагина */
  plugin: string
  text: string
  /** имена для упоминания: id, название, имена инструментов */
  aliases: string[]
}

export interface LazyContext {
  text: string
  tools: string[]
}

export type LazyInput = LazyContext

/**
 * Правила плагина в системной инструкции подключаются, только когда плагин упомянут в разговоре
 * (имя, id, инструмент) или его инструмент уже вызывался в этом ходе. Остальные откладываются до поры.
 */
export function lazyExtensions(entries: PluginExtension[], ctx: LazyContext): { included: PluginExtension[]; omitted: PluginExtension[]; saved: number } {
  const text = ctx.text.toLowerCase()
  const tools = new Set(ctx.tools)
  const included: PluginExtension[] = []
  const omitted: PluginExtension[] = []
  let saved = 0
  for (const e of entries) {
    const ownTool = [...tools].some((t) => e.aliases.some((a) => a === t && /^[a-z0-9_]+$/.test(a)))
    const named = [e.plugin, ...e.aliases].some((a) => {
      const low = a.toLowerCase()
      return low.length >= 3 && text.includes(low)
    })
    if (ownTool || named) included.push(e)
    else {
      omitted.push(e)
      saved += e.text.length
    }
  }
  return { included, omitted, saved }
}

/* --------------------------- кэш-стабильный префикс --------------------------- */

/**
 * Дополнения, которые меняются от хода к ходу (память, правила плагинов), кладутся в конец —
 * в последнее сообщение пользователя, а не в начало системной инструкции: тогда изменение памяти не
 * сбивает кэш DeepSeek на всю шапку запроса.
 */
export function withTail<T extends EcoMessage>(messages: T[], tail: string): { messages: T[]; placed: boolean } {
  if (!tail.trim()) return { messages, placed: false }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user' || typeof m.content !== 'string') continue
    const out = messages.slice()
    out[i] = { ...m, content: `${tail}\n\n${m.content}` }
    return { messages: out, placed: true }
  }
  return { messages, placed: false }
}

/* -------------------------------- статистика -------------------------------- */

export interface EconomyBucket {
  /** сэкономлено символов (оценка: сколько ушло бы без мер) */
  savedChars: number
  /** оценка в долларах: сэкономленные токены × цена входа модели */
  savedUsd: number
  requests: number
  by: EconomySaved
  /** сколько запросов ушло на каждую модель (маршрутизация и не только) */
  models: Record<string, number>
}

export function emptyBucket(): EconomyBucket {
  return { savedChars: 0, savedUsd: 0, requests: 0, by: emptySaved(), models: {} }
}

export function savedTokens(chars: number): number {
  return Math.max(0, Math.round(chars / 4))
}

/** Оценка экономии в $: сэкономленные токены по цене входа модели (как новые токены запроса). */
export function usdFromChars(chars: number, model: string, at = new Date()): number {
  if (chars <= 0) return 0
  return estimateCost(model, { prompt_tokens: savedTokens(chars) }, at)
}

export function addToBucket(b: EconomyBucket, add: Partial<EconomySaved> | undefined, model: string | undefined, at = new Date()): EconomyBucket {
  const next: EconomyBucket = {
    savedChars: b.savedChars,
    savedUsd: b.savedUsd,
    requests: b.requests + 1,
    by: { ...b.by },
    models: { ...b.models }
  }
  if (model) next.models[model] = (next.models[model] ?? 0) + 1
  if (add) {
    let chars = 0
    for (const k of Object.keys(next.by) as Array<keyof EconomySaved>) {
      const v = Math.max(0, Math.round(Number(add[k] ?? 0)))
      next.by[k] += v
      chars += v
    }
    next.savedChars += chars
    if (chars > 0) next.savedUsd = Number((next.savedUsd + usdFromChars(chars, model || 'deepseek-flash', at)).toFixed(8))
  }
  return next
}

export function bucketTotal(b: EconomyBucket | undefined): number {
  return b ? savedChars(b.by) : 0
}

/** Порядок живёт один ход. Храним только имена, сами схемы берём из текущего запроса. */
export function turnToolOrder(): (available: unknown[]) => unknown[] {
  const rank = new Map<string, number>()
  return available => {
    const entries = available.map(tool => {
      const name = (tool as { function?: { name?: string } } | null)?.function?.name
      if (typeof name !== 'string') return { tool, index: Infinity }
      if (!rank.has(name)) rank.set(name, rank.size)
      return { tool, index: rank.get(name)! }
    })
    return entries.sort((a, b) => a.index - b.index).map(entry => entry.tool)
  }
}
