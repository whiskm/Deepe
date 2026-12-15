/**
 * Клиент MCP без SDK: JSON-RPC 2.0 поверх stdio (программа на ПК) или HTTP (Streamable HTTP и старый HTTP+SSE).
 *
 * Без electron: модуль проверяется в node (scripts/check-mcp.cjs) против scripts/mock-mcp.cjs.
 * Порядок по спецификации: initialize → notifications/initialized → tools/list → tools/call.
 * Сервер может сам прислать ping (отвечаем), progress (продлеваем ожидание) и list_changed (hooks.notification).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { sseParser, toolInfo, type McpToolInfo } from '../shared/mcp'

export type JsonRpcId = number | string

export interface JsonRpcMessage {
  jsonrpc: '2.0'
  id?: JsonRpcId
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** Версия протокола, которую просит Deepe. Сервер может ответить своей: старые версии тоже работают. */
export const PROTOCOL_VERSION = '2025-06-18'
const KNOWN_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05'])
const IS_WIN = process.platform === 'win32'
/** Хвост stderr программы, символов: показывается в настройках, если сервер не запустился. */
const LOG_MAX = 4000

export interface TransportHandlers {
  message(msg: JsonRpcMessage): void
  close(reason: string): void
}

export interface Transport {
  start(handlers: TransportHandlers): Promise<void>
  send(msg: JsonRpcMessage): Promise<void>
  close(): Promise<void>
  /** версия протокола после initialize: HTTP шлёт её заголовком */
  setProtocolVersion?(version: string): void
  /** что программа писала в stderr */
  log?(): string
}

/** Ответ HTTP не 2xx. status нужен, чтобы перейти на старый транспорт HTTP+SSE. */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    body: string
  ) {
    super(`сервер ответил HTTP ${status}${body ? `: ${body}` : ''}`)
  }
}

/* ------------------------------ stdio ------------------------------ */

export interface StdioSpec {
  command: string
  args: string[]
  cwd?: string
  env: Record<string, string>
}

function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? env[key] : undefined
}

/** Windows: npx, uvx и прочие .cmd ищутся по PATH и PATHEXT (spawn без оболочки их не находит). */
export function findWindowsCommand(command: string, env: Record<string, string | undefined>, exists: (p: string) => boolean = existsSync): string | null {
  const exts = (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const direct = win32.isAbsolute(command) || /[\\/]/.test(command)
  const bases = direct ? [command] : (envValue(env, 'PATH') ?? '').split(win32.delimiter).filter(Boolean).map((d) => win32.join(d, command))
  for (const base of bases) {
    if (win32.extname(base) && exists(base)) return base
    for (const ext of exts) {
      if (exists(base + ext.toLowerCase())) return base + ext.toLowerCase()
      if (exists(base + ext)) return base + ext
    }
  }
  return null
}

/** Аргумент для командной строки Windows (правила CommandLineToArgvW). */
export function quoteWindowsArg(arg: string): string {
  if (arg && /^[A-Za-z0-9_\-.,:/\\@=+]+$/.test(arg)) return arg
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/** Как запустить программу: .cmd и .bat на Windows идут через cmd.exe (иначе Node отказывает с EINVAL). */
export function launchPlan(spec: StdioSpec, env: Record<string, string | undefined>, win = IS_WIN): { file: string; args: string[]; shell: boolean } {
  if (!win) return { file: spec.command, args: spec.args, shell: false }
  const found = findWindowsCommand(spec.command, env) ?? spec.command
  if (/\.(cmd|bat)$/i.test(found)) {
    return { file: [found, ...spec.args].map(quoteWindowsArg).join(' '), args: [], shell: true }
  }
  return { file: found, args: spec.args, shell: false }
}

function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (IS_WIN) {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (err) => {
      if (err) child.kill()
    })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

export class StdioTransport implements Transport {
  private child: ChildProcess | null = null
  private stderr = ''
  private closing = false

  constructor(private readonly spec: StdioSpec) {}

  log(): string {
    return this.stderr
  }

  private note(text: string): void {
    this.stderr = (this.stderr + text).slice(-LOG_MAX)
  }

  start(h: TransportHandlers): Promise<void> {
    const env: Record<string, string | undefined> = { ...process.env, ...this.spec.env }
    const plan = launchPlan(this.spec, env)
    return new Promise((resolve, reject) => {
      let child: ChildProcess
      let started = false
      try {
        child = spawn(plan.file, plan.args, {
          cwd: this.spec.cwd || undefined,
          env,
          shell: plan.shell,
          windowsHide: true,
          detached: !IS_WIN,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      } catch (err) {
        reject(new Error(`не удалось запустить «${this.spec.command}»: ${err instanceof Error ? err.message : String(err)}`))
        return
      }
      this.child = child
      const out = new StringDecoder('utf8')
      const errText = new StringDecoder('utf8')
      let buf = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        buf += out.write(chunk)
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, '')
          buf = buf.slice(nl + 1)
          if (!line.trim()) continue
          let msg: unknown
          try {
            msg = JSON.parse(line)
          } catch {
            // баннер или лог в stdout вместо stderr: не ломаемся, показываем в журнале
            this.note(`${line}\n`)
            continue
          }
          for (const m of Array.isArray(msg) ? msg : [msg]) {
            if (m && typeof m === 'object') h.message(m as JsonRpcMessage)
          }
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => this.note(errText.write(chunk)))
      child.stdin?.on('error', () => undefined)
      child.once('spawn', () => {
        started = true
        resolve()
      })
      child.once('error', (err: NodeJS.ErrnoException) => {
        const text =
          err.code === 'ENOENT'
            ? `не найдена программа «${this.spec.command}»${/^(npx|npm|node)(\.cmd)?$/i.test(this.spec.command) ? ': установи Node.js с nodejs.org' : /^uvx?$/i.test(this.spec.command) ? ': установи uv (docs.astral.sh/uv)' : ''}`
            : `не удалось запустить «${this.spec.command}»: ${err.message}`
        if (this.child === child) this.child = null
        // не запустилась: ошибка уходит в start; уже работала: соединение закрывается
        if (started) h.close(text)
        else reject(new Error(text))
      })
      child.once('exit', (code, signal) => {
        if (this.child === child) this.child = null
        if (this.closing) return
        const tail = this.stderr.trim().split('\n').slice(-3).join(' ').slice(-300)
        h.close(`программа сервера завершилась (${signal ?? `код ${code ?? '?'}`})${tail ? `: ${tail}` : ''}`)
      })
    })
  }

  send(msg: JsonRpcMessage): Promise<void> {
    const stdin = this.child?.stdin
    if (!stdin || !stdin.writable) return Promise.reject(new Error('программа сервера не запущена'))
    return new Promise((resolve, reject) => {
      stdin.write(`${JSON.stringify(msg)}\n`, (err) => (err ? reject(err) : resolve()))
    })
  }

  async close(): Promise<void> {
    this.closing = true
    const child = this.child
    if (!child) return
    // по спецификации: закрыть stdin, подождать, потом завершить вместе с дочерними процессами
    child.stdin?.end()
    const exited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    if (!exited) killTree(child)
    this.child = null
  }
}

/* ------------------------------ HTTP ------------------------------ */

export interface HttpSpec {
  url: string
  headers: Record<string, string>
}

async function readBody(res: Response, onText: (text: string) => boolean): Promise<void> {
  const reader = res.body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (onText(decoder.decode(value, { stream: true }))) {
        await reader.cancel().catch(() => undefined)
        return
      }
    }
    onText(decoder.decode())
  } finally {
    reader.releaseLock()
  }
}

function parseJsonMessages(text: string, h: TransportHandlers): JsonRpcMessage[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  const list = (Array.isArray(data) ? data : [data]).filter((m): m is JsonRpcMessage => Boolean(m) && typeof m === 'object')
  for (const m of list) h.message(m)
  return list
}

/** Streamable HTTP (спецификация 2025-03-26 и новее): каждый запрос POST, ответ JSON или поток SSE. */
export class HttpTransport implements Transport {
  private h: TransportHandlers | null = null
  private sessionId: string | null = null
  private version: string | null = null
  private readonly aborts = new Set<AbortController>()

  constructor(private readonly spec: HttpSpec) {}

  start(h: TransportHandlers): Promise<void> {
    this.h = h
    return Promise.resolve()
  }

  setProtocolVersion(version: string): void {
    this.version = version
  }

  private headers(): Record<string, string> {
    const out: Record<string, string> = {
      ...this.spec.headers,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    }
    if (this.sessionId) out['Mcp-Session-Id'] = this.sessionId
    if (this.version) out['MCP-Protocol-Version'] = this.version
    return out
  }

  async send(msg: JsonRpcMessage): Promise<void> {
    const h = this.h
    if (!h) throw new Error('соединение не открыто')
    const ac = new AbortController()
    this.aborts.add(ac)
    try {
      const res = await fetch(this.spec.url, { method: 'POST', headers: this.headers(), body: JSON.stringify(msg), signal: ac.signal })
      const sid = res.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200)
        // 404 с сессией: сервер её забыл, по спецификации нужна новая (initialize заново)
        if (res.status === 404 && this.sessionId && msg.method !== 'initialize') h.close('сессия на сервере закончилась')
        throw new HttpStatusError(res.status, body)
      }
      const type = res.headers.get('content-type') ?? ''
      const wanted = msg.method !== undefined ? msg.id : undefined
      if (type.includes('text/event-stream')) {
        let got = false
        const parser = sseParser((e) => {
          for (const m of parseJsonMessages(e.data, h)) if (wanted !== undefined && m.id === wanted && m.method === undefined) got = true
        })
        await readBody(res, (text) => {
          parser.push(text)
          return got
        })
        parser.end()
      } else if (type.includes('json')) {
        parseJsonMessages(await res.text(), h)
      } else {
        await res.body?.cancel().catch(() => undefined)
      }
    } finally {
      this.aborts.delete(ac)
    }
  }

  async close(): Promise<void> {
    for (const ac of this.aborts) ac.abort()
    this.aborts.clear()
    if (this.sessionId) {
      // конец сессии: сервер может освободить ресурсы. Ответ не важен.
      const headers = this.headers()
      this.sessionId = null
      await fetch(this.spec.url, { method: 'DELETE', headers, signal: AbortSignal.timeout(3000) }).catch(() => undefined)
    }
    this.h = null
  }
}

/** Старый транспорт HTTP+SSE (2024-11-05): поток GET с событием endpoint, запросы POST на этот адрес. */
export class LegacySseTransport implements Transport {
  private endpoint: string | null = null
  private readonly ac = new AbortController()
  private closing = false

  constructor(private readonly spec: HttpSpec) {}

  async start(h: TransportHandlers): Promise<void> {
    const res = await fetch(this.spec.url, {
      method: 'GET',
      headers: { ...this.spec.headers, Accept: 'text/event-stream' },
      signal: this.ac.signal
    })
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      await res.body?.cancel().catch(() => undefined)
      throw new HttpStatusError(res.status, res.ok ? 'нет потока SSE' : '')
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('сервер не прислал адрес для запросов (событие endpoint)')), 15_000)
      const parser = sseParser((e) => {
        if (e.event === 'endpoint') {
          try {
            this.endpoint = new URL(e.data.trim(), this.spec.url).toString()
          } catch {
            return
          }
          clearTimeout(timer)
          resolve()
        } else if (e.event === 'message') parseJsonMessages(e.data, h)
      })
      readBody(res, (text) => {
        parser.push(text)
        return false
      })
        .then(() => {
          parser.end()
          clearTimeout(timer)
          reject(new Error('поток SSE закрылся'))
          if (!this.closing) h.close('поток SSE сервера закрылся')
        })
        .catch((err: unknown) => {
          clearTimeout(timer)
          reject(err instanceof Error ? err : new Error(String(err)))
          if (!this.closing) h.close('поток SSE сервера оборвался')
        })
    })
  }

  async send(msg: JsonRpcMessage): Promise<void> {
    if (!this.endpoint) throw new Error('соединение не открыто')
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { ...this.spec.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(msg)
    })
    const body = await res.text().catch(() => '')
    if (!res.ok) throw new HttpStatusError(res.status, body.replace(/\s+/g, ' ').trim().slice(0, 200))
  }

  async close(): Promise<void> {
    this.closing = true
    this.ac.abort()
  }
}

/* ------------------------------ клиент ------------------------------ */

interface Pending {
  resolve(value: unknown): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout> | null
  timeoutMs: number
  method: string
  progressToken?: string
}

export interface ClientHooks {
  /** уведомление сервера: notifications/tools/list_changed и другие */
  notification?(method: string, params: unknown): void
  /** соединение закрылось само (программа завершилась, поток оборвался) */
  close?(reason: string): void
}

export class McpClient {
  private nextId = 1
  private readonly pending = new Map<JsonRpcId, Pending>()
  private closedReason: string | null = null
  serverName = ''
  serverVersion = ''
  protocolVersion = PROTOCOL_VERSION
  instructions = ''
  capabilities: Record<string, unknown> = {}

  constructor(
    private readonly transport: Transport,
    private readonly info: { name: string; version: string },
    private readonly hooks: ClientHooks = {}
  ) {}

  get closed(): boolean {
    return this.closedReason !== null
  }

  log(): string {
    return this.transport.log?.() ?? ''
  }

  async connect(timeoutMs = 30_000): Promise<void> {
    await this.transport.start({ message: (m) => this.onMessage(m), close: (r) => this.onClose(r) })
    const result = await this.request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: this.info }, { timeoutMs })
    const r = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>
    const version = typeof r.protocolVersion === 'string' ? r.protocolVersion : PROTOCOL_VERSION
    // неизвестная новая версия: всё равно пробуем, базовые методы tools/* у всех версий одинаковые
    this.protocolVersion = KNOWN_VERSIONS.has(version) ? version : PROTOCOL_VERSION
    const server = (r.serverInfo && typeof r.serverInfo === 'object' ? r.serverInfo : {}) as Record<string, unknown>
    this.serverName = typeof server.name === 'string' ? server.name.slice(0, 80) : ''
    this.serverVersion = typeof server.version === 'string' ? server.version.slice(0, 40) : ''
    this.instructions = typeof r.instructions === 'string' ? r.instructions.slice(0, 2000) : ''
    this.capabilities = (r.capabilities && typeof r.capabilities === 'object' ? r.capabilities : {}) as Record<string, unknown>
    this.transport.setProtocolVersion?.(this.protocolVersion)
    await this.notify('notifications/initialized')
  }

  /** Все инструменты сервера (с листанием nextCursor, до 500). */
  async listTools(timeoutMs = 30_000): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < 25; page++) {
      const result = (await this.request('tools/list', cursor ? { cursor } : {}, { timeoutMs })) as Record<string, unknown> | null
      const list = Array.isArray(result?.tools) ? result.tools : []
      for (const raw of list) {
        const tool = toolInfo(raw)
        if (tool && !tools.some((t) => t.name === tool.name)) tools.push(tool)
      }
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
      if (!cursor || tools.length >= 500) break
    }
    return tools
  }

  callTool(name: string, args: Record<string, unknown>, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown> {
    return this.request('tools/call', { name, arguments: args }, { ...opts, progress: true })
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closedReason) throw new Error(this.closedReason)
    await this.transport.send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params })
  }

  request(method: string, params: unknown, opts: { timeoutMs: number; signal?: AbortSignal; progress?: boolean }): Promise<unknown> {
    if (this.closedReason) return Promise.reject(new Error(this.closedReason))
    if (opts.signal?.aborted) return Promise.reject(new Error('Остановлено'))
    const id = this.nextId++
    const progressToken = opts.progress ? `deepe-${id}` : undefined
    const body =
      progressToken && params && typeof params === 'object'
        ? { ...(params as Record<string, unknown>), _meta: { progressToken } }
        : params
    return new Promise((resolve, reject) => {
      const entry: Pending = { resolve, reject, timer: null, timeoutMs: opts.timeoutMs, method, progressToken }
      const finish = (): void => {
        if (entry.timer) clearTimeout(entry.timer)
        this.pending.delete(id)
        opts.signal?.removeEventListener('abort', onAbort)
      }
      entry.resolve = (v) => {
        finish()
        resolve(v)
      }
      entry.reject = (e) => {
        finish()
        reject(e)
      }
      const onAbort = (): void => {
        this.cancel(id, 'пользователь остановил')
        entry.reject(new Error('Остановлено'))
      }
      this.arm(id, entry)
      this.pending.set(id, entry)
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      this.transport.send({ jsonrpc: '2.0', id, method, params: body }).catch((err: unknown) => {
        entry.reject(err instanceof Error ? err : new Error(String(err)))
      })
    })
  }

  /** Таймер ожидания ответа; progress от сервера его продлевает. */
  private arm(id: JsonRpcId, entry: Pending): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      this.cancel(id, 'истекло время ожидания')
      entry.reject(new Error(`сервер не ответил на ${entry.method} за ${Math.round(entry.timeoutMs / 1000)} с`))
    }, entry.timeoutMs)
  }

  private cancel(id: JsonRpcId, reason: string): void {
    if (this.closedReason) return
    this.transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } }).catch(() => undefined)
  }

  private onMessage(m: JsonRpcMessage): void {
    if (m.method === undefined && m.id !== undefined) {
      const entry = this.pending.get(m.id)
      if (!entry) return
      if (m.error) entry.reject(new Error(`${m.error.message || 'ошибка сервера'}${m.error.code ? ` (код ${m.error.code})` : ''}`))
      else entry.resolve(m.result)
      return
    }
    if (m.method !== undefined && m.id !== undefined) {
      // запрос сервера к клиенту: ping отвечаем, остального (sampling, roots, elicitation) Deepe не умеет
      const reply: JsonRpcMessage =
        m.method === 'ping'
          ? { jsonrpc: '2.0', id: m.id, result: {} }
          : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Deepe не поддерживает ${m.method}` } }
      this.transport.send(reply).catch(() => undefined)
      return
    }
    if (m.method === 'notifications/progress') {
      const token = (m.params as { progressToken?: unknown } | undefined)?.progressToken
      for (const [id, entry] of this.pending) if (entry.progressToken !== undefined && entry.progressToken === token) this.arm(id, entry)
      return
    }
    if (m.method) this.safeHook(() => this.hooks.notification?.(m.method ?? '', m.params))
  }

  /** Ошибка в хуке не должна стать необработанным исключением в обработчике события процесса или потока. */
  private safeHook(fn: () => void): void {
    try {
      fn()
    } catch (err) {
      console.error('[mcp] hook failed', err)
    }
  }

  private onClose(reason: string): void {
    if (this.closedReason) return
    this.closedReason = reason
    for (const entry of [...this.pending.values()]) entry.reject(new Error(reason))
    this.safeHook(() => this.hooks.close?.(reason))
  }

  async close(): Promise<void> {
    if (!this.closedReason) this.closedReason = 'соединение закрыто'
    for (const entry of [...this.pending.values()]) entry.reject(new Error('соединение закрыто'))
    await this.transport.close().catch(() => undefined)
  }
}

export type ServerSpec = ({ transport: 'stdio' } & StdioSpec) | ({ transport: 'http' } & HttpSpec)

/**
 * Подключиться к серверу. HTTP: сначала Streamable HTTP; если сервер на initialize ответил 400, 404 или 405,
 * это старый сервер HTTP+SSE, пробуем его (так советует спецификация для обратной совместимости).
 */
export async function openClient(spec: ServerSpec, info: { name: string; version: string }, hooks: ClientHooks, timeoutMs = 30_000): Promise<McpClient> {
  if (spec.transport === 'stdio') {
    const client = new McpClient(new StdioTransport(spec), info, hooks)
    try {
      await client.connect(timeoutMs)
    } catch (err) {
      const log = client.log().trim().split('\n').slice(-3).join(' ').slice(-300)
      await client.close()
      const text = err instanceof Error ? err.message : String(err)
      throw new Error(log && !text.includes(log) ? `${text}. Вывод программы: ${log}` : text, { cause: err })
    }
    return client
  }
  const modern = new McpClient(new HttpTransport(spec), info, hooks)
  try {
    await modern.connect(timeoutMs)
    return modern
  } catch (err) {
    await modern.close()
    if (!(err instanceof HttpStatusError) || ![400, 404, 405].includes(err.status)) throw err
  }
  const legacy = new McpClient(new LegacySseTransport(spec), info, hooks)
  try {
    await legacy.connect(timeoutMs)
  } catch (err) {
    await legacy.close()
    throw err
  }
  return legacy
}
