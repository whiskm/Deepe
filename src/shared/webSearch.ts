// Разбор ответов DeepSeek Search API, Fetch API и глубокого поиска (web tools) для инструментов
// web_search, web_fetch и deep_research. Чистые функции: их проверяет scripts/check-tools.cjs.

/** Откуда искать: auto (DeepSeek при ключе api.deepseek.com), deepseek (всегда адрес из настроек), free (DuckDuckGo и Bing). */
export type WebProvider = 'auto' | 'deepseek' | 'free'

/**
 * Адрес DeepSeek для Search и Fetch или null, если искать бесплатными способами.
 * auto берёт DeepSeek, только когда Base URL указывает на api.deepseek.com: ключ другого сервиса там не подойдёт.
 * deepseek берёт адрес из Base URL как есть (своя заглушка, прокси с теми же путями).
 */
export function deepseekOrigin(provider: unknown, baseUrl: unknown, hasKey: boolean): string | null {
  if (!hasKey || provider === 'free') return null
  let url: URL
  try {
    url = new URL(String(baseUrl ?? '').trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (provider === 'deepseek') return url.origin
  return url.hostname === 'api.deepseek.com' ? url.origin : null
}

/**
 * Адрес в домашней или рабочей сети: такой web_fetch читает напрямую. Сервис DeepSeek его не откроет,
 * а адреса внутренней сети незачем отправлять наружу.
 */
export function isLocalUrl(raw: string): boolean {
  let host: string
  try {
    host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  if (!host.includes('.') && !host.includes(':')) return true // localhost, intranet, имя компьютера
  if (host === '::1' || host.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(host)) return true
  if (/\.(local|localhost|lan|home|internal|corp)$/.test(host)) return true
  const ip = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (!ip) return false
  const a = Number(ip[1])
  const b = Number(ip[2])
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
}

/** Расширения файлов, которые нужны как есть: код, данные, текст. Пересказ в Markdown их бы исказил. */
const RAW_FILE = /\.(json|jsonl|txt|md|csv|tsv|xml|ya?ml|toml|ini|log|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|php|sh|ps1|bat|sql|patch|diff)$/i

/**
 * Читать напрямую, без Fetch API: адрес домашней сети, сырой файл (raw.githubusercontent.com, код, JSON) или API.
 * Такой ответ нужен байт в байт, а Fetch API пересказывает страницу в Markdown.
 */
export function readsDirect(raw: string): boolean {
  if (isLocalUrl(raw)) return true
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  const host = url.hostname.toLowerCase()
  if (host.startsWith('api.') || host === 'raw.githubusercontent.com' || host === 'gist.githubusercontent.com') return true
  // github.com/…/blob/…/x.ts это HTML-страница просмотра: Fetch API отдаёт из неё код чище прямого разбора
  if (/(^|\.)(github\.com|gitlab\.com|bitbucket\.org)$/.test(host)) return false
  return RAW_FILE.test(url.pathname)
}

export interface WebSearchHit {
  title: string
  url: string
  /** длинная выжимка для модели (summary), без неё короткая (snippet) */
  text: string
  site: string
  /** ГГГГ-ММ-ДД или пусто */
  date: string
  /** 0..4, 3 и выше: авторитетный источник; -1 неизвестно */
  authority: number
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Результаты Search API или null, если ответ не похож на него (тогда ищем бесплатными способами). */
export function parseSearchResults(json: unknown): WebSearchHit[] | null {
  const results = record(json)?.results
  if (!Array.isArray(results)) return null
  const hits: WebSearchHit[] = []
  for (const item of results) {
    const r = record(item)
    const url = str(r?.url)
    if (!r || !/^https?:\/\//i.test(url)) continue
    const authority = typeof r.authority === 'number' && Number.isFinite(r.authority) ? r.authority : -1
    hits.push({
      title: oneLine(str(r.title) || url, 200),
      url,
      text: oneLine(str(r.summary) || str(r.snippet), 900),
      site: oneLine(str(r.site_name), 60),
      date: /^\d{4}-\d{2}-\d{2}/.exec(str(r.date))?.[0] ?? '',
      authority
    })
  }
  return hits
}

/** Выдача для модели: номер, заголовок, ссылка, строка «дата · сайт · авторитетный источник», выжимка. */
export function formatSearchHits(hits: WebSearchHit[]): string {
  return hits
    .map((hit, i) => {
      const meta = [hit.date, hit.site, hit.authority >= 3 ? 'авторитетный источник' : ''].filter(Boolean).join(' · ')
      return [`${i + 1}. ${hit.title}`, hit.url, meta, hit.text].filter(Boolean).join('\n')
    })
    .join('\n\n')
}

export interface FetchedPage {
  title: string
  /** Markdown */
  content: string
}

/** Ответ Fetch API или null, если страницы в нём нет. */
export function parseFetchPage(json: unknown): FetchedPage | null {
  const r = record(json)
  const content = str(r?.content).trim()
  if (!content) return null
  return { title: oneLine(str(r?.title), 300), content }
}

/**
 * Кусок длинной страницы для модели. Тело короче предела ответа на запас под заголовок и подсказку,
 * чтобы общий предел инструмента не срезал подсказку о продолжении.
 */
export function pageSlice(text: string, offset: number, limit: number): string {
  const start = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0
  if (start >= text.length) return `Страница короче: всего ${text.length} символов.`
  const size = Math.max(1000, limit - 300)
  const end = Math.min(text.length, start + size)
  const head = start > 0 ? `… символы с ${start} по ${end} из ${text.length}\n\n` : ''
  const tail = end < text.length ? `\n\n… дальше: web_fetch с тем же url и offset ${end}, всего ${text.length} символов` : ''
  return `${head}${text.slice(start, end)}${tail}`
}

export interface Citation {
  url: string
  title: string
}

/** Источники глубокого поиска из message.annotations (url_citation), без повторов адреса. */
export function parseCitations(annotations: unknown): Citation[] {
  if (!Array.isArray(annotations)) return []
  const out: Citation[] = []
  const seen = new Set<string>()
  for (const item of annotations) {
    const a = record(item)
    if (a?.type !== 'url_citation') continue
    const c = record(a.url_citation) ?? a
    const url = str(c.url)
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    const title = str(c.title)
    out.push({ url, title: title && title !== url ? oneLine(title, 160) : '' })
  }
  return out
}

export interface ServerCallStats {
  searches: number
  pages: number
  failed: number
}

/** Сколько поисков и открытых страниц сделал сервис за глубокий поиск (message.server_tool_calls). */
export function countServerCalls(steps: unknown): ServerCallStats {
  const stats: ServerCallStats = { searches: 0, pages: 0, failed: 0 }
  if (!Array.isArray(steps)) return stats
  for (const step of steps) {
    const calls = record(step)?.calls
    if (!Array.isArray(calls)) continue
    for (const item of calls) {
      const call = record(item)
      if (!call) continue
      if (call.status === 'failed') stats.failed++
      const action = str(record(call.action)?.type)
      if (action === 'search') stats.searches++
      else if (action === 'open_page' || action === 'read_link' || action === 'find_in_page') stats.pages++
    }
  }
  return stats
}

/** Ответ инструмента deep_research: вывод, затем пронумерованные источники и сводка шагов сервиса. */
export function formatResearch(answer: string, citations: Citation[], stats: ServerCallStats): string {
  const parts = [answer.trim() || 'Глубокий поиск не дал ответа.']
  if (citations.length > 0) {
    parts.push(`Источники:\n${citations.map((c, i) => `${i + 1}. ${c.title ? `${c.title}: ` : ''}${c.url}`).join('\n')}`)
  }
  const done = [`поисков ${stats.searches}`, `страниц ${stats.pages}`]
  if (stats.failed > 0) done.push(`не удалось ${stats.failed}`)
  parts.push(`(${done.join(', ')})`)
  return parts.join('\n\n')
}
