import {
  computeExperienceConfidence,
  MAX_RECENT_OUTCOMES,
  MAX_STALENESS_SIGNALS,
  SCORE_CONSTANTS,
  type ExperienceOutcomeEntry,
  type ExperienceOutcomeKind,
  type FailureCause,
  type StalenessSignal,
  type StalenessSignalKind
} from './experienceScore'
import { duplicateOf, normalizeFact, numbersOf } from './facts'

export type {
  ExperienceOutcomeEntry,
  ExperienceOutcomeKind,
  FailureCause,
  StalenessSignal,
  StalenessSignalKind
}

/** Метод, сработавший сразу, не требует придумывать ошибку и её причину. */
export interface ExperienceDraft {
  kind: 'repair' | 'success'
  title: string
  situation: string
  error: string
  cause: string
  attempts: string[]
  fix: string
  check: string
  tags: string[]
}

/** Историческая статистика предыдущей версии карточки до существенной ручной правки. */
export interface ExperiencePreviousStats {
  successes: number
  failures: number
  appliedCount: number
  confidence: number
  resetAt: number
}

/** Сводка пользовательских отзывов (хранится отдельно от автоматической оценки модели). */
export interface ExperienceUserFeedbackSummary {
  helped: number
  notHelped: number
  irrelevant: number
}

/** Зашифрованный снимок предыдущей версии карточки (ограниченная история версий). */
export interface ExperienceVersionEntry {
  versionId: string
  cardId: string
  revision: number
  savedAt: number
  by: 'user' | 'auto' | 'restore' | 'proposal'
  changedFields: string[]
  draft: ExperienceDraft
  stats: {
    successes: number
    failures: number
    appliedCount: number
    confidence: number
    lastUsedAt: number | null
    lastSuccessAt: number | null
  }
}

export interface Experience extends ExperienceDraft {
  /** Локальная привязка автоматического опыта. Путь и настройки не сохраняются. */
  scope?: string
  mergedFrom?: string[]
  id: string
  revision: number
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  successes: number
  failures: number
  lastUsedAt: number | null
  // --- Этап 4: самооценка эффективности, устаревание, обратимый архив ---
  appliedCount: number
  lastSuccessAt: number | null
  recentOutcomes: ExperienceOutcomeEntry[]
  confidence: number
  stalenessSignals: StalenessSignal[]
  needsReview: boolean
  reviewReason: string | null
  archiveReason: string | null
  replacedById: string | null
  restoredAt: number | null
  // --- Этап 5: пользовательские правки, закрепление, история версий, отзывы ---
  fromLessons?: true
  pinned: boolean
  userEdited: boolean
  userEditedAt: number | null
  userEditedFields: string[]
  previousStats: ExperiencePreviousStats | null
  /** Первая ревизия текущего способа. Старые отзывы остаются в истории. */
  feedbackSinceRevision?: number
  userFeedback: ExperienceUserFeedbackSummary
}

export type ExperienceErrorCode =
  | 'invalid' | 'secret' | 'link' | 'duplicate' | 'disabled' | 'untrusted'
  | 'missing' | 'conflict' | 'full' | 'encryption' | 'unreadable' | 'version' | 'storage' | 'pinned'

/** Ошибка не содержит исходного текста, даже если поле похоже на пароль. */
export class ExperienceError extends Error {
  constructor(readonly code: ExperienceErrorCode, readonly duplicateId?: string) {
    super(code)
  }
}

function invalid(): never {
  throw new ExperienceError('invalid')
}

function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid()
  return raw as Record<string, unknown>
}

// Проверяем до сокращения и до преобразования тегов. Убираем невидимые разделители.
const credential = /(?:api[_ -]?key|token|токен|парол[ья]|secret|passw(?:or)?d)["']?\s*[:=]|\bbearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[\w-]+|-----BEGIN [\w ]*PRIVATE KEY-----/iu
const address = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[^\s@]+@[^\s@]+\.[^\s@]+|(?:[\p{L}\d-]+\.)+(?:com|ru|рф|net|org|io|dev|ai|app|edu|gov|xyz|me|co)(?![\p{L}\d]))/iu

export function experienceRisk(clean: string): 'secret' | 'link' | undefined {
  if (credential.test(clean)) return 'secret'
  if (address.test(clean)) return 'link'
  if (/\bsk-[A-Za-z0-9_-]{16,}|\b(?:\d[ -]?){13,19}\b/i.test(clean)) return 'secret'
}

function text(value: unknown, max: number, optional = false): string {
  if (optional && value === undefined) return ''
  if (typeof value !== 'string' || value.length > 4096) invalid()
  const clean = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
  if (clean.length > max || /\p{Cc}/u.test(clean) || (!optional && !normalizeFact(clean))) invalid()
  const risk = experienceRisk(clean)
  if (risk) throw new ExperienceError(risk)
  return clean
}

/** Очистка и проверка служебного короткого текста (причины пересмотра, архивации, условия сбоя). */
export function sanitizeExperienceNote(value: unknown, max = 200): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 2048) return null
  const clean = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
  if (!clean || /\p{Cc}/u.test(clean)) return null
  if (experienceRisk(clean)) return null
  // После NFKC символ «…» занимает три позиции. Храним строку, допустимую и при чтении.
  const result = clean.length > max ? `${clean.slice(0, max - 3).replace(/[\uD800-\uDBFF]$/, '')}...` : clean
  return normalizeFact(result) ? result : null
}

function strings(raw: unknown, count: number, max: number): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > count) invalid()
  return Array.from(raw, item => text(item, max))
}

export const EXPERIENCE_DRAFT_FIELDS = ['kind', 'title', 'situation', 'error', 'cause', 'attempts', 'fix', 'check', 'tags'] as const
const fields = EXPERIENCE_DRAFT_FIELDS
const DRAFT_FIELD_SET: ReadonlySet<string> = new Set(fields)
const COSMETIC_FIELDS: ReadonlySet<string> = new Set(['title', 'tags'])

/** Список полей черновика, реально изменившихся между двумя версиями карточки. */
export function diffExperienceDraftFields(before: ExperienceDraft, after: ExperienceDraft): string[] {
  const changed: string[] = []
  if (before.kind !== after.kind) changed.push('kind')
  if (before.title !== after.title) changed.push('title')
  if (before.situation !== after.situation) changed.push('situation')
  if (before.error !== after.error) changed.push('error')
  if (before.cause !== after.cause) changed.push('cause')
  if (before.attempts.length !== after.attempts.length || before.attempts.some((a, i) => a !== after.attempts[i])) {
    changed.push('attempts')
  }
  if (before.fix !== after.fix) changed.push('fix')
  if (before.check !== after.check) changed.push('check')
  if (before.tags.length !== after.tags.length || before.tags.some((t, i) => t !== after.tags[i])) {
    changed.push('tags')
  }
  return changed
}

/** Косметическая правка (только название и/или теги) не обнуляет эффективность метода. */
export function isCosmeticExperienceEdit(changedFields: readonly string[]): boolean {
  return changedFields.length > 0 && changedFields.every(f => COSMETIC_FIELDS.has(f))
}

const STALENESS_KINDS: ReadonlySet<string> = new Set<StalenessSignalKind>([
  'repeated_failures',
  'environment_changed',
  'better_alternative',
  'contradiction',
  'version_mismatch'
])

/** Допускаются только поля описания. Версию, результаты проверок и даты контролирует ядро. */
export function experienceDraft(raw: unknown, previous?: Experience): ExperienceDraft {
  const patch = object(raw)
  const keys = Object.keys(patch)
  if (!keys.length || keys.some(k => !fields.some(f => f === k))) invalid()
  const v = { ...previous, ...patch }
  const kind = v.kind === undefined ? 'repair' : v.kind
  if (kind !== 'repair' && kind !== 'success') invalid()
  const tags = strings(v.tags, 6, 40).map(t => t.toLowerCase().replace(/^#+/, '').trim().replace(/\s+/g, '-'))
  const error = text(v.error, 300, kind === 'success')
  const cause = text(v.cause, 300, true)
  const attempts = strings(v.attempts, 5, 200)
  if (kind === 'success' && (error || cause || attempts.length)) invalid()
  return {
    kind, title: text(v.title, 100), situation: text(v.situation, 300),
    error, cause, attempts, fix: text(v.fix, 400), check: text(v.check, 200, true),
    tags: [...new Set(tags)]
  }
}

function integer(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) invalid()
  return value
}

function optionalId(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !/^ex-[a-f0-9]{32}$/.test(value)) invalid()
  return value
}

function readRecentOutcomes(raw: unknown, createdAt: number, updatedAt: number): ExperienceOutcomeEntry[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_RECENT_OUTCOMES) invalid()
  const out: ExperienceOutcomeEntry[] = []
  for (const item of raw) {
    const o = object(item)
    const at = integer(o.at, createdAt)
    if (at > updatedAt) invalid()
    const outcome = o.outcome
    if (outcome !== 'success' && outcome !== 'failure') invalid()
    const entry: ExperienceOutcomeEntry = { at, outcome }
    if (o.eventHash !== undefined) {
      if (typeof o.eventHash !== 'string' || !/^[a-f0-9]{64}$/.test(o.eventHash)) invalid()
      entry.eventHash = o.eventHash
    }
    if (o.condition !== undefined) {
      const clean = text(o.condition, 200, true)
      if (clean) entry.condition = clean
    }
    out.push(entry)
  }
  return out
}

function readStalenessSignals(raw: unknown, createdAt: number, updatedAt: number): StalenessSignal[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_STALENESS_SIGNALS) invalid()
  const out: StalenessSignal[] = []
  for (const item of raw) {
    const o = object(item)
    if (typeof o.kind !== 'string' || !STALENESS_KINDS.has(o.kind)) invalid()
    const detectedAt = integer(o.detectedAt, createdAt)
    if (detectedAt > updatedAt) invalid()
    const signal: StalenessSignal = { kind: o.kind as StalenessSignalKind, detectedAt }
    if (o.detail !== undefined) {
      const clean = text(o.detail, 200, true)
      if (clean) signal.detail = clean
    }
    if (o.relatedId !== undefined) {
      const rel = optionalId(o.relatedId)
      if (rel) signal.relatedId = rel
    }
    out.push(signal)
  }
  return out
}

function readPreviousStats(raw: unknown, createdAt: number, updatedAt: number): ExperiencePreviousStats | null {
  if (raw === undefined || raw === null) return null
  const o = object(raw)
  const successes = integer(o.successes)
  const failures = integer(o.failures)
  const appliedCount = integer(o.appliedCount, successes + failures)
  const resetAt = integer(o.resetAt, createdAt)
  if (resetAt > updatedAt) invalid()
  if (typeof o.confidence !== 'number' || !Number.isFinite(o.confidence) ||
      o.confidence < SCORE_CONSTANTS.MIN_CONFIDENCE - 0.001 ||
      o.confidence > SCORE_CONSTANTS.MAX_CONFIDENCE + 0.001) {
    invalid()
  }
  return { successes, failures, appliedCount, confidence: o.confidence, resetAt }
}

function readUserFeedback(raw: unknown): ExperienceUserFeedbackSummary {
  if (raw === undefined || raw === null) return { helped: 0, notHelped: 0, irrelevant: 0 }
  const o = object(raw)
  return {
    helped: integer(o.helped),
    notHelped: integer(o.notHelped),
    irrelevant: integer(o.irrelevant)
  }
}

function readUserEditedFields(raw: unknown): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > fields.length) invalid()
  const out: string[] = []
  for (const f of raw) {
    if (typeof f !== 'string' || !DRAFT_FIELD_SET.has(f)) invalid()
    if (!out.includes(f)) out.push(f)
  }
  return out
}

/**
 * Повторная проверка при чтении диска. Связываем зашифрованное содержимое с его строкой.
 * Поддерживает безопасную миграцию старых записей (этапы 1–4) без потери данных.
 */
export function readExperience(raw: unknown, id: unknown, revision: unknown): Experience {
  const v = object(raw)
  if (typeof id !== 'string' || !/^ex-[a-f0-9]{32}$/.test(id) || id !== v.id || v.revision !== revision) invalid()
  if (!fields.every(key => Object.hasOwn(v, key))) invalid()
  const draft = experienceDraft(Object.fromEntries(fields.map(key => [key, v[key]])))
  const mergedFrom = v.mergedFrom
  if (mergedFrom !== undefined && (!Array.isArray(mergedFrom) || mergedFrom.length > 2000 ||
      mergedFrom.some(x => typeof x !== 'string' || !/^ex-[a-f0-9]{32}$/.test(x) || x === id))) invalid()
  const createdAt = integer(v.createdAt)
  const updatedAt = integer(v.updatedAt, createdAt)
  const archivedAt = v.archivedAt === null ? null : integer(v.archivedAt, createdAt)
  const lastUsedAt = v.lastUsedAt === null ? null : integer(v.lastUsedAt, createdAt)
  if ((archivedAt ?? 0) > updatedAt || (lastUsedAt ?? 0) > updatedAt) invalid()
  const successes = integer(v.successes)
  const failures = integer(v.failures)

  // Поля этапа 4: для старых записей аккуратно восстанавливаются по существующей статистике.
  const appliedCount = v.appliedCount === undefined
    ? successes + failures
    : integer(v.appliedCount, successes + failures)
  const lastSuccessAt = v.lastSuccessAt === undefined
    ? (successes > 0 ? lastUsedAt : null)
    : (v.lastSuccessAt === null ? null : integer(v.lastSuccessAt, createdAt))
  if ((lastSuccessAt ?? 0) > updatedAt) invalid()
  const recentOutcomes = readRecentOutcomes(v.recentOutcomes, createdAt, updatedAt)
  const stalenessSignals = readStalenessSignals(v.stalenessSignals, createdAt, updatedAt)
  const needsReview = v.needsReview === undefined
    ? false
    : (typeof v.needsReview === 'boolean' ? v.needsReview : invalid())
  const reviewReason = v.reviewReason === undefined || v.reviewReason === null
    ? null
    : text(v.reviewReason, 200)
  const archiveReason = v.archiveReason === undefined || v.archiveReason === null
    ? null
    : text(v.archiveReason, 200)
  const replacedById = optionalId(v.replacedById)
  const restoredAt = v.restoredAt === undefined || v.restoredAt === null
    ? null
    : integer(v.restoredAt, createdAt)
  if ((restoredAt ?? 0) > updatedAt) invalid()

  // Поля этапа 5: безопасно восстанавливаются по умолчанию для записей этапов 1–4.
  const pinned = v.pinned === undefined
    ? false
    : (typeof v.pinned === 'boolean' ? v.pinned : invalid())
  const userEdited = v.userEdited === undefined
    ? false
    : (typeof v.userEdited === 'boolean' ? v.userEdited : invalid())
  const userEditedAt = v.userEditedAt === undefined || v.userEditedAt === null
    ? null
    : integer(v.userEditedAt, createdAt)
  if ((userEditedAt ?? 0) > updatedAt) invalid()
  const userEditedFields = readUserEditedFields(v.userEditedFields)
  const previousStats = readPreviousStats(v.previousStats, createdAt, updatedAt)
  const userFeedback = readUserFeedback(v.userFeedback)

  let confidence: number
  if (v.confidence === undefined) {
    confidence = computeExperienceConfidence({
      successes, failures, createdAt, updatedAt, lastUsedAt, lastSuccessAt,
      recentOutcomes, stalenessSignals, needsReview, restoredAt, userFeedback
    })
  } else {
    if (typeof v.confidence !== 'number' || !Number.isFinite(v.confidence) ||
        v.confidence < SCORE_CONSTANTS.MIN_CONFIDENCE - 0.001 ||
        v.confidence > SCORE_CONSTANTS.MAX_CONFIDENCE + 0.001) {
      invalid()
    }
    confidence = v.confidence
  }

  return {
    ...draft,
    id,
    revision: integer(revision, 1),
    ...(mergedFrom ? { mergedFrom } : {}),
    ...(v.scope === undefined ? {} : { scope: readExperienceScope(v.scope) }),
    createdAt,
    updatedAt,
    archivedAt,
    successes,
    failures,
    lastUsedAt,
    appliedCount,
    lastSuccessAt,
    recentOutcomes,
    confidence,
    stalenessSignals,
    needsReview,
    reviewReason,
    archiveReason,
    replacedById,
    restoredAt,
    ...(v.fromLessons === true ? { fromLessons: true } : {}),
    pinned,
    userEdited,
    userEditedAt,
    userEditedFields,
    previousStats,
    ...(v.feedbackSinceRevision === undefined ? {} : { feedbackSinceRevision: integer(v.feedbackSinceRevision, 1) }),
    userFeedback
  }
}

export function readExperienceScope(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid()
  return value
}

/** Предварительный отбор при массовом импорте. Точное сравнение остаётся в duplicateExperience. */
export function experienceDuplicateIndex(items: Iterable<Experience>) {
  const buckets = new Map<string, Map<string, Experience>>()
  const key = (c: ExperienceDraft & Pick<Experience, 'scope'>) =>
    JSON.stringify([c.scope, c.kind, normalizeFact(c.title), numbersOf(c.kind === 'repair' ? c.error : c.situation)])
  function add(c: Experience): void {
    const k = key(c)
    let bucket = buckets.get(k)
    if (!bucket) buckets.set(k, bucket = new Map())
    bucket.set(c.id, c)
  }
  for (const item of items) add(item)
  return { add, find: (draft: ExperienceDraft & Pick<Experience, 'scope'>) => duplicateExperience(buckets.get(key(draft))?.values() ?? [], draft) }
}

// Явное имя проекта важнее совпадения CLI или текста ошибки.
export function namedProject(text: string): string | undefined {
  const names = new Set<string>()
  const pattern = /(?<![\p{L}\d_])(?:проект(?:а|е|у|ом)?|project)\s+[`"«“]?([\p{L}][\p{L}\d_-]{0,47}(?:\.[\p{L}\d_-]+)*)(?![\p{L}\d_/-])/giu
  for (const m of text.slice(0, 4096).matchAll(pattern)) {
    const name = m[1]
    if (!/^[a-zA-ZА-ЯЁ]/u.test(name) || /^(?:on|in|with|for|using|build|test|через|для|на|из|под|по|и|в|с)$/iu.test(name)) continue
    names.add(name.toLowerCase())
  }
  return names.size === 1 ? [...names][0] : undefined
}

export function duplicateExperience(items: Iterable<Experience>, draft: ExperienceDraft & Pick<Experience, 'scope'>, except?: string): string | undefined {
  const project = namedProject(draft.situation) ?? namedProject(draft.title)
  const subject = (v: ExperienceDraft) => v.kind === 'repair' ? v.error : v.situation
  for (const item of items) {
    if (item.id === except || item.kind !== draft.kind || item.scope !== draft.scope) continue
    if (project) {
      const other = namedProject(item.situation) ?? namedProject(item.title)
      if (other && other !== project) continue
    }
    if (normalizeFact(item.title) === normalizeFact(draft.title) &&
        duplicateOf([subject(item)], subject(draft)) >= 0) return item.id
  }
}
