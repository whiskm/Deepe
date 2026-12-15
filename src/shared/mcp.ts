/**
 * Серверы MCP (Model Context Protocol): чистые функции и типы, общие для main и окна настроек.
 *
 * Сервер MCP это чужая программа (stdio) или адрес (HTTP), которая даёт Дипи свои инструменты: GitHub,
 * Notion, базы данных, браузер. Deepe подключается к нему сам, без SDK (src/main/mcpClient.ts), а здесь:
 * разбор конфигов Claude Desktop, Cursor и VS Code, имена инструментов для модели, разбор ответов,
 * разбор потока SSE и решение, спрашивать ли пользователя перед вызовом.
 */

export type McpTransport = 'stdio' | 'http'

/** Инструмент сервера, как он пришёл в tools/list (поля проверены). */
export interface McpToolInfo {
  /** имя на сервере */
  name: string
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  /** annotations.readOnlyHint: только читает */
  readOnly: boolean
  /** annotations.destructiveHint: может удалить или перезаписать (по умолчанию да, если не readOnly) */
  destructive: boolean
}

/** Сервер в userData/mcp.json. Значения переменных и заголовков лежат отдельно и зашифрованы (src/main/mcp.ts). */
export interface McpServerConfig {
  id: string
  name: string
  transport: McpTransport
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  /** имена переменных окружения программы */
  env?: string[]
  /** имена HTTP-заголовков */
  headers?: string[]
  enabled: boolean
  /** вызовы инструментов сервера без вопроса (при «Только для опасных») */
  trusted: boolean
  /** выключенные пользователем инструменты (имена на сервере) */
  disabledTools?: string[]
  /** последний полученный список: модель видит инструменты, пока сервер ещё запускается */
  tools?: McpToolInfo[]
}

export type McpStatus = 'off' | 'connecting' | 'ready' | 'error'

export interface McpToolView extends McpToolInfo {
  /** имя для модели: mcp_<сервер>_<инструмент> */
  key: string
  enabled: boolean
}

/** Сервер для окна настроек: без значений секретов. */
export interface McpServerView {
  id: string
  name: string
  transport: McpTransport
  command: string
  args: string[]
  cwd: string
  url: string
  env: Array<{ name: string; set: boolean }>
  headers: Array<{ name: string; set: boolean }>
  enabled: boolean
  trusted: boolean
  status: McpStatus
  error?: string
  /** хвост stderr программы: почему не запустилась */
  log?: string
  serverName?: string
  serverVersion?: string
  tools: McpToolView[]
}

export interface McpView {
  servers: McpServerView[]
  /** сколько инструментов MCP видит модель и предел */
  visibleTools: number
  maxTools: number
}

/** Сервер из формы настроек или импорта. null у переменной: оставить сохранённое значение. */
export interface McpServerDraft {
  id?: string
  name: string
  transport: McpTransport
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  env?: Record<string, string | null>
  headers?: Record<string, string | null>
  enabled?: boolean
  trusted?: boolean
}

/** Сервер в списке импорта: без значений секретов. */
export interface McpImportItem {
  name: string
  transport: McpTransport
  command: string
  args: string[]
  url: string
  env: string[]
  headers: string[]
  enabled: boolean
  /** сервер с таким именем уже есть: импорт заменит его */
  exists: boolean
  /** что не так: ${input:…} VS Code, пустая команда */
  warning?: string
}

/** Ответ на изменение серверов: свежий список для окна настроек. */
export interface McpOpResult {
  ok: boolean
  error?: string
  /** id добавленного или изменённого сервера */
  id?: string
  view: McpView
}

export interface McpImportResult extends McpOpResult {
  imported: number
  errors: string[]
}

/** Откуда импорт: вставленный текст или найденный конфиг (id из McpConfigSource). */
export interface McpImportInput {
  text?: string
  source?: string
}

export interface McpPatch {
  enabled?: boolean
  trusted?: boolean
  /** имя инструмента на сервере и включён ли он */
  tool?: string
  toolEnabled?: boolean
}

/** Найденный на диске конфиг другой программы. */
export interface McpConfigSource {
  id: string
  label: string
  path: string
  count: number
}

/** Модель видит не больше стольких инструментов MCP: каждый стоит токенов в каждом запросе. */
export const MCP_MAX_TOOLS = 80
/** Описание инструмента для модели, символов. */
export const MCP_DESCRIPTION_MAX = 900
/** Имя функции у DeepSeek и OpenAI: до 64 символов [a-zA-Z0-9_-]. */
const NAME_MAX = 64

/* ------------------------------ импорт конфигов ------------------------------ */

/** JSON с комментариями и висячими запятыми (VS Code, Cursor) в обычный JSON. Строки не трогаем. */
export function stripJsonc(text: string): string {
  let out = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]
    if (c === '"') {
      let j = i + 1
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? n : end + 2
    } else {
      out += c
      i++
    }
  }
  // висячие запятые перед } и ]: вне строк, строки уже целые
  return out.replace(/,(\s*[}\]])/g, (m, tail: string, offset: number) => (insideString(out, offset) ? m : tail))
}

function insideString(text: string, at: number): boolean {
  let inside = false
  for (let i = 0; i < at; i++) {
    if (text[i] === '\\' && inside) i++
    else if (text[i] === '"') inside = !inside
  }
  return inside
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isRecord(v)) return out
  for (const [k, val] of Object.entries(v)) {
    if (!k.trim()) continue
    if (typeof val === 'string') out[k.trim()] = val
    else if (typeof val === 'number' || typeof val === 'boolean') out[k.trim()] = String(val)
  }
  return out
}

function looksLikeServer(v: unknown): v is Record<string, unknown> {
  return isRecord(v) && (typeof v.command === 'string' || typeof v.url === 'string' || typeof v.serverUrl === 'string')
}

/** Один сервер из записи конфига. */
function draftOf(name: string, raw: Record<string, unknown>): McpServerDraft {
  const url = typeof raw.url === 'string' ? raw.url : typeof raw.serverUrl === 'string' ? raw.serverUrl : ''
  const command = typeof raw.command === 'string' ? raw.command : ''
  const transport: McpTransport = command ? 'stdio' : 'http'
  const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string | number => typeof a === 'string' || typeof a === 'number').map(String) : []
  const draft: McpServerDraft = { name: name.trim().slice(0, 60), transport, enabled: raw.disabled !== true && raw.enabled !== false }
  if (transport === 'stdio') {
    draft.command = command
    draft.args = args
    if (typeof raw.cwd === 'string' && raw.cwd.trim()) draft.cwd = raw.cwd
    draft.env = stringMap(raw.env)
  } else {
    draft.url = url
    draft.headers = stringMap(raw.headers)
  }
  return draft
}

/**
 * Серверы из JSON: Claude Desktop и Cursor ({"mcpServers": {...}}), VS Code ({"servers": {...}} и
 * {"mcp": {"servers": {...}}}), просто карта имён или один сервер ({"command": …}).
 */
export function parseMcpConfig(text: string): { servers: McpServerDraft[]; errors: string[] } {
  const errors: string[] = []
  let data: unknown
  try {
    data = JSON.parse(stripJsonc(text.replace(/^﻿/, '')))
  } catch (err) {
    return { servers: [], errors: [`Это не JSON: ${err instanceof Error ? err.message : String(err)}`] }
  }
  if (!isRecord(data)) return { servers: [], errors: ['Ожидался объект JSON с серверами'] }
  let map: Record<string, unknown> | null = null
  if (isRecord(data.mcpServers)) map = data.mcpServers
  else if (isRecord(data.servers)) map = data.servers
  else if (isRecord(data.mcp) && isRecord(data.mcp.servers)) map = data.mcp.servers
  else if (looksLikeServer(data)) {
    const command = typeof data.command === 'string' ? data.command : ''
    const name = typeof data.name === 'string' && data.name.trim() ? data.name : command ? baseCommand(command, data.args) : hostOf(String(data.url ?? data.serverUrl ?? ''))
    return { servers: [draftOf(name, data)], errors }
  } else if (Object.values(data).some(looksLikeServer)) map = data
  if (!map) return { servers: [], errors: ['Не нашла серверов: нужен ключ mcpServers (Claude Desktop, Cursor) или servers (VS Code)'] }
  const servers: McpServerDraft[] = []
  for (const [name, raw] of Object.entries(map)) {
    if (!looksLikeServer(raw)) {
      errors.push(`«${name}»: нет command или url`)
      continue
    }
    servers.push(draftOf(name, raw))
  }
  if (servers.length === 0 && errors.length === 0) errors.push('Список серверов пуст')
  return { servers, errors }
}

/** Имя сервера по команде: «npx -y @modelcontextprotocol/server-github» → «github». */
function baseCommand(command: string, args: unknown): string {
  const list = Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string') : []
  const pkg = list.find((a) => !a.startsWith('-')) ?? command
  const last = pkg.split(/[\\/]/).pop() ?? pkg
  return last.replace(/@[\d.^~*x-]+$/, '').replace(/^(mcp-server-|server-)/, '').replace(/(-mcp|-server|\.(exe|cmd|js|py))$/i, '') || 'server'
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^(www|mcp|api)\./, '').split('.')[0] || 'server'
  } catch {
    return 'server'
  }
}

/** Что показать в списке импорта. */
export function importItems(servers: McpServerDraft[], existing: readonly string[]): McpImportItem[] {
  const names = new Set(existing.map((n) => n.toLowerCase()))
  return servers.map((s) => {
    const values = [...Object.values(s.env ?? {}), ...Object.values(s.headers ?? {}), ...(s.args ?? []), s.url ?? '', s.command ?? '']
    let warning: string | undefined
    if (s.transport === 'stdio' && !s.command?.trim()) warning = 'нет команды запуска'
    else if (s.transport === 'http' && !/^https?:\/\//i.test(s.url ?? '')) warning = 'адрес должен начинаться с http:// или https://'
    else if (values.some((v) => typeof v === 'string' && /\$\{input:/.test(v))) warning = 'есть ${input:…} из VS Code: впиши значение после импорта'
    return {
      name: s.name,
      transport: s.transport,
      command: s.command ?? '',
      args: s.args ?? [],
      url: s.url ?? '',
      env: Object.keys(s.env ?? {}),
      headers: Object.keys(s.headers ?? {}),
      enabled: s.enabled !== false,
      exists: names.has(s.name.toLowerCase()),
      warning
    }
  })
}

function secretMap(v: unknown): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  if (!isRecord(v)) return out
  for (const [k, val] of Object.entries(v).slice(0, 100)) out[k] = typeof val === 'string' ? val : null
  return out
}

/** Черновик из окна (IPC): только известные поля нужных типов. */
export function draftFromUnknown(raw: unknown): McpServerDraft | null {
  if (!isRecord(raw)) return null
  return {
    id: typeof raw.id === 'string' ? raw.id : undefined,
    name: typeof raw.name === 'string' ? raw.name : '',
    transport: raw.transport === 'http' ? 'http' : 'stdio',
    command: typeof raw.command === 'string' ? raw.command : undefined,
    args: Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string').slice(0, 200) : [],
    cwd: typeof raw.cwd === 'string' ? raw.cwd : undefined,
    url: typeof raw.url === 'string' ? raw.url : undefined,
    env: secretMap(raw.env),
    headers: secretMap(raw.headers),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : undefined,
    trusted: typeof raw.trusted === 'boolean' ? raw.trusted : undefined
  }
}

export function patchFromUnknown(raw: unknown): McpPatch {
  if (!isRecord(raw)) return {}
  const out: McpPatch = {}
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled
  if (typeof raw.trusted === 'boolean') out.trusted = raw.trusted
  if (typeof raw.tool === 'string' && typeof raw.toolEnabled === 'boolean') {
    out.tool = raw.tool
    out.toolEnabled = raw.toolEnabled
  }
  return out
}

export function importFromUnknown(raw: unknown): McpImportInput & { names: string[] } {
  const r = isRecord(raw) ? raw : {}
  return {
    text: typeof r.text === 'string' ? r.text.slice(0, 5_000_000) : undefined,
    source: typeof r.source === 'string' ? r.source : undefined,
    names: Array.isArray(r.names) ? r.names.filter((n): n is string => typeof n === 'string') : []
  }
}

/** Ошибка в черновике сервера или null. */
export function draftError(d: McpServerDraft): string | null {
  if (!d.name.trim()) return 'Нужно имя сервера'
  if (d.name.trim().length > 60) return 'Имя длиннее 60 символов'
  if (d.transport === 'stdio') {
    if (!d.command?.trim()) return 'Нужна команда запуска, например npx'
    if ((d.args ?? []).length > 100) return 'Больше 100 аргументов'
  } else {
    let url: URL
    try {
      url = new URL(d.url ?? '')
    } catch {
      return 'Адрес сервера не похож на ссылку'
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Адрес должен начинаться с http:// или https://'
  }
  for (const key of [...Object.keys(d.env ?? {}), ...Object.keys(d.headers ?? {})]) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/.test(key)) return `Имя «${key}» может содержать только латиницу, цифры, _ . -`
  }
  return null
}

/* ------------------------------ имена инструментов ------------------------------ */

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya'
}

/** Короткое латинское имя сервера для имён инструментов: «Мой GitHub» → «moy_github». */
export function serverSlug(name: string): string {
  const latin = [...name.toLowerCase()].map((ch) => TRANSLIT[ch] ?? ch).join('')
  const slug = latin.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20).replace(/_+$/, '')
  return slug || 'server'
}

function hash4(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36).slice(-4).padStart(4, '0')
}

/** Имя для модели: mcp_<сервер>_<инструмент>, только [a-zA-Z0-9_-], до 64 символов. */
export function mcpToolKey(slug: string, tool: string): string {
  const clean = tool.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool'
  const full = `mcp_${slug}_${clean}`
  if (full.length <= NAME_MAX) return full
  return `${full.slice(0, NAME_MAX - 5)}_${hash4(tool)}`
}

/** Имена всех инструментов: у серверов с одинаковым slug второй получает суффикс _2. */
export function assignSlugs(servers: ReadonlyArray<{ id: string; name: string }>): Map<string, string> {
  const out = new Map<string, string>()
  const used = new Set<string>()
  for (const s of servers) {
    const base = serverSlug(s.name)
    let slug = base
    for (let k = 2; used.has(slug); k++) slug = `${base}_${k}`
    used.add(slug)
    out.set(s.id, slug)
  }
  return out
}

/* ------------------------------ ответы сервера ------------------------------ */

/** Инструмент из tools/list или null, если запись битая. */
export function toolInfo(raw: unknown): McpToolInfo | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return null
  const ann = isRecord(raw.annotations) ? raw.annotations : {}
  const readOnly = ann.readOnlyHint === true
  const title = typeof raw.title === 'string' ? raw.title : typeof ann.title === 'string' ? ann.title : undefined
  return {
    name: raw.name.slice(0, 128),
    title: title?.slice(0, 120),
    description: typeof raw.description === 'string' ? raw.description.slice(0, 4000) : '',
    inputSchema: isRecord(raw.inputSchema) ? raw.inputSchema : { type: 'object', properties: {} },
    readOnly,
    // по спецификации destructiveHint по умолчанию true, если инструмент не только читает
    destructive: !readOnly && ann.destructiveHint !== false
  }
}

/** Схема параметров для модели: объект, без $schema и служебных ключей верхнего уровня. */
export function toolParameters(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>
  delete out.$schema
  delete out.$id
  delete out.title
  if (out.type !== 'object') out.type = 'object'
  if (!isRecord(out.properties)) out.properties = {}
  return out
}

/** Описание для модели: сервер, заголовок, текст, пометка о чтении. */
export function toolDescription(serverName: string, tool: McpToolInfo): string {
  const head = `[MCP · ${serverName}${tool.readOnly ? ' · только чтение' : ''}]`
  const body = [tool.title && tool.title !== tool.name ? tool.title : '', tool.description].filter(Boolean).join('. ').replace(/\s+/g, ' ').trim()
  const text = `${head} ${body || tool.name}`
  return text.length > MCP_DESCRIPTION_MAX ? `${text.slice(0, MCP_DESCRIPTION_MAX - 1)}…` : text
}

export interface McpResultPart {
  kind: 'image' | 'audio' | 'blob'
  mime: string
  /** base64 */
  data: string
  name?: string
}

/** Ответ tools/call: текст для модели, файлы (картинки, звук, двоичные ресурсы) и признак ошибки. */
export function formatToolResult(result: unknown): { text: string; files: McpResultPart[]; isError: boolean } {
  if (!isRecord(result)) return { text: 'Сервер вернул пустой ответ', files: [], isError: true }
  const lines: string[] = []
  const files: McpResultPart[] = []
  const content = Array.isArray(result.content) ? result.content : []
  for (const item of content) {
    if (!isRecord(item)) continue
    const type = String(item.type ?? '')
    if (type === 'text' && typeof item.text === 'string') lines.push(item.text)
    else if ((type === 'image' || type === 'audio') && typeof item.data === 'string') {
      files.push({ kind: type, mime: typeof item.mimeType === 'string' ? item.mimeType : type === 'image' ? 'image/png' : 'audio/wav', data: item.data })
    } else if (type === 'resource' && isRecord(item.resource)) {
      const r = item.resource
      const uri = typeof r.uri === 'string' ? r.uri : ''
      if (typeof r.text === 'string') lines.push(uri ? `Ресурс ${uri}:\n${r.text}` : r.text)
      else if (typeof r.blob === 'string') {
        files.push({ kind: 'blob', mime: typeof r.mimeType === 'string' ? r.mimeType : 'application/octet-stream', data: r.blob, name: uri.split(/[\\/]/).pop() || undefined })
      }
    } else if (type === 'resource_link' && typeof item.uri === 'string') {
      const name = typeof item.name === 'string' ? item.name : item.uri
      lines.push(`Ссылка на ресурс: ${name} (${item.uri})${typeof item.description === 'string' ? `. ${item.description}` : ''}`)
    }
  }
  // structuredContent: если текста нет, модель видит сам JSON
  if (lines.length === 0 && result.structuredContent !== undefined) lines.push(JSON.stringify(result.structuredContent, null, 2))
  const isError = result.isError === true
  let text = lines.join('\n\n').trim()
  if (!text && files.length === 0) text = isError ? 'Инструмент вернул ошибку без текста' : 'Готово (сервер не вернул текста)'
  return { text, files, isError }
}

/* ------------------------------ поток SSE ------------------------------ */

export interface SseEvent {
  event: string
  data: string
  id?: string
}

/**
 * Разбор text/event-stream по кускам: события приходят в onEvent, как только пришла пустая строка.
 * Строки data: склеиваются через \n, комментарии (:) пропускаются. end() отдаёт последнее событие без пустой строки.
 */
export function sseParser(onEvent: (e: SseEvent) => void): { push(chunk: string): void; end(): void } {
  let buf = ''
  let event = ''
  let data: string[] = []
  let id: string | undefined
  const flush = (): void => {
    if (data.length > 0) onEvent({ event: event || 'message', data: data.join('\n'), id })
    event = ''
    data = []
  }
  const line = (raw: string): void => {
    if (raw === '') return flush()
    if (raw.startsWith(':')) return
    const colon = raw.indexOf(':')
    const field = colon < 0 ? raw : raw.slice(0, colon)
    let value = colon < 0 ? '' : raw.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
    else if (field === 'id') id = value
  }
  return {
    push(chunk: string) {
      buf += chunk
      let at: number
      while ((at = buf.search(/\r\n|\r|\n/)) >= 0) {
        const nl = buf[at] === '\r' && buf[at + 1] === '\n' ? 2 : 1
        // \r в конце куска: \n может прийти следующим куском
        if (buf[at] === '\r' && at === buf.length - 1) break
        line(buf.slice(0, at))
        buf = buf.slice(at + nl)
      }
    },
    end() {
      if (buf) line(buf)
      buf = ''
      flush()
    }
  }
}

/* ------------------------------ подтверждение ------------------------------ */

/**
 * Спросить ли перед вызовом инструмента MCP. null: не спрашивать, строка: спросить (почему).
 * «Всегда спрашивать» спрашивает всё, «Не спрашивать» ничего. «Только для опасных»: без вопроса
 * инструменты с пометкой «только чтение» и все инструменты сервера, которому пользователь доверяет.
 */
export function mcpToolAsk(o: { policy: string; trusted: boolean; readOnly: boolean; destructive: boolean; server: string }): string | null {
  if (o.policy === 'never') return null
  if (o.policy !== 'always' && (o.trusted || o.readOnly)) return null
  if (o.readOnly) return ''
  return o.destructive
    ? `инструмент сервера MCP «${o.server}» может удалить или перезаписать данные`
    : `инструмент сервера MCP «${o.server}» может изменить данные`
}
