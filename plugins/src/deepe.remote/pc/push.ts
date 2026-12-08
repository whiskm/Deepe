/**
 * Уведомления Web Push (docs/REMOTE_PLAN.md, раздел 10).
 * ПК сам шифрует текст ключами телефона по RFC 8291 (aes128gcm) и подписывает запрос VAPID по RFC 8292.
 * Сервер Cloudflare подписку не видит, сервис уведомлений Apple, Google или Mozilla видит только шифротекст.
 * Только WebCrypto и shared/*: модуль проверяют модульные тесты и заглушка сервиса уведомлений.
 */
import { b64, concat, fromUtf8, randomBytes, toB64, utf8, type Bytes } from '../shared/bytes.ts'
import type { JsonValue } from '../../../sdk'
import type { PushSubscriptionData } from '../shared/protocol.ts'

/** Сколько секунд сервис уведомлений хранит сообщение, пока телефон недоступен. */
export const PUSH_TTL = 600
/** Размер записи aes128gcm: одно сообщение уведомления всегда помещается в одну запись. */
const RECORD_SIZE = 4096
/** Текст до шифрования: запас под заголовок, тег GCM и разделитель внутри 4096 байт сервиса. */
export const MAX_PUSH_PLAIN = 3000
/** Срок подписи VAPID. */
const JWT_TTL_S = 12 * 60 * 60
const SEND_TIMEOUT_MS = 15_000

/** Что показывает уведомление. chat: id чата, нажатие открывает его. */
export interface PushNote {
  title: string
  body: string
  tag: string
  chat: string
}

function bytesOf(buffer: ArrayBuffer): Bytes {
  return new Uint8Array(buffer)
}

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return bytesOf(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, base, bytes * 8))
}

async function ecdhPublic(raw: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
}

async function ecdhSecret(privateKey: CryptoKey, peer: Bytes): Promise<Bytes> {
  return bytesOf(await crypto.subtle.deriveBits({ name: 'ECDH', public: await ecdhPublic(peer) }, privateKey, 256))
}

/**
 * Ключ и nonce записи (RFC 8291, раздел 3.4): IKM из ECDH и секрета auth, затем CEK и NONCE из IKM и соли.
 * uaPublic: ключ телефона, asPublic: одноразовый ключ ПК.
 */
async function recordKeys(secret: Bytes, auth: Bytes, uaPublic: Bytes, asPublic: Bytes, salt: Bytes): Promise<{ key: CryptoKey; nonce: Bytes }> {
  const ikm = await hkdf(secret, auth, concat(utf8('WebPush: info\0'), uaPublic, asPublic), 32)
  const cek = await hkdf(ikm, salt, utf8('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(ikm, salt, utf8('Content-Encoding: nonce\0'), 12)
  return { key: await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt', 'decrypt']), nonce }
}

/** Одноразовый ключ ПК и соль. В тестах их задаёт пример из приложения A RFC 8291. */
export interface PushEphemeral {
  keys: CryptoKeyPair
  salt: Bytes
}

/** Тело запроса aes128gcm: соль, размер записи, одноразовый открытый ключ ПК и одна запись шифротекста. */
export async function encryptPush(subscription: PushSubscriptionData, plain: Bytes, fixed?: PushEphemeral): Promise<Bytes> {
  if (plain.length > MAX_PUSH_PLAIN) throw new Error('Текст уведомления слишком длинный')
  const uaPublic = b64(subscription.keys.p256dh)
  const auth = b64(subscription.keys.auth)
  const keys = fixed?.keys ?? (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']))
  const salt = fixed?.salt ?? randomBytes(16)
  const asPublic = bytesOf(await crypto.subtle.exportKey('raw', keys.publicKey))
  const { key, nonce } = await recordKeys(await ecdhSecret(keys.privateKey, uaPublic), auth, uaPublic, asPublic, salt)
  // 0x02: разделитель последней записи, дополнения нет
  const record = bytesOf(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plain, new Uint8Array([2]))))
  const header = new Uint8Array(21)
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, RECORD_SIZE)
  header[20] = asPublic.length
  return concat(header, asPublic, record)
}

/**
 * Расшифровка на стороне телефона. Телефону её делает браузер, здесь она нужна тестам и заглушке
 * сервиса уведомлений. Неверный ключ, подделка или чужой формат: null.
 */
export async function decryptPush(body: Bytes, uaPrivate: CryptoKey, uaPublic: string, auth: string): Promise<Bytes | null> {
  if (body.length < 21) return null
  const salt = body.subarray(0, 16)
  const idLength = body[20]
  if (idLength !== 65 || body.length < 21 + idLength + 17) return null
  const asPublic = body.subarray(21, 21 + idLength)
  try {
    const ua = b64(uaPublic)
    const { key, nonce } = await recordKeys(await ecdhSecret(uaPrivate, asPublic), b64(auth), ua, asPublic, salt)
    const padded = bytesOf(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.subarray(21 + idLength)))
    let end = padded.length - 1
    while (end >= 0 && padded[end] === 0) end--
    return end >= 0 && padded[end] === 2 ? padded.subarray(0, end) : null
  } catch {
    return null
  }
}

function jsonB64(value: unknown): string {
  return toB64(utf8(JSON.stringify(value)))
}

/** Подпись VAPID (RFC 8292): JWT ES256, aud это адрес сервиса уведомлений, sub это адрес сервера. */
export async function vapidJwt(endpoint: string, subject: string, privateKey: CryptoKey, now: number): Promise<string> {
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + JWT_TTL_S, sub: subject }
  const unsigned = `${jsonB64({ typ: 'JWT', alg: 'ES256' })}.${jsonB64(claims)}`
  // WebCrypto даёт подпись ECDSA как r||s по 32 байта: ровно формат ES256
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, utf8(unsigned))
  return `${unsigned}.${toB64(bytesOf(sig))}`
}

/** Проверка JWT открытым ключом VAPID. Ответ: поля claims или null. */
export async function checkVapidJwt(jwt: string, publicKey: string): Promise<{ aud: string; exp: number; sub: string } | null> {
  const parts = jwt.split('.')
  if (parts.length !== 3) return null
  try {
    const key = await crypto.subtle.importKey('raw', b64(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64(parts[2]), utf8(`${parts[0]}.${parts[1]}`))
    if (!ok) return null
    const claims = JSON.parse(fromUtf8(b64(parts[1])) ?? '') as { aud?: unknown; exp?: unknown; sub?: unknown }
    if (typeof claims.aud !== 'string' || typeof claims.exp !== 'number' || typeof claims.sub !== 'string') return null
    return { aud: claims.aud, exp: claims.exp, sub: claims.sub }
  } catch {
    return null
  }
}

export interface VapidKey {
  privateKey: CryptoKey
  /** открытый ключ, 65 байт в base64url: applicationServerKey телефона */
  publicKey: string
}

/** sent: доставлено сервису; gone: подписки больше нет (404, 410), её надо забыть; failed: другая ошибка. */
export type PushResult = { kind: 'sent' } | { kind: 'gone' } | { kind: 'failed'; error: string }

export interface PushSender {
  vapid: VapidKey
  /** адрес сервера Deepe: sub в JWT */
  subject: string
  fetch: typeof fetch
  /** проверки: запросы уходят на заглушку, адрес сервиса в заголовке X-Deepe-Endpoint */
  stub?: string
}

/** Зашифровать и отправить уведомление на одну подписку. */
export async function sendPush(sender: PushSender, subscription: PushSubscriptionData, note: PushNote, now = Date.now()): Promise<PushResult> {
  try {
    const body = await encryptPush(subscription, utf8(JSON.stringify(note)))
    const jwt = await vapidJwt(subscription.endpoint, sender.subject, sender.vapid.privateKey, now)
    const headers: Record<string, string> = {
      Authorization: `vapid t=${jwt}, k=${sender.vapid.publicKey}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(PUSH_TTL),
      Urgency: 'high'
    }
    if (sender.stub) headers['X-Deepe-Endpoint'] = subscription.endpoint
    const response = await sender.fetch(sender.stub ?? subscription.endpoint, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
    })
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 404 || response.status === 410) return { kind: 'gone' }
    if (!response.ok) return { kind: 'failed', error: `сервис уведомлений ответил ${response.status}` }
    return { kind: 'sent' }
  } catch (err) {
    return { kind: 'failed', error: err instanceof Error ? err.message : String(err) }
  }
}

// ─── текст уведомлений ──────────────────────────────────────────────────────

/** Длина текста ответа в уведомлении (раздел 10). */
export const NOTE_CHARS = 100

/** Текст без разметки Markdown и тегов эмоций: в уведомлении он показывается как есть. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\[\[[^\]]{0,40}\]\]/g, ' ')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Первые NOTE_CHARS символов; обрезанный текст заканчивается многоточием. */
export function shorten(text: string, chars = NOTE_CHARS): string {
  // по кодовым точкам: эмодзи не режется пополам
  const letters = [...text]
  return letters.length <= chars ? text : letters.slice(0, chars - 1).join('').trimEnd() + '…'
}

// ─── когда и что отправлять ─────────────────────────────────────────────────

/** Подписка устройства из списка ПК. */
export interface DeviceSubscription {
  deviceId: string
  subscription: PushSubscriptionData
}

export interface NotifierDeps {
  /** устройства с включёнными уведомлениями */
  subscriptions(): DeviceSubscription[]
  /** устройства с открытым сайтом: им уведомление не нужно */
  visible(): string[]
  /** настройка «Текст ответа в уведомлении» */
  pushText(): boolean
  /** ключ и адрес сервера; null: отправлять нечем (нет ключа или сервера) */
  sender(): PushSender | null
  /** сервис ответил 404 или 410: подписки больше нет */
  gone(deviceId: string, endpoint: string): void
  log(...args: unknown[]): void
}

interface ChatEventArg {
  type: string
  payload: Record<string, JsonValue>
}

function chatEvent(channel: string, args: JsonValue[]): ChatEventArg | null {
  const event = args[0]
  if (channel !== 'chat:event' || !event || typeof event !== 'object' || Array.isArray(event)) return null
  const { type, payload } = event
  if (typeof type !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  return { type, payload }
}

function text(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** Что Дипи просит подтвердить, коротко: как заголовок карточки подтверждения в панели. */
function confirmAction(payload: Record<string, JsonValue>): string {
  if (payload.kind === 'budget') return 'превышение лимита трат'
  if (payload.kind === 'setting') return 'изменение настройки'
  if (payload.pilot === true) return 'управление компьютером'
  const message = plainText(text(payload.message)).replace(/\?$/, '')
  if (message) return message
  const name = text(payload.name)
  return name === 'shell_run' ? 'команду' : name ? `действие «${name}»` : 'действие'
}

/**
 * Уведомление по событию чата или null (раздел 10): только ходы с телефона (origin: 'phone').
 * reply: последний ответ Дипи в этом чате, его начало идёт в текст.
 */
export function noteFor(type: string, payload: Record<string, JsonValue>, reply: string, withText: boolean): PushNote | null {
  if (payload.origin !== 'phone') return null
  const chat = text(payload.sessionId)
  const note = (body: string): PushNote => ({ title: 'Deepe', body, tag: `chat-${chat || 'none'}`, chat })
  switch (type) {
    case 'done': {
      // «Остановить» нажал сам пользователь: сообщать не о чем
      if (payload.aborted === true) return null
      const answer = withText ? shorten(plainText(reply)) : ''
      return note(answer || 'Дипи ответила')
    }
    case 'confirm':
      return note(withText ? shorten(`Дипи просит подтвердить: ${confirmAction(payload)}`) : 'Дипи ждёт подтверждения')
    case 'error': {
      const why = withText ? plainText(text(payload.message)) : ''
      return note(why ? shorten(`Задача остановилась: ${why}`) : 'Задача остановилась')
    }
    default:
      return null
  }
}

/** Слушает события чата и отправляет уведомления на свёрнутые телефоны. */
export class Notifier {
  private readonly deps: NotifierDeps
  /** последний ответ Дипи по id чата, пока ход не закончился */
  private readonly replies = new Map<string, string>()

  constructor(deps: NotifierDeps) {
    this.deps = deps
  }

  /** Событие окон панели (host.remote.onEvent). Ответ: отправка закончилась (для проверок). */
  event(channel: string, args: JsonValue[]): Promise<void> {
    const event = chatEvent(channel, args)
    if (!event) return Promise.resolve()
    const { type, payload } = event
    const chat = text(payload.sessionId)
    if (type === 'start') this.replies.delete(chat)
    if (type === 'assistant') {
      const message = payload.message
      if (message && typeof message === 'object' && !Array.isArray(message) && typeof message.content === 'string' && message.content.trim()) {
        this.replies.set(chat, message.content)
      }
      return Promise.resolve()
    }
    const note = noteFor(type, payload, this.replies.get(chat) ?? '', this.deps.pushText())
    if (type === 'done' || type === 'error') this.replies.delete(chat)
    return note ? this.send(note) : Promise.resolve()
  }

  private async send(note: PushNote): Promise<void> {
    const visible = new Set(this.deps.visible())
    const targets = this.deps.subscriptions().filter((d) => !visible.has(d.deviceId))
    if (targets.length === 0) return
    const sender = this.deps.sender()
    if (!sender) return this.deps.log('уведомление не отправлено: нет ключа или адреса сервера')
    await Promise.all(
      targets.map(async ({ deviceId, subscription }) => {
        const result = await sendPush(sender, subscription, note)
        if (result.kind === 'gone') this.deps.gone(deviceId, subscription.endpoint)
        if (result.kind === 'failed') this.deps.log('уведомление не отправлено:', deviceId.slice(0, 8), result.error)
      })
    )
  }
}
