import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface SecretsFile {
  apiKey?: string
  /** GitHub-токен для обновлений из приватного репозитория. Репозиторий публичный: удаляется при запуске */
  updateToken?: string
}

function secretsPath(): string {
  return join(app.getPath('userData'), 'secrets.json')
}

function load(): SecretsFile {
  try {
    if (existsSync(secretsPath())) return JSON.parse(readFileSync(secretsPath(), 'utf8').replace(/^\uFEFF/, '')) as SecretsFile
  } catch (err) {
    console.error('[secrets] read failed', err)
  }
  return {}
}

function save(data: SecretsFile): void {
  try {
    mkdirSync(dirname(secretsPath()), { recursive: true })
    writeFileSync(secretsPath(), JSON.stringify(data, null, 2), 'utf8')
  } catch (err) {
    console.error('[secrets] write failed', err)
  }
}

/** Зашифровать секрет (safeStorage; без него base64 с пометкой plain). Ключ API, секреты серверов MCP. */
export function sealSecret(value: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return `enc:${safeStorage.encryptString(value).toString('base64')}`
  }
  return `plain:${Buffer.from(value, 'utf8').toString('base64')}`
}

/** Расшифровать то, что вернул sealSecret. Пустая строка, если не вышло. */
export function openSecret(raw: string): string {
  try {
    if (raw.startsWith('enc:')) {
      if (!safeStorage.isEncryptionAvailable()) return ''
      return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'))
    }
    if (raw.startsWith('plain:')) return Buffer.from(raw.slice(6), 'base64').toString('utf8')
  } catch (err) {
    console.error('[secrets] decrypt failed', err)
  }
  return ''
}

export function saveApiKey(key: string): void {
  const data = load()
  if (!key.trim()) {
    delete data.apiKey
    save(data)
    return
  }
  data.apiKey = sealSecret(key.trim())
  save(data)
}

export function getApiKey(): string {
  const data = load()
  if (!data.apiKey) return ''
  return openSecret(data.apiKey)
}

export function hasApiKey(): boolean {
  return getApiKey().length > 0
}


/** Репозиторий стал публичным: токен обновлений не нужен, старый удаляем с диска. */
export function dropUpdateToken(): void {
  const data = load()
  if (!data.updateToken) return
  delete data.updateToken
  save(data)
}
