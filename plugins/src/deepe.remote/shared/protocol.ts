/**
 * Протокол «Удалённого подключения» (docs/REMOTE_PLAN.md, раздел 12).
 *
 * Три слоя:
 *  - HTTP: привязка устройства и сессии сервера;
 *  - текстовые кадры WebSocket: их читает сервер (вход, состояние ПК, привязка, отключение);
 *  - двоичные кадры: рукопожатие и зашифрованные сообщения между телефоном и ПК, сервер их только пересылает.
 *
 * У каждого типа есть проверка `isX(value): value is X`. Лишнее поле, пропущенное поле,
 * неверный тип или длина дают false. Модуль работает в Node 22, в Worker и в браузере.
 */
import { fromHex, toHex, type Bytes } from './bytes.ts'

/** Версия протокола: сервер отдаёт её в /api/health, ПК и сайт сверяют. */
export const PROTOCOL_VERSION = 1

export const LIMITS = {
  /** текстовый кадр WebSocket и тело HTTP-запроса */
  text: 64 * 1024,
  /** двоичный кадр: часть файла 256 КиБ в base64 и запас на JSON */
  binary: 512 * 1024,
  /** часть файла */
  chunk: 256 * 1024,
  /** телефон и ПК подтверждают каждые 8 частей */
  ackEvery: 8,
  /** имя устройства */
  name: 64,
  password: { min: 10, max: 256 },
  channel: 64,
  args: 32,
  path: 512,
  /** файл не больше 4 ГиБ; настоящий предел задаёт files.maxFileMb на ПК */
  fileSize: 2 ** 32
} as const

// ─── проверки ────────────────────────────────────────────────────────────────

export type Check<T> = (value: unknown) => value is T
export interface Optional<T> {
  optional: Check<T>
}
/** Правила для каждого поля T: TypeScript следит, чтобы проверки совпадали с типом. */
export type Spec<T> = {
  [K in keyof T]-?: undefined extends T[K] ? Optional<Exclude<T[K], undefined>> : Check<T[K]>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Объект ровно с полями из spec: лишнее поле или неверное значение дают false. */
export function shape<T>(spec: Spec<T>): Check<T> {
  const rules = Object.entries(spec) as [string, Check<unknown> | Optional<unknown>][]
  return (value: unknown): value is T => {
    if (!isRecord(value)) return false
    for (const key of Object.keys(value)) if (!Object.hasOwn(spec, key)) return false
    for (const [key, rule] of rules) {
      const field = value[key]
      if (typeof rule === 'function') {
        if (!rule(field)) return false
      } else if (field !== undefined && !rule.optional(field)) return false
    }
    return true
  }
}

/** Объединение по полю type. */
export function union<T extends { type: string }>(checks: { [K in T['type']]: Check<Extract<T, { type: K }>> }): Check<T> {
  const table: Record<string, Check<unknown>> = checks
  return (value: unknown): value is T =>
    isRecord(value) && typeof value.type === 'string' && Object.hasOwn(table, value.type) && table[value.type](value)
}

export const opt = <T>(check: Check<T>): Optional<T> => ({ optional: check })

export const str =
  (max: number, min = 0): Check<string> =>
  (v): v is string =>
    typeof v === 'string' && v.length >= min && v.length <= max

/** Строка без управляющих символов: имена, которые ПК показывает человеку. */
export const label =
  (max: number): Check<string> =>
  (v): v is string =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v)

export const b64 =
  (min: number, max = min): Check<string> =>
  (v): v is string =>
    typeof v === 'string' && v.length >= min && v.length <= max && v.length % 4 !== 1 && /^[A-Za-z0-9_-]*$/.test(v)

export const hex =
  (length: number): Check<string> =>
  (v): v is string =>
    typeof v === 'string' && v.length === length && /^[0-9a-f]*$/.test(v)

export const int =
  (min: number, max: number): Check<number> =>
  (v): v is number =>
    Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max

export const bool: Check<boolean> = (v): v is boolean => typeof v === 'boolean'

export function lit<const L extends readonly (string | number | boolean)[]>(...values: L): Check<L[number]> {
  return (v): v is L[number] => values.includes(v as L[number])
}

export const list =
  <T>(item: Check<T>, max: number): Check<T[]> =>
  (v): v is T[] =>
    Array.isArray(v) && v.length <= max && v.every((x) => item(x))

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** Значение JSON глубиной до 32 уровней. */
export const isJson: Check<JsonValue> = (v): v is JsonValue => json(v, 0)

function json(v: unknown, depth: number): boolean {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (depth >= 32) return false
  if (Array.isArray(v)) return v.every((x) => json(x, depth + 1))
  if (!isRecord(v) || Object.getPrototypeOf(v) !== Object.prototype) return false
  return Object.values(v).every((x) => json(x, depth + 1))
}

/** JSON.parse без исключения: ошибка даёт undefined. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

// ─── общие значения ──────────────────────────────────────────────────────────

/** открытый ключ P-256 без сжатия (65 байт) в base64url */
export const isKey = b64(87)
/** подпись ECDSA P-256 (r || s, 64 байта) */
export const isSig = b64(86)
/** 16 случайных байт */
export const isNonce = b64(22)
/** id устройства, ПК и привязки: 16 байт в hex */
export const isId = hex(32)
/** токен сессии: 32 байта */
export const isToken = b64(43)
/** вызов для подписи: 6 байт времени, 16 случайных, 16 байт HMAC */
export const isChallenge = b64(51)
const isTime = int(0, 2 ** 48)
const isSeq = int(0, 2 ** 31)
const isIndex = int(0, 2 ** 20)
/** часть файла в base64url */
const isChunkData = b64(0, Math.ceil((LIMITS.chunk * 4) / 3))

export type Role = 'pc' | 'device'
export const isRole = lit('pc', 'device')

export type PcState = 'online' | 'locked' | 'sleep'
export const isPcState = lit('online', 'locked', 'sleep')

/** Открытые ключи ПК: переменная PC_KEYS сервера и ответ /api/pair/info. */
export interface PcKeys {
  sign: string
  ecdh: string
}
export const isPcKeys = shape<PcKeys>({ sign: isKey, ecdh: isKey })

/** Пароль, зашифрованный открытым ECDH-ключом ПК (раздел 7.3). */
export interface SealedPassword {
  /** одноразовый ECDH-ключ телефона */
  epk: string
  iv: string
  ct: string
}
export const isSealedPassword = shape<SealedPassword>({
  epk: isKey,
  iv: b64(16),
  // пароль до 256 символов UTF-8 (до 1024 байт) и 16 байт тега
  ct: b64(b64LengthOf(LIMITS.password.min + 16), b64LengthOf(LIMITS.password.max * 4 + 16))
})

function b64LengthOf(n: number): number {
  return Math.ceil((n * 4) / 3)
}

/** Сертификат устройства: ПК подписывает его при привязке (раздел 7.4, шаг 8). */
export interface DeviceCert {
  deviceId: string
  name: string
  signKey: string
  ecdhKey: string
  addedAt: number
}
export const isDeviceCert = shape<DeviceCert>({
  deviceId: isId,
  name: label(LIMITS.name),
  signKey: isKey,
  ecdhKey: isKey,
  addedAt: isTime
})

export interface SignedCert {
  cert: DeviceCert
  sig: string
}
export const isSignedCert = shape<SignedCert>({ cert: isDeviceCert, sig: isSig })

export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'not_found'
  | 'too_many'
  | 'not_configured'
  | 'pc_offline'
  | 'device_offline'
  | 'replaced'
  | 'revoked'
  | 'expired'
  | 'internal'
export const isErrorCode = lit(
  'bad_request',
  'unauthorized',
  'not_found',
  'too_many',
  'not_configured',
  'pc_offline',
  'device_offline',
  'replaced',
  'revoked',
  'expired',
  'internal'
)

// ─── HTTP ────────────────────────────────────────────────────────────────────

export interface HealthResponse {
  ok: true
  /** версия плагина, с которой собран Worker */
  version: string
  protocol: number
}
export const isHealthResponse = shape<HealthResponse>({ ok: lit(true), version: str(32, 1), protocol: int(1, 1000) })

export interface ErrorResponse {
  error: ErrorCode
  message: string
}
export const isErrorResponse = shape<ErrorResponse>({ error: isErrorCode, message: str(300) })

export interface PcStatus {
  online: boolean
  state: PcState
  /** когда ПК подключился, сменил состояние или пропал; 0: не был в сети */
  since: number
}
export const isPcStatus = shape<PcStatus>({ online: bool, state: isPcState, since: isTime })

/** GET /api/pair/info */
export interface PairInfoResponse {
  pc: PcKeys
  pcOnline: boolean
  protocol: number
}
export const isPairInfoResponse = shape<PairInfoResponse>({ pc: isPcKeys, pcOnline: bool, protocol: int(1, 1000) })

/** POST /api/pair/start */
export interface PairStartRequest {
  sign: string
  ecdh: string
  name: string
  password: SealedPassword
}
export const isPairStartRequest = shape<PairStartRequest>({
  sign: isKey,
  ecdh: isKey,
  name: label(LIMITS.name),
  password: isSealedPassword
})

export interface PairStartResponse {
  pairingId: string
}
export const isPairStartResponse = shape<PairStartResponse>({ pairingId: isId })

/** Решение ПК по привязке. code: пароль верный, телефон показывает код. */
export type PairDecision = 'code' | 'wrong_password' | 'closed' | 'rejected' | 'accepted'
export const isPairDecision = lit('code', 'wrong_password', 'closed', 'rejected', 'accepted')

export type PairStatus = 'pending' | PairDecision | 'expired'
export const isPairStatus = lit('pending', 'code', 'wrong_password', 'closed', 'rejected', 'accepted', 'expired')

/** GET /api/pair/{pairingId} */
export interface PairStatusResponse {
  status: PairStatus
  /** только при accepted */
  cert?: SignedCert
}
export const isPairStatusResponse = shape<PairStatusResponse>({ status: isPairStatus, cert: opt(isSignedCert) })

/** POST /api/session/challenge: id устройства или ПК */
export interface ChallengeRequest {
  id: string
}
export const isChallengeRequest = shape<ChallengeRequest>({ id: isId })

export interface ChallengeResponse {
  challenge: string
}
export const isChallengeResponse = shape<ChallengeResponse>({ challenge: isChallenge })

/** POST /api/session: подпись над "deepe-session" || challenge || id */
export interface SessionRequest {
  id: string
  challenge: string
  sig: string
}
export const isSessionRequest = shape<SessionRequest>({ id: isId, challenge: isChallenge, sig: isSig })

export interface SessionResponse {
  token: string
  role: Role
  expiresAt: number
}
export const isSessionResponse = shape<SessionResponse>({ token: isToken, role: isRole, expiresAt: isTime })

// ─── текстовые кадры WebSocket: от телефона и ПК ─────────────────────────────

/** Первое сообщение после подключения; без него сервер закрывает соединение через 5 с. */
export interface AuthFrame {
  type: 'auth'
  token: string
}
export const isAuthFrame = shape<AuthFrame>({ type: lit('auth'), token: isToken })

export type ByeReason = 'sleep' | 'quit' | 'logout'
export interface ByeFrame {
  type: 'bye'
  reason: ByeReason
}
export const isByeFrame = shape<ByeFrame>({ type: lit('bye'), reason: lit('sleep', 'quit', 'logout') })

/** ПК после входа: версия плагина и его список устройств (главная копия). */
export interface HelloFrame {
  type: 'hello'
  version: string
  devices: string[]
}
export const isHelloFrame = shape<HelloFrame>({ type: lit('hello'), version: str(32, 1), devices: list(isId, 100) })

export interface PairDecisionFrame {
  type: 'pairDecision'
  pairingId: string
  status: PairDecision
  /** только при accepted */
  cert?: SignedCert
}
export const isPairDecisionFrame = shape<PairDecisionFrame>({
  type: lit('pairDecision'),
  pairingId: isId,
  status: isPairDecision,
  cert: opt(isSignedCert)
})

export interface RevokeFrame {
  type: 'revoke'
  deviceId: string
}
export const isRevokeFrame = shape<RevokeFrame>({ type: lit('revoke'), deviceId: isId })

export interface PcStateFrame {
  type: 'pcState'
  state: PcState
}
export const isPcStateFrame = shape<PcStateFrame>({ type: lit('pcState'), state: isPcState })

/** ПК просит журнал сервера: последние 200 записей. */
export interface AuditGetFrame {
  type: 'auditGet'
}
export const isAuditGetFrame = shape<AuditGetFrame>({ type: lit('auditGet') })

/**
 * Ping отдельным типом не описан: сервер отвечает на точную строку PING_TEXT строкой PONG_TEXT
 * без пробуждения (setWebSocketAutoResponse), до проверок этого модуля.
 */
export const PING_TEXT = '{"type":"ping"}'
export const PONG_TEXT = '{"type":"pong"}'

export type DeviceFrame = AuthFrame | ByeFrame
export const isDeviceFrame = union<DeviceFrame>({ auth: isAuthFrame, bye: isByeFrame })

export type PcFrame = AuthFrame | ByeFrame | HelloFrame | PairDecisionFrame | RevokeFrame | PcStateFrame | AuditGetFrame
export const isPcFrame = union<PcFrame>({
  auth: isAuthFrame,
  bye: isByeFrame,
  hello: isHelloFrame,
  pairDecision: isPairDecisionFrame,
  revoke: isRevokeFrame,
  pcState: isPcStateFrame,
  auditGet: isAuditGetFrame
})

// ─── текстовые кадры WebSocket: от сервера ───────────────────────────────────

export interface ReadyFrame {
  type: 'ready'
  role: Role
  /** id этого устройства или ПК */
  deviceId: string
  pc: PcStatus
  /** устройства в сети: только для ПК, телефону пустой список */
  devices: string[]
}
export const isReadyFrame = shape<ReadyFrame>({
  type: lit('ready'),
  role: isRole,
  deviceId: isId,
  pc: isPcStatus,
  devices: list(isId, 100)
})

export interface PcStatusFrame {
  type: 'pcStatus'
  pc: PcStatus
}
export const isPcStatusFrame = shape<PcStatusFrame>({ type: lit('pcStatus'), pc: isPcStatus })

/** Запрос привязки для ПК. country: код страны из CF-IPCountry или пустая строка. */
export interface PairRequestFrame {
  type: 'pairRequest'
  pairingId: string
  deviceId: string
  sign: string
  ecdh: string
  name: string
  password: SealedPassword
  country: string
  at: number
}
export const isPairRequestFrame = shape<PairRequestFrame>({
  type: lit('pairRequest'),
  pairingId: isId,
  deviceId: isId,
  sign: isKey,
  ecdh: isKey,
  name: label(LIMITS.name),
  password: isSealedPassword,
  country: str(2),
  at: isTime
})

export interface DeviceOnlineFrame {
  type: 'deviceOnline'
  deviceId: string
}
export const isDeviceOnlineFrame = shape<DeviceOnlineFrame>({ type: lit('deviceOnline'), deviceId: isId })

export interface DeviceOfflineFrame {
  type: 'deviceOffline'
  deviceId: string
}
export const isDeviceOfflineFrame = shape<DeviceOfflineFrame>({ type: lit('deviceOffline'), deviceId: isId })

export type AuditKind = 'pair' | 'paired' | 'pair_refused' | 'login' | 'login_failed' | 'revoked'
export const isAuditKind = lit('pair', 'paired', 'pair_refused', 'login', 'login_failed', 'revoked')

export interface AuditEntry {
  ts: number
  kind: AuditKind
  detail: string
}
export const isAuditEntry = shape<AuditEntry>({ ts: isTime, kind: isAuditKind, detail: str(200) })

export interface AuditFrame {
  type: 'audit'
  entries: AuditEntry[]
}
export const isAuditFrame = shape<AuditFrame>({ type: lit('audit'), entries: list(isAuditEntry, 200) })

export interface ErrorFrame {
  type: 'error'
  code: ErrorCode
  message: string
  /** устройство, до которого не дошёл кадр ПК */
  deviceId?: string
}
export const isErrorFrame = shape<ErrorFrame>({
  type: lit('error'),
  code: isErrorCode,
  message: str(300),
  deviceId: opt(isId)
})

export type ServerFrame =
  | ReadyFrame
  | PcStatusFrame
  | PairRequestFrame
  | DeviceOnlineFrame
  | DeviceOfflineFrame
  | AuditFrame
  | ErrorFrame
export const isServerFrame = union<ServerFrame>({
  ready: isReadyFrame,
  pcStatus: isPcStatusFrame,
  pairRequest: isPairRequestFrame,
  deviceOnline: isDeviceOnlineFrame,
  deviceOffline: isDeviceOfflineFrame,
  audit: isAuditFrame,
  error: isErrorFrame
})

/** Коды закрытия WebSocket со стороны сервера. */
export const CLOSE = {
  /** нет входа за 5 с, токен неверный или истёк */
  unauthorized: 4001,
  /** то же устройство или ПК подключились заново */
  replaced: 4002,
  /** устройство отключено на ПК */
  revoked: 4003,
  /** ПК не отвечал на ping 75 с */
  timeout: 4004,
  /** кадр не прошёл проверку */
  badFrame: 4005,
  /** слишком много соединений */
  busy: 4006
} as const

// ─── двоичные кадры ──────────────────────────────────────────────────────────

/** Рукопожатие 7.6: JSON hs1 или hs2 открытым текстом. */
export const FRAME_HANDSHAKE = 1
/** Сообщение, зашифрованное каналом (shared/crypto.ts, Channel). */
export const FRAME_SEALED = 2
export type FrameKind = typeof FRAME_HANDSHAKE | typeof FRAME_SEALED

/**
 * Двоичный кадр: 1 байт вида, 16 байт id устройства, затем данные.
 * Телефон шлёт кадры ПК, сервер сам ставит id отправителя. ПК пишет id телефона-получателя.
 */
export interface BinaryFrame {
  kind: FrameKind
  deviceId: string
  payload: Bytes
}

export const FRAME_HEADER = 17

export function packFrame(frame: BinaryFrame): Bytes {
  const id = fromHex(frame.deviceId)
  if (!id || id.length !== 16) throw new Error('Неверный id устройства')
  const out = new Uint8Array(FRAME_HEADER + frame.payload.length)
  out[0] = frame.kind
  out.set(id, 1)
  out.set(frame.payload, FRAME_HEADER)
  return out
}

export function unpackFrame(bytes: Uint8Array): BinaryFrame | null {
  if (bytes.length < FRAME_HEADER || bytes.length > LIMITS.binary) return null
  const kind = bytes[0]
  if (kind !== FRAME_HANDSHAKE && kind !== FRAME_SEALED) return null
  const payload = new Uint8Array(bytes.length - FRAME_HEADER)
  payload.set(bytes.subarray(FRAME_HEADER))
  return { kind, deviceId: toHex(bytes.subarray(1, FRAME_HEADER)), payload }
}

/** Телефон начинает рукопожатие: подпись над "deepe-e2e-1" || deviceId || e || n. */
export interface Hs1 {
  type: 'hs1'
  deviceId: string
  /** одноразовый ECDH-ключ телефона */
  e: string
  n: string
  sig: string
}
export const isHs1 = shape<Hs1>({ type: lit('hs1'), deviceId: isId, e: isKey, n: isNonce, sig: isSig })

/** Ответ ПК: подпись над SHA-256 всех полей hs1 и hs2. */
export interface Hs2 {
  type: 'hs2'
  e: string
  n: string
  sig: string
}
export const isHs2 = shape<Hs2>({ type: lit('hs2'), e: isKey, n: isNonce, sig: isSig })

// ─── сообщения внутри шифрования: от телефона ────────────────────────────────

const isChannel = str(LIMITS.channel, 1)
const isArgs = list(isJson, LIMITS.args)

/** Вызов канала панели; ответ reply с тем же seq. */
export interface CallMessage {
  type: 'call'
  seq: number
  channel: string
  args: JsonValue[]
}
export const isCallMessage = shape<CallMessage>({ type: lit('call'), seq: isSeq, channel: isChannel, args: isArgs })

/** Канал без ответа. */
export interface SendMessage {
  type: 'send'
  channel: string
  args: JsonValue[]
}
export const isSendMessage = shape<SendMessage>({ type: lit('send'), channel: isChannel, args: isArgs })

/** Ссылка на файл ПК: копия в chat-files/out или токен скачивания (src/shared/plugin-api.ts). */
export type FileRef = { kind: 'out'; id: string } | { kind: 'download'; token: string }
const isOutRef = shape<{ kind: 'out'; id: string }>({ kind: lit('out'), id: str(128, 1) })
const isDownloadRef = shape<{ kind: 'download'; token: string }>({ kind: lit('download'), token: str(128, 1) })
export const isFileRef: Check<FileRef> = (v): v is FileRef => isOutRef(v) || isDownloadRef(v)

/** Скачать файл ПК: ответ fileMeta с тем же seq. */
export interface FileGetMessage {
  type: 'fileGet'
  seq: number
  ref: FileRef
}
export const isFileGetMessage = shape<FileGetMessage>({ type: lit('fileGet'), seq: isSeq, ref: isFileRef })

/** Телефон получил части до index включительно; ПК шлёт следующие 8. */
export interface FileAckMessage {
  type: 'fileAck'
  fileId: string
  index: number
}
export const isFileAckMessage = shape<FileAckMessage>({ type: lit('fileAck'), fileId: isId, index: isIndex })

export interface FileCancelMessage {
  type: 'fileCancel'
  fileId: string
}
export const isFileCancelMessage = shape<FileCancelMessage>({ type: lit('fileCancel'), fileId: isId })

/** Выгрузка файла в папку входящих ПК. attach: приложить к следующему сообщению. */
export interface UploadMessage {
  type: 'upload'
  uploadId: string
  name: string
  size: number
  attach: boolean
}
export const isUploadMessage = shape<UploadMessage>({
  type: lit('upload'),
  uploadId: isId,
  name: label(255),
  size: int(0, LIMITS.fileSize),
  attach: bool
})

export interface UploadChunkMessage {
  type: 'uploadChunk'
  uploadId: string
  index: number
  last: boolean
  data: string
}
export const isUploadChunkMessage = shape<UploadChunkMessage>({
  type: lit('uploadChunk'),
  uploadId: isId,
  index: isIndex,
  last: bool,
  data: isChunkData
})

/** Сайт открыт (true) или свёрнут: уведомления идут только на свёрнутый. */
export interface VisibleMessage {
  type: 'visible'
  value: boolean
}
export const isVisibleMessage = shape<VisibleMessage>({ type: lit('visible'), value: bool })

/** Адреса сервисов уведомлений, на которые ПК согласен отправлять (раздел 10). */
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/]

export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'https:' && url.port === '' && !url.username && !url.password && PUSH_HOSTS.some((re) => re.test(url.hostname))
}

export interface PushSubscriptionData {
  endpoint: string
  keys: { p256dh: string; auth: string }
}
export const isPushSubscriptionData = shape<PushSubscriptionData>({
  endpoint: isPushEndpoint,
  keys: shape<{ p256dh: string; auth: string }>({ p256dh: isKey, auth: b64(22) })
})

export interface PushSubscribeMessage {
  type: 'pushSubscribe'
  subscription: PushSubscriptionData
}
export const isPushSubscribeMessage = shape<PushSubscribeMessage>({
  type: lit('pushSubscribe'),
  subscription: isPushSubscriptionData
})

export interface PushUnsubscribeMessage {
  type: 'pushUnsubscribe'
}
export const isPushUnsubscribeMessage = shape<PushUnsubscribeMessage>({ type: lit('pushUnsubscribe') })

/** Версия и список файлов панели: ответ bundle. */
export interface BundleGetMessage {
  type: 'bundleGet'
  seq: number
}
export const isBundleGetMessage = shape<BundleGetMessage>({ type: lit('bundleGet'), seq: isSeq })

/** Файл панели: ответ fileMeta и части. */
export interface BundleFileMessage {
  type: 'bundleFile'
  seq: number
  path: string
}
export const isBundleFileMessage = shape<BundleFileMessage>({
  type: lit('bundleFile'),
  seq: isSeq,
  path: str(LIMITS.path, 1)
})

/** Файл HTML-окна другого плагина (раздел 8.4): ответ fileMeta и части. */
export interface PluginFileMessage {
  type: 'pluginFile'
  seq: number
  pluginId: string
  path: string
}
export const isPluginFileMessage = shape<PluginFileMessage>({
  type: lit('pluginFile'),
  seq: isSeq,
  pluginId: str(100, 1),
  path: str(LIMITS.path, 1)
})

export type PhoneMessage =
  | CallMessage
  | SendMessage
  | FileGetMessage
  | FileAckMessage
  | FileCancelMessage
  | UploadMessage
  | UploadChunkMessage
  | VisibleMessage
  | PushSubscribeMessage
  | PushUnsubscribeMessage
  | BundleGetMessage
  | BundleFileMessage
  | PluginFileMessage
export const isPhoneMessage = union<PhoneMessage>({
  call: isCallMessage,
  send: isSendMessage,
  fileGet: isFileGetMessage,
  fileAck: isFileAckMessage,
  fileCancel: isFileCancelMessage,
  upload: isUploadMessage,
  uploadChunk: isUploadChunkMessage,
  visible: isVisibleMessage,
  pushSubscribe: isPushSubscribeMessage,
  pushUnsubscribe: isPushUnsubscribeMessage,
  bundleGet: isBundleGetMessage,
  bundleFile: isBundleFileMessage,
  pluginFile: isPluginFileMessage
})

// ─── сообщения внутри шифрования: от ПК ──────────────────────────────────────

/** Ответ на call, fileGet, bundleGet, bundleFile или pluginFile. Ошибка: ok false и текст. */
export interface ReplyMessage {
  type: 'reply'
  seq: number
  ok: boolean
  value?: JsonValue
  error?: string
}
export const isReplyMessage = shape<ReplyMessage>({
  type: lit('reply'),
  seq: isSeq,
  ok: bool,
  value: opt(isJson),
  error: opt(str(1000))
})

/** Событие окон панели: общая рассылка ядра, chat:event, update:state. */
export interface EventMessage {
  type: 'event'
  channel: string
  args: JsonValue[]
}
export const isEventMessage = shape<EventMessage>({ type: lit('event'), channel: isChannel, args: isArgs })

/**
 * Начало передачи файла ПК: ответ на fileGet, bundleFile и pluginFile. Затем идут fileChunk,
 * по 8 штук на каждое подтверждение fileAck. mime: тип с кодировкой.
 */
export interface FileMetaMessage {
  type: 'fileMeta'
  seq: number
  fileId: string
  name: string
  mime: string
  size: number
  chunks: number
}
export const isFileMetaMessage = shape<FileMetaMessage>({
  type: lit('fileMeta'),
  seq: isSeq,
  fileId: isId,
  name: label(255),
  mime: str(100, 1),
  size: int(0, LIMITS.fileSize),
  chunks: int(1, LIMITS.fileSize / LIMITS.chunk)
})

export interface FileChunkMessage {
  type: 'fileChunk'
  fileId: string
  index: number
  last: boolean
  data: string
}
export const isFileChunkMessage = shape<FileChunkMessage>({
  type: lit('fileChunk'),
  fileId: isId,
  index: isIndex,
  last: bool,
  data: isChunkData
})

export interface UploadAckMessage {
  type: 'uploadAck'
  uploadId: string
  index: number
}
export const isUploadAckMessage = shape<UploadAckMessage>({ type: lit('uploadAck'), uploadId: isId, index: isIndex })

/** Файл записан в папку входящих. path нужен settings:import и plugins:installFile. */
export interface UploadDoneMessage {
  type: 'uploadDone'
  uploadId: string
  path: string
}
export const isUploadDoneMessage = shape<UploadDoneMessage>({
  type: lit('uploadDone'),
  uploadId: isId,
  path: str(1024, 1)
})

/** Ошибка выгрузки: телефон прекращает отправку частей. */
export interface UploadErrorMessage {
  type: 'uploadError'
  uploadId: string
  error: string
}
export const isUploadErrorMessage = shape<UploadErrorMessage>({
  type: lit('uploadError'),
  uploadId: isId,
  error: str(1000)
})

export interface BundleMessage {
  type: 'bundle'
  seq: number
  version: string
  files: string[]
}
export const isBundleMessage = shape<BundleMessage>({
  type: lit('bundle'),
  seq: isSeq,
  version: str(64, 1),
  files: list(str(LIMITS.path, 1), 200)
})

/** Открытый VAPID-ключ ПК для pushManager.subscribe. */
export interface VapidMessage {
  type: 'vapid'
  key: string
}
export const isVapidMessage = shape<VapidMessage>({ type: lit('vapid'), key: isKey })

export type PcMessage =
  | ReplyMessage
  | EventMessage
  | FileMetaMessage
  | FileChunkMessage
  | UploadAckMessage
  | UploadDoneMessage
  | UploadErrorMessage
  | BundleMessage
  | VapidMessage
export const isPcMessage = union<PcMessage>({
  reply: isReplyMessage,
  event: isEventMessage,
  fileMeta: isFileMetaMessage,
  fileChunk: isFileChunkMessage,
  uploadAck: isUploadAckMessage,
  uploadDone: isUploadDoneMessage,
  uploadError: isUploadErrorMessage,
  bundle: isBundleMessage,
  vapid: isVapidMessage
})
