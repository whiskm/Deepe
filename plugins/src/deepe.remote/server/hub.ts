/**
 * Durable Object «Hub»: один на сервер. Привязка устройств, сессии, пересылка кадров
 * между телефонами и ПК (docs/REMOTE_PLAN.md, разделы 7.4, 7.5, 11, 12).
 *
 * Hub не читает переписку: двоичные кадры зашифрованы ключами телефона и ПК, он только
 * подставляет id отправителя и пересылает. Соединения держит WebSocket Hibernation: между
 * сообщениями объект спит, ping отвечается без пробуждения (setWebSocketAutoResponse).
 * Состояние соединения живёт во вложении сокета (serializeAttachment) и переживает сон.
 */
import { DurableObject } from 'cloudflare:workers'
import { b64, concat, fromHex, randomBytes, sameBytes, toB64, toHex, utf8, type Bytes } from '../shared/bytes.ts'
import { checkCert, idOf, sessionBytes, sha256, verify } from '../shared/crypto.ts'
import {
  CLOSE,
  FRAME_HANDSHAKE,
  FRAME_HEADER,
  FRAME_SEALED,
  LIMITS,
  PING_TEXT,
  PONG_TEXT,
  PROTOCOL_VERSION,
  int,
  isAuthFrame,
  isChallengeRequest,
  isDeviceFrame,
  isId,
  isPairRequestFrame,
  isPairStartRequest,
  isPairStatus,
  isPcFrame,
  isPcKeys,
  isPcState,
  isSessionRequest,
  isSignedCert,
  lit,
  parseJson,
  shape,
  str,
  union,
  type DeviceFrame,
  type ErrorCode,
  type PairDecision,
  type PairDecisionFrame,
  type PairRequestFrame,
  type PairStatus,
  type PcFrame,
  type PcKeys,
  type PcState,
  type PcStatus,
  type Role,
  type ServerFrame
} from '../shared/protocol.ts'
import { Db, type PairingRow } from './db.ts'
import type { Env } from './env.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

const SESSION_TTL = 12 * HOUR
const CHALLENGE_TTL = 60 * SECOND
const PAIRING_TTL = 5 * MINUTE
/** без кадра auth соединение закрывается через 5 с (будильник объекта) */
const AUTH_DEADLINE = 5 * SECOND
/** ПК шлёт ping раз в 30 с; нет ни ping, ни кадров 75 с: ПК не в сети */
const PING_TIMEOUT = 75 * SECOND
/** проверка ping, пока к серверу подключены и ПК, и телефон */
const ALARM_EVERY = 60 * SECOND
const PAIR_LIMIT = 10
const MAX_DEVICES = 20
/** всего соединений и соединений без входа: чужие пустые соединения не займут места ПК и телефонов */
const MAX_SOCKETS = 64
const MAX_PENDING = 16
/** отказ входа пишется в журнал не чаще раза в минуту: поток плохих запросов не съест предел записей */
const FAIL_AUDIT_EVERY = MINUTE

/** Состояние соединения во вложении сокета. */
type NewSocket = { type: 'new'; at: number }
type PcSocket = { type: 'pc'; expiresAt: number; state: PcState; since: number; seen: number; version: string }
type DeviceSocket = { type: 'device'; deviceId: string; expiresAt: number }
type ClosedSocket = { type: 'closed' }
type Attachment = NewSocket | PcSocket | DeviceSocket | ClosedSocket

const isTime = int(0, 2 ** 48)
const isAttachment = union<Attachment>({
  new: shape<NewSocket>({ type: lit('new'), at: isTime }),
  pc: shape<PcSocket>({ type: lit('pc'), expiresAt: isTime, state: isPcState, since: isTime, seen: isTime, version: str(32) }),
  device: shape<DeviceSocket>({ type: lit('device'), deviceId: isId, expiresAt: isTime }),
  closed: shape<ClosedSocket>({ type: lit('closed') })
})

/** Последнее состояние ПК, когда он не в сети: meta.pc_last. */
const isPcLast = shape<{ state: PcState; since: number }>({ state: isPcState, since: isTime })

const REFUSAL: Record<Exclude<PairDecision, 'code' | 'accepted'>, string> = {
  wrong_password: 'неверный пароль',
  closed: 'приём новых устройств выключен',
  rejected: 'отклонено на ПК'
}

/** Какие решения ПК допустимы из текущего состояния привязки. */
const NEXT: Partial<Record<PairStatus, readonly PairDecision[]>> = {
  pending: ['code', 'wrong_password', 'closed', 'rejected'],
  code: ['accepted', 'rejected']
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  })
}

function fail(status: number, error: ErrorCode, message: string): Response {
  return json({ error, message }, status)
}

/** Тело JSON до 64 КиБ с Content-Type application/json. Другое тело: undefined. */
async function readJson(request: Request): Promise<unknown> {
  if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) return undefined
  if (Number(request.headers.get('Content-Length') ?? '0') > LIMITS.text) return undefined
  const text = await request.text()
  return text.length > LIMITS.text ? undefined : parseJson(text)
}

function countryOf(request: Request): string {
  const country = (request.headers.get('CF-IPCountry') ?? '').toUpperCase()
  return /^[A-Z0-9]{2}$/.test(country) ? country : ''
}

function writeTime(time: number): Bytes {
  const out = new Uint8Array(6)
  const view = new DataView(out.buffer)
  view.setUint16(0, Math.floor(time / 2 ** 32))
  view.setUint32(2, time >>> 0)
  return out
}

function readTime(bytes: Bytes): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, 6)
  return view.getUint16(0) * 2 ** 32 + view.getUint32(2)
}

export class Hub extends DurableObject<Env> {
  private readonly db: Db
  private pc: PcKeys | null = null
  private pcId = ''
  private hmac: CryptoKey | null = null
  /** использованные вызовы до конца их срока: повтор той же подписи не даёт второй сессии */
  private readonly usedChallenges = new Map<string, number>()
  private lastFailAudit = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.db = new Db(ctx.storage)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_TEXT, PONG_TEXT))
    void ctx.blockConcurrencyWhile(() => this.init())
  }

  /** Ключи ПК из PC_KEYS и ключ HMAC для вызовов. Другой ПК стирает устройства прошлого. */
  private async init(): Promise<void> {
    const keys = parseJson(this.env.PC_KEYS ?? '')
    if (isPcKeys(keys)) {
      this.pc = keys
      this.pcId = await idOf(keys.sign)
      const previous = this.db.meta('pc_id')
      if (previous !== this.pcId) {
        if (previous !== null) this.db.reset()
        this.db.setMeta('pc_id', this.pcId)
      }
    }
    let secret = this.db.meta('hmac_key')
    if (!secret) {
      secret = toB64(randomBytes(32))
      this.db.setMeta('hmac_key', secret)
    }
    this.hmac = await crypto.subtle.importKey('raw', b64(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  }

  // ─── HTTP ──────────────────────────────────────────────────────────────────

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    // CORS нет: браузер с чужого адреса получает отказ, а API без Origin (ПК, проверки) работает
    if (origin !== null && origin !== url.origin) return fail(403, 'bad_request', 'Запрос с чужого адреса')
    if (!this.pc) return fail(503, 'not_configured', 'Сервер не настроен: нет ключей ПК')
    const now = Date.now()
    const path = url.pathname
    if (path === '/api/ws') return this.upgrade(request, now)
    if (request.method === 'GET') {
      if (path === '/api/pair/info') {
        return json({ pc: this.pc, pcOnline: this.pcSocket() !== null, protocol: PROTOCOL_VERSION })
      }
      const pairing = /^\/api\/pair\/([0-9a-f]{32})$/.exec(path)
      if (pairing) return this.pairStatus(pairing[1], now)
    }
    if (request.method === 'POST') {
      if (path === '/api/pair/start') return this.pairStart(request, now)
      if (path === '/api/session/challenge') return this.challenge(await readJson(request), now)
      if (path === '/api/session') return this.session(await readJson(request), now)
    }
    return fail(404, 'not_found', 'Нет такого адреса')
  }

  private async upgrade(request: Request, now: number): Promise<Response> {
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') return fail(426, 'bad_request', 'Нужен WebSocket')
    const all = this.sockets()
    if (all.length >= MAX_SOCKETS || all.filter((s) => s.att.type === 'new').length >= MAX_PENDING) {
      return fail(503, 'too_many', 'Слишком много соединений')
    }
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    this.ctx.acceptWebSocket(server)
    this.save(server, { type: 'new', at: now })
    // срок входа проверяет будильник объекта: он будит и уснувший объект
    await this.schedule(now)
    return new Response(null, { status: 101, webSocket: client })
  }

  // ─── привязка (раздел 7.4) ─────────────────────────────────────────────────

  private async pairStart(request: Request, now: number): Promise<Response> {
    if (!this.db.hit('pair', PAIR_LIMIT, HOUR, now)) {
      return fail(429, 'too_many', 'Слишком много попыток привязки. Подождите час')
    }
    const body = await readJson(request)
    if (!isPairStartRequest(body)) return fail(400, 'bad_request', 'Неверный запрос привязки')
    const pc = this.pcSocket()
    if (!pc) return fail(409, 'pc_offline', 'ПК не в сети. Включите Deepe на ПК и повторите')
    const deviceId = await idOf(body.sign)
    if (!this.db.device(deviceId) && this.db.deviceIds().length >= MAX_DEVICES) {
      return fail(409, 'too_many', `Привязано ${MAX_DEVICES} устройств. Отключите лишние на ПК`)
    }
    const pairingId = toHex(randomBytes(16))
    const country = countryOf(request)
    const frame: PairRequestFrame = {
      type: 'pairRequest',
      pairingId,
      deviceId,
      sign: body.sign,
      ecdh: body.ecdh,
      name: body.name.trim(),
      password: body.password,
      country,
      at: now
    }
    this.db.putPairing(pairingId, JSON.stringify(frame), now, PAIRING_TTL)
    this.db.audit('pair', country ? `${frame.name}, ${country}` : frame.name, now)
    this.sendFrame(pc.ws, frame)
    return json({ pairingId })
  }

  private pairStatus(id: string, now: number): Response {
    const row = this.db.pairing(id)
    if (!row) return fail(404, 'not_found', 'Привязка не найдена')
    const status = this.statusOf(row, now)
    if (status === 'accepted') {
      const frame = this.requestOf(row)
      const device = frame ? this.db.device(frame.deviceId) : null
      const cert = device ? parseJson(device.cert) : undefined
      if (isSignedCert(cert)) return json({ status, cert })
      return json({ status: 'rejected' })
    }
    return json({ status })
  }

  private statusOf(row: PairingRow, now: number): PairStatus {
    if (!isPairStatus(row.status)) return 'expired'
    if ((row.status === 'pending' || row.status === 'code') && now - row.created_at > PAIRING_TTL) return 'expired'
    return row.status
  }

  private requestOf(row: PairingRow): PairRequestFrame | null {
    const frame = parseJson(row.payload)
    return isPairRequestFrame(frame) && frame.pairingId === row.id ? frame : null
  }

  private async pairDecision(ws: WebSocket, frame: PairDecisionFrame, now: number): Promise<void> {
    const row = this.db.pairing(frame.pairingId)
    const request = row ? this.requestOf(row) : null
    if (!row || !request) return this.error(ws, 'not_found', 'Привязка не найдена')
    if (!(NEXT[this.statusOf(row, now)] ?? []).includes(frame.status)) {
      return this.error(ws, 'expired', 'Привязка уже завершена или истекла')
    }
    if (frame.status === 'accepted') {
      const signed = frame.cert
      const pc = this.pc
      const valid =
        signed !== undefined &&
        pc !== null &&
        signed.cert.deviceId === request.deviceId &&
        signed.cert.signKey === request.sign &&
        signed.cert.ecdhKey === request.ecdh &&
        (await checkCert(pc.sign, signed))
      if (!valid || !signed) return this.error(ws, 'bad_request', 'Сертификат устройства не прошёл проверку')
      this.db.putDevice({
        id: request.deviceId,
        name: signed.cert.name,
        sign_key: request.sign,
        cert: JSON.stringify(signed),
        added_at: signed.cert.addedAt,
        last_seen: now
      })
      this.db.audit('paired', signed.cert.name, now)
    } else if (frame.status !== 'code') {
      this.db.audit('pair_refused', `${request.name}: ${REFUSAL[frame.status]}`, now)
    }
    this.db.setPairingStatus(row.id, frame.status)
  }

  // ─── сессии (раздел 7.5) ───────────────────────────────────────────────────

  /** HMAC вызова: сервер не хранит вызовы, он проверяет их подпись и срок. */
  private async mac(data: Bytes): Promise<Bytes> {
    if (!this.hmac) throw new Error('Ключ HMAC не готов')
    const full = new Uint8Array(await crypto.subtle.sign('HMAC', this.hmac, concat(utf8('deepe-challenge'), data)))
    return full.slice(0, 16)
  }

  /** Вызов: 6 байт времени, 16 случайных байт, 16 байт HMAC(время || случайные || id). */
  private async challenge(body: unknown, now: number): Promise<Response> {
    if (!isChallengeRequest(body)) return fail(400, 'bad_request', 'Неверный запрос вызова')
    const head = concat(writeTime(now), randomBytes(16))
    const mac = await this.mac(concat(head, utf8(body.id)))
    return json({ challenge: toB64(concat(head, mac)) })
  }

  private async session(body: unknown, now: number): Promise<Response> {
    if (!isSessionRequest(body)) return fail(400, 'bad_request', 'Неверный запрос сессии')
    const pc = this.pc
    if (!pc) return fail(503, 'not_configured', 'Сервер не настроен: нет ключей ПК')
    const raw = b64(body.challenge)
    const mac = await this.mac(concat(raw.subarray(0, 22), utf8(body.id)))
    const issued = readTime(raw)
    for (const [key, until] of this.usedChallenges) if (until <= now) this.usedChallenges.delete(key)
    if (!sameBytes(mac, raw.subarray(22)) || now - issued > CHALLENGE_TTL || issued - now > 5 * SECOND) {
      return this.denied(`${body.id.slice(0, 8)}: вызов истёк или выдан не этим сервером`, now)
    }
    if (this.usedChallenges.has(body.challenge)) return this.denied(`${body.id.slice(0, 8)}: повтор вызова`, now)
    this.usedChallenges.set(body.challenge, issued + CHALLENGE_TTL)

    let role: Role
    let signKey: string
    let name = ''
    if (body.id === this.pcId) {
      role = 'pc'
      signKey = pc.sign
    } else {
      const device = this.db.device(body.id)
      if (!device) return this.denied(`${body.id.slice(0, 8)}: устройство не привязано`, now)
      role = 'device'
      signKey = device.sign_key
      name = device.name
    }
    if (!(await verify(signKey, body.sig, sessionBytes(body.challenge, body.id)))) {
      return this.denied(`${name || body.id.slice(0, 8)}: подпись не совпала`, now)
    }
    const token = randomBytes(32)
    const expiresAt = now + SESSION_TTL
    this.db.putSession(toHex(await sha256(token)), body.id, role, expiresAt, now)
    if (role === 'device') this.db.audit('login', name, now)
    return json({ token: toB64(token), role, expiresAt })
  }

  private denied(detail: string, now: number): Response {
    if (now - this.lastFailAudit >= FAIL_AUDIT_EVERY) {
      this.lastFailAudit = now
      this.db.audit('login_failed', detail, now)
    }
    return fail(401, 'unauthorized', 'Вход не выполнен')
  }

  // ─── WebSocket ─────────────────────────────────────────────────────────────

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = this.attachment(ws)
    const now = Date.now()
    if (att.type === 'closed') return
    if (att.type === 'new') return this.auth(ws, message, now)
    if (att.expiresAt <= now) {
      this.error(ws, 'expired', 'Сессия истекла')
      return this.closeSocket(ws, CLOSE.unauthorized, 'Сессия истекла')
    }
    if (att.type === 'pc' && now - att.seen > 10 * SECOND) this.save(ws, { ...att, seen: now })
    if (typeof message !== 'string') return this.relay(ws, att, new Uint8Array(message))
    const frame = message.length <= LIMITS.text ? parseJson(message) : undefined
    if (att.type === 'pc') {
      if (!isPcFrame(frame)) return this.closeSocket(ws, CLOSE.badFrame, 'Неверный кадр')
      return this.pcFrame(ws, frame, now)
    }
    if (!isDeviceFrame(frame)) return this.closeSocket(ws, CLOSE.badFrame, 'Неверный кадр')
    return this.deviceFrame(ws, frame)
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.gone(ws, Date.now())
    try {
      ws.close(1000, 'Соединение закрыто')
    } catch {
      // уже закрыт
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.gone(ws, Date.now())
  }

  /**
   * Будильник: закрывает соединения без входа старше 5 с и проверяет ping ПК,
   * пока подключены и ПК, и хотя бы один телефон.
   */
  async alarm(): Promise<void> {
    const now = Date.now()
    for (const { ws, att } of this.sockets()) {
      if (att.type === 'new' && now - att.at >= AUTH_DEADLINE) this.closeSocket(ws, CLOSE.unauthorized, 'Нет входа')
    }
    const pc = this.pcSocket()
    if (pc) {
      const ping = this.ctx.getWebSocketAutoResponseTimestamp(pc.ws)?.getTime() ?? 0
      if (now - Math.max(pc.att.seen, ping) > PING_TIMEOUT) {
        this.pcGone(pc.ws, 'online', now)
        this.closeSocket(pc.ws, CLOSE.timeout, 'Нет ping 75 с')
      }
    }
    const next = this.nextAlarm(now)
    if (next !== null) await this.ctx.storage.setAlarm(next)
  }

  /** Когда будильник нужен в следующий раз; null: не нужен. */
  private nextAlarm(now: number): number | null {
    let next = Infinity
    for (const { att } of this.sockets()) if (att.type === 'new') next = Math.min(next, att.at + AUTH_DEADLINE)
    if (this.pcSocket() && this.deviceSockets().length > 0) next = Math.min(next, now + ALARM_EVERY)
    return next === Infinity ? null : Math.max(next, now + 100)
  }

  /** Поставить будильник, если он нужен раньше уже поставленного. */
  private async schedule(now: number): Promise<void> {
    const next = this.nextAlarm(now)
    if (next === null) return
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > next) await this.ctx.storage.setAlarm(next)
  }

  private async auth(ws: WebSocket, message: string | ArrayBuffer, now: number): Promise<void> {
    const frame = typeof message === 'string' && message.length <= 1024 ? parseJson(message) : undefined
    if (!isAuthFrame(frame)) return this.closeSocket(ws, CLOSE.unauthorized, 'Первым должен быть кадр auth')
    const session = this.db.session(toHex(await sha256(b64(frame.token))), now)
    if (!session || this.attachment(ws).type !== 'new') {
      this.error(ws, 'unauthorized', 'Нужен вход заново')
      return this.closeSocket(ws, CLOSE.unauthorized, 'Неверный токен')
    }
    if (session.role === 'pc') {
      if (session.deviceId !== this.pcId) {
        this.error(ws, 'unauthorized', 'Сервер привязан к другому ПК')
        return this.closeSocket(ws, CLOSE.unauthorized, 'Другой ПК')
      }
      for (const old of this.sockets()) {
        if (old.ws !== ws && old.att.type === 'pc') this.closeSocket(old.ws, CLOSE.replaced, 'ПК подключился заново')
      }
      this.save(ws, { type: 'pc', expiresAt: session.expiresAt, state: 'online', since: now, seen: now, version: '' })
      const online = [...new Set(this.deviceSockets().map((d) => d.att.deviceId))]
      this.sendFrame(ws, { type: 'ready', role: 'pc', deviceId: this.pcId, pc: this.status(), devices: online })
      this.broadcastStatus()
      for (const row of this.db.openPairings(now - PAIRING_TTL)) {
        const request = this.requestOf(row)
        if (request) this.sendFrame(ws, request)
      }
    } else {
      const device = this.db.device(session.deviceId)
      if (!device) {
        this.error(ws, 'revoked', 'Устройство отключено на ПК')
        return this.closeSocket(ws, CLOSE.revoked, 'Устройство отключено')
      }
      for (const old of this.deviceSockets(device.id)) {
        if (old.ws !== ws) this.closeSocket(old.ws, CLOSE.replaced, 'Устройство подключилось заново')
      }
      this.save(ws, { type: 'device', deviceId: device.id, expiresAt: session.expiresAt })
      this.db.touchDevice(device, now)
      this.sendFrame(ws, { type: 'ready', role: 'device', deviceId: device.id, pc: this.status(), devices: [] })
      const pc = this.pcSocket()
      if (pc) this.sendFrame(pc.ws, { type: 'deviceOnline', deviceId: device.id })
    }
    await this.schedule(now)
  }

  private async pcFrame(ws: WebSocket, frame: PcFrame, now: number): Promise<void> {
    const att = this.attachment(ws)
    if (att.type !== 'pc') return
    switch (frame.type) {
      case 'auth':
        return
      case 'hello': {
        this.save(ws, { ...att, version: frame.version })
        // список ПК главный: устройство, которого там нет, сервер забывает
        const keep = new Set(frame.devices)
        for (const id of this.db.deviceIds()) if (!keep.has(id)) this.removeDevice(id, 'нет в списке ПК', now)
        return
      }
      case 'pairDecision':
        return this.pairDecision(ws, frame, now)
      case 'revoke':
        return this.removeDevice(frame.deviceId, 'отключено на ПК', now)
      case 'pcState':
        this.save(ws, { ...att, state: frame.state, since: now })
        return this.broadcastStatus()
      case 'bye':
        this.pcGone(ws, frame.reason === 'sleep' ? 'sleep' : 'online', now)
        return this.closeSocket(ws, 1000, 'ПК отключился')
      case 'auditGet':
        return this.sendFrame(ws, { type: 'audit', entries: this.db.auditList(200) })
    }
  }

  private deviceFrame(ws: WebSocket, frame: DeviceFrame): void {
    if (frame.type === 'bye') this.closeSocket(ws, 1000, 'Устройство отключилось')
  }

  /**
   * Двоичный кадр. От телефона: сервер ставит id отправителя и шлёт ПК.
   * От ПК: id в кадре это получатель, сервер шлёт его соединению.
   */
  private relay(ws: WebSocket, att: PcSocket | DeviceSocket, bytes: Bytes): void {
    const kind = bytes[0]
    if (bytes.length < FRAME_HEADER || bytes.length > LIMITS.binary || (kind !== FRAME_HANDSHAKE && kind !== FRAME_SEALED)) {
      return this.closeSocket(ws, CLOSE.badFrame, 'Неверный двоичный кадр')
    }
    if (att.type === 'device') {
      const pc = this.pcSocket()
      if (!pc) return this.error(ws, 'pc_offline', 'ПК не в сети')
      bytes.set(fromHex(att.deviceId) ?? new Uint8Array(16), 1)
      return this.trySend(pc.ws, bytes)
    }
    const deviceId = toHex(bytes.subarray(1, FRAME_HEADER))
    const target = this.deviceSockets(deviceId)[0]
    if (!target) return this.error(ws, 'device_offline', 'Устройство не в сети', deviceId)
    this.trySend(target.ws, bytes)
  }

  // ─── состояние ─────────────────────────────────────────────────────────────

  private attachment(ws: WebSocket): Attachment {
    const raw: unknown = ws.deserializeAttachment()
    return isAttachment(raw) ? raw : { type: 'closed' }
  }

  private save(ws: WebSocket, att: Attachment): void {
    ws.serializeAttachment(att)
  }

  private sockets(): { ws: WebSocket; att: Attachment }[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState === 1)
      .map((ws) => ({ ws, att: this.attachment(ws) }))
  }

  private pcSocket(): { ws: WebSocket; att: PcSocket } | null {
    for (const { ws, att } of this.sockets()) if (att.type === 'pc') return { ws, att }
    return null
  }

  private deviceSockets(deviceId?: string): { ws: WebSocket; att: DeviceSocket }[] {
    const out: { ws: WebSocket; att: DeviceSocket }[] = []
    for (const { ws, att } of this.sockets()) {
      if (att.type === 'device' && (deviceId === undefined || att.deviceId === deviceId)) out.push({ ws, att })
    }
    return out
  }

  private status(): PcStatus {
    const pc = this.pcSocket()
    if (pc) return { online: true, state: pc.att.state, since: pc.att.since }
    const last = parseJson(this.db.meta('pc_last') ?? '')
    return isPcLast(last) ? { online: false, state: last.state, since: last.since } : { online: false, state: 'online', since: 0 }
  }

  private broadcastStatus(): void {
    const frame: ServerFrame = { type: 'pcStatus', pc: this.status() }
    for (const device of this.deviceSockets()) this.sendFrame(device.ws, frame)
  }

  /** Соединение закрылось само: ПК пропал или телефон ушёл. */
  private gone(ws: WebSocket, now: number): void {
    const att = this.attachment(ws)
    if (att.type === 'pc') this.pcGone(ws, att.state === 'sleep' ? 'sleep' : 'online', now)
    else if (att.type === 'device') this.deviceGone(ws, att)
    else this.save(ws, { type: 'closed' })
  }

  /** ПК больше не в сети: телефоны узнают время и причину (сон или пропал). */
  private pcGone(ws: WebSocket, state: PcState, now: number): void {
    this.save(ws, { type: 'closed' })
    if (this.pcSocket()) return
    this.db.setMeta('pc_last', JSON.stringify({ state, since: now }))
    this.broadcastStatus()
  }

  private deviceGone(ws: WebSocket, att: DeviceSocket): void {
    this.save(ws, { type: 'closed' })
    if (this.deviceSockets(att.deviceId).length > 0) return
    const pc = this.pcSocket()
    if (pc) this.sendFrame(pc.ws, { type: 'deviceOffline', deviceId: att.deviceId })
  }

  private removeDevice(deviceId: string, why: string, now: number): void {
    const name = this.db.deleteDevice(deviceId)
    if (name === null) return
    this.db.audit('revoked', `${name}: ${why}`, now)
    for (const device of this.deviceSockets(deviceId)) {
      this.error(device.ws, 'revoked', 'Устройство отключено на ПК')
      this.closeSocket(device.ws, CLOSE.revoked, 'Устройство отключено')
    }
  }

  /**
   * Закрыть соединение со стороны сервера. ПК, закрытый не ради замены, считается ушедшим,
   * о закрытом телефоне ПК узнаёт кадром deviceOffline.
   */
  private closeSocket(ws: WebSocket, code: number, reason: string): void {
    const att = this.attachment(ws)
    if (att.type === 'pc' && code !== CLOSE.replaced) this.pcGone(ws, 'online', Date.now())
    else if (att.type === 'device') this.deviceGone(ws, att)
    this.save(ws, { type: 'closed' })
    try {
      ws.close(code, reason)
    } catch {
      // уже закрыт
    }
  }

  private sendFrame(ws: WebSocket, frame: ServerFrame): void {
    this.trySend(ws, JSON.stringify(frame))
  }

  private error(ws: WebSocket, code: ErrorCode, message: string, deviceId?: string): void {
    this.sendFrame(ws, deviceId === undefined ? { type: 'error', code, message } : { type: 'error', code, message, deviceId })
  }

  private trySend(ws: WebSocket, data: string | Bytes): void {
    try {
      ws.send(data)
    } catch {
      // соединение закрылось между проверкой и отправкой
    }
  }
}
