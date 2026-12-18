import { duplicateOf, normalizeFact } from './facts'
import { lessonRisk } from './lessons'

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
  id: string
  revision: number
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  successes: number
  failures: number
  lastUsedAt: number | null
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

function strings(raw: unknown, count: number, max: number): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > count) invalid()
  return Array.from(raw, item => text(item, max))
}

const fields = ['kind', 'title', 'situation', 'error', 'cause', 'attempts', 'fix', 'check', 'tags'] as const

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

/** Повторная проверка при чтении диска. Связываем зашифрованное содержимое с его строкой. */
export function readExperience(raw: unknown, id: unknown, revision: unknown): Experience {
  const v = object(raw)
  if (typeof id !== 'string' || !/^ex-[a-f0-9]{32}$/.test(id) || id !== v.id || v.revision !== revision) invalid()
  if (!fields.every(key => Object.hasOwn(v, key))) invalid()
  const draft = experienceDraft(Object.fromEntries(fields.map(key => [key, v[key]])))
  const createdAt = integer(v.createdAt)
  const updatedAt = integer(v.updatedAt, createdAt)
  const archivedAt = v.archivedAt === null ? null : integer(v.archivedAt, createdAt)
  const lastUsedAt = v.lastUsedAt === null ? null : integer(v.lastUsedAt, createdAt)
  if ((archivedAt ?? 0) > updatedAt || (lastUsedAt ?? 0) > updatedAt) invalid()
  return {
    ...draft, id, revision: integer(revision, 1), createdAt, updatedAt, archivedAt,
    successes: integer(v.successes), failures: integer(v.failures), lastUsedAt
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
