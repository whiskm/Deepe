import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto'
import {
  experienceDuplicateIndex,
  readExperienceScope,
  EXPERIENCE_DRAFT_FIELDS,
  experienceDraft,
  ExperienceError,
  type Experience,
  type ExperienceDraft
} from '../shared/experience'
import { isUnsafeExperienceText } from '../shared/experienceLearn'
import type {
  ExperienceImportPreview,
  ExperienceImportResult,
  ExperienceImportStrategy
} from '../shared/experienceUi'
import type { ExperienceStore, ImportCardRecord, StoreContext } from './experienceStore'

const FORMAT_ID = 'deepe-experience-export'
const FORMAT_VERSION = 1
const EXPERIENCE_LIMIT = 2000
const MAX_TRANSFER_BYTES = 10 * 1024 * 1024 // 10 МБ
const MIN_PASSWORD_LEN = 6
const MAX_PASSWORD_LEN = 128
const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LEN = 32
const PREVIEW_TTL_MS = 10 * 60 * 1000
const MAX_PREVIEWS = 8

interface EncryptedEnvelope {
  format: string
  version: number
  kdf: 'scrypt'
  kdfParams: { N: number; r: number; p: number; keyLen: number }
  cipher: 'aes-256-gcm'
  salt: string
  iv: string
  tag: string
  ciphertext: string
}

interface ExportedCardRecord {
  kind: Experience['kind']
  title: string
  situation: string
  error: string
  cause: string
  attempts: string[]
  fix: string
  check: string
  tags: string[]
  scope?: string
  fromLessons?: true
  pinned?: boolean
  userEdited?: boolean
  userEditedAt?: number | null
  userEditedFields?: string[]
  archived?: boolean
  archiveReason?: string | null
}

interface ExportPayload {
  version: number
  exportedAt: number
  includeArchived: boolean
  items: ExportedCardRecord[]
}

interface CachedPreview {
  token: string
  createdAt: number
  items: ImportCardRecord[]
  warnings: string[]
}

const previewCache = new Map<string, CachedPreview>()

function prunePreviews(now = Date.now()): void {
  for (const [key, entry] of previewCache) {
    if (now - entry.createdAt > PREVIEW_TTL_MS) previewCache.delete(key)
  }
  while (previewCache.size > MAX_PREVIEWS) {
    const first = previewCache.keys().next().value
    if (first !== undefined) previewCache.delete(first)
  }
}

export function validateTransferPassword(password: string): string | null {
  if (typeof password !== 'string') return 'Укажите пароль для шифрования.'
  if (password.length < MIN_PASSWORD_LEN) return `Пароль должен содержать не менее ${MIN_PASSWORD_LEN} символов.`
  if (password.length > MAX_PASSWORD_LEN) return `Пароль слишком длинный (максимум ${MAX_PASSWORD_LEN} символов).`
  return null
}

function isUnsafeDraft(draft: ExperienceDraft): boolean {
  const fields = [draft.title, draft.situation, draft.error, draft.cause, draft.fix, draft.check, ...draft.attempts, ...draft.tags]
  return fields.some(f => f && isUnsafeExperienceText(f))
}

const DRAFT_FIELDS: ReadonlySet<string> = new Set(EXPERIENCE_DRAFT_FIELDS)

/** Оставляет только известные поля черновика: чужие значения не должны ломать чтение карточки. */
function sanitizeEditedFields(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const field of raw) {
    if (typeof field === 'string' && DRAFT_FIELDS.has(field) && !out.includes(field)) {
      out.push(field)
      if (out.length >= EXPERIENCE_DRAFT_FIELDS.length) break
    }
  }
  return out
}

/**
 * Шифрует выбранные карточки опыта в переносимый JSON-конверт (scrypt + AES-256-GCM).
 * Никогда не экспортирует ключи, пароли, чаты, историю версий или служебные логи.
 */
export function encryptExperienceExport(
  cards: Experience[],
  password: string,
  includeArchived: boolean
): { buffer: Buffer; count: number } {
  const pwErr = validateTransferPassword(password)
  if (pwErr) throw new Error(pwErr)

  const filtered = includeArchived ? cards : cards.filter(c => c.archivedAt === null)
  const items: ExportedCardRecord[] = filtered.slice(0, EXPERIENCE_LIMIT).map(c => ({
    kind: c.kind,
    title: c.title,
    situation: c.situation,
    error: c.error,
    cause: c.cause,
    attempts: [...c.attempts],
    fix: c.fix,
    check: c.check,
    tags: [...c.tags],
    ...(c.scope ? { scope: c.scope } : {}),
    ...(c.fromLessons ? { fromLessons: true as const } : {}),
    ...(c.pinned ? { pinned: true } : {}),
    ...(c.userEdited
      ? {
          userEdited: true,
          userEditedAt: c.userEditedAt,
          userEditedFields: [...c.userEditedFields]
        }
      : {}),
    ...(c.archivedAt !== null
      ? { archived: true, archiveReason: c.archiveReason }
      : {})
  }))

  const payload: ExportPayload = {
    version: FORMAT_VERSION,
    exportedAt: Date.now(),
    includeArchived,
    items
  }

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = scryptSync(password, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  const envelope: EncryptedEnvelope = {
    format: FORMAT_ID,
    version: FORMAT_VERSION,
    kdf: 'scrypt',
    kdfParams: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, keyLen: KEY_LEN },
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  }

  const buffer = Buffer.from(JSON.stringify(envelope, null, 2), 'utf8')
  if (buffer.length > MAX_TRANSFER_BYTES) throw new Error('Экспорт превышает 10 МБ. Попробуйте исключить архив.')
  return {
    buffer,
    count: items.length
  }
}

/**
 * Расшифровывает и проверяет файл экспорта без изменения базы.
 * Возвращает предпросмотр и одноразовый токен для подтверждённого импорта.
 */
export function previewExperienceImportData(
  rawBuffer: Buffer,
  password: string,
  existingCards: Experience[]
): ExperienceImportPreview {
  const fail = (error: string): ExperienceImportPreview => ({
    ok: false,
    error
  })

  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
    return fail('Файл пустой или не может быть прочитан.')
  }
  if (rawBuffer.length > MAX_TRANSFER_BYTES) {
    return fail('Файл превышает допустимый размер (10 МБ).')
  }
  const pwErr = validateTransferPassword(password)
  if (pwErr) return fail(pwErr)

  let env: Partial<EncryptedEnvelope>
  try {
    env = JSON.parse(rawBuffer.toString('utf8')) as Partial<EncryptedEnvelope>
  } catch {
    return fail('Файл повреждён или имеет неподдерживаемый формат.')
  }

  if (!env || typeof env !== 'object' || env.format !== FORMAT_ID) {
    return fail('Это не файл экспорта опыта Дипи.')
  }
  if (env.version !== FORMAT_VERSION) {
    return fail(`Неподдерживаемая версия формата экспорта (${String(env.version ?? 'неизвестна')}).`)
  }
  if (env.kdf !== 'scrypt' || env.cipher !== 'aes-256-gcm' ||
      typeof env.salt !== 'string' || typeof env.iv !== 'string' ||
      typeof env.tag !== 'string' || typeof env.ciphertext !== 'string') {
    return fail('Файл экспорта повреждён: отсутствуют параметры шифрования.')
  }

  const params = env.kdfParams
  const N = Number(params?.N ?? SCRYPT_N)
  const r = Number(params?.r ?? SCRYPT_R)
  const p = Number(params?.p ?? SCRYPT_P)
  const keyLen = Number(params?.keyLen ?? KEY_LEN)
  if (!Number.isInteger(N) || N < 1024 || N > 32768 || (N & (N - 1)) !== 0 ||
      !Number.isInteger(r) || r < 1 || r > 8 ||
      !Number.isInteger(p) || p < 1 || p > 2 ||
      keyLen !== KEY_LEN) {
    return fail('Недопустимые параметры шифрования файла.')
  }

  let plaintext: string
  try {
    const salt = Buffer.from(env.salt, 'base64')
    const iv = Buffer.from(env.iv, 'base64')
    const tag = Buffer.from(env.tag, 'base64')
    const ciphertext = Buffer.from(env.ciphertext, 'base64')
    if (salt.length < 16 || iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
      return fail('Файл экспорта повреждён.')
    }
    const key = scryptSync(password, salt, keyLen, { N, r, p })
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    plaintext = decrypted.toString('utf8')
  } catch {
    return fail('Неверный пароль или файл повреждён.')
  }

  let payload: Partial<ExportPayload>
  try {
    payload = JSON.parse(plaintext) as Partial<ExportPayload>
  } catch {
    return fail('Содержимое файла повреждено после расшифровки.')
  }

  if (!payload || typeof payload !== 'object' || payload.version !== FORMAT_VERSION || !Array.isArray(payload.items)) {
    return fail('Некорректная структура данных внутри файла.')
  }
  if (payload.items.length > EXPERIENCE_LIMIT) {
    return fail(`В файле слишком много записей (максимум ${EXPERIENCE_LIMIT}).`)
  }

  const now = Date.now()
  const index = experienceDuplicateIndex(existingCards)
  const existingById = new Map(existingCards.map(c => [c.id, c]))
  const validItems: ImportCardRecord[] = []
  const warnings: string[] = []
  let invalid = 0
  let injectionRejected = 0
  let secretRejected = 0
  let duplicates = 0
  let conflicts = 0
  let archivedCount = 0

  for (const raw of payload.items) {
    if (!raw || typeof raw !== 'object') {
      invalid++
      continue
    }
    const rec = raw as Partial<ExportedCardRecord>
    let draft: ExperienceDraft
    try {
      draft = experienceDraft({
        kind: rec.kind,
        title: rec.title,
        situation: rec.situation,
        error: rec.error,
        cause: rec.cause,
        attempts: rec.attempts,
        fix: rec.fix,
        check: rec.check,
        tags: rec.tags
      })
    } catch (err) {
      invalid++
      if (err instanceof ExperienceError && err.code === 'secret') secretRejected++
      continue
    }

    const rawTagUnsafe = Array.isArray(rec.tags) &&
      rec.tags.some(tag => typeof tag === 'string' && isUnsafeExperienceText(tag))
    if (rawTagUnsafe || isUnsafeDraft(draft)) {
      invalid++
      injectionRejected++
      continue
    }

    let scope: string | undefined
    try {
      if (rec.scope !== undefined) scope = readExperienceScope(rec.scope)
    } catch {
      invalid++
      continue
    }
    const dupId = index.find({ ...draft, scope })
    if (dupId) {
      duplicates++
      const dup = existingById.get(dupId)
      if (dup && (dup.pinned || dup.userEdited)) conflicts++
    }

    const isArchived = rec.archived === true
    if (isArchived) archivedCount++

    validItems.push({
      draft,
      scope,
      ...(rec.fromLessons === true ? { fromLessons: true as const } : {}),
      pinned: rec.pinned === true && !isArchived,
      userEdited: rec.userEdited === true,
      userEditedAt: typeof rec.userEditedAt === 'number' && Number.isFinite(rec.userEditedAt) && rec.userEditedAt > 0
        ? Math.trunc(rec.userEditedAt)
        : null,
      userEditedFields: rec.userEdited === true ? sanitizeEditedFields(rec.userEditedFields) : [],
      archivedAt: isArchived ? now : null,
      archiveReason: isArchived && typeof rec.archiveReason === 'string' ? rec.archiveReason.slice(0, 200) : null
    })
  }

  if (injectionRejected > 0) {
    warnings.push(`Отклонено ${injectionRejected} зап. с небезопасными инструкциями.`)
  }
  if (secretRejected > 0) {
    warnings.push(`Отклонено ${secretRejected} зап., содержащих секреты или пароли.`)
  }
  if (conflicts > 0) {
    warnings.push(`${conflicts} совпадающих записей защищены (закреплены или исправлены пользователем) и не будут перезаписаны.`)
  }
  if (validItems.length > 0) {
    warnings.push('Импортированные записи начнутся с нейтрального уровня доверия без подтверждённых применений.')
  }

  prunePreviews(now)
  const token = 'imp-' + randomUUID()
  previewCache.set(token, { token, createdAt: now, items: validItems, warnings })
  prunePreviews(now)

  return {
    ok: true,
    token,
    total: payload.items.length,
    toAdd: Math.max(0, validItems.length - duplicates),
    duplicates,
    conflicts,
    invalid,
    archivedCount,
    formatVersion: payload.version,
    exportedAt: typeof payload.exportedAt === 'number' ? payload.exportedAt : undefined,
    warnings
  }
}

/**
 * Выполняет транзакционный импорт по ранее проверенному токену предпросмотра.
 */
export async function confirmExperienceImportData(
  token: string,
  strategy: ExperienceImportStrategy,
  store: ExperienceStore,
  ctx: StoreContext
): Promise<ExperienceImportResult> {
  if (strategy !== 'skip' && strategy !== 'keep_both' && strategy !== 'replace_unpinned') {
    return { ok: false, error: 'Неизвестный режим импорта.' }
  }
  prunePreviews()
  const cached = previewCache.get(token)
  if (!cached) {
    return {
      ok: false,
      error: 'Срок предпросмотра истёк. Выберите файл и введите пароль повторно.'
    }
  }
  previewCache.delete(token)
  try {
    const res = await store.importBatch(ctx, cached.items, strategy)
    return {
      ok: true,
      added: res.added,
      replaced: res.replaced,
      skipped: res.skipped
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof ExperienceError && err.code === 'full'
        ? `Достигнут лимит базы опыта (${EXPERIENCE_LIMIT} записей).`
        : 'Не удалось выполнить импорт опыта.'
    }
  }
}

export function clearImportPreviewCache(): void {
  previewCache.clear()
}
