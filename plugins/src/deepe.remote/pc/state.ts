/**
 * Состояние плагина на ПК: ключи, пароль, сервер, токен Cloudflare, устройства и журнал.
 * Хранится одной строкой JSON в host.storage (ключ 'state') и проверяется при чтении:
 * повреждённая запись не роняет плагин, а читается как пустое состояние.
 * Закрытые ключи и токен лежат запечатанными (Sealer: safeStorage Windows, см. index.ts).
 */
import { bool, int, isKey, isPushSubscriptionData, isSignedCert, list, lit, opt, parseJson, shape, str, type Check, type PushSubscriptionData, type SignedCert } from '../shared/protocol.ts'

/** Запечатать строку для хранения на диске и открыть её. open даёт null, если запись чужая или повреждена. */
export interface Sealer {
  seal(text: string): string
  open(text: string): string | null
}

export interface StoredKey {
  /** открытый ключ, 65 байт в base64url */
  pub: string
  /** закрытый ключ pkcs8 в base64url, запечатанный Sealer */
  priv: string
}

export interface StoredPassword {
  salt: string
  hash: string
  iterations: number
}

export interface StoredServer {
  /** адрес сервера без «/» в конце: https://deepe-remote.<поддомен>.workers.dev */
  url: string
  /** аккаунт Cloudflare; пусто: сервер задан вручную (DEEPE_REMOTE_URL) */
  accountId: string
  subdomain: string
  /** версия плагина, с которой загружен Worker */
  version: string
  deployedAt: number
}

export interface StoredDevice {
  cert: SignedCert
  /** когда устройство было в сети; 0: ещё не было */
  lastSeen: number
  /** подписка на уведомления (раздел 10); нет поля: уведомления на этом устройстве выключены */
  push?: PushSubscriptionData
}

export type JournalKind = 'task' | 'file' | 'upload' | 'pair' | 'pair_refused' | 'password' | 'revoked' | 'server' | 'push' | 'error'

export interface JournalEntry {
  ts: number
  kind: JournalKind
  detail: string
}

export interface RemoteState {
  version: 1
  keys: { sign: StoredKey; ecdh: StoredKey } | null
  /** ключ VAPID для уведомлений; нет поля: ещё не создан (состояние до этапа 5) */
  vapid?: StoredKey
  password: StoredPassword | null
  server: StoredServer | null
  /** токен Cloudflare, запечатанный Sealer; null: не сохранён */
  token: string | null
  devices: StoredDevice[]
  journal: JournalEntry[]
  /** время неверных паролей привязки за последний час */
  failures: number[]
  /** «Разрешённые папки» уже предлагались мастером */
  foldersAsked: boolean
}

export const JOURNAL_MAX = 200
const isTime = int(0, 8_640_000_000_000_000)
const isStoredKey = shape<StoredKey>({ pub: isKey, priv: str(4096, 1) })
const isStoredPassword = shape<StoredPassword>({ salt: str(64, 1), hash: str(64, 1), iterations: int(1000, 10_000_000) })
const isStoredServer = shape<StoredServer>({
  url: str(300, 1),
  accountId: str(64),
  subdomain: str(64),
  version: str(32),
  deployedAt: isTime
})
const isStoredDevice = shape<StoredDevice>({ cert: isSignedCert, lastSeen: isTime, push: opt(isPushSubscriptionData) })
const isJournalKind = lit('task', 'file', 'upload', 'pair', 'pair_refused', 'password', 'revoked', 'server', 'push', 'error')
const isJournalEntry = shape<JournalEntry>({ ts: isTime, kind: isJournalKind, detail: str(300) })
const isKeys = shape<{ sign: StoredKey; ecdh: StoredKey }>({ sign: isStoredKey, ecdh: isStoredKey })

/** null вместо поля: shape проверяет только объекты, поэтому null разбирается отдельно. */
function nullable<T>(check: Check<T>): Check<T | null> {
  return (v: unknown): v is T | null => v === null || check(v)
}

const isRemoteState = shape<RemoteState>({
  version: lit(1),
  keys: nullable(isKeys),
  vapid: opt(isStoredKey),
  password: nullable(isStoredPassword),
  server: nullable(isStoredServer),
  token: nullable(str(8192, 1)),
  devices: list(isStoredDevice, 100),
  journal: list(isJournalEntry, JOURNAL_MAX),
  failures: list(isTime, 100),
  foldersAsked: bool
})

export function emptyState(): RemoteState {
  return { version: 1, keys: null, password: null, server: null, token: null, devices: [], journal: [], failures: [], foldersAsked: false }
}

/** Разобрать сохранённую строку. Повреждённая или чужая запись: null (вызывающий решает, что делать). */
export function parseState(text: unknown): RemoteState | null {
  if (typeof text !== 'string') return null
  const value = parseJson(text)
  return isRemoteState(value) ? value : null
}

export function serializeState(state: RemoteState): string {
  return JSON.stringify(state)
}
