/**
 * Связь ПК с сервером (разделы 7.5, 11 и 12): сессия по подписи ключом ПК, WebSocket, ping раз в 30 с,
 * переподключение через 1, 2, 5, 10 с, затем раз в 30 с. Кадры сервера проверяются protocol.ts.
 */
import type { Bytes } from '../shared/bytes.ts'
import { sessionBytes, sign } from '../shared/crypto.ts'
import {
  CLOSE,
  PING_TEXT,
  PONG_TEXT,
  isChallengeResponse,
  isErrorResponse,
  isServerFrame,
  isSessionResponse,
  parseJson,
  unpackFrame,
  type BinaryFrame,
  type ByeReason,
  type HelloFrame,
  type PcFrame,
  type ServerFrame
} from '../shared/protocol.ts'
import type { PcIdentity } from './keys.ts'

export type LinkState =
  | { state: 'off' }
  | { state: 'connecting' }
  | { state: 'online'; since: number }
  | { state: 'offline'; error: string; retryAt: number }

export interface LinkHandlers {
  /** сервер принял вход: что сказать в hello */
  hello(): HelloFrame
  frame(frame: ServerFrame): void
  binary(frame: BinaryFrame): void
  state(state: LinkState): void
  log(...args: unknown[]): void
}

const BACKOFF = [1000, 2000, 5000, 10_000]
const RETRY_MS = 30_000
const PING_MS = 30_000
/** без кадров и pong столько времени: соединение считается мёртвым */
const SILENCE_MS = 75_000
const HTTP_TIMEOUT = 15_000

export class LinkError extends Error {}

export class Link {
  private readonly identity: PcIdentity
  private readonly on: LinkHandlers
  private url = ''
  private ws: WebSocket | null = null
  private running = false
  private generation = 0
  private attempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private lastHeard = 0
  private current: LinkState = { state: 'off' }

  constructor(identity: PcIdentity, handlers: LinkHandlers) {
    this.identity = identity
    this.on = handlers
  }

  get state(): LinkState {
    return this.current
  }

  get online(): boolean {
    return this.current.state === 'online'
  }

  /** Подключиться к серверу и держать связь, пока не вызван stop. */
  start(url: string): void {
    this.url = url.replace(/\/+$/, '')
    this.running = true
    this.attempt = 0
    void this.connect()
  }

  /** Переподключиться сейчас, без ожидания (пробуждение ПК, новая версия сервера). */
  reconnect(): void {
    if (!this.running) return
    this.attempt = 0
    void this.connect()
  }

  /** Отключиться. reason: сказать серверу bye (sleep: телефон напишет «ПК уснул»). */
  stop(reason?: ByeReason): void {
    this.running = false
    this.generation++
    this.clearTimers()
    const ws = this.ws
    this.ws = null
    if (ws) {
      if (reason && ws.readyState === WebSocket.OPEN && this.online) ws.send(JSON.stringify({ type: 'bye', reason }))
      ws.close(1000, 'stop')
    }
    this.setState({ state: 'off' })
  }

  send(frame: PcFrame): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.online) return false
    this.ws.send(JSON.stringify(frame))
    return true
  }

  sendBinary(bytes: Bytes): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.online) return false
    this.ws.send(bytes)
    return true
  }

  /** Байты, ещё не ушедшие в сеть: отправитель файлов ждёт, пока очередь не опустеет. */
  get buffered(): number {
    return this.ws?.bufferedAmount ?? 0
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation
    this.clearTimers()
    const old = this.ws
    this.ws = null
    old?.close(1000, 'reconnect')
    this.setState({ state: 'connecting' })
    let token: string
    try {
      token = await this.login()
    } catch (err) {
      if (generation === this.generation) this.retry(err instanceof Error ? err.message : String(err))
      return
    }
    if (generation !== this.generation || !this.running) return
    const ws = new WebSocket(this.url.replace(/^http/, 'ws') + '/api/ws')
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      this.lastHeard = Date.now()
      ws.send(JSON.stringify({ type: 'auth', token }))
    })
    ws.addEventListener('message', (event: MessageEvent) => {
      if (this.ws !== ws) return
      this.lastHeard = Date.now()
      this.receive(event.data)
    })
    ws.addEventListener('close', (event: CloseEvent) => {
      if (this.ws !== ws) return
      this.ws = null
      this.stopPing()
      this.closed(event.code)
    })
    ws.addEventListener('error', () => {
      // за ошибкой всегда идёт close: там и решается, когда подключаться снова
    })
  }

  private receive(data: unknown): void {
    if (typeof data === 'string') {
      if (data === PONG_TEXT) return
      const frame = parseJson(data)
      if (!isServerFrame(frame)) {
        this.on.log('кадр сервера не прошёл проверку:', data.slice(0, 200))
        return
      }
      if (frame.type === 'ready') {
        this.attempt = 0
        this.setState({ state: 'online', since: Date.now() })
        this.send(this.on.hello())
        this.startPing()
      }
      this.on.frame(frame)
      return
    }
    if (data instanceof ArrayBuffer) {
      const frame = unpackFrame(new Uint8Array(data))
      if (frame) this.on.binary(frame)
    }
  }

  private closed(code: number): void {
    if (!this.running) return
    if (code === CLOSE.replaced) {
      // этими ключами подключилась другая копия Deepe: не перебивать её каждую секунду
      this.retry('Подключилась другая копия Deepe с этими же ключами', RETRY_MS)
      return
    }
    const reason =
      code === CLOSE.unauthorized ? 'Сервер не принял вход, входим заново'
      : code === CLOSE.timeout ? 'Сервер не получал ping'
      : code === CLOSE.busy ? 'На сервере слишком много соединений'
      : code === CLOSE.badFrame ? 'Сервер отклонил кадр'
      : 'Связь с сервером прервалась'
    this.retry(reason)
  }

  private retry(error: string, delay?: number): void {
    if (!this.running) return
    const wait = delay ?? BACKOFF[this.attempt] ?? RETRY_MS
    this.attempt++
    this.setState({ state: 'offline', error, retryAt: Date.now() + wait })
    this.clearTimers()
    this.retryTimer = setTimeout(() => void this.connect(), wait)
  }

  private startPing(): void {
    this.stopPing()
    this.pingTimer = setInterval(() => {
      const ws = this.ws
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      if (Date.now() - this.lastHeard > SILENCE_MS) {
        // сеть пропала без close: закрыть самим и подключиться заново
        this.ws = null
        this.stopPing()
        ws.close(1000, 'silence')
        this.retry('Сервер не отвечает')
        return
      }
      ws.send(PING_TEXT)
    }, PING_MS)
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.stopPing()
  }

  private setState(state: LinkState): void {
    this.current = state
    this.on.state(state)
  }

  /** Сессия ПК: вызов, подпись ключом ПК, токен (раздел 7.5). */
  private async login(): Promise<string> {
    const id = this.identity.id
    const challenge = await this.post('/api/session/challenge', { id })
    if (!isChallengeResponse(challenge)) throw new LinkError('Сервер ответил не по протоколу Deepe')
    const sig = await sign(this.identity.signPrivate, sessionBytes(challenge.challenge, id))
    const session = await this.post('/api/session', { id, challenge: challenge.challenge, sig })
    if (!isSessionResponse(session) || session.role !== 'pc') throw new LinkError('Сервер ответил не по протоколу Deepe')
    return session.token
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    let res: Response
    try {
      res = await fetch(this.url + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(HTTP_TIMEOUT)
      })
    } catch {
      throw new LinkError('Нет связи с сервером')
    }
    const value = parseJson(await res.text())
    if (res.ok) return value
    if (res.status === 401) throw new LinkError('Сервер не узнал ключ ПК: он загружен с другого ПК. Загрузите сервер заново в настройках плагина')
    if (isErrorResponse(value)) throw new LinkError(value.message)
    throw new LinkError(`Сервер ответил ${res.status}: по этому адресу нет сервера Deepe`)
  }
}
