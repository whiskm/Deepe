/**
 * Байты для «Удалённого подключения»: base64url, hex, UTF-8, склейка.
 * Без Buffer: модуль работает в Node 22, в Worker и в браузере.
 */

/** Байты на своём ArrayBuffer: такие принимает WebCrypto во всех трёх средах. */
export type Bytes = Uint8Array<ArrayBuffer>

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export function utf8(text: string): Bytes {
  return copy(encoder.encode(text))
}

/** UTF-8 в строку; неверная последовательность даёт null. */
export function fromUtf8(bytes: Uint8Array): string | null {
  try {
    return decoder.decode(bytes)
  } catch {
    return null
  }
}

export function copy(bytes: Uint8Array): Bytes {
  const out = new Uint8Array(bytes.length)
  out.set(bytes)
  return out
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export function randomBytes(length: number): Bytes {
  const out = new Uint8Array(length)
  // getRandomValues берёт не больше 65 536 байт за вызов
  for (let at = 0; at < length; at += 65536) crypto.getRandomValues(out.subarray(at, at + 65536))
  return out
}

/** Сравнение за время, которое зависит только от длины. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

const B64URL = /^[A-Za-z0-9_-]*$/

/** base64url без «=» в конце. */
export function toB64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** base64url в байты; посторонний символ или длина с остатком 1 дают null. */
export function fromB64(text: string): Bytes | null {
  if (!B64URL.test(text) || text.length % 4 === 1) return null
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** base64url, которому уже поверила проверка протокола. Ошибка формата бросает исключение. */
export function b64(text: string): Bytes {
  const out = fromB64(text)
  if (!out) throw new Error('Неверный base64url')
  return out
}

/** Длина base64url без «=» для n байт. */
export function b64Length(n: number): number {
  return Math.ceil((n * 4) / 3)
}

export function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

export function fromHex(text: string): Bytes | null {
  if (text.length % 2 !== 0 || !/^[0-9a-f]*$/.test(text)) return null
  const out = new Uint8Array(text.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16)
  return out
}
