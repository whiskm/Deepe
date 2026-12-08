/**
 * Связь телефона с сервером и ПК (docs/REMOTE_PLAN.md, разделы 7.5, 7.6, 11 и 12).
 *
 * Сессия по подписи ключом телефона, WebSocket с кадром auth, ping раз в 25 с. Когда ПК в сети,
 * телефон проходит рукопожатие и получает канал Channel. ПК ушёл из сети или кадр не расшифровался:
 * канал закрывается, при следующем «ПК в сети» рукопожатие идёт заново.
 * Переподключение к серверу через 1, 2, 5, 10 с, затем раз в 30 с.
 */
import { fromUtf8, utf8 } from '../../shared/bytes.ts'
import { HandshakeError, finishHandshake, startHandshake, type Channel, type HandshakeStart } from '../../shared/crypto.ts'
import {
  CLOSE,
  FRAME_HANDSHAKE,
  FRAME_HEADER,
  FRAME_SEALED,
  LIMITS,
  PING_TEXT,
  PONG_TEXT,
  isHs2,
  isPcMessage,
  isServerFrame,
  packFrame,
  parseJson,
  unpackFrame,
  type ByeReason,
  type PcMessage,
  type PcStatus,
  type PhoneMessage,
  type ServerFrame
} from '../../shared/protocol.ts'
import { ApiError, login } from './api.ts'
import type { DeviceKeys } from './store.ts'

export type LinkStatus =
  | { kind: 'connecting' }
  /** нет связи с сервером */
  | { kind: 'offline'; error: string; retryAt: number }
  /** сервер на связи; secure: канал с ПК открыт */
  | { kind: 'online'; pc: PcStatus; secure: boolean; error: string }
  /** этот телефон подключился в другой вкладке */
  | { kind: 'replaced' }
  /** устройство отключено на ПК или сервер его не знает */
  | { kind: 'revoked' }

export interface LinkHandlers {
  status(status: LinkStatus): void
  message(message: PcMessage): void
  /** канал с ПК открылся (true) или закрылся (false) */
  channel(open: boolean): void
}

const BACKOFF = [1000, 2000, 5000, 10_000]
const RETRY_MS = 30_000
const PING_MS = 25_000
/** без кадров и pong столько времени: соединение мёртвое */
const SILENCE_MS = 60_000
/** проверка после возвращения на сайт: ответ на ping за столько */
const CHECK_MS = 5000
const HANDSHAKE_MS = 10_000
const HANDSHAKE_RETRY_MS = 5000

export class Link {
  private readonly device: DeviceKeys
  private readonly pcSign: string
  private readonly on: LinkHandlers
  private ws: WebSocket | null = null
  private running = false
  private generation = 0
  private attempt = 0
  private pc: PcStatus | null = null
  private channel: Channel | null = null
  private handshake: HandshakeStart | null = null
  /**
   * Кадры ПК, пришедшие, пока телефон проверяет hs2: ПК шлёт первое сообщение сразу за hs2.
   * Без очереди кадр потерялся бы, а следующий не расшифровался бы из-за сдвига счётчика.
   */
  private early: Uint8Array<ArrayBuffer>[] | null = null
  private handshaking = false
  private handshakeError = ''
  private lastHeard = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private checkTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private current: LinkStatus = { kind: 'connecting' }

  constructor(device: DeviceKeys, pcSign: string, handlers: LinkHandlers) {
    this.device = device
    this.pcSign = pcSign
    this.on = handlers
  }

  get status(): LinkStatus {
    return this.current
  }

  /** Канал с ПК открыт: можно слать сообщения. */
  get secure(): boolean {
    return this.channel !== null && !this.channel.closed
  }

  start(): void {
    this.running = true
    this.attempt = 0
    void this.connect()
  }

  /** Отключиться. reason: сказать серверу bye (logout при «Выйти»). */
  stop(reason?: ByeReason): void {
    this.running = false
    this.generation++
    this.clearTimers()
    this.dropChannel()
    const ws = this.ws
    this.ws = null
    if (ws) {
      if (reason && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'bye', reason }))
      ws.close(1000, 'stop')
    }
  }

  /** «Повторить» и возвращение на сайт из другой вкладки: подключиться сейчас. */
  retryNow(): void {
    if (this.current.kind === 'revoked') return
    this.running = true
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.current.kind === 'online') {
      if (!this.secure && this.pc?.online) void this.startHandshake()
      return
    }
    this.attempt = 0
    void this.connect()
  }

  /**
   * Сайт снова на экране: телефон мог проспать обрыв связи. Ping без ответа за 5 с: подключиться заново.
   */
  check(): void {
    if (!this.running) return
    const ws = this.ws
    if (this.current.kind === 'replaced') return this.retryNow()
    if (!ws || ws.readyState !== WebSocket.OPEN) return this.retryNow()
    const sentAt = Date.now()
    ws.send(PING_TEXT)
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null
      if (this.ws === ws && this.lastHeard < sentAt) this.reconnect('Сервер не отвечает')
    }, CHECK_MS)
  }

  /** Канал считается сломанным (ПК не ответил на запрос): рукопожатие заново. */
  rehandshake(): void {
    if (!this.channel) return
    this.dropChannel()
    this.report()
    if (this.pc?.online) void this.startHandshake()
  }

  /** Зашифровать и отправить ПК. false: канала нет или кадр не помещается. */
  async post(message: PhoneMessage): Promise<boolean> {
    const channel = this.channel
    const ws = this.ws
    if (!channel || channel.closed || !ws) return false
    const payload = await channel.seal(message)
    if (payload.length + FRAME_HEADER > LIMITS.binary || this.ws !== ws || ws.readyState !== WebSocket.OPEN) return false
    ws.send(packFrame({ kind: FRAME_SEALED, deviceId: this.device.id, payload }))
    return true
  }

  /** Сколько байт ещё не ушло в сеть: выгрузка файла ждёт, пока очередь не опустеет. */
  get buffered(): number {
    return this.ws?.bufferedAmount ?? 0
  }

  // ─── соединение ────────────────────────────────────────────────────────────

  private async connect(): Promise<void> {
    const generation = ++this.generation
    this.clearTimers()
    this.dropChannel()
    const old = this.ws
    this.ws = null
    old?.close(1000, 'reconnect')
    this.setStatus({ kind: 'connecting' })
    let token: string
    try {
      token = await login(this.device)
    } catch (err) {
      if (generation !== this.generation) return
      if (err instanceof ApiError && err.status === 401) return this.revoked()
      return this.retry(err instanceof Error ? err.message : String(err))
    }
    if (generation !== this.generation || !this.running) return
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/ws')
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      this.lastHeard = Date.now()
      ws.send(JSON.stringify({ type: 'auth', token }))
    })
    ws.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (this.ws !== ws) return
      this.lastHeard = Date.now()
      this.receive(event.data)
    })
    ws.addEventListener('close', (event: CloseEvent) => {
      if (this.ws !== ws) return
      this.ws = null
      this.closed(event.code)
    })
  }

  private receive(data: unknown): void {
    if (typeof data === 'string') {
      if (data === PONG_TEXT) return
      const frame = parseJson(data)
      if (isServerFrame(frame)) this.frame(frame)
      return
    }
    if (!(data instanceof ArrayBuffer)) return
    const frame = unpackFrame(new Uint8Array(data))
    if (!frame) return
    if (frame.kind === FRAME_HANDSHAKE) void this.finish(frame.payload)
    else if (frame.kind === FRAME_SEALED) this.open(frame.payload)
  }

  private frame(frame: ServerFrame): void {
    switch (frame.type) {
      case 'ready':
        this.attempt = 0
        this.pc = frame.pc
        this.startPing()
        this.report()
        if (frame.pc.online) void this.startHandshake()
        return
      case 'pcStatus': {
        const was = this.pc?.online ?? false
        this.pc = frame.pc
        if (!frame.pc.online) this.dropChannel()
        this.report()
        if (frame.pc.online && (!was || !this.secure)) void this.startHandshake()
        return
      }
      case 'error':
        // pc_offline: кадр не дошёл до ПК; состояние ПК придёт кадром pcStatus
        return
      default:
        return
    }
  }

  private closed(code: number): void {
    this.stopPing()
    this.dropChannel()
    if (!this.running) return
    if (code === CLOSE.revoked) return this.revoked()
    if (code === CLOSE.replaced) {
      // этот телефон открыт в другой вкладке: не перебивать её, пока сайт снова не на экране
      this.clearTimers()
      this.setStatus({ kind: 'replaced' })
      return
    }
    const reason =
      code === CLOSE.unauthorized ? 'Сервер не принял вход, входим заново'
      : code === CLOSE.busy ? 'На сервере слишком много соединений'
      : code === CLOSE.badFrame ? 'Сервер отклонил кадр'
      : 'Связь с сервером прервалась'
    this.retry(reason)
  }

  private reconnect(reason: string): void {
    const ws = this.ws
    this.ws = null
    this.stopPing()
    this.dropChannel()
    ws?.close(1000, 'silence')
    this.retry(reason)
  }

  private retry(error: string, delay?: number): void {
    if (!this.running) return
    const wait = delay ?? BACKOFF[this.attempt] ?? RETRY_MS
    this.attempt++
    this.clearTimers()
    this.setStatus({ kind: 'offline', error, retryAt: Date.now() + wait })
    this.retryTimer = setTimeout(() => void this.connect(), wait)
  }

  private revoked(): void {
    this.running = false
    this.clearTimers()
    this.dropChannel()
    const ws = this.ws
    this.ws = null
    ws?.close(1000, 'revoked')
    this.setStatus({ kind: 'revoked' })
  }

  // ─── рукопожатие и канал ───────────────────────────────────────────────────

  private async startHandshake(): Promise<void> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN || this.handshaking || this.secure) return
    this.handshaking = true
    try {
      const start = await startHandshake(this.device.id, this.device.sign.privateKey)
      if (this.ws !== ws || !this.pc?.online) return
      this.handshake = start
      ws.send(packFrame({ kind: FRAME_HANDSHAKE, deviceId: this.device.id, payload: utf8(JSON.stringify(start.hs1)) }))
      if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
      this.handshakeTimer = setTimeout(() => this.handshakeFailed('ПК не ответил на рукопожатие'), HANDSHAKE_MS)
    } finally {
      this.handshaking = false
    }
  }

  private async finish(payload: Uint8Array): Promise<void> {
    const start = this.handshake
    if (!start) return
    const hs2 = parseJson(fromUtf8(payload) ?? '')
    if (!isHs2(hs2)) return
    this.handshake = null
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
    this.handshakeTimer = null
    this.early = []
    try {
      this.channel = await finishHandshake(start, hs2, this.pcSign)
    } catch (err) {
      this.early = null
      // подпись ПК не совпала с ключом из привязки: на связи не наш ПК
      return this.handshakeFailed(err instanceof HandshakeError ? 'Ответ ПК не прошёл проверку подписи' : String(err))
    }
    // в том же такте, что и канал: новые кадры встанут в очередь Channel после ранних
    const early = this.early ?? []
    this.early = null
    for (const payload of early) this.open(payload)
    this.handshakeError = ''
    this.report()
    this.on.channel(true)
  }

  private handshakeFailed(error: string): void {
    this.handshake = null
    this.handshakeTimer = null
    this.handshakeError = error
    this.report()
    if (!this.pc?.online) return
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null
      void this.startHandshake()
    }, HANDSHAKE_RETRY_MS)
  }

  /** Кадры открываются строго по очереди: Channel держит порядок счётчика сам. */
  private open(payload: Uint8Array<ArrayBuffer>): void {
    const channel = this.channel
    if (!channel && this.early && this.early.length < 16) this.early.push(payload)
    if (!channel || channel.closed) return
    channel.open(payload).then(
      (message) => {
        if (this.channel === channel && isPcMessage(message)) this.on.message(message)
      },
      () => {
        if (this.channel === channel) this.rehandshake()
      }
    )
  }

  private dropChannel(): void {
    this.handshake = null
    this.early = null
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer)
    this.handshakeTimer = null
    if (!this.channel) return
    this.channel.close()
    this.channel = null
    this.on.channel(false)
  }

  // ─── таймеры и состояние ───────────────────────────────────────────────────

  private startPing(): void {
    this.stopPing()
    this.pingTimer = setInterval(() => {
      const ws = this.ws
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      if (Date.now() - this.lastHeard > SILENCE_MS) return this.reconnect('Сервер не отвечает')
      ws.send(PING_TEXT)
    }, PING_MS)
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.retryTimer = null
    this.checkTimer = null
    this.stopPing()
  }

  private report(): void {
    if (!this.pc || !this.ws) return
    this.setStatus({ kind: 'online', pc: this.pc, secure: this.secure, error: this.handshakeError })
  }

  private setStatus(status: LinkStatus): void {
    this.current = status
    this.on.status(status)
  }
}
