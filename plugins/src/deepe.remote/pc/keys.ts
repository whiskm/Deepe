/**
 * Ключи ПК (раздел 7.2): ECDSA P-256 для подписи и ECDH P-256 для пароля привязки.
 * Закрытые ключи хранятся в pkcs8, запечатанными Sealer. Открытые уходят на сервер в PC_KEYS.
 */
import { exportPrivate, exportPublic, generateKeys, idOf, importPrivate } from '../shared/crypto.ts'
import type { PcKeys } from '../shared/protocol.ts'
import type { RemoteState, Sealer } from './state.ts'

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
