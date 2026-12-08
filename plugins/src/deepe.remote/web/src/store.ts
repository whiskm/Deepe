/**
 * Ключи телефона и данные привязки в IndexedDB (docs/REMOTE_PLAN.md, разделы 7.2 и 7.4).
 * Закрытые ключи лежат объектами CryptoKey с extractable false: JavaScript не может их прочитать,
 * только подписывать и считать ECDH на этом устройстве. «Выйти» стирает базу целиком.
 */
import { exportPublic, generateKeys, idOf } from '../../shared/crypto.ts'
import { isPcKeys, isSignedCert, type PcKeys, type SignedCert } from '../../shared/protocol.ts'

/** Два постоянных ключа телефона и id, который из них следует. */
export interface DeviceKeys {
  id: string
  sign: CryptoKeyPair
  ecdh: CryptoKeyPair
  /** открытые ключи: 65 байт в base64url */
  signKey: string
  ecdhKey: string
}

/** Телефон привязан: ключи ПК, проверенные кодом привязки, и сертификат от ПК. */
export interface Paired {
  pc: PcKeys
  cert: SignedCert
}

/** Привязка в процессе: после перезагрузки страницы телефон снова показывает код. */
export interface Pending {
  pairingId: string
  pc: PcKeys
  at: number
}

const DB = 'deepe-remote'
const STORE = 'kv'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('Ошибка IndexedDB'))
  })
}

let opened: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (!opened) {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    opened = request(req)
    opened.catch(() => {
      opened = null
    })
  }
  return opened
}

async function get(key: string): Promise<unknown> {
  const db = await open()
  return request(db.transaction(STORE, 'readonly').objectStore(STORE).get(key))
}

async function put(key: string, value: unknown): Promise<void> {
  const db = await open()
  await request(db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key))
}

async function remove(key: string): Promise<void> {
  const db = await open()
  await request(db.transaction(STORE, 'readwrite').objectStore(STORE).delete(key))
}

function isPair(value: unknown): value is CryptoKeyPair {
  if (!value || typeof value !== 'object') return false
  const pair = value as Record<string, unknown>
  return pair['privateKey'] instanceof CryptoKey && pair['publicKey'] instanceof CryptoKey
}

function isDeviceKeys(value: unknown): value is DeviceKeys {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v['id'] === 'string' &&
    typeof v['signKey'] === 'string' &&
    typeof v['ecdhKey'] === 'string' &&
    isPair(v['sign']) &&
    isPair(v['ecdh'])
  )
}

/** Ключи телефона; при первом заходе создаются неизвлекаемыми. */
export async function deviceKeys(): Promise<DeviceKeys> {
  const stored = await get('device')
  if (isDeviceKeys(stored)) return stored
  const sign = await generateKeys('sign', false)
  const ecdh = await generateKeys('ecdh', false)
  const signKey = await exportPublic(sign.publicKey)
  const keys: DeviceKeys = { id: await idOf(signKey), sign, ecdh, signKey, ecdhKey: await exportPublic(ecdh.publicKey) }
  await put('device', keys)
  return keys
}

export async function paired(): Promise<Paired | null> {
  const value = await get('paired')
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  return isPcKeys(v['pc']) && isSignedCert(v['cert']) ? { pc: v['pc'], cert: v['cert'] } : null
}

export async function savePaired(value: Paired): Promise<void> {
  await put('paired', value)
  await remove('pending')
}

export async function pending(): Promise<Pending | null> {
  const value = await get('pending')
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const { pairingId, at } = v
  if (typeof pairingId !== 'string' || typeof at !== 'number' || !isPcKeys(v['pc'])) return null
  return { pairingId, pc: v['pc'], at }
}

export async function savePending(value: Pending | null): Promise<void> {
  if (value) await put('pending', value)
  else await remove('pending')
}

/** Устройство отключено на ПК: привязка забывается, ключи телефона остаются. */
export async function forgetPaired(): Promise<void> {
  await remove('paired')
  await remove('pending')
}

/** «Выйти»: стереть ключи и привязку на этом телефоне. */
export async function wipe(): Promise<void> {
  const db = await open()
  await request(db.transaction(STORE, 'readwrite').objectStore(STORE).clear())
}
