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
import { duplicateOf, normalizeFact } from './facts'
import { lessonRisk } from './lessons'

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

export interface Experience extends ExperienceDraft {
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
}

export type ExperienceErrorCode =
  | 'invalid' | 'secret' | 'link' | 'duplicate' | 'disabled' | 'untrusted'
  | 'missing' | 'conflict' | 'full' | 'encryption' | 'unreadable' | 'version' | 'storage'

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
  return lessonRisk(clean)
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
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function strings(raw: unknown, count: number, max: number): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > count) invalid()
  return Array.from(raw, item => text(item, max))
}

const fields = ['kind', 'title', 'situation', 'error', 'cause', 'attempts', 'fix', 'check', 'tags'] as const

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

/**
 * Повторная проверка при чтении диска. Связываем зашифрованное содержимое с его строкой.
 * Поддерживает безопасную миграцию старых записей (этапы 1–3) без потери данных.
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

  let confidence: number
  if (v.confidence === undefined) {
    confidence = computeExperienceConfidence({
      successes, failures, createdAt, updatedAt, lastUsedAt, lastSuccessAt,
      recentOutcomes, stalenessSignals, needsReview, restoredAt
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
    restoredAt
  }
}

export function duplicateExperience(items: Iterable<Experience>, draft: ExperienceDraft, except?: string): string | undefined {
  const subject = (v: ExperienceDraft) => v.kind === 'repair' ? v.error : v.situation
  for (const item of items) {
    if (item.id === except || item.kind !== draft.kind) continue
    if (normalizeFact(item.title) === normalizeFact(draft.title) &&
        duplicateOf([subject(item)], subject(draft)) >= 0) return item.id
  }
}
