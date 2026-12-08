/**
 * Ключи ПК (раздел 7.2): ECDSA P-256 для подписи и ECDH P-256 для пароля привязки.
 * Закрытые ключи хранятся в pkcs8, запечатанными Sealer. Открытые уходят на сервер в PC_KEYS.
 */
import { exportPrivate, exportPublic, generateKeys, idOf, importPrivate } from '../shared/crypto.ts'
import type { PcKeys } from '../shared/protocol.ts'
import type { VapidKey } from './push.ts'
import type { RemoteState, Sealer, StoredKey } from './state.ts'

export interface PcIdentity {
  signPrivate: CryptoKey
  ecdhPrivate: CryptoKey
  /** открытые ключи ПК: PC_KEYS сервера */
  keys: PcKeys
  /** id ПК: hex первых 16 байт SHA-256 ключа подписи */
  id: string
}

export class KeysError extends Error {}

/** Создать ключи ПК. Ответ: ключи для работы и запись для состояния. */
export async function createIdentity(sealer: Sealer): Promise<{ identity: PcIdentity; stored: NonNullable<RemoteState['keys']> }> {
  const sign = await generateKeys('sign', true)
  const ecdh = await generateKeys('ecdh', true)
  const keys: PcKeys = { sign: await exportPublic(sign.publicKey), ecdh: await exportPublic(ecdh.publicKey) }
  const stored = {
    sign: { pub: keys.sign, priv: sealer.seal(await exportPrivate(sign.privateKey)) },
    ecdh: { pub: keys.ecdh, priv: sealer.seal(await exportPrivate(ecdh.privateKey)) }
  }
  // в работе ключи неизвлекаемые: их pkcs8 есть только в запечатанной записи
  return { identity: await loadIdentity(stored, sealer), stored }
}

/** Открыть сохранённые ключи. Запечатанная запись чужого пользователя Windows или повреждённая: KeysError. */
export async function loadIdentity(stored: NonNullable<RemoteState['keys']>, sealer: Sealer): Promise<PcIdentity> {
  const signPkcs8 = sealer.open(stored.sign.priv)
  const ecdhPkcs8 = sealer.open(stored.ecdh.priv)
  if (!signPkcs8 || !ecdhPkcs8) throw new KeysError('Ключи ПК не открылись: их записал другой пользователь Windows или файл повреждён')
  try {
    const signPrivate = await importPrivate('sign', signPkcs8)
    const ecdhPrivate = await importPrivate('ecdh', ecdhPkcs8)
    return { signPrivate, ecdhPrivate, keys: { sign: stored.sign.pub, ecdh: stored.ecdh.pub }, id: await idOf(stored.sign.pub) }
  } catch {
    throw new KeysError('Ключи ПК повреждены')
  }
}

/**
 * Ключ VAPID (раздел 7.2): своя пара ECDSA P-256. Подпись уведомлений не совпадает с подписью ПК,
 * поэтому сервис уведомлений не получает ничего, чем можно войти на сервер Deepe.
 */
export async function createVapid(sealer: Sealer): Promise<{ key: VapidKey; stored: StoredKey }> {
  const pair = await generateKeys('sign', true)
  const stored = { pub: await exportPublic(pair.publicKey), priv: sealer.seal(await exportPrivate(pair.privateKey)) }
  return { key: await loadVapid(stored, sealer), stored }
}

export async function loadVapid(stored: StoredKey, sealer: Sealer): Promise<VapidKey> {
  const pkcs8 = sealer.open(stored.priv)
  if (!pkcs8) throw new KeysError('Ключ уведомлений не открылся')
  try {
    return { privateKey: await importPrivate('sign', pkcs8), publicKey: stored.pub }
  } catch {
    throw new KeysError('Ключ уведомлений повреждён')
  }
}
