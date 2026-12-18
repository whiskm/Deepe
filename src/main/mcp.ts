/**
 * Серверы MCP: хранение, подключение, инструменты для модели и инструмент mcp для Дипи.
 *
 * userData/mcp.json: список серверов и последний полученный список их инструментов (модель видит инструменты
 * сразу при запуске, пока программа сервера ещё стартует). userData/mcp-secrets.json: значения переменных
 * окружения и заголовков, зашифрованные safeStorage. В окно настроек значения не уходят, только имена.
 *
 * Включённые серверы подключаются при запуске Deepe в фоне. Упавший сервер переподключается при следующем
 * вызове его инструмента. Ответ сервера для модели: внешний текст (src/main/chat.ts, wrapExternal).
 */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  MCP_MAX_TOOLS,
  assignSlugs,
  draftError,
  formatToolResult,
  importItems,
  mcpToolAsk,
  mcpToolKey,
  parseMcpConfig,
  toolDescription,
  toolParameters,
  type McpConfigSource,
  type McpImportInput,
  type McpImportItem,
  type McpImportResult,
  type McpOpResult,
  type McpPatch,
  type McpServerConfig,
  type McpServerDraft,
  type McpServerView,
  type McpStatus,
  type McpToolInfo,
  type McpView
} from '../shared/mcp'
import { openClient, type McpClient, type ServerSpec } from './mcpClient'
import { openSecret, sealSecret } from './secrets'
import { get } from './settings'
import { ensureWorkspace, freePath } from './workspace'

interface SecretBag {
  env?: Record<string, string>
  headers?: Record<string, string>
}

interface Live {
  client: McpClient | null
  status: McpStatus
  error?: string
  log?: string
  serverName?: string
  serverVersion?: string
  connecting: Promise<McpClient> | null
  /** растёт при каждом переподключении и смене настроек: старое подключение не перезапишет новое */
  generation: number
}

/** Сколько ждать запуска и рукопожатия: npx при первом запуске скачивает пакет. */
const CONNECT_TIMEOUT_MS = 60_000
/** Файлы из ответа сервера (картинки, звук) больше этого в рабочую папку не сохраняются. */
const FILE_MAX_BYTES = 25 * 1024 * 1024

let servers: McpServerConfig[] = []
let secrets: Record<string, SecretBag> = {}
let loaded = false
const live = new Map<string, Live>()
let onChange: ((view: McpView) => void) | null = null
let changeTimer: ReturnType<typeof setTimeout> | null = null

/* ------------------------------ хранение ------------------------------ */

function configPath(): string {
  return join(app.getPath('userData'), 'mcp.json')
}

function secretsPath(): string {
  return join(app.getPath('userData'), 'mcp-secrets.json')
}

function readJson(path: string): unknown {
  try {
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as unknown
  } catch (err) {
    console.error('[mcp] read failed', path, err)
  }
  return null
}

function writeJson(path: string, data: unknown): void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(data, null, 2), 'utf8')
  } catch (err) {
    console.error('[mcp] write failed', path, err)
  }
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** Запись из mcp.json с проверкой полей: файл мог править человек. */
function configOf(raw: unknown): McpServerConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || typeof r.name !== 'string') return null
  const transport = r.transport === 'http' ? 'http' : 'stdio'
  const tools = Array.isArray(r.tools) ? (r.tools as unknown[]).filter((t): t is McpToolInfo => Boolean(t) && typeof (t as McpToolInfo).name === 'string') : []
  return {
    id: r.id,
    name: r.name,
    transport,
    command: typeof r.command === 'string' ? r.command : undefined,
    args: strings(r.args),
    cwd: typeof r.cwd === 'string' ? r.cwd : undefined,
    url: typeof r.url === 'string' ? r.url : undefined,
    env: strings(r.env),
    headers: strings(r.headers),
    enabled: r.enabled !== false,
    trusted: r.trusted === true,
    disabledTools: strings(r.disabledTools),
    tools
  }
}

function load(): void {
  if (loaded) return
  loaded = true
  const data = readJson(configPath()) as { servers?: unknown[] } | null
  servers = (data?.servers ?? []).map(configOf).filter((s): s is McpServerConfig => s !== null)
  const bag = readJson(secretsPath())
  secrets = bag && typeof bag === 'object' ? (bag as Record<string, SecretBag>) : {}
}

function save(): void {
  writeJson(configPath(), { version: 1, servers })
  writeJson(secretsPath(), secrets)
}

function liveOf(id: string): Live {
  let l = live.get(id)
  if (!l) {
    l = { client: null, status: 'off', connecting: null, generation: 0 }
    live.set(id, l)
  }
  return l
}

/** Окна настроек узнают об изменениях пачкой: list_changed и статусы приходят очередью. */
function changed(): void {
  if (changeTimer) return
  changeTimer = setTimeout(() => {
    changeTimer = null
    onChange?.(mcpView())
  }, 50)
}

export function setMcpChangeListener(listener: (view: McpView) => void): void {
  onChange = listener
}

function openValues(map: Record<string, string> | undefined, names: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of names ?? []) {
    const raw = map?.[name]
    if (raw !== undefined) out[name] = openSecret(raw)
  }
  return out
}

function specOf(s: McpServerConfig): ServerSpec {
  const bag = secrets[s.id] ?? {}
  if (s.transport === 'http') return { transport: 'http', url: s.url ?? '', headers: openValues(bag.headers, s.headers) }
  return { transport: 'stdio', command: s.command ?? '', args: s.args ?? [], cwd: s.cwd, env: openValues(bag.env, s.env) }
}

function byRef(ref: string): McpServerConfig | undefined {
  const key = ref.trim().toLowerCase()
  return servers.find((s) => s.id === ref) ?? servers.find((s) => s.name.toLowerCase() === key)
}

/* ------------------------------ подключение ------------------------------ */

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function sameTools(a: McpToolInfo[] | undefined, b: McpToolInfo[]): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b)
}

async function refreshTools(id: string): Promise<void> {
  const s = servers.find((x) => x.id === id)
  const client = liveOf(id).client
  if (!s || !client || client.closed) return
  try {
    const tools = await client.listTools()
    if (!sameTools(s.tools, tools)) {
      s.tools = tools
      save()
    }
  } catch (err) {
    console.error('[mcp] tools/list failed', s.name, err)
  }
  changed()
}

/** Подключиться (или вернуть живое подключение). Ошибка: понятный текст для модели и настроек. */
function connect(s: McpServerConfig): Promise<McpClient> {
  const l = liveOf(s.id)
  if (l.client && !l.client.closed) return Promise.resolve(l.client)
  if (l.connecting) return l.connecting
  const generation = ++l.generation
  l.status = 'connecting'
  l.error = undefined
  changed()
  const attempt = (async (): Promise<McpClient> => {
    // хуки могут сработать, пока openClient ещё не вернул клиента: сравнение с null тогда ничего не делает
    let client: McpClient | null = null
    client = await openClient(
      specOf(s),
      { name: 'Deepe', version: app.getVersion() },
      {
        notification: (method) => {
          if (method === 'notifications/tools/list_changed') void refreshTools(s.id)
        },
        close: (reason) => {
          if (!client || l.client !== client) return
          l.client = null
          l.status = 'error'
          l.error = reason
          l.log = client.log()
          changed()
        }
      },
      CONNECT_TIMEOUT_MS
    )
    const opened = client
    if (generation !== l.generation) {
      await opened.close()
      throw new Error('настройки сервера изменились во время запуска')
    }
    const tools = await opened.listTools().catch(async (err: unknown) => {
      await opened.close()
      throw err
    })
    l.client = opened
    l.status = 'ready'
    l.log = opened.log()
    l.serverName = opened.serverName
    l.serverVersion = opened.serverVersion
    if (!sameTools(s.tools, tools)) {
      s.tools = tools
      save()
    }
    return opened
  })()
  l.connecting = attempt
  attempt
    .catch((err: unknown) => {
      if (generation !== l.generation) return
      l.status = 'error'
      l.error = errorText(err)
    })
    .finally(() => {
      if (generation === l.generation) l.connecting = null
      changed()
    })
  return attempt
}

async function disconnect(id: string, status: McpStatus = 'off'): Promise<void> {
  const l = liveOf(id)
  l.generation++
  l.connecting = null
  const client = l.client
  l.client = null
  l.status = status
  l.error = undefined
  changed()
  if (client) await client.close().catch(() => undefined)
}

/** Запуск Deepe: включённые серверы подключаются в фоне, по очереди с паузой (npx не запускается пачкой). */
export function startMcp(): void {
  load()
  let delay = 0
  for (const s of servers) {
    if (!s.enabled) continue
    setTimeout(() => void connect(s).catch((err: unknown) => console.warn('[mcp] start failed', s.name, errorText(err))), delay)
    delay += 400
  }
}

/** Выход: программы серверов закрываются (stdin, потом завершение вместе с дочерними процессами). */
export async function stopMcp(): Promise<void> {
  const ids = [...live.keys()]
  await Promise.race([Promise.all(ids.map((id) => disconnect(id))), new Promise((r) => setTimeout(r, 3000))])
}

/* ------------------------------ инструменты для модели ------------------------------ */

interface ToolEntry {
  key: string
  server: McpServerConfig
  tool: McpToolInfo
}

function entries(): ToolEntry[] {
  load()
  const slugs = assignSlugs(servers)
  const out: ToolEntry[] = []
  const used = new Set<string>()
  for (const s of servers) {
    if (!s.enabled) continue
    for (const tool of s.tools ?? []) {
      if (s.disabledTools?.includes(tool.name)) continue
      let key = mcpToolKey(slugs.get(s.id) ?? 'server', tool.name)
      // «a.b» и «a_b» дают одно имя: второму суффикс
      for (let k = 2; used.has(key); k++) key = mcpToolKey(slugs.get(s.id) ?? 'server', `${tool.name}_${k}`)
      used.add(key)
      out.push({ key, server: s, tool })
    }
  }
  return out
}

/** Инструменты MCP в схеме модели (не больше MCP_MAX_TOOLS). Форма как у ToolDef в tools.ts. */
export function mcpToolDefs(): Array<{ name: string; description: string; parameters: Record<string, unknown>; dangerous: boolean }> {
  return entries()
    .slice(0, MCP_MAX_TOOLS)
    .map((e) => ({ name: e.key, description: toolDescription(e.server.name, e.tool), parameters: toolParameters(e.tool.inputSchema), dangerous: !e.tool.readOnly }))
}

function entryOf(name: string): ToolEntry | undefined {
  if (!name.startsWith('mcp_')) return undefined
  return entries()
    .slice(0, MCP_MAX_TOOLS)
    .find((e) => e.key === name)
}

export function isMcpTool(name: string): boolean {
  return entryOf(name) !== undefined
}

/** Инструмент MCP только читает: такие вызовы подряд идут одновременно (src/main/toolBatch.ts). */
export function mcpReadOnly(name: string): boolean {
  return entryOf(name)?.tool.readOnly === true
}

/** Имя сервера для пометки внешнего текста. */
export function mcpServerOf(name: string): string | undefined {
  return entryOf(name)?.server.name
}

/** Спросить ли перед вызовом (src/shared/mcp.ts, mcpToolAsk). */
export function mcpConfirmation(name: string, policy: string): string | null {
  const e = entryOf(name)
  if (!e) return null
  return mcpToolAsk({ policy, trusted: e.server.trusted, readOnly: e.tool.readOnly, destructive: e.tool.destructive, server: e.server.name })
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/csv': 'csv'
}

function sizeText(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${(bytes / 1024 / 1024).toFixed(1)} МБ`
}

/** Вызов инструмента MCP: подключение при необходимости, ответ текстом, файлы в рабочую папку чата. */
export async function runMcpTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, ctx?: { sessionId?: string }): Promise<string> {
  const e = entryOf(name)
  if (!e) return `Инструмент ${name} недоступен: сервер MCP выключен, убран или инструмент выключен в настройках`
  let client: McpClient
  try {
    client = await connect(e.server)
  } catch (err) {
    return `Сервер MCP «${e.server.name}» не запустился: ${errorText(err)}. Пользователь может проверить его в Настройки → Серверы MCP.`
  }
  const seconds = Math.min(1800, Math.max(10, Number(get<number>('mcp.timeoutSec') ?? 120)))
  let result: unknown
  try {
    result = await client.callTool(e.tool.name, args, { timeoutMs: seconds * 1000, signal })
  } catch (err) {
    const text = errorText(err)
    if (text !== 'сессия на сервере закончилась') return `Ошибка сервера MCP «${e.server.name}»: ${text}`
    // сервер забыл сессию и ответил 404 до выполнения: новый initialize и тот же вызов один раз
    try {
      client = await connect(e.server)
      result = await client.callTool(e.tool.name, args, { timeoutMs: seconds * 1000, signal })
    } catch (again) {
      return `Ошибка сервера MCP «${e.server.name}»: ${errorText(again)}`
    }
  }
  const { text, files, isError } = formatToolResult(result)
  const lines = [isError ? `Инструмент ${e.tool.name} сервера «${e.server.name}» вернул ошибку: ${text}` : text]
  if (files.length > 0) {
    const dir = ctx?.sessionId ? await ensureWorkspace(ctx.sessionId).catch(() => null) : null
    let k = 0
    for (const f of files) {
      const data = Buffer.from(f.data, 'base64')
      const what = f.kind === 'image' ? 'Картинка' : f.kind === 'audio' ? 'Звук' : 'Файл'
      if (!dir || data.length === 0 || data.length > FILE_MAX_BYTES) {
        lines.push(`${what} ${f.mime}, ${sizeText(data.length)}: не сохранён${data.length > FILE_MAX_BYTES ? ' (больше 25 МБ)' : ''}`)
        continue
      }
      const ext = EXT[f.mime.toLowerCase()] ?? 'bin'
      const base = f.name ?? `${e.tool.name}${files.length > 1 ? `-${++k}` : ''}.${ext}`
      const path = await freePath(dir, base)
      try {
        await fs.writeFile(path, data)
        lines.push(`${what} ${f.mime}, ${sizeText(data.length)} сохранён: ${path}. Показать пользователю: send_file.`)
      } catch (err) {
        lines.push(`${what} ${f.mime}: не удалось сохранить (${errorText(err)})`)
      }
    }
  }
  return lines.join('\n')
}

/* ------------------------------ окно настроек ------------------------------ */

function viewOf(s: McpServerConfig, keys: Map<string, string>): McpServerView {
  const l = liveOf(s.id)
  const bag = secrets[s.id] ?? {}
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command ?? '',
    args: s.args ?? [],
    cwd: s.cwd ?? '',
    url: s.url ?? '',
    env: (s.env ?? []).map((name) => ({ name, set: Boolean(bag.env?.[name]) })),
    headers: (s.headers ?? []).map((name) => ({ name, set: Boolean(bag.headers?.[name]) })),
    enabled: s.enabled,
    trusted: s.trusted,
    status: s.enabled ? l.status : 'off',
    error: l.error,
    log: l.log?.trim() ? l.log.trim().slice(-2000) : undefined,
    serverName: l.serverName,
    serverVersion: l.serverVersion,
    tools: (s.tools ?? []).map((t) => ({
      ...t,
      key: keys.get(`${s.id}\n${t.name}`) ?? '',
      enabled: !s.disabledTools?.includes(t.name)
    }))
  }
}

export function mcpView(): McpView {
  load()
  const all = entries()
  const keys = new Map(all.map((e) => [`${e.server.id}\n${e.tool.name}`, e.key]))
  return { servers: servers.map((s) => viewOf(s, keys)), visibleTools: Math.min(all.length, MCP_MAX_TOOLS), maxTools: MCP_MAX_TOOLS }
}

function result(ok: boolean, error?: string, id?: string): McpOpResult {
  return { ok, error, id, view: mcpView() }
}

function sealMap(names: string[], draft: Record<string, string | null> | undefined, old: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of names) {
    const value = draft?.[name]
    if (typeof value === 'string') out[name] = sealSecret(value)
    else if (old?.[name] !== undefined) out[name] = old[name]
  }
  return out
}

/** Что влияет на запуск: при изменении сервер перезапускается. */
function launchKey(s: McpServerConfig, bag: SecretBag | undefined): string {
  return JSON.stringify([s.transport, s.command, s.args, s.cwd, s.url, s.env, s.headers, bag?.env, bag?.headers])
}

/** Добавить или изменить сервер. Включённый сервер подключается в фоне (или сразу, если wait). */
export async function mcpSave(draft: McpServerDraft, opts: { wait?: boolean } = {}): Promise<McpOpResult> {
  load()
  const clean: McpServerDraft = {
    ...draft,
    name: String(draft.name ?? '').trim(),
    command: draft.command?.trim(),
    url: draft.url?.trim(),
    cwd: draft.cwd?.trim() || undefined,
    args: (draft.args ?? []).map(String)
  }
  const problem = draftError(clean)
  if (problem) return result(false, problem)
  const existing = clean.id ? servers.find((s) => s.id === clean.id) : undefined
  if (clean.id && !existing) return result(false, 'Сервер не найден: его уже удалили')
  if (servers.some((s) => s.id !== existing?.id && s.name.toLowerCase() === clean.name.toLowerCase())) {
    return result(false, `Сервер «${clean.name}» уже есть`)
  }
  const id = existing?.id ?? randomUUID()
  const envNames = clean.transport === 'stdio' ? Object.keys(clean.env ?? {}) : []
  const headerNames = clean.transport === 'http' ? Object.keys(clean.headers ?? {}) : []
  const oldBag = secrets[id]
  const bag: SecretBag = { env: sealMap(envNames, clean.env, oldBag?.env), headers: sealMap(headerNames, clean.headers, oldBag?.headers) }
  const next: McpServerConfig = {
    id,
    name: clean.name,
    transport: clean.transport,
    command: clean.transport === 'stdio' ? clean.command : undefined,
    args: clean.transport === 'stdio' ? clean.args : [],
    cwd: clean.transport === 'stdio' ? clean.cwd : undefined,
    url: clean.transport === 'http' ? clean.url : undefined,
    env: envNames,
    headers: headerNames,
    enabled: clean.enabled ?? existing?.enabled ?? true,
    trusted: clean.trusted ?? existing?.trusted ?? false,
    disabledTools: existing?.disabledTools ?? [],
    tools: existing?.tools ?? []
  }
  const relaunch = !existing || launchKey(existing, oldBag) !== launchKey(next, bag)
  if (existing) Object.assign(existing, next)
  else servers.push(next)
  secrets[id] = bag
  save()
  const s = existing ?? next
  if (relaunch || !s.enabled) await disconnect(id)
  if (s.enabled) {
    const attempt = connect(s)
    if (opts.wait) {
      try {
        await attempt
      } catch (err) {
        return result(true, `сохранён, но не запустился: ${errorText(err)}`, id)
      }
    } else attempt.catch(() => undefined)
  }
  return result(true, undefined, id)
}

export async function mcpRemove(ref: string): Promise<McpOpResult> {
  load()
  const s = byRef(ref)
  if (!s) return result(false, 'Сервер не найден')
  await disconnect(s.id)
  live.delete(s.id)
  servers = servers.filter((x) => x.id !== s.id)
  delete secrets[s.id]
  save()
  return result(true)
}

/** Включить, выключить, доверять, выключить один инструмент. */
export async function mcpSet(ref: string, patch: McpPatch): Promise<McpOpResult> {
  load()
  const s = byRef(ref)
  if (!s) return result(false, 'Сервер не найден')
  if (typeof patch.trusted === 'boolean') s.trusted = patch.trusted
  if (patch.tool && typeof patch.toolEnabled === 'boolean') {
    const off = new Set(s.disabledTools ?? [])
    if (patch.toolEnabled) off.delete(patch.tool)
    else off.add(patch.tool)
    s.disabledTools = [...off]
  }
  if (typeof patch.enabled === 'boolean' && patch.enabled !== s.enabled) {
    s.enabled = patch.enabled
    if (s.enabled) connect(s).catch(() => undefined)
    else await disconnect(s.id)
  }
  save()
  changed()
  return result(true)
}

/* ------------------------------ полный экспорт настроек ------------------------------ */

/**
 * Серверы MCP для полного файла настроек: список без кэша инструментов.
 * Значения переменных окружения и заголовков лежат в mcp-secrets.json зашифрованными и не экспортируются:
 * в файл попадают только их имена.
 */
export function mcpExportSettings(): { version: 1; servers: McpServerConfig[] } {
  load()
  return {
    version: 1,
    servers: servers.map((s) => ({
      ...s,
      args: [...(s.args ?? [])],
      env: [...(s.env ?? [])],
      headers: [...(s.headers ?? [])],
      disabledTools: [...(s.disabledTools ?? [])],
      tools: []
    }))
  }
}

/** Импорт списка серверов MCP из полного файла: заменяет список, старые подключения закрываются. */
export async function mcpImportSettings(raw: unknown): Promise<{ ok: boolean; count?: number; skipped?: number; error?: string }> {
  load()
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as { servers?: unknown }).servers)
      ? ((raw as { servers: unknown[] }).servers)
      : null
  if (!source) return { ok: false, error: 'В файле нет списка серверов MCP' }
  const next: McpServerConfig[] = []
  let skipped = 0
  for (const item of source) {
    const s = configOf(item)
    const ready = s && s.name.trim() && (s.transport === 'stdio' ? Boolean(s.command?.trim()) : Boolean(s.url?.trim()))
    if (!s || !ready || next.some((x) => x.id === s.id || x.name.toLowerCase() === s.name.toLowerCase())) {
      skipped += 1
      continue
    }
    s.tools = []
    next.push(s)
  }
  if (source.length > 0 && next.length === 0) return { ok: false, error: 'В файле нет подходящих серверов MCP' }
  await Promise.all([...live.keys()].map((id) => disconnect(id)))
  const keep = new Set(next.map((s) => s.id))
  servers = next
  for (const id of Object.keys(secrets)) if (!keep.has(id)) delete secrets[id]
  for (const s of servers) secrets[s.id] = secrets[s.id] ?? {}
  save()
  changed()
  for (const s of servers) {
    if (s.enabled) connect(s).catch((err: unknown) => console.warn('[mcp] start failed', s.name, errorText(err)))
  }
  return { ok: true, count: servers.length, skipped }
}

/** Перезапустить и дождаться: кнопка «Проверить» и действие restart у Дипи. */
export async function mcpRestart(ref: string): Promise<McpOpResult> {
  load()
  const s = byRef(ref)
  if (!s) return result(false, 'Сервер не найден')
  await disconnect(s.id)
  if (!s.enabled) {
    s.enabled = true
    save()
  }
  try {
    await connect(s)
    return result(true, undefined, s.id)
  } catch (err) {
    return result(false, errorText(err), s.id)
  }
}

/* ------------------------------ импорт ------------------------------ */

/** Конфиги других программ, которые Deepe умеет найти сам. */
function knownSources(): Array<{ id: string; label: string; path: string }> {
  const appData = app.getPath('appData')
  const home = homedir()
  return [
    { id: 'claude', label: 'Claude Desktop', path: join(appData, 'Claude', 'claude_desktop_config.json') },
    { id: 'claude-code', label: 'Claude Code', path: join(home, '.claude.json') },
    { id: 'cursor', label: 'Cursor', path: join(home, '.cursor', 'mcp.json') },
    { id: 'windsurf', label: 'Windsurf', path: join(home, '.codeium', 'windsurf', 'mcp_config.json') },
    { id: 'vscode', label: 'VS Code', path: join(appData, 'Code', 'User', 'mcp.json') }
  ]
}

async function sourceText(input: McpImportInput): Promise<{ text: string } | { error: string }> {
  if (typeof input.text === 'string') return { text: input.text }
  const src = knownSources().find((s) => s.id === input.source)
  if (!src) return { error: 'Неизвестный источник' }
  try {
    const stat = await fs.stat(src.path)
    if (stat.size > 20 * 1024 * 1024) return { error: 'Файл конфига больше 20 МБ' }
    return { text: await fs.readFile(src.path, 'utf8') }
  } catch {
    return { error: `Не нашла ${src.path}` }
  }
}

export async function mcpSources(): Promise<McpConfigSource[]> {
  const out: McpConfigSource[] = []
  for (const s of knownSources()) {
    const got = await sourceText({ source: s.id })
    if ('error' in got) continue
    const { servers: found } = parseMcpConfig(got.text)
    if (found.length > 0) out.push({ ...s, count: found.length })
  }
  return out
}

/** Что будет импортировано: список без значений секретов. */
export async function mcpParse(input: McpImportInput): Promise<{ items: McpImportItem[]; errors: string[] }> {
  load()
  const got = await sourceText(input)
  if ('error' in got) return { items: [], errors: [got.error] }
  const { servers: found, errors } = parseMcpConfig(got.text)
  return { items: importItems(found, servers.map((s) => s.name)), errors }
}

/** Импортировать выбранные по имени. Сервер с тем же именем заменяется (id и доверие сохраняются). */
export async function mcpImport(input: McpImportInput & { names: string[] }): Promise<McpImportResult> {
  load()
  const got = await sourceText(input)
  if ('error' in got) return { ...result(false, got.error), imported: 0, errors: [got.error] }
  const wanted = new Set(input.names.map((n) => n.toLowerCase()))
  const { servers: found } = parseMcpConfig(got.text)
  const errors: string[] = []
  let imported = 0
  for (const d of found) {
    if (!wanted.has(d.name.toLowerCase())) continue
    const same = servers.find((s) => s.name.toLowerCase() === d.name.toLowerCase())
    const r = await mcpSave({ ...d, id: same?.id, trusted: same?.trusted })
    if (r.ok) imported++
    else errors.push(`«${d.name}»: ${r.error ?? 'ошибка'}`)
  }
  return { ...result(imported > 0 || errors.length === 0, errors[0]), imported, errors }
}

/* ------------------------------ инструмент mcp для Дипи ------------------------------ */

function statusText(v: McpServerView): string {
  if (!v.enabled) return 'выключен'
  if (v.status === 'ready') return `готов, ${v.tools.filter((t) => t.enabled).length} инструментов`
  if (v.status === 'connecting') return 'запускается'
  if (v.status === 'error') return `ошибка: ${v.error ?? 'неизвестно'}`
  return 'не запущен'
}

function launchText(v: { transport: string; command?: string; args?: string[]; url?: string }): string {
  return v.transport === 'http' ? v.url ?? '' : [v.command ?? '', ...(v.args ?? [])].join(' ').trim()
}

function listText(): string {
  const view = mcpView()
  if (view.servers.length === 0) return 'Серверов MCP нет. Добавить: action add, или пользователь добавит в Настройки → Серверы MCP (там же импорт из Claude Desktop, Cursor, VS Code).'
  const lines = view.servers.map((v, i) => {
    const tools = v.tools.filter((t) => t.enabled && t.key).map((t) => t.key)
    return `${i + 1}. ${v.name} (${v.transport}: ${launchText(v)})${v.trusted ? ', доверенный' : ''}: ${statusText(v)}${tools.length ? `\n   ${tools.join(', ')}` : ''}`
  })
  return `${lines.join('\n')}\nМодель видит ${view.visibleTools} инструментов MCP из ${view.maxTools} возможных.`
}

function recordOf(v: unknown): Record<string, string | null> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: Record<string, string | null> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = typeof val === 'string' ? val : val === null ? null : String(val)
  return out
}

/** Что скажет карточка подтверждения для действия mcp (src/main/chat.ts). null: не спрашивать. */
export function mcpControlConfirmation(args: Record<string, unknown>, policy: string): string | null {
  const action = String(args.action ?? '')
  if (action === 'add') {
    // новый сервер запускает программу или подключает чужой адрес: карточка всегда, даже при «Не спрашивать»
    const url = typeof args.url === 'string' ? args.url : ''
    const command = [String(args.command ?? ''), ...strings(args.args)].join(' ').trim()
    return url && !command ? `подключит сервер MCP по адресу ${url}` : `запустит на ПК программу сервера MCP: ${command.slice(0, 300)}`
  }
  if (policy === 'never') return null
  if (action === 'remove') return 'удалит сервер MCP вместе с сохранёнными ключами'
  if (action === 'enable') {
    const s = byRef(String(args.name ?? ''))
    return `запустит программу сервера MCP${s ? ` «${s.name}»: ${launchText(s)}` : ''}`
  }
  return null
}

export const MCP_TOOLS = [
  {
    name: 'mcp',
    description:
      'Серверы MCP пользователя: внешние программы и сервисы (GitHub, Notion, базы данных, браузеры), чьи инструменты у тебя называются mcp_<сервер>_<инструмент>. ' +
      'list: серверы, состояние и инструменты. logs: вывод программы сервера, если не запускается. restart: перезапустить. enable, disable. ' +
      'add: подключить новый (name и command с args для программы, например npx -y @modelcontextprotocol/server-filesystem C:\\папка; или url для сервера по HTTP); ' +
      'ключи в env (для программы) или headers (для HTTP), их значения хранятся зашифрованными. remove: удалить. ' +
      'add, enable и remove пользователь подтверждает. Доверие к серверу (вызовы без вопроса) включает только пользователь в настройках.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'logs', 'restart', 'enable', 'disable', 'add', 'remove'] },
        name: { type: 'string', description: 'Имя сервера' },
        command: { type: 'string', description: 'add: программа (npx, uvx, node, python, путь к exe)' },
        args: { type: 'array', items: { type: 'string' }, description: 'add: аргументы программы' },
        cwd: { type: 'string', description: 'add: рабочая папка программы' },
        env: { type: 'object', description: 'add: переменные окружения {ИМЯ: значение}', additionalProperties: { type: 'string' } },
        url: { type: 'string', description: 'add: адрес сервера по HTTP (Streamable HTTP или SSE)' },
        headers: { type: 'object', description: 'add: заголовки HTTP {Authorization: "Bearer …"}', additionalProperties: { type: 'string' } }
      },
      required: ['action']
    },
    dangerous: true,
    run: async (args: Record<string, unknown>): Promise<string> => {
      const action = String(args.action ?? 'list')
      const name = String(args.name ?? '').trim()
      if (action === 'list') return listText()
      if (action === 'add') {
        const url = typeof args.url === 'string' ? args.url.trim() : ''
        const command = typeof args.command === 'string' ? args.command.trim() : ''
        const draft: McpServerDraft = command || !url
          ? { name, transport: 'stdio', command, args: strings(args.args), cwd: typeof args.cwd === 'string' ? args.cwd : undefined, env: recordOf(args.env) }
          : { name, transport: 'http', url, headers: recordOf(args.headers) }
        if (byRef(name)) return `Сервер «${name}» уже есть. Удалить старый: action remove.`
        const r = await mcpSave(draft, { wait: true })
        if (!r.ok) return `Не добавлен: ${r.error ?? 'ошибка'}`
        const v = r.view.servers.find((s) => s.id === r.id)
        if (r.error || !v) return `Сервер «${name}» ${r.error ?? 'сохранён'}. Вывод программы: action logs.`
        const tools = v.tools.filter((t) => t.key).map((t) => t.key)
        return `Сервер «${v.name}» подключён${v.serverName ? ` (${v.serverName}${v.serverVersion ? ` ${v.serverVersion}` : ''})` : ''}: ${tools.length} инструментов. Они появятся у тебя со следующего шага: ${tools.join(', ') || 'нет'}.`
      }
      const s = byRef(name)
      if (!s) return name ? `Сервера «${name}» нет. Есть: ${servers.map((x) => x.name).join(', ') || 'ни одного'}.` : 'Нужно имя сервера (name)'
      if (action === 'logs') {
        const v = mcpView().servers.find((x) => x.id === s.id)
        return `Сервер «${s.name}»: ${v ? statusText(v) : ''}\n${v?.log ? `Вывод программы (конец):\n${v.log}` : 'Программа ничего не писала.'}`
      }
      if (action === 'restart') {
        const r = await mcpRestart(s.id)
        return r.ok ? `Сервер «${s.name}» перезапущен: ${statusText(r.view.servers.find((x) => x.id === s.id) ?? viewOf(s, new Map()))}` : `Сервер «${s.name}» не запустился: ${r.error ?? ''}`
      }
      if (action === 'enable' || action === 'disable') {
        await mcpSet(s.id, { enabled: action === 'enable' })
        if (action === 'disable') return `Сервер «${s.name}» выключен, его инструменты пропадут со следующего шага.`
        try {
          await connect(s)
          return `Сервер «${s.name}» включён: ${statusText(mcpView().servers.find((x) => x.id === s.id) ?? viewOf(s, new Map()))}`
        } catch (err) {
          return `Сервер «${s.name}» включён, но не запустился: ${errorText(err)}`
        }
      }
      if (action === 'remove') {
        await mcpRemove(s.id)
        return `Сервер «${s.name}» удалён вместе с ключами.`
      }
      return `Неизвестное действие: ${action}`
    }
  }
]
