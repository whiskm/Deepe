// Поиск и чтение страниц через сервисы DeepSeek: Search API и Fetch API для web_search и web_fetch,
// глубокий поиск на стороне DeepSeek (web tools, deepseek_web_search) для deep_research.
// Search и Fetch стоят $0.75 за 1000 успешных запросов, пустая выдача и ошибки бесплатны.
// Глубокий поиск сам по себе бесплатен, оплачиваются только токены модели.
import { get } from './settings'
import { getApiKey, hasApiKey } from './secrets'
import { recordSpend, type SpendMode } from './ledger'
import { estimateCost } from './pricing'
import { streamCompletion } from './llm'
import {
  countServerCalls,
  deepseekOrigin,
  formatResearch,
  parseCitations,
  parseFetchPage,
  parseSearchResults,
  type FetchedPage,
  type WebSearchHit
} from '../shared/webSearch'

/** Кому записать расход платного инструмента: чат или задача «Погружения». */
export interface ToolContext {
  sessionId?: string
  mode?: SpendMode
  taskId?: string
  participant?: string
  /** «Погружение» прибавляет стоимость к расходу задачи */
  onCost?: (usd: number) => void
  /** чужой текст, прочитанный в этом чате: учитывается при проверке источников опыта */
  sources?: () => string[]
  /**
   * Код выхода процесса shell_run, который Deepe получила от ОС, а не из текста вывода.
   * Не вызывается при остановке, таймауте и ошибке запуска.
   */
  onExit?: (code: number) => void
  /** ход чата: ключ лимитов на ход (sandbox_check) и окно ПК, из которого отправлено сообщение (карточка переноса) */
  turn?: { readonly windowId?: number | null }
  /** откуда ход: ПК, телефон или расписание */
  origin?: 'pc' | 'phone' | 'schedule'
}

const REQUEST_USD = 0.00075
const SEARCH_COUNT = 8
/** Запрос Search API: от 1 до 128 символов Юникода. */
const QUERY_MAX = 128
const RESEARCH_MODEL = 'deepseek-flash'
/** max_tokens включает размышление, а у глубокого поиска до 20 шагов с размышлением между ними */
const RESEARCH_MAX_TOKENS = 32768
const RESEARCH_TIMEOUT_MS = 5 * 60_000

/** Адрес DeepSeek для Search, Fetch и глубокого поиска или null: тогда только бесплатный поиск. */
export function deepseekWebOrigin(): string | null {
  return deepseekOrigin(get('agent.webSearch') ?? 'auto', get('model.baseUrl'), hasApiKey())
}

const STATUS_TEXT: Record<number, string> = {
  401: 'ключ API не подошёл',
  402: 'на счёте DeepSeek нет денег',
  403: 'сервис не открывает этот адрес',
  404: 'сервис не получил текст страницы',
  429: 'превышен лимит запросов в секунду'
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function post(origin: string, path: string, body: Record<string, unknown>, signal: AbortSignal | undefined, ms: number): Promise<unknown> {
  const name = path.split('/').pop() ?? path
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getApiKey()}` },
    body: JSON.stringify(body),
    signal: withTimeout(signal, ms)
  })
  if (!res.ok) {
    const reason = STATUS_TEXT[res.status]
    throw new Error(`DeepSeek ${name}: HTTP ${res.status}${reason ? `, ${reason}` : ''}`)
  }
  try {
    return (await res.json()) as unknown
  } catch {
    throw new Error(`DeepSeek ${name}: ответ не JSON`)
  }
}

function charge(kind: 'search' | 'fetch', ctx: ToolContext | undefined): void {
  recordSpend({
    ts: Date.now(),
    model: `deepseek-${kind}`,
    kind: 'tool',
    tokensIn: 0,
    tokensOut: 0,
    cacheHit: 0,
    costUsd: REQUEST_USD,
    sessionId: ctx?.sessionId,
    label: `web-${kind}`,
    mode: ctx?.mode ?? 'chat',
    taskId: ctx?.taskId,
    participant: ctx?.participant
  })
  ctx?.onCost?.(REQUEST_USD)
}

/** Поиск Search API. Пустой массив: совпадений нет. Ошибка сети или HTTP: исключение с причиной. */
export async function deepseekSearch(origin: string, query: string, signal?: AbortSignal, ctx?: ToolContext): Promise<WebSearchHit[]> {
  const clipped = Array.from(query.trim()).slice(0, QUERY_MAX).join('')
  const hits = parseSearchResults(await post(origin, '/v1/tools/search', { query: clipped, count: SEARCH_COUNT }, signal, 20_000))
  if (hits === null) throw new Error('DeepSeek search: ответ без списка results')
  if (hits.length > 0) charge('search', ctx)
  return hits
}

/** Страница через Fetch API в Markdown. Ошибка или пустая страница: исключение с причиной. */
export async function deepseekFetch(origin: string, url: string, signal?: AbortSignal, ctx?: ToolContext): Promise<FetchedPage> {
  const page = parseFetchPage(await post(origin, '/v1/tools/fetch', { url }, signal, 30_000))
  if (!page) throw new Error('DeepSeek fetch: пустая страница')
  charge('fetch', ctx)
  return page
}

const RESEARCH_SYSTEM =
  'Ты исследователь. Найди ответ на вопрос в интернете: ищи несколькими запросами, открывай первоисточники, ' +
  'сверяй важные факты и числа минимум по двум источникам, отмечай даты данных. ' +
  'Ответ: сначала вывод в 1-3 предложениях, затем факты с числами и датами. Где источники расходятся, так и скажи. ' +
  'Отвечай на языке вопроса.'

/**
 * Глубокий поиск: отдельный запрос к deepseek-flash с размышлением и серверным инструментом deepseek_web_search.
 * Других инструментов в этом запросе быть не может (HTTP 400), поэтому это отдельный инструмент, а не флаг чата.
 */
export async function deepResearch(origin: string, question: string, signal?: AbortSignal, ctx?: ToolContext): Promise<string> {
  const result = await streamCompletion({
    // Base URL из настроек (с /v1 или /beta тоже работает); origin нужен Search и Fetch
    baseUrl: String(get('model.baseUrl') ?? '').trim() || origin,
    apiKey: getApiKey(),
    model: RESEARCH_MODEL,
    messages: [
      { role: 'system', content: RESEARCH_SYSTEM },
      { role: 'user', content: question }
    ],
    tools: [{ type: 'deepseek_web_search' }],
    temperature: 0.3,
    maxTokens: RESEARCH_MAX_TOKENS,
    thinking: true,
    reasoningEffort: 'high',
    signal: withTimeout(signal, RESEARCH_TIMEOUT_MS)
  })
  const cost = estimateCost(RESEARCH_MODEL, result.usage)
  if (cost > 0) {
    recordSpend({
      ts: Date.now(),
      model: RESEARCH_MODEL,
      kind: 'tool',
      tokensIn: Number(result.usage.prompt_tokens ?? 0),
      tokensOut: Number(result.usage.completion_tokens ?? 0),
      cacheHit: Number(result.usage.prompt_cache_hit_tokens ?? 0),
      costUsd: cost,
      sessionId: ctx?.sessionId,
      label: 'deep-research',
      mode: ctx?.mode ?? 'chat',
      taskId: ctx?.taskId,
      participant: ctx?.participant,
      effort: 'high'
    })
    ctx?.onCost?.(cost)
  }
  if (result.finishReason === 'content_filter') return 'DeepSeek отказался отвечать на этот вопрос: сработал фильтр содержания.'
  const text = formatResearch(result.content, parseCitations(result.annotations), countServerCalls(result.serverToolCalls))
  return result.finishReason === 'length' ? `${text}\n\nОтвет обрезан лимитом длины: задай вопрос уже.` : text
}
