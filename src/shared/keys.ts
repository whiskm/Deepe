/**
 * Распознавание API-ключа, вставленного прямо в чат.
 * Ключ не должен попасть ни в историю, ни в модель: в окне и в истории остаётся маска «sk-…abcd».
 */

/** Ключ DeepSeek внутри текста: sk- и 20+ символов. */
const KEY_IN_TEXT = /\bsk-[A-Za-z0-9_-]{20,}\b/

/** Сообщение целиком из одного длинного «токена»: так выглядит ключ другого провайдера. */
const BARE_TOKEN = /^[A-Za-z0-9_.-]{28,200}$/

/**
 * Находит ключ в сообщении. Без сохранённого ключа понимается и «голый» токен без sk-
 * (например, для прокси с другим форматом ключей).
 */
export function findApiKey(text: string, hasKey: boolean): string | null {
  const trimmed = text.trim()
  const match = KEY_IN_TEXT.exec(trimmed)
  if (match) return match[0]
  if (!hasKey && BARE_TOKEN.test(trimmed) && /\d/.test(trimmed) && /[A-Za-z]/.test(trimmed)) return trimmed
  return null
}

export function maskKey(key: string): string {
  const tail = key.slice(-4)
  return key.startsWith('sk-') ? `sk-…${tail}` : `…${tail}`
}

/** Текст сообщения с замаскированным ключом: так оно показывается и хранится. */
export function maskApiKeyInText(text: string, hasKey: boolean): string {
  const key = findApiKey(text, hasKey)
  if (!key) return text
  return `🔑 ${text.trim().replace(key, maskKey(key))}`
}

export const API_KEYS_URL = 'https://platform.deepseek.com/api_keys'
