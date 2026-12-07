/**
 * Шифрование «Удалённого подключения» на WebCrypto (docs/REMOTE_PLAN.md, раздел 7).
 * Подписи ECDSA P-256, ECDH P-256, HKDF-SHA256, AES-256-GCM, PBKDF2-SHA256.
 * Работает в Node 22, в Worker и в браузере: только глобальный crypto и shared/bytes.ts.
 */
import { b64, concat, fromB64, randomBytes, sameBytes, toB64, toHex, utf8, fromUtf8, type Bytes } from './bytes.ts'
import type { DeviceCert, Hs1, Hs2, SealedPassword, SignedCert } from './protocol.ts'

const SIGN_KEY = { name: 'ECDSA', namedCurve: 'P-256' }
const SIGN_ALGO = { name: 'ECDSA', hash: 'SHA-256' }
const ECDH_KEY = { name: 'ECDH', namedCurve: 'P-256' }

/** Строки-метки: одна подпись или ключ не подходит к другому месту протокола. */
const TAG_SESSION = 'deepe-session'
const TAG_PAIR = 'deepe-pair-1'
const TAG_CERT = 'deepe-cert-1'
const TAG_E2E = 'deepe-e2e-1'

function subtle(): SubtleCrypto {
  return crypto.subtle
}

function bytesOf(buffer: ArrayBuffer): Bytes {
  return new Uint8Array(buffer)
}

export async function sha256(data: Bytes): Promise<Bytes> {
  return bytesOf(await subtle().digest('SHA-256', data))
}

// ─── ключи ───────────────────────────────────────────────────────────────────

export type KeyKind = 'sign' | 'ecdh'

/**
 * Новая пара ключей. extractable false: закрытый ключ нельзя прочитать из JavaScript
 * (телефон хранит такой CryptoKey в IndexedDB). ПК создаёт извлекаемые и хранит их через safeStorage.
 */
export async function generateKeys(kind: KeyKind, extractable: boolean): Promise<CryptoKeyPair> {
  const pair =
    kind === 'sign'
      ? await subtle().generateKey(SIGN_KEY, extractable, ['sign', 'verify'])
      : await subtle().generateKey(ECDH_KEY, extractable, ['deriveBits'])
  if (!('privateKey' in pair)) throw new Error('WebCrypto не создал пару ключей')
  return pair
}

/** Открытый ключ: 65 байт без сжатия в base64url. */
export async function exportPublic(key: CryptoKey): Promise<string> {
  const raw = await subtle().exportKey('raw', key)
  if (!(raw instanceof ArrayBuffer)) throw new Error('WebCrypto не отдал открытый ключ')
  return toB64(bytesOf(raw))
}

/** Закрытый ключ в PKCS#8 base64url (только извлекаемый ключ ПК). */
export async function exportPrivate(key: CryptoKey): Promise<string> {
  const der = await subtle().exportKey('pkcs8', key)
  if (!(der instanceof ArrayBuffer)) throw new Error('WebCrypto не отдал закрытый ключ')
  return toB64(bytesOf(der))
}

export async function importPrivate(kind: KeyKind, pkcs8: string): Promise<CryptoKey> {
  return kind === 'sign'
    ? subtle().importKey('pkcs8', b64(pkcs8), SIGN_KEY, false, ['sign'])
    : subtle().importKey('pkcs8', b64(pkcs8), ECDH_KEY, false, ['deriveBits'])
}

/** Открытый ключ из base64url; неверная точка кривой даёт null. */
export async function importPublic(kind: KeyKind, raw: string): Promise<CryptoKey | null> {
  const bytes = fromB64(raw)
  if (!bytes || bytes.length !== 65) return null
  try {
    return kind === 'sign'
      ? await subtle().importKey('raw', bytes, SIGN_KEY, true, ['verify'])
      : await subtle().importKey('raw', bytes, ECDH_KEY, true, [])
  } catch {
    return null
  }
}

/** Id устройства или ПК: первые 16 байт SHA-256 открытого ключа подписи, hex. Чужой ключ даёт чужой id. */
export async function idOf(signKey: string): Promise<string> {
  return toHex((await sha256(b64(signKey))).subarray(0, 16))
}

// ─── подписи ─────────────────────────────────────────────────────────────────

/** Подпись r || s (64 байта) в base64url. */
export async function sign(key: CryptoKey, data: Bytes): Promise<string> {
  return toB64(bytesOf(await subtle().sign(SIGN_ALGO, key, data)))
}

/** Проверка подписи; неверный ключ или подпись дают false. */
export async function verify(signKey: string, sig: string, data: Bytes): Promise<boolean> {
  const key = await importPublic('sign', signKey)
  const bytes = fromB64(sig)
  if (!key || !bytes || bytes.length !== 64) return false
  try {
    return await subtle().verify(SIGN_ALGO, key, bytes, data)
  } catch {
    return false
  }
}

/** Что подписывает устройство или ПК, чтобы получить сессию сервера (раздел 7.5). */
export function sessionBytes(challenge: string, id: string): Bytes {
  return concat(utf8(TAG_SESSION), b64(challenge), utf8(id))
}

// ─── HKDF, AES-GCM ───────────────────────────────────────────────────────────

async function ecdh(privateKey: CryptoKey, peerKey: string): Promise<Bytes> {
  const peer = await importPublic('ecdh', peerKey)
  if (!peer) throw new Error('Неверный ECDH-ключ')
  const params = { name: 'ECDH', public: peer }
  return bytesOf(await subtle().deriveBits(params, privateKey, 256))
}

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, bits: number): Promise<Bytes> {
  const base = await subtle().importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  const params = { name: 'HKDF', hash: 'SHA-256', salt, info }
  return bytesOf(await subtle().deriveBits(params, base, bits))
}

async function aesKey(raw: Bytes): Promise<CryptoKey> {
  return subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function aesEncrypt(key: CryptoKey, iv: Bytes, data: Bytes, aad: Bytes): Promise<Bytes> {
  return bytesOf(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data))
}

/** Расшифровка; неверный ключ, nonce или подделка дают null. */
async function aesDecrypt(key: CryptoKey, iv: Bytes, data: Bytes, aad: Bytes): Promise<Bytes | null> {
  try {
    return bytesOf(await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data))
  } catch {
    return null
  }
}

// ─── пароль привязки (раздел 7.3) ────────────────────────────────────────────

/**
 * Пароль для ПК: ECDH одноразового ключа с ECDH-ключом ПК, HKDF-SHA256, AES-256-GCM.
 * Ключи телефона входят в AAD: сервер не может приложить этот шифротекст к другим ключам.
 */
export async function sealPassword(password: string, pcEcdh: string, phoneSign: string, phoneEcdh: string): Promise<SealedPassword> {
  const eph = await generateKeys('ecdh', false)
  const epk = await exportPublic(eph.publicKey)
  const key = await passwordKey(eph.privateKey, pcEcdh, epk)
  const iv = randomBytes(12)
  const ct = await aesEncrypt(key, iv, utf8(password), passwordAad(phoneSign, phoneEcdh))
  return { epk, iv: toB64(iv), ct: toB64(ct) }
}

/** ПК расшифровывает пароль своим ECDH-ключом. Подмена ключей телефона или шифротекста даёт null. */
export async function openPassword(sealed: SealedPassword, pcEcdhPrivate: CryptoKey, phoneSign: string, phoneEcdh: string): Promise<string | null> {
  try {
    const key = await passwordKey(pcEcdhPrivate, sealed.epk, sealed.epk)
    const plain = await aesDecrypt(key, b64(sealed.iv), b64(sealed.ct), passwordAad(phoneSign, phoneEcdh))
    return plain ? fromUtf8(plain) : null
  } catch {
    return null
  }
}

async function passwordKey(privateKey: CryptoKey, peer: string, epk: string): Promise<CryptoKey> {
  const secret = await ecdh(privateKey, peer)
  return aesKey(await hkdf(secret, b64(epk), utf8(TAG_PAIR), 256))
}

function passwordAad(phoneSign: string, phoneEcdh: string): Bytes {
  return concat(utf8(TAG_PAIR), b64(phoneSign), b64(phoneEcdh))
}

export const PASSWORD_ITERATIONS = 600_000

/** PBKDF2-SHA256 пароля: ПК хранит только его и соль. */
export async function hashPassword(password: string, salt: Bytes, iterations = PASSWORD_ITERATIONS): Promise<Bytes> {
  const base = await subtle().importKey('raw', utf8(password), 'PBKDF2', false, ['deriveBits'])
  const params = { name: 'PBKDF2', hash: 'SHA-256', salt, iterations }
  return bytesOf(await subtle().deriveBits(params, base, 256))
}

/** Сравнение хеша пароля за постоянное время. */
export async function checkPassword(password: string, salt: Bytes, hash: Bytes, iterations = PASSWORD_ITERATIONS): Promise<boolean> {
  return sameBytes(await hashPassword(password, salt, iterations), hash)
}

// ─── код привязки и сертификат (раздел 7.4) ──────────────────────────────────

export interface PairingKeys {
  phoneSign: string
  phoneEcdh: string
  pcSign: string
  pcEcdh: string
  pairingId: string
}

/**
 * 6 цифр: первые 4 байта SHA-256(ключ подписи телефона || ECDH телефона || ключ подписи ПК || ECDH ПК || pairingId)
 * по модулю 1 000 000. Телефон и ПК считают код каждый из своих данных.
 */
export async function pairingCode(keys: PairingKeys): Promise<string> {
  const hash = await sha256(
    concat(b64(keys.phoneSign), b64(keys.phoneEcdh), b64(keys.pcSign), b64(keys.pcEcdh), utf8(keys.pairingId))
  )
  const n = new DataView(hash.buffer).getUint32(0)
  return String(n % 1_000_000).padStart(6, '0')
}

function certBytes(cert: DeviceCert): Bytes {
  return utf8(TAG_CERT + '\n' + JSON.stringify([cert.deviceId, cert.name, cert.signKey, cert.ecdhKey, cert.addedAt]))
}

export async function signCert(pcSignPrivate: CryptoKey, cert: DeviceCert): Promise<SignedCert> {
  const copy: DeviceCert = {
    deviceId: cert.deviceId,
    name: cert.name,
    signKey: cert.signKey,
    ecdhKey: cert.ecdhKey,
    addedAt: cert.addedAt
  }
  return { cert: copy, sig: await sign(pcSignPrivate, certBytes(copy)) }
}

/** Подпись ПК верна и id совпадает с ключом подписи устройства. */
export async function checkCert(pcSign: string, signed: SignedCert): Promise<boolean> {
  if ((await idOf(signed.cert.signKey)) !== signed.cert.deviceId) return false
  return verify(pcSign, signed.sig, certBytes(signed.cert))
}

// ─── сквозное шифрование (раздел 7.6) ────────────────────────────────────────

export class HandshakeError extends Error {}

/** Что телефон держит между hs1 и hs2. */
export interface HandshakeStart {
  hs1: Hs1
  secret: CryptoKey
}

/** Телефон: одноразовый ECDH-ключ, 16 случайных байт и подпись своим ключом. */
export async function startHandshake(deviceId: string, deviceSignPrivate: CryptoKey): Promise<HandshakeStart> {
  const eph = await generateKeys('ecdh', false)
  const e = await exportPublic(eph.publicKey)
  const n = toB64(randomBytes(16))
  const sig = await sign(deviceSignPrivate, hs1Bytes(deviceId, e, n))
  return { hs1: { type: 'hs1', deviceId, e, n, sig }, secret: eph.privateKey }
}

/**
 * ПК: проверяет hs1 ключом устройства из своего списка, отвечает hs2 и открывает канал.
 * deviceSign: ключ подписи устройства из списка ПК; null, если устройства в списке нет.
 */
export async function answerHandshake(hs1: Hs1, deviceSign: string | null, pcSignPrivate: CryptoKey): Promise<{ hs2: Hs2; channel: Channel }> {
  if (!deviceSign || (await idOf(deviceSign)) !== hs1.deviceId) throw new HandshakeError('Устройства нет в списке ПК')
  if (!(await verify(deviceSign, hs1.sig, hs1Bytes(hs1.deviceId, hs1.e, hs1.n)))) {
    throw new HandshakeError('Подпись устройства не совпала')
  }
  const eph = await generateKeys('ecdh', false)
  const e = await exportPublic(eph.publicKey)
  const n = toB64(randomBytes(16))
  const sig = await sign(pcSignPrivate, await transcript(hs1, e, n))
  const keys = await sessionKeys(eph.privateKey, hs1.e, hs1, n)
  return { hs2: { type: 'hs2', e, n, sig }, channel: new Channel(keys.down, keys.up) }
}

/** Телефон: проверяет hs2 ключом ПК, запомненным при привязке, и открывает канал. */
export async function finishHandshake(start: HandshakeStart, hs2: Hs2, pcSign: string): Promise<Channel> {
  if (!(await verify(pcSign, hs2.sig, await transcript(start.hs1, hs2.e, hs2.n)))) {
    throw new HandshakeError('Подпись ПК не совпала')
  }
  const keys = await sessionKeys(start.secret, hs2.e, start.hs1, hs2.n)
  return new Channel(keys.up, keys.down)
}

function hs1Bytes(deviceId: string, e: string, n: string): Bytes {
  return concat(utf8(TAG_E2E), utf8(deviceId), b64(e), b64(n))
}

async function transcript(hs1: Hs1, e: string, n: string): Promise<Bytes> {
  return sha256(concat(utf8(TAG_E2E), utf8(hs1.deviceId), b64(hs1.e), b64(hs1.n), b64(hs1.sig), b64(e), b64(n)))
}

/** 64 байта HKDF: ключ телефон→ПК (up) и ключ ПК→телефон (down). */
async function sessionKeys(secret: CryptoKey, peer: string, hs1: Hs1, pcNonce: string): Promise<{ up: CryptoKey; down: CryptoKey }> {
  const shared = await ecdh(secret, peer)
  const bits = await hkdf(shared, concat(b64(hs1.n), b64(pcNonce)), concat(utf8(TAG_E2E), utf8(hs1.deviceId)), 512)
  return { up: await aesKey(bits.slice(0, 32)), down: await aesKey(bits.slice(32)) }
}

export class ChannelError extends Error {}

const EMPTY = new Uint8Array(0)

/**
 * Зашифрованный канал после рукопожатия. AES-256-GCM, nonce: 4 нулевых байта и 8 байт счётчика.
 * Счётчики не передаются: обе стороны считают сообщения сами. Повтор, пропуск или подделка
 * дают ошибку расшифровки, после неё канал закрыт навсегда.
 * seal и open выполняются строго по очереди, поэтому порядок кадров совпадает с порядком счётчика.
 */
export class Channel {
  private readonly sendKey: CryptoKey
  private readonly recvKey: CryptoKey
  private sendCount = 0
  private recvCount = 0
  private broken = false
  private sendQueue: Promise<unknown> = Promise.resolve()
  private recvQueue: Promise<unknown> = Promise.resolve()

  constructor(sendKey: CryptoKey, recvKey: CryptoKey) {
    this.sendKey = sendKey
    this.recvKey = recvKey
  }

  get closed(): boolean {
    return this.broken
  }

  /** Зашифровать сообщение (JSON). Кадры уходят в порядке вызовов seal. */
  seal(message: unknown): Promise<Bytes> {
    const run = this.sendQueue.then(async () => {
      if (this.broken) throw new ChannelError('Канал закрыт')
      const nonce = Channel.nonce(this.sendCount++)
      return aesEncrypt(this.sendKey, nonce, utf8(JSON.stringify(message)), EMPTY)
    })
    this.sendQueue = run.catch(() => undefined)
    return run
  }

  /** Расшифровать следующий кадр. Ответ: значение JSON без проверки типа (её делает protocol.ts). */
  open(data: Bytes): Promise<unknown> {
    const run = this.recvQueue.then(async () => {
      if (this.broken) throw new ChannelError('Канал закрыт')
      const plain = await aesDecrypt(this.recvKey, Channel.nonce(this.recvCount), data, EMPTY)
      const text = plain ? fromUtf8(plain) : null
      if (text === null) {
        this.broken = true
        throw new ChannelError('Кадр не расшифровался: повтор, пропуск или подделка')
      }
      this.recvCount++
      try {
        return JSON.parse(text) as unknown
      } catch {
        this.broken = true
        throw new ChannelError('В кадре не JSON')
      }
    })
    this.recvQueue = run.catch(() => undefined)
    return run
  }

  close(): void {
    this.broken = true
  }

  private static nonce(counter: number): Bytes {
    const out = new Uint8Array(12)
    const view = new DataView(out.buffer)
    view.setUint32(4, Math.floor(counter / 2 ** 32))
    view.setUint32(8, counter >>> 0)
    return out
  }
}
