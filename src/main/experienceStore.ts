import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  diffExperienceDraftFields,
  duplicateExperience,
  experienceDuplicateIndex,
  readExperienceScope,
  EXPERIENCE_DRAFT_FIELDS,
  experienceDraft,
  ExperienceError,
  isCosmeticExperienceEdit,
  readExperience,
  sanitizeExperienceNote,
  type Experience,
  type ExperienceDraft,
  type ExperienceOutcomeEntry,
  type ExperienceOutcomeKind,
  type ExperiencePreviousStats,
  type ExperienceUserFeedbackSummary,
  type ExperienceVersionEntry,
  type StalenessSignal
} from '../shared/experience'
import {
  computeExperienceConfidence,
  countFailuresSince,
  countRecentFailures,
  countTrailingOutcomes,
  MAX_RECENT_OUTCOMES,
  MAX_STALENESS_SIGNALS,
  SCORE_CONSTANTS
} from '../shared/experienceScore'
import { searchExperience, type ExperienceQuery } from '../shared/experienceSearch'
import type {
  ExperienceDailyBucket,
  ExperienceFeedbackInput,
  ExperienceImportStrategy,
  ExperienceUserFeedbackEntry
} from '../shared/experienceUi'
import { hasUntrustedExperienceSources } from '../shared/experienceLearn'
import type { ToolContext } from './deepseekWeb'

interface StoreOptions {
  filename: () => string
  enabled: () => boolean
  available: () => Promise<boolean>
  encrypt: (plain: string) => Promise<Buffer>
  decrypt: (encrypted: Buffer) => Promise<string>
}

export type StoreContext = Pick<ToolContext, 'sources'>

export interface RecordOutcomeInput {
  id: string
  revision: number
  outcome: ExperienceOutcomeKind
  eventKey: string
  turnKey?: string
  condition?: string
  at?: number
}

export interface RecordOutcomeResult {
  status: 'recorded' | 'duplicate_event' | 'conflict' | 'missing' | 'archived'
  item?: Experience
}

export interface ReviewCardUpdateInput {
  id: string
  revision: number
  stalenessSignals: StalenessSignal[]
  needsReview: boolean
  reviewReason: string | null
  archive?: {
    reason: string
    replacedById?: string | null
  }
  at?: number
}

export interface ReviewCardUpdateResult {
  status: 'updated' | 'archived' | 'conflict' | 'missing' | 'already_archived'
  item?: Experience
}

export interface MergeCardsInput {
  targetId: string
  targetRevision: number
  sourceId: string
  sourceRevision: number
  mergedDraft: ExperienceDraft
  at?: number
}

export interface MergeCardsResult {
  target: Experience
  archivedSource: Experience
}

export interface ImportCardRecord {
  draft: ExperienceDraft
  scope?: string
  fromLessons?: true
  pinned?: boolean
  userEdited?: boolean
  userEditedAt?: number | null
  userEditedFields?: string[]
  archivedAt?: number | null
  archiveReason?: string | null
  createdAt?: number
}

export interface ImportBatchResult {
  added: number
  replaced: number
  skipped: number
}

export interface DailyStatDelta {
  created?: number
  applied?: number
  helped?: number
  failed?: number
  uncertain?: number
  reviews?: number
  costUsd?: number
}

export const MAX_RECORDS = 2000
const MAX_APPLIED_EVENTS = 5000
const MAX_VERSIONS_PER_CARD = 8
const MAX_FEEDBACK_ROWS = 5000
const MAX_DAILY_BUCKETS = 365
const MAX_META_BYTES = 512 * 1024
const META_KEY_DAILY_STATS = 'daily_stats'

function hashEventKey(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

export function localDateKey(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function draftOf(item: Experience): ExperienceDraft {
  return {
    kind: item.kind,
    title: item.title,
    situation: item.situation,
    error: item.error,
    cause: item.cause,
    attempts: [...item.attempts],
    fix: item.fix,
    check: item.check,
    tags: [...item.tags]
  }
}

const DRAFT_FIELD_SET: ReadonlySet<string> = new Set(EXPERIENCE_DRAFT_FIELDS)

/** Импортированные поля правок проверяются так же строго, как при чтении карточки с диска. */
function sanitizeEditedFields(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const field of raw) {
    if (typeof field === 'string' && DRAFT_FIELD_SET.has(field) && !out.includes(field)) {
      out.push(field)
      if (out.length >= EXPERIENCE_DRAFT_FIELDS.length) break
    }
  }
  return out
}

function dailyCounter(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

const FEEDBACK_REVIEW_REASON = 'Расхождение между автоматической оценкой и отзывом пользователя'

function makeVersionSnapshot(
  item: Experience,
  by: ExperienceVersionEntry['by'],
  changedFields: string[],
  savedAt: number
): ExperienceVersionEntry {
  return {
    versionId: 'ver-' + randomUUID().replaceAll('-', '').slice(0, 16),
    cardId: item.id,
    revision: item.revision,
    savedAt,
    by,
    changedFields: [...changedFields],
    draft: draftOf(item),
    stats: {
      successes: item.successes,
      failures: item.failures,
      appliedCount: item.appliedCount,
      confidence: item.confidence,
      lastUsedAt: item.lastUsedAt,
      lastSuccessAt: item.lastSuccessAt
    }
  }
}

function trusted(ctx: StoreContext): void {
  let sources
  try {
    sources = ctx?.sources?.()
  } catch {
    throw new ExperienceError('untrusted')
  }
  if (!sources || hasUntrustedExperienceSources(sources)) {
    throw new ExperienceError('untrusted')
  }
}

function open(filename: string): DatabaseSync {
  mkdirSync(dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON')
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (version === 0) {
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) throw new ExperienceError('version')
      db.exec('BEGIN IMMEDIATE; CREATE TABLE experience (' +
        'id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body BLOB NOT NULL) STRICT; ' +
        'PRAGMA user_version = 1; COMMIT')
    } else if (version !== 1) {
      throw new ExperienceError('version')
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name))
}

function ensureAppliedEventsTable(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS experience_applied_events (' +
    'event_key TEXT PRIMARY KEY, card_id TEXT NOT NULL, recorded_at INTEGER NOT NULL) STRICT'
  )
}

function ensureMetaTable(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS experience_meta (' +
    'key TEXT PRIMARY KEY, body BLOB NOT NULL) STRICT'
  )
}

function ensureVersionsTable(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS experience_versions (' +
    'version_id TEXT PRIMARY KEY, card_id TEXT NOT NULL, saved_at INTEGER NOT NULL, body BLOB NOT NULL) STRICT'
  )
}

function ensureFeedbackTable(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS experience_feedback (' +
    'feedback_key TEXT PRIMARY KEY, card_id TEXT NOT NULL, updated_at INTEGER NOT NULL, body BLOB NOT NULL) STRICT'
  )
}

function dataVersion(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA data_version').get()?.data_version)
}

function sanitizeSignals(signals: readonly StalenessSignal[], createdAt: number, now: number): StalenessSignal[] {
  const seen = new Map<StalenessSignal['kind'], StalenessSignal>()
  for (const s of signals) {
    const detectedAt = Math.min(now, Math.max(createdAt, Math.trunc(s.detectedAt || now)))
    const detail = sanitizeExperienceNote(s.detail, 200) ?? undefined
    const relatedId = s.relatedId && /^ex-[a-f0-9]{32}$/.test(s.relatedId) ? s.relatedId : undefined
    seen.set(s.kind, {
      kind: s.kind,
      detectedAt,
      ...(detail ? { detail } : {}),
      ...(relatedId ? { relatedId } : {})
    })
  }
  return [...seen.values()].slice(0, MAX_STALENESS_SIGNALS)
}

/**
 * Один экземпляр на профиль в главном процессе. Очередь охватывает и асинхронное шифрование,
 * а транзакция удерживает блокировку только на время записи. Текст не попадает в SQL и журнал.
 */
export class ExperienceStore {
  private db?: DatabaseSync
  private cache?: Map<string, Experience>
  private version = -1
  private pending = Promise.resolve()
  private generation = 0
  // Только отзывы могут прийти раньше фоновой оценки без изменения самого способа.
  // Любая другая запись создаёт новый объект и тем самым завершает цепочку.
  private readonly feedbackBase = new WeakMap<Experience, number>()

  /** Отозвать подсказки уже начатого хода после правки, удаления или закрытия базы. */
  private replaceCache(items?: Map<string, Experience>): void {
    this.generation++
    this.cache = items
  }

  constructor(private readonly options: StoreOptions) {}

  private queue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.pending.then(run)
    this.pending = result.then(() => {}, () => {})
    return result
  }

  close(): Promise<void> {
    return this.queue(async () => {
      this.db?.close()
      this.db = undefined
      this.replaceCache()
    })
  }

  private guard(): void {
    if (!this.options.enabled()) {
      this.replaceCache()
      throw new ExperienceError('disabled')
    }
  }

  private async load(db: DatabaseSync): Promise<Map<string, Experience>> {
    const version = dataVersion(db)
    if (this.cache && this.version === version) return this.cache
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 1) throw new ExperienceError('version')
    const items = new Map<string, Experience>()
    const rows = db.prepare('SELECT id, revision, body FROM experience LIMIT ?').all(MAX_RECORDS + 1)
    if (rows.length > MAX_RECORDS) throw new ExperienceError('full')
    try {
      for (const row of rows) {
        if (!(row.body instanceof Uint8Array)) throw new ExperienceError('unreadable')
        const raw = await this.options.decrypt(Buffer.from(row.body))
        const item = readExperience(JSON.parse(raw), row.id, row.revision)
        items.set(item.id, item)
      }
    } catch {
      // Ни повреждённый архив, ни профиль с другим ключом нельзя считать пустыми.
      throw new ExperienceError('unreadable')
    }
    if (version !== dataVersion(db)) throw new ExperienceError('conflict')
    this.version = version
    this.replaceCache(items)
    return items
  }

  private access<T>(run: (db: DatabaseSync, items: Map<string, Experience>) => Promise<T> | T,
    check?: () => void): Promise<T> {
    return this.queue(async () => {
      try {
        this.guard()
        check?.()
        if (!await this.options.available()) {
          this.replaceCache()
          throw new ExperienceError('encryption')
        }
        const db = this.db ??= open(this.options.filename())
        const items = await this.load(db)
        this.guard()
        return structuredClone(await run(db, items))
      } catch (error) {
        if (error instanceof ExperienceError) throw error
        throw new ExperienceError('storage')
      }
    })
  }

  /** Есть ли уже созданный файл базы (чтобы фоновые проверки не создавали пустой файл). */
  hasDatabase(): boolean {
    return Boolean(this.db) || existsSync(this.options.filename())
  }

  /** Проверка до платного запроса, в том числе перед самой первой записью. */
  async canEncrypt(): Promise<boolean> {
    return this.options.enabled() && await this.options.available()
  }

  /** Поиск не создаёт пустую базу и не копирует расшифрованный архив целиком. */
  async search(options: ExperienceQuery): Promise<{ items: Experience[]; current: () => boolean }> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) return { items: [], current: () => false }
    const result = await this.access((_, items) => ({
      items: searchExperience(items.values(), options),
      generation: this.generation
    }))
    return {
      items: result.items,
      current: () => {
        if (!this.db || result.generation !== this.generation || !this.options.enabled()) return false
        try {
          return dataVersion(this.db) === this.version
        } catch {
          return false
        }
      }
    }
  }

  async get(id: string): Promise<Experience | undefined> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) {
      this.guard()
      if (!await this.options.available()) throw new ExperienceError('encryption')
      return undefined
    }
    return this.access((_, items) => items.get(id))
  }

  async getMany(ids: readonly string[]): Promise<Record<string, Experience | null>> {
    const out: Record<string, Experience | null> = {}
    if (!ids.length) return out
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) {
      for (const id of ids) out[id] = null
      return out
    }
    return this.access((_, items) => {
      for (const id of ids) out[id] = items.get(id) ?? null
      return out
    })
  }

  async list(archived = false): Promise<Experience[]> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) {
      this.guard()
      if (!await this.options.available()) throw new ExperienceError('encryption')
      return []
    }
    return this.access((_, items) => [...items.values()]
      .filter(item => (item.archivedAt !== null) === archived)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)))
  }

  async listAll(): Promise<Experience[]> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) {
      this.guard()
      if (!await this.options.available()) throw new ExperienceError('encryption')
      return []
    }
    return this.access((_, items) => [...items.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)))
  }

  private change<T extends Experience | null>(ctx: StoreContext, target: { id: string; revision: number } | null,
    edit: (before: Experience | undefined, now: number) => T): Promise<T> {
    return this.access(async (db, items) => {
      const before = target ? items.get(target.id) : undefined
      if (target && !before) throw new ExperienceError('missing')
      if (before && before.revision !== target?.revision) throw new ExperienceError('conflict')
      const next = edit(before, Math.max(Date.now(), before?.updatedAt ?? 0))
      let body: Buffer | undefined
      if (next) {
        const duplicate = duplicateExperience(items.values(), next, before?.id)
        if (duplicate) throw new ExperienceError('duplicate', duplicate)
        if (!before && items.size >= MAX_RECORDS) throw new ExperienceError('full')
        try {
          body = await this.options.encrypt(JSON.stringify(next))
          if (!body.length) throw new ExperienceError('encryption')
        } catch {
          throw new ExperienceError('encryption')
        }
      }
      // Настройки и источники могли измениться, пока системное хранилище работало.
      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        let changes = 0
        if (next && body) {
          if (before) {
            changes = Number(db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
              .run(next.revision, body, next.id, before.revision).changes)
          } else {
            changes = Number(db.prepare('INSERT INTO experience (id, revision, body) VALUES (?, ?, ?)')
              .run(next.id, next.revision, body).changes)
          }
        } else if (before) {
          changes = Number(db.prepare('DELETE FROM experience WHERE id = ? AND revision = ?')
            .run(before.id, before.revision).changes)
          if (changes === 1) {
            // Окончательное удаление стирает историю версий, события и отзывы карточки (secure_delete = ON).
            if (tableExists(db, 'experience_versions')) {
              db.prepare('DELETE FROM experience_versions WHERE card_id = ?').run(before.id)
            }
            if (tableExists(db, 'experience_applied_events')) {
              db.prepare('DELETE FROM experience_applied_events WHERE card_id = ?').run(before.id)
            }
            if (tableExists(db, 'experience_feedback')) {
              db.prepare('DELETE FROM experience_feedback WHERE card_id = ?').run(before.id)
            }
          }
        }
        if (changes !== 1) throw new ExperienceError('conflict')
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
      this.generation++
      if (next) items.set(next.id, next)
      else if (before) items.delete(before.id)
      return next
    }, () => trusted(ctx))
  }

  add(ctx: StoreContext, raw: unknown, scope?: string): Promise<Experience> {
    return this.change(ctx, null, (_, now) => ({
      ...experienceDraft(raw),
      ...(scope === undefined ? {} : { scope: readExperienceScope(scope) }),
      id: 'ex-' + randomUUID().replaceAll('-', ''),
      revision: 1,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      successes: 0,
      failures: 0,
      lastUsedAt: null,
      appliedCount: 0,
      lastSuccessAt: null,
      recentOutcomes: [],
      confidence: SCORE_CONSTANTS.PRIOR_MEAN,
      stalenessSignals: [],
      needsReview: false,
      reviewReason: null,
      archiveReason: null,
      replacedById: null,
      restoredAt: null,
      pinned: false,
      userEdited: false,
      userEditedAt: null,
      userEditedFields: [],
      previousStats: null,
      userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 }
    }))
  }

  update(ctx: StoreContext, id: string, revision: number, patch: unknown): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => ({
      ...before!,
      ...experienceDraft(patch, before),
      revision: revision + 1,
      updatedAt: now,
      feedbackSinceRevision: revision + 1,
      userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 },
      // Подтверждения старого решения не переносим на изменённый текст.
      successes: 0,
      failures: 0,
      lastUsedAt: null,
      appliedCount: 0,
      lastSuccessAt: null,
      recentOutcomes: [],
      confidence: SCORE_CONSTANTS.PRIOR_MEAN,
      stalenessSignals: [],
      needsReview: false,
      reviewReason: null
    }))
  }

  /**
   * Пользовательская правка карточки с зашифрованной историей версий.
   * Косметические правки (название/теги) сохраняют статистику; существенные сбрасывают
   * текущую статистику в previousStats и оцениваются заново.
   */
  userEdit(ctx: StoreContext, id: string, revision: number, patch: unknown): Promise<Experience> {
    return this.editWithHistory(ctx, id, revision, patch, 'user')
  }

  reviseLearnedMethod(ctx: StoreContext, id: string, revision: number, patch: ExperienceDraft): Promise<Experience> {
    return this.editWithHistory(ctx, id, revision, patch, 'auto')
  }

  private editWithHistory(ctx: StoreContext, id: string, revision: number, patch: unknown,
    author: 'user' | 'auto'): Promise<Experience> {
    return this.access(async (db, items) => {
      const before = items.get(id)
      if (!before) throw new ExperienceError('missing')
      if (before.revision !== revision) throw new ExperienceError('conflict')

      if (author === 'auto' && (before.userEdited || before.pinned || before.archivedAt !== null)) {
        throw new ExperienceError('conflict')
      }
      const nextDraft = experienceDraft(patch, before)
      const changedFields = diffExperienceDraftFields(before, nextDraft)
      if (changedFields.length === 0) return before

      const duplicate = duplicateExperience(items.values(), { ...nextDraft, scope: before.scope }, before.id)
      if (duplicate) throw new ExperienceError('duplicate', duplicate)

      const now = Math.max(Date.now(), before.updatedAt)
      const cosmetic = isCosmeticExperienceEdit(changedFields)
      const previousStats: ExperiencePreviousStats | null = cosmetic
        ? before.previousStats
        : (before.appliedCount > 0 || before.successes > 0 || before.failures > 0
            ? {
                successes: before.successes,
                failures: before.failures,
                appliedCount: before.appliedCount,
                confidence: before.confidence,
                resetAt: now
              }
            : before.previousStats)

      const next: Experience = {
        ...before,
        ...nextDraft,
        revision: before.revision + 1,
        updatedAt: now,
        ...(author === 'user' ? { userEdited: true, userEditedAt: now, userEditedFields: changedFields } : {}),
        previousStats,
        ...(cosmetic
          ? {}
          : {
              feedbackSinceRevision: before.revision + 1,
              userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 },
              successes: 0,
              failures: 0,
              lastUsedAt: null,
              appliedCount: 0,
              lastSuccessAt: null,
              recentOutcomes: [],
              stalenessSignals: [],
              needsReview: false,
              reviewReason: null
            })
      }
      next.confidence = cosmetic
        ? before.confidence
        : computeExperienceConfidence(next, now)

      const versionEntry = makeVersionSnapshot(before, author, changedFields, now)

      let body: Buffer
      let versionBody: Buffer
      try {
        body = await this.options.encrypt(JSON.stringify(next))
        versionBody = await this.options.encrypt(JSON.stringify(versionEntry))
        if (!body.length || !versionBody.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        ensureVersionsTable(db)
        const changes = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(next.revision, body, next.id, before.revision).changes
        )
        if (changes !== 1) throw new ExperienceError('conflict')

        db.prepare('INSERT INTO experience_versions (version_id, card_id, saved_at, body) VALUES (?, ?, ?, ?)')
          .run(versionEntry.versionId, next.id, now, versionBody)

        // Ограничиваем историю версий на карточку.
        const count = Number(
          db.prepare('SELECT COUNT(*) AS count FROM experience_versions WHERE card_id = ?').get(next.id)?.count ?? 0
        )
        if (count > MAX_VERSIONS_PER_CARD) {
          db.prepare(
            'DELETE FROM experience_versions WHERE version_id IN (' +
            'SELECT version_id FROM experience_versions WHERE card_id = ? ORDER BY saved_at ASC LIMIT ?)'
          ).run(next.id, count - MAX_VERSIONS_PER_CARD)
        }
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      items.set(next.id, next)
      return next
    }, () => trusted(ctx))
  }

  /** Прочитать зашифрованную историю версий карточки (от новых к старым). */
  async listVersions(cardId: string): Promise<ExperienceVersionEntry[]> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) return []
    return this.access(async (db) => {
      if (!tableExists(db, 'experience_versions')) return []
      const rows = db.prepare(
        'SELECT version_id, body FROM experience_versions WHERE card_id = ? ORDER BY saved_at DESC, rowid DESC LIMIT ?'
      ).all(cardId, MAX_VERSIONS_PER_CARD)
      const out: ExperienceVersionEntry[] = []
      for (const row of rows) {
        if (!(row.body instanceof Uint8Array)) continue
        try {
          const raw = await this.options.decrypt(Buffer.from(row.body))
          const parsed = JSON.parse(raw) as ExperienceVersionEntry
          if (parsed && parsed.cardId === cardId && parsed.versionId === row.version_id) {
            out.push(parsed)
          }
        } catch {
          throw new ExperienceError('unreadable')
        }
      }
      return out
    })
  }

  /** Восстановить предыдущую сохранённую версию карточки (с сохранением текущей в историю). */
  restoreVersion(ctx: StoreContext, cardId: string, revision: number, versionId: string): Promise<Experience> {
    return this.access(async (db, items) => {
      const before = items.get(cardId)
      if (!before) throw new ExperienceError('missing')
      if (before.revision !== revision) throw new ExperienceError('conflict')
      if (!tableExists(db, 'experience_versions')) throw new ExperienceError('missing')

      const row = db.prepare(
        'SELECT body FROM experience_versions WHERE version_id = ? AND card_id = ?'
      ).get(versionId, cardId)
      if (!row || !(row.body instanceof Uint8Array)) throw new ExperienceError('missing')

      let targetVersion: ExperienceVersionEntry
      try {
        targetVersion = JSON.parse(await this.options.decrypt(Buffer.from(row.body))) as ExperienceVersionEntry
      } catch {
        throw new ExperienceError('unreadable')
      }
      const versionStats = targetVersion?.stats
      const statInt = (value: unknown): value is number =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      const statTime = (value: unknown): boolean => value === null || statInt(value)
      if (!targetVersion || typeof targetVersion !== 'object' || targetVersion.cardId !== cardId ||
          !versionStats || typeof versionStats !== 'object' ||
          !statInt(versionStats.successes) || !statInt(versionStats.failures) ||
          !statInt(versionStats.appliedCount) ||
          versionStats.appliedCount < versionStats.successes + versionStats.failures ||
          !statTime(versionStats.lastUsedAt) || !statTime(versionStats.lastSuccessAt) ||
          typeof versionStats.confidence !== 'number' || !Number.isFinite(versionStats.confidence) ||
          versionStats.confidence < SCORE_CONSTANTS.MIN_CONFIDENCE - 0.001 ||
          versionStats.confidence > SCORE_CONSTANTS.MAX_CONFIDENCE + 0.001) {
        throw new ExperienceError('unreadable')
      }

      const restoredDraft = experienceDraft(targetVersion.draft)
      const duplicate = duplicateExperience(items.values(), { ...restoredDraft, scope: before.scope }, before.id)
      if (duplicate) throw new ExperienceError('duplicate', duplicate)

      const now = Math.max(Date.now(), before.updatedAt)
      const changedFields = diffExperienceDraftFields(before, restoredDraft)
      const cosmetic = isCosmeticExperienceEdit(changedFields)
      const currentSnapshot = makeVersionSnapshot(before, 'restore', changedFields, now)
      const previousStats: ExperiencePreviousStats | null = cosmetic
        ? before.previousStats
        : (before.appliedCount > 0 || before.successes > 0 || before.failures > 0
            ? {
                successes: before.successes,
                failures: before.failures,
                appliedCount: before.appliedCount,
                confidence: before.confidence,
                resetAt: now
              }
            : before.previousStats)

      const next: Experience = {
        ...before,
        ...restoredDraft,
        revision: before.revision + 1,
        updatedAt: now,
        userEdited: true,
        userEditedAt: now,
        userEditedFields: changedFields.length ? changedFields : before.userEditedFields,
        previousStats,
        ...(cosmetic
          ? {}
          : {
              feedbackSinceRevision: before.revision + 1,
              userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 },
              successes: targetVersion.stats.successes,
              failures: targetVersion.stats.failures,
              appliedCount: targetVersion.stats.appliedCount,
              lastUsedAt: targetVersion.stats.lastUsedAt,
              lastSuccessAt: targetVersion.stats.lastSuccessAt,
              recentOutcomes: [],
              stalenessSignals: [],
              needsReview: false,
              reviewReason: null
            })
      }
      next.confidence = computeExperienceConfidence(next, now)

      let body: Buffer
      let snapBody: Buffer
      try {
        body = await this.options.encrypt(JSON.stringify(next))
        snapBody = await this.options.encrypt(JSON.stringify(currentSnapshot))
        if (!body.length || !snapBody.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        const changes = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(next.revision, body, next.id, before.revision).changes
        )
        if (changes !== 1) throw new ExperienceError('conflict')

        db.prepare('INSERT INTO experience_versions (version_id, card_id, saved_at, body) VALUES (?, ?, ?, ?)')
          .run(currentSnapshot.versionId, next.id, now, snapBody)

        const count = Number(
          db.prepare('SELECT COUNT(*) AS count FROM experience_versions WHERE card_id = ?').get(next.id)?.count ?? 0
        )
        if (count > MAX_VERSIONS_PER_CARD) {
          db.prepare(
            'DELETE FROM experience_versions WHERE version_id IN (' +
            'SELECT version_id FROM experience_versions WHERE card_id = ? ORDER BY saved_at ASC LIMIT ?)'
          ).run(next.id, count - MAX_VERSIONS_PER_CARD)
        }
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      items.set(next.id, next)
      return next
    }, () => trusted(ctx))
  }

  /** Закрепить или открепить активную карточку. Закрепление не повышает доверие. */
  setPinned(ctx: StoreContext, id: string, revision: number, pinned: boolean): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => {
      if (pinned && before!.archivedAt !== null) throw new ExperienceError('conflict')
      return {
        ...before!,
        revision: revision + 1,
        updatedAt: now,
        pinned
      }
    })
  }

  archive(
    ctx: StoreContext,
    id: string,
    revision: number,
    archived: boolean,
    meta?: { reason?: string; replacedById?: string | null }
  ): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => {
      if (archived) {
        if (before!.pinned) throw new ExperienceError('pinned')
        const archiveReason = sanitizeExperienceNote(meta?.reason, 200) ?? 'Архивировано пользователем'
        const replacedById = meta?.replacedById && /^ex-[a-f0-9]{32}$/.test(meta.replacedById)
          ? meta.replacedById
          : before!.replacedById
        return {
          ...before!,
          revision: revision + 1,
          updatedAt: now,
          archivedAt: now,
          pinned: false,
          archiveReason,
          replacedById: replacedById ?? null
        }
      }
      // Восстановление снимает прежние признаки устаревания и задаёт точку restoredAt,
      // сохраняя историю версий и пользовательские правки.
      const restored: Experience = {
        ...before!,
        revision: revision + 1,
        updatedAt: now,
        archivedAt: null,
        archiveReason: null,
        replacedById: null,
        restoredAt: now,
        stalenessSignals: [],
        needsReview: false,
        reviewReason: null
      }
      restored.confidence = computeExperienceConfidence(restored, now)
      return restored
    })
  }

  async delete(ctx: StoreContext, id: string, revision: number): Promise<void> {
    await this.change(ctx, { id, revision }, (before) => {
      if (before!.pinned) throw new ExperienceError('pinned')
      return null
    })
  }

  /**
   * Записать, изменить или отменить пользовательский отзыв о конкретном применении карточки.
   * Хранится отдельно от автоматической оценки модели, защищено от двойного учёта.
   */
  recordUserFeedback(
    ctx: StoreContext,
    input: ExperienceFeedbackInput
  ): Promise<{ card: Experience; entry: ExperienceUserFeedbackEntry | null }> {
    return this.access(async (db, items) => {
      const before = items.get(input.cardId)
      if (!before) throw new ExperienceError('missing')

      const sessionId = String(input.sessionId ?? '').trim().slice(0, 128)
      const turnId = String(input.turnId ?? '').trim().slice(0, 128)
      if (!sessionId || !turnId) throw new ExperienceError('invalid')

      const feedbackKey = hashEventKey(`${sessionId}\0${turnId}\0${before.id}`)
      const now = Math.max(Date.now(), before.updatedAt)
      const comment = input.comment !== undefined ? (sanitizeExperienceNote(input.comment, 300) ?? undefined) : undefined

      let entry: ExperienceUserFeedbackEntry | null = null
      let entryBody: Buffer | null = null
      if (input.rating !== null) {
        if (input.rating !== 'helped' && input.rating !== 'not_helped' && input.rating !== 'irrelevant') {
          throw new ExperienceError('invalid')
        }
        const requestedRevision = Number.isFinite(input.cardRevision) ? Math.trunc(input.cardRevision) : before.revision
        entry = {
          id: feedbackKey.slice(0, 16),
          cardId: before.id,
          cardRevision: Math.max(1, requestedRevision),
          sessionId,
          turnId,
          rating: input.rating,
          ...(comment ? { comment } : {}),
          updatedAt: now
        }
        try {
          entryBody = await this.options.encrypt(JSON.stringify(entry))
          if (!entryBody.length) throw new ExperienceError('encryption')
        } catch {
          throw new ExperienceError('encryption')
        }
      }

      // Читаем существующие отзывы карточки для точного пересчёта сводки без двойного учёта.
      const existingEntries = new Map<string, ExperienceUserFeedbackEntry>()
      if (tableExists(db, 'experience_feedback')) {
        const rows = db.prepare('SELECT feedback_key, body FROM experience_feedback WHERE card_id = ?').all(before.id)
        for (const row of rows) {
          if (!(row.body instanceof Uint8Array) || typeof row.feedback_key !== 'string') {
            throw new ExperienceError('unreadable')
          }
          try {
            const parsed = JSON.parse(await this.options.decrypt(Buffer.from(row.body))) as ExperienceUserFeedbackEntry
            if (!parsed || typeof parsed !== 'object' || parsed.cardId !== before.id ||
                (parsed.rating !== 'helped' && parsed.rating !== 'not_helped' && parsed.rating !== 'irrelevant')) {
              throw new Error('bad feedback')
            }
            existingEntries.set(row.feedback_key, parsed)
          } catch {
            throw new ExperienceError('unreadable')
          }
        }
      }

      if (entry) existingEntries.set(feedbackKey, entry)
      else existingEntries.delete(feedbackKey)

      const summary: ExperienceUserFeedbackSummary = { helped: 0, notHelped: 0, irrelevant: 0 }
      const currentFeedback = [...existingEntries.values()].filter(fb =>
        fb.cardRevision >= (before.feedbackSinceRevision ?? 1))
      for (const fb of currentFeedback) {
        if (fb.rating === 'helped') summary.helped++
        else if (fb.rating === 'not_helped') summary.notHelped++
        else if (fb.rating === 'irrelevant') summary.irrelevant++
      }

      // Противоречие пользовательского отзыва и автоматической оценки считается по всем
      // оставшимся отзывам: отмена или изменение оценки снимает поставленную ею пометку.
      const contradicts = (fb: ExperienceUserFeedbackEntry): boolean => {
        const turnHash = hashEventKey(`${fb.sessionId}\0${fb.turnId}`)
        const autoOutcome = before.recentOutcomes.find(o => o.eventHash === turnHash)
        const turnContradicts = Boolean(
          autoOutcome &&
          ((autoOutcome.outcome === 'success' && fb.rating === 'not_helped') ||
           (autoOutcome.outcome === 'failure' && fb.rating === 'helped'))
        )
        const historyContradicts =
          (fb.rating === 'not_helped' && before.successes >= 2 && before.failures === 0) ||
          (fb.rating === 'helped' && before.failures >= 2 && before.successes === 0)
        return turnContradicts || historyContradicts
      }
      const anyContradiction = currentFeedback.some(contradicts)
      let needsReview = before.needsReview
      let reviewReason = before.reviewReason
      if (anyContradiction && !before.needsReview) {
        needsReview = true
        reviewReason = FEEDBACK_REVIEW_REASON
      } else if (!anyContradiction && before.needsReview && before.reviewReason === FEEDBACK_REVIEW_REASON) {
        needsReview = false
        reviewReason = null
      }

      const next: Experience = {
        ...before,
        revision: before.revision + 1,
        updatedAt: now,
        userFeedback: summary,
        needsReview,
        reviewReason
      }
      next.confidence = computeExperienceConfidence(next, now)

      let cardBody: Buffer
      try {
        cardBody = await this.options.encrypt(JSON.stringify(next))
        if (!cardBody.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        ensureFeedbackTable(db)
        if (entry && entryBody) {
          db.prepare(
            'INSERT INTO experience_feedback (feedback_key, card_id, updated_at, body) VALUES (?, ?, ?, ?) ' +
            'ON CONFLICT(feedback_key) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body'
          ).run(feedbackKey, before.id, now, entryBody)
        } else {
          db.prepare('DELETE FROM experience_feedback WHERE feedback_key = ?').run(feedbackKey)
        }
        const changes = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(next.revision, cardBody, next.id, before.revision).changes
        )
        if (changes !== 1) throw new ExperienceError('conflict')

        const count = Number(db.prepare('SELECT COUNT(*) AS count FROM experience_feedback').get()?.count ?? 0)
        if (count > MAX_FEEDBACK_ROWS) {
          db.prepare(
            'DELETE FROM experience_feedback WHERE feedback_key IN (' +
            'SELECT feedback_key FROM experience_feedback ORDER BY updated_at ASC LIMIT ?)'
          ).run(count - MAX_FEEDBACK_ROWS)
        }
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      items.set(next.id, next)
      this.feedbackBase.set(next, this.feedbackBase.get(before) ?? before.revision)
      return { card: next, entry }
    }, () => trusted(ctx))
  }

  /** Прочитать зашифрованные отзывы пользователя по карточке (от новых к старым). */
  async listFeedback(cardId: string): Promise<ExperienceUserFeedbackEntry[]> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) return []
    return this.access(async (db) => {
      if (!tableExists(db, 'experience_feedback')) return []
      const rows = db.prepare(
        'SELECT body FROM experience_feedback WHERE card_id = ? ORDER BY updated_at DESC LIMIT 50'
      ).all(cardId)
      const out: ExperienceUserFeedbackEntry[] = []
      for (const row of rows) {
        if (!(row.body instanceof Uint8Array)) continue
        try {
          const parsed = JSON.parse(await this.options.decrypt(Buffer.from(row.body))) as ExperienceUserFeedbackEntry
          if (parsed && parsed.cardId === cardId) out.push(parsed)
        } catch {
          throw new ExperienceError('unreadable')
        }
      }
      return out
    })
  }

  /**
   * Идемпотентная и транзакционная запись подтверждённого результата применения карточки.
   * Повторный вызов с тем же eventKey не меняет счётчики даже после перезапуска приложения.
   */
  recordOutcome(ctx: StoreContext, input: RecordOutcomeInput): Promise<RecordOutcomeResult> {
    return this.access(async (db, items) => {
      const hashedKey = hashEventKey(input.eventKey)
      if (tableExists(db, 'experience_applied_events')) {
        const seen = db.prepare('SELECT 1 FROM experience_applied_events WHERE event_key = ?').get(hashedKey)
        if (seen) return { status: 'duplicate_event' }
      }

      const before = items.get(input.id)
      if (!before) return { status: 'missing' }
      if (before.archivedAt !== null) return { status: 'archived' }
      const base = this.feedbackBase.get(before) ?? before.revision
      if (!Number.isInteger(input.revision) || input.revision < base || input.revision > before.revision) {
        return { status: 'conflict' }
      }

      const now = Math.max(input.at ?? Date.now(), before.updatedAt)
      const condition = sanitizeExperienceNote(input.condition, 160) ?? undefined
      const outcomeEntry: ExperienceOutcomeEntry = {
        at: now,
        outcome: input.outcome,
        eventHash: input.turnKey ? hashEventKey(input.turnKey) : hashedKey,
        ...(condition ? { condition } : {})
      }
      const recentOutcomes = [...before.recentOutcomes, outcomeEntry].slice(-MAX_RECENT_OUTCOMES)
      const sinceRestore = before.restoredAt ?? 0
      const trailingFailures = countTrailingOutcomes(recentOutcomes, 'failure', sinceRestore)
      const recentFailures = countRecentFailures(recentOutcomes, 5, sinceRestore)
      const failuresSinceRestore = countFailuresSince(recentOutcomes, sinceRestore)
      const trailingSuccesses = countTrailingOutcomes(recentOutcomes, 'success', sinceRestore)

      let signals = [...before.stalenessSignals]
      let needsReview = before.needsReview
      let reviewReason = before.reviewReason

      if (input.outcome === 'failure') {
        if (
          trailingFailures >= SCORE_CONSTANTS.REPEATED_FAILURE_STREAK ||
          recentFailures >= SCORE_CONSTANTS.REPEATED_FAILURE_WINDOW_COUNT
        ) {
          needsReview = true
          const detail = condition
            ? `Повторяющиеся ошибки применения (${condition})`
            : `Повторяющиеся ошибки применения (${failuresSinceRestore})`
          reviewReason = sanitizeExperienceNote(detail, 200)
          signals = signals.filter(s => s.kind !== 'repeated_failures')
          signals.push({ kind: 'repeated_failures', detectedAt: now, ...(reviewReason ? { detail: reviewReason } : {}) })
        }
      } else if (trailingSuccesses >= SCORE_CONSTANTS.RECOVERY_SUCCESS_STREAK) {
        needsReview = false
        reviewReason = null
        signals = signals.filter(s => s.kind !== 'repeated_failures' && s.kind !== 'better_alternative')
      }

      // Если пользователь успел оценить ответ до завершения фонового разбора,
      // проверяем расхождение и в обратном порядке поступления событий.
      if (!needsReview && input.turnKey && tableExists(db, 'experience_feedback')) {
        const key = hashEventKey(`${input.turnKey}\0${before.id}`)
        const row = db.prepare('SELECT body FROM experience_feedback WHERE feedback_key = ?').get(key)
        if (row) {
          try {
            if (!(row.body instanceof Uint8Array)) throw new Error()
            const fb = JSON.parse(await this.options.decrypt(Buffer.from(row.body))) as ExperienceUserFeedbackEntry
            if (fb.cardId !== before.id) throw new Error()
            if (fb.cardRevision >= (before.feedbackSinceRevision ?? 1) &&
                ((input.outcome === 'success' && fb.rating === 'not_helped') ||
                 (input.outcome === 'failure' && fb.rating === 'helped'))) {
              needsReview = true
              reviewReason = FEEDBACK_REVIEW_REASON
            }
          } catch {
            throw new ExperienceError('unreadable')
          }
        }
      }

      const next: Experience = {
        ...before,
        revision: before.revision + 1,
        updatedAt: now,
        successes: before.successes + (input.outcome === 'success' ? 1 : 0),
        failures: before.failures + (input.outcome === 'failure' ? 1 : 0),
        appliedCount: before.appliedCount + 1,
        lastUsedAt: now,
        lastSuccessAt: input.outcome === 'success' ? now : before.lastSuccessAt,
        recentOutcomes,
        stalenessSignals: sanitizeSignals(signals, before.createdAt, now),
        needsReview,
        reviewReason,
        confidence: before.confidence
      }
      next.confidence = computeExperienceConfidence(next, now)

      let body: Buffer
      try {
        body = await this.options.encrypt(JSON.stringify(next))
        if (!body.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        ensureAppliedEventsTable(db)
        const inserted = Number(
          db.prepare('INSERT OR IGNORE INTO experience_applied_events (event_key, card_id, recorded_at) VALUES (?, ?, ?)')
            .run(hashedKey, next.id, now).changes
        )
        if (inserted === 0) {
          db.exec('ROLLBACK')
          return { status: 'duplicate_event' }
        }
        const updated = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(next.revision, body, next.id, before.revision).changes
        )
        if (updated !== 1) throw new ExperienceError('conflict')

        // Ограничиваем размер журнала идемпотентности.
        const count = Number(db.prepare('SELECT COUNT(*) AS count FROM experience_applied_events').get()?.count ?? 0)
        if (count > MAX_APPLIED_EVENTS) {
          db.prepare(
            'DELETE FROM experience_applied_events WHERE event_key IN (' +
            'SELECT event_key FROM experience_applied_events ORDER BY recorded_at ASC LIMIT ?)'
          ).run(count - MAX_APPLIED_EVENTS)
        }
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      items.set(next.id, next)
      return { status: 'recorded', item: next }
    }, () => trusted(ctx))
  }

  /**
   * Транзакционное обновление метаданных ревизии (приоритет, признаки устаревания, пересмотр,
   * обратимая автоархивация). Закреплённые карточки никогда не архивируются автоматически.
   */
  applyReviewDecision(ctx: StoreContext, input: ReviewCardUpdateInput): Promise<ReviewCardUpdateResult> {
    return this.access(async (db, items) => {
      const before = items.get(input.id)
      if (!before) return { status: 'missing' }
      if (before.archivedAt !== null) return { status: 'already_archived' }
      if (before.revision !== input.revision) return { status: 'conflict' }

      // Закреплённую карточку нельзя автоматически архивировать — отмечаем устаревание и пересмотр.
      const doArchive = Boolean(input.archive) && !before.pinned

      const now = Math.max(input.at ?? Date.now(), before.updatedAt)
      const signals = sanitizeSignals(input.stalenessSignals, before.createdAt, now)
      const needsReview = doArchive ? false : (input.needsReview || (Boolean(input.archive) && before.pinned))
      const reviewReason = needsReview
        ? sanitizeExperienceNote(input.reviewReason ?? input.archive?.reason ?? 'Требуется проверка закреплённого знания', 200)
        : null
      const archiveReason = doArchive ? (sanitizeExperienceNote(input.archive?.reason, 200) ?? 'Устаревшее решение') : null
      const replacedById = doArchive && input.archive?.replacedById && /^ex-[a-f0-9]{32}$/.test(input.archive.replacedById)
        ? input.archive.replacedById
        : before.replacedById

      const next: Experience = {
        ...before,
        revision: before.revision + 1,
        updatedAt: now,
        stalenessSignals: signals,
        needsReview,
        reviewReason,
        archivedAt: doArchive ? now : null,
        archiveReason: doArchive ? archiveReason : before.archiveReason,
        replacedById: doArchive ? (replacedById ?? null) : before.replacedById,
        confidence: before.confidence
      }
      next.confidence = computeExperienceConfidence(next, now)

      let body: Buffer
      try {
        body = await this.options.encrypt(JSON.stringify(next))
        if (!body.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        const changes = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(next.revision, body, next.id, before.revision).changes
        )
        if (changes !== 1) throw new ExperienceError('conflict')
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      items.set(next.id, next)
      return { status: doArchive ? 'archived' : 'updated', item: next }
    }, () => trusted(ctx))
  }

  /**
   * Транзакционное объединение двух дубликатов: сохраняет полезную информацию и статистику
   * без двойного учёта, а вторичную запись обратимо архивирует со ссылкой replacedById.
   * Закреплённую карточку нельзя слить/заменить как вторичную.
   */
  mergeCards(ctx: StoreContext, input: MergeCardsInput): Promise<MergeCardsResult> {
    return this.access(async (db, items) => {
      if (input.targetId === input.sourceId) throw new ExperienceError('invalid')
      const targetBefore = items.get(input.targetId)
      const sourceBefore = items.get(input.sourceId)
      if (!targetBefore || !sourceBefore) throw new ExperienceError('missing')
      if (targetBefore.archivedAt !== null || sourceBefore.archivedAt !== null) throw new ExperienceError('conflict')
      if (targetBefore.scope !== sourceBefore.scope) throw new ExperienceError('conflict')
      if (sourceBefore.pinned) throw new ExperienceError('pinned')
      if (targetBefore.revision !== input.targetRevision || sourceBefore.revision !== input.sourceRevision) {
        throw new ExperienceError('conflict')
      }

      // Восстановленный источник уже мог передать всю историю, включая события вне короткого окна.
      const lineage = new Set([targetBefore.id, ...targetBefore.mergedFrom ?? []])
      for (const id of [sourceBefore.id, ...sourceBefore.mergedFrom ?? []]) {
        if (lineage.has(id)) throw new ExperienceError('conflict')
        lineage.add(id)
      }
      lineage.delete(targetBefore.id)
      if (lineage.size > MAX_RECORDS) throw new ExperienceError('conflict')
      const createdAt = Math.min(targetBefore.createdAt, sourceBefore.createdAt)
      const draft = experienceDraft(input.mergedDraft)
      const duplicate = duplicateExperience(
        [...items.values()].filter(i => i.id !== targetBefore.id && i.id !== sourceBefore.id),
        { ...draft, scope: targetBefore.scope }
      )
      if (duplicate) throw new ExperienceError('duplicate', duplicate)

      const now = Math.max(input.at ?? Date.now(), targetBefore.updatedAt, sourceBefore.updatedAt)

      // Для прежних записей без хэша сохраняем сравнение по времени и результату.
      const seenOutcomes = new Set<string>()
      let duplicateSuccesses = 0
      let duplicateFailures = 0
      const mergedOutcomes: ExperienceOutcomeEntry[] = []
      const combined = [...targetBefore.recentOutcomes, ...sourceBefore.recentOutcomes].sort((a, b) => a.at - b.at)
      for (const entry of combined) {
        const key = `${entry.eventHash ?? entry.at}:${entry.outcome}`
        if (seenOutcomes.has(key)) {
          if (entry.outcome === 'success') duplicateSuccesses++
          else duplicateFailures++
          continue
        }
        seenOutcomes.add(key)
        mergedOutcomes.push(entry)
      }

      const successes = Math.max(0, targetBefore.successes + sourceBefore.successes - duplicateSuccesses)
      const failures = Math.max(0, targetBefore.failures + sourceBefore.failures - duplicateFailures)
      const appliedCount = Math.max(
        successes + failures,
        targetBefore.appliedCount + sourceBefore.appliedCount - duplicateSuccesses - duplicateFailures
      )
      const lastUsedAt =
        targetBefore.lastUsedAt !== null || sourceBefore.lastUsedAt !== null
          ? Math.max(targetBefore.lastUsedAt ?? 0, sourceBefore.lastUsedAt ?? 0)
          : null
      const lastSuccessAt =
        targetBefore.lastSuccessAt !== null || sourceBefore.lastSuccessAt !== null
          ? Math.max(targetBefore.lastSuccessAt ?? 0, sourceBefore.lastSuccessAt ?? 0)
          : null

      const nextTarget: Experience = {
        ...targetBefore,
        ...draft,
        revision: targetBefore.revision + 1,
        createdAt,
        mergedFrom: [...lineage],
        updatedAt: now,
        successes,
        failures,
        appliedCount,
        lastUsedAt,
        lastSuccessAt,
        recentOutcomes: mergedOutcomes.slice(-MAX_RECENT_OUTCOMES),
        stalenessSignals: sanitizeSignals(
          [...targetBefore.stalenessSignals, ...sourceBefore.stalenessSignals].filter(s => s.kind !== 'contradiction'),
          createdAt,
          now
        ),
        needsReview: false,
        reviewReason: null,
        confidence: SCORE_CONSTANTS.PRIOR_MEAN
      }
      nextTarget.confidence = computeExperienceConfidence(nextTarget, now)

      const nextSource: Experience = {
        ...sourceBefore,
        revision: sourceBefore.revision + 1,
        updatedAt: now,
        archivedAt: now,
        pinned: false,
        archiveReason: 'Объединена с дубликатом',
        replacedById: nextTarget.id,
        needsReview: false,
        reviewReason: null
      }

      let targetBody: Buffer
      let sourceBody: Buffer
      try {
        targetBody = await this.options.encrypt(JSON.stringify(nextTarget))
        sourceBody = await this.options.encrypt(JSON.stringify(nextSource))
        if (!targetBody.length || !sourceBody.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        const c1 = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(nextTarget.revision, targetBody, nextTarget.id, targetBefore.revision).changes
        )
        const c2 = Number(
          db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
            .run(nextSource.revision, sourceBody, nextSource.id, sourceBefore.revision).changes
        )
        if (c1 !== 1 || c2 !== 1) throw new ExperienceError('conflict')
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      items.set(nextTarget.id, nextTarget)
      items.set(nextSource.id, nextSource)
      return { target: nextTarget, archivedSource: nextSource }
    }, () => trusted(ctx))
  }

  /**
   * Транзакционный импорт карточек из проверенного зашифрованного архива.
   * Импортированные записи НЕ получают статус подтверждённых/доверенных (confidence = 0.5, счётчики = 0).
   */
  importBatch(
    ctx: StoreContext,
    records: readonly ImportCardRecord[],
    strategy: ExperienceImportStrategy
  ): Promise<ImportBatchResult> {
    return this.access(async (db, items) => {
      const now = Date.now()
      if (!['skip', 'replace_unpinned', 'keep_both'].includes(strategy)) throw new ExperienceError('invalid')
      const working = new Map<string, Experience>(items)
      const index = experienceDuplicateIndex(items.values())
      const toInsert: Array<{ item: Experience; body: Buffer }> = []
      const toUpdate: Array<{ before: Experience; item: Experience; body: Buffer }> = []
      let added = 0
      let replaced = 0
      let skipped = 0

      for (const rec of records) {
        const scope = rec.scope === undefined ? undefined : readExperienceScope(rec.scope)
        const draft = { ...experienceDraft(rec.draft), scope }
        const dupId = index.find(draft)
        if (dupId) {
          const existing = working.get(dupId)!
          if (strategy === 'skip') {
            skipped++
            continue
          }
          if (strategy === 'replace_unpinned') {
            if (existing.pinned || existing.userEdited) {
              skipped++
              continue
            }
            const next: Experience = {
              ...existing,
              ...draft,
              fromLessons: rec.fromLessons,
              revision: existing.revision + 1,
              updatedAt: Math.max(now, existing.updatedAt),
              successes: 0,
              failures: 0,
              appliedCount: 0,
              lastUsedAt: null,
              lastSuccessAt: null,
              recentOutcomes: [],
              confidence: SCORE_CONSTANTS.PRIOR_MEAN,
              stalenessSignals: [],
              needsReview: false,
              reviewReason: null,
              userEdited: Boolean(rec.userEdited),
              userEditedAt: rec.userEdited
                ? Math.min(now, Math.max(existing.createdAt, rec.userEditedAt ?? now))
                : null,
              userEditedFields: rec.userEdited ? sanitizeEditedFields(rec.userEditedFields) : [],
              previousStats: null,
              feedbackSinceRevision: existing.revision + 1,
              userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 }
            }
            const body = await this.options.encrypt(JSON.stringify(next))
            if (!body.length) throw new ExperienceError('encryption')
            toUpdate.push({ before: existing, item: next, body })
            index.add(next)
            working.set(next.id, next)
            replaced++
            continue
          }
          // keep_both: добавляем суффикс к названию, чтобы не нарушить уникальность
          const suffix = ' (импорт)'
          const baseTitle = draft.title.slice(0, Math.max(1, 100 - suffix.length))
          const renamedDraft = { ...experienceDraft({ ...rec.draft, title: `${baseTitle}${suffix}` }), scope }
          if (index.find(renamedDraft)) {
            skipped++
            continue
          }
          if (working.size >= MAX_RECORDS) throw new ExperienceError('full')
          const createdAt = Math.min(now, Math.max(0, Math.trunc(rec.createdAt ?? now)))
          const archivedAt = rec.archivedAt ? Math.min(now, Math.max(createdAt, Math.trunc(rec.archivedAt))) : null
          const item: Experience = {
            ...renamedDraft,
            ...(rec.fromLessons ? { fromLessons: true } : {}),
            id: 'ex-' + randomUUID().replaceAll('-', ''),
            revision: 1,
            createdAt,
            updatedAt: now,
            archivedAt,
            successes: 0,
            failures: 0,
            lastUsedAt: null,
            appliedCount: 0,
            lastSuccessAt: null,
            recentOutcomes: [],
            confidence: SCORE_CONSTANTS.PRIOR_MEAN,
            stalenessSignals: [],
            needsReview: false,
            reviewReason: null,
            archiveReason: archivedAt ? (sanitizeExperienceNote(rec.archiveReason, 200) ?? 'Импортировано в архив') : null,
            replacedById: null,
            restoredAt: null,
            pinned: archivedAt === null && Boolean(rec.pinned),
            userEdited: Boolean(rec.userEdited),
            userEditedAt: rec.userEdited ? Math.min(now, Math.max(createdAt, rec.userEditedAt ?? now)) : null,
            userEditedFields: rec.userEdited ? sanitizeEditedFields(rec.userEditedFields) : [],
            previousStats: null,
            userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 }
          }
          const body = await this.options.encrypt(JSON.stringify(item))
          if (!body.length) throw new ExperienceError('encryption')
          toInsert.push({ item, body })
          index.add(item)
          working.set(item.id, item)
          added++
          continue
        }

        if (working.size >= MAX_RECORDS) throw new ExperienceError('full')
        const createdAt = Math.min(now, Math.max(0, Math.trunc(rec.createdAt ?? now)))
        const archivedAt = rec.archivedAt ? Math.min(now, Math.max(createdAt, Math.trunc(rec.archivedAt))) : null
        const item: Experience = {
          ...draft,
          ...(rec.fromLessons ? { fromLessons: true } : {}),
          id: 'ex-' + randomUUID().replaceAll('-', ''),
          revision: 1,
          createdAt,
          updatedAt: now,
          archivedAt,
          successes: 0,
          failures: 0,
          lastUsedAt: null,
          appliedCount: 0,
          lastSuccessAt: null,
          recentOutcomes: [],
          confidence: SCORE_CONSTANTS.PRIOR_MEAN,
          stalenessSignals: [],
          needsReview: false,
          reviewReason: null,
          archiveReason: archivedAt ? (sanitizeExperienceNote(rec.archiveReason, 200) ?? 'Импортировано в архив') : null,
          replacedById: null,
          restoredAt: null,
          pinned: archivedAt === null && Boolean(rec.pinned),
          userEdited: Boolean(rec.userEdited),
          userEditedAt: rec.userEdited ? Math.min(now, Math.max(createdAt, rec.userEditedAt ?? now)) : null,
          userEditedFields: rec.userEdited ? sanitizeEditedFields(rec.userEditedFields) : [],
          previousStats: null,
          userFeedback: { helped: 0, notHelped: 0, irrelevant: 0 }
        }
        const body = await this.options.encrypt(JSON.stringify(item))
        if (!body.length) throw new ExperienceError('encryption')
        toInsert.push({ item, body })
        index.add(item)
        working.set(item.id, item)
        added++
      }

      // Не фиксируем нечитаемый шифротекст даже при ошибке системного хранилища.
      for (const { item, body } of toInsert) {
        if (item.fromLessons && await this.options.decrypt(body) !== JSON.stringify(item)) {
          throw new ExperienceError('encryption')
        }
      }
      if (toInsert.length === 0 && toUpdate.length === 0) {
        return { added: 0, replaced: 0, skipped }
      }

      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        const insertStmt = db.prepare('INSERT INTO experience (id, revision, body) VALUES (?, ?, ?)')
        const updateStmt = db.prepare('UPDATE experience SET revision = ?, body = ? WHERE id = ? AND revision = ?')
        for (const { item, body } of toInsert) {
          insertStmt.run(item.id, item.revision, body)
        }
        const clearFeedback = tableExists(db, 'experience_feedback')
          ? db.prepare('DELETE FROM experience_feedback WHERE card_id = ?') : null
        for (const { before, item, body } of toUpdate) {
          clearFeedback?.run(item.id)
          const ch = Number(updateStmt.run(item.revision, body, item.id, before.revision).changes)
          if (ch !== 1) throw new ExperienceError('conflict')
        }
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }

      this.generation++
      for (const { item } of toInsert) items.set(item.id, item)
      for (const { item } of toUpdate) items.set(item.id, item)
      return { added, replaced, skipped }
    }, () => trusted(ctx))
  }

  /** Проверка после COMMIT. Читаем именно SQLite, без доверия к кэшу в памяти. */
  verifyStoredFixes(fixes: ReadonlySet<string>): Promise<string[]> {
    return this.access(async (db, items) => {
      const verified = new Set<string>()
      const read = db.prepare('SELECT revision, body FROM experience WHERE id = ?')
      for (const item of items.values()) {
        if (!fixes.has(item.fix) || verified.has(item.fix)) continue
        const row = read.get(item.id)
        if (!(row?.body instanceof Uint8Array)) throw new ExperienceError('unreadable')
        const raw = await this.options.decrypt(Buffer.from(row.body))
        const card = readExperience(JSON.parse(raw), item.id, row.revision)
        if (card.fix === item.fix) verified.add(item.fix)
      }
      if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
      return [...verified]
    })
  }

  /** Прочитать компактную ежедневную агрегацию активности обучения. */
  async readDailyStats(): Promise<ExperienceDailyBucket[]> {
    const map = await this.readMeta<Record<string, ExperienceDailyBucket>>(META_KEY_DAILY_STATS)
    if (!map || typeof map !== 'object' || Array.isArray(map)) return []
    const out: ExperienceDailyBucket[] = []
    for (const raw of Object.values(map)) {
      if (!raw || typeof raw !== 'object' || typeof raw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) continue
      const cost = typeof raw.costUsd === 'number' && Number.isFinite(raw.costUsd) && raw.costUsd > 0
        ? Number(raw.costUsd.toFixed(8))
        : 0
      out.push({
        date: raw.date,
        created: dailyCounter(raw.created),
        applied: dailyCounter(raw.applied),
        helped: dailyCounter(raw.helped),
        failed: dailyCounter(raw.failed),
        uncertain: dailyCounter(raw.uncertain),
        reviews: dailyCounter(raw.reviews),
        costUsd: cost
      })
    }
    return out.sort((a, b) => a.date.localeCompare(b.date))
  }

  /**
   * Обновить ежедневную статистику на заданную дату (без выдумывания задним числом).
   * Чтение и запись выполняются в одном доступе очереди: параллельные обучения и ревизия
   * не теряют инкременты друг друга.
   */
  async bumpDailyStat(ctx: StoreContext, ts: number, delta: DailyStatDelta): Promise<void> {
    if (!Number.isFinite(ts)) throw new ExperienceError('invalid')
    const key = localDateKey(ts)
    const inc = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
    const costDelta = typeof delta.costUsd === 'number' && Number.isFinite(delta.costUsd) && delta.costUsd > 0
      ? delta.costUsd
      : 0
    await this.access(async (db) => {
      let current: Record<string, ExperienceDailyBucket> = {}
      if (tableExists(db, 'experience_meta')) {
        const row = db.prepare('SELECT body FROM experience_meta WHERE key = ?').get(META_KEY_DAILY_STATS)
        if (row) {
          if (!(row.body instanceof Uint8Array)) throw new ExperienceError('unreadable')
          try {
            const parsed = JSON.parse(await this.options.decrypt(Buffer.from(row.body))) as unknown
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              current = parsed as Record<string, ExperienceDailyBucket>
            }
          } catch {
            throw new ExperienceError('unreadable')
          }
        }
      }
      const base = current[key]
      const bucket: ExperienceDailyBucket = base && typeof base === 'object'
        ? {
            date: key,
            created: dailyCounter(base.created),
            applied: dailyCounter(base.applied),
            helped: dailyCounter(base.helped),
            failed: dailyCounter(base.failed),
            uncertain: dailyCounter(base.uncertain),
            reviews: dailyCounter(base.reviews),
            costUsd: typeof base.costUsd === 'number' && Number.isFinite(base.costUsd) && base.costUsd > 0
              ? base.costUsd
              : 0
          }
        : { date: key, created: 0, applied: 0, helped: 0, failed: 0, uncertain: 0, reviews: 0, costUsd: 0 }
      bucket.created += inc(delta.created)
      bucket.applied += inc(delta.applied)
      bucket.helped += inc(delta.helped)
      bucket.failed += inc(delta.failed)
      bucket.uncertain += inc(delta.uncertain)
      bucket.reviews += inc(delta.reviews)
      bucket.costUsd = Number((bucket.costUsd + costDelta).toFixed(8))
      current[key] = bucket

      const keys = Object.keys(current).sort()
      while (keys.length > MAX_DAILY_BUCKETS) {
        const oldest = keys.shift()
        if (oldest) delete current[oldest]
      }
      const serialized = JSON.stringify(current)
      if (Buffer.byteLength(serialized, 'utf8') > MAX_META_BYTES) throw new ExperienceError('invalid')
      let body: Buffer
      try {
        body = await this.options.encrypt(serialized)
        if (!body.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }
      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        ensureMetaTable(db)
        db.prepare('INSERT INTO experience_meta (key, body) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body')
          .run(META_KEY_DAILY_STATS, body)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    }, () => trusted(ctx))
  }

  /** Чтение зашифрованных служебных метаданных (состояние ревизии, отчёты, предложения, дневная статистика). */
  async readMeta<T>(key: string): Promise<T | null> {
    await this.pending
    if (!this.db && !existsSync(this.options.filename())) return null
    return this.access(async (db) => {
      if (!tableExists(db, 'experience_meta')) return null
      const row = db.prepare('SELECT body FROM experience_meta WHERE key = ?').get(key)
      if (!row) return null
      if (!(row.body instanceof Uint8Array)) throw new ExperienceError('unreadable')
      try {
        const raw = await this.options.decrypt(Buffer.from(row.body))
        return JSON.parse(raw) as T
      } catch {
        throw new ExperienceError('unreadable')
      }
    })
  }

  /** Зашифрованная запись служебных метаданных с ограничением размера. */
  async writeMeta<T>(ctx: StoreContext, key: string, value: T): Promise<void> {
    const serialized = JSON.stringify(value)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_META_BYTES) {
      throw new ExperienceError('invalid')
    }
    await this.access(async (db) => {
      let body: Buffer
      try {
        body = await this.options.encrypt(serialized)
        if (!body.length) throw new ExperienceError('encryption')
      } catch {
        throw new ExperienceError('encryption')
      }
      this.guard()
      trusted(ctx)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (dataVersion(db) !== this.version) throw new ExperienceError('conflict')
        ensureMetaTable(db)
        db.prepare('INSERT INTO experience_meta (key, body) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body')
          .run(key, body)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    }, () => trusted(ctx))
  }

  /**
   * Полная очистка хранилища (вызывается при очистке памяти или опыта).
   * Работает даже если обучение выключено; не создаёт пустой файл, если базы ещё нет.
   */
  clear(): Promise<number> {
    return this.queue(async () => {
      this.replaceCache()
      if (!this.db && !existsSync(this.options.filename())) return 0
      try {
        const db = this.db ??= open(this.options.filename())
        db.exec('BEGIN IMMEDIATE')
        let removed = 0
        try {
          if (db.prepare('PRAGMA user_version').get()?.user_version !== 1) throw new ExperienceError('version')
          const row = db.prepare('SELECT COUNT(*) AS count FROM experience').get()
          removed = Number(row?.count ?? 0)
          db.exec('DELETE FROM experience')
          if (tableExists(db, 'experience_applied_events')) db.exec('DELETE FROM experience_applied_events')
          if (tableExists(db, 'experience_meta')) db.exec('DELETE FROM experience_meta')
          if (tableExists(db, 'experience_versions')) db.exec('DELETE FROM experience_versions')
          if (tableExists(db, 'experience_feedback')) db.exec('DELETE FROM experience_feedback')
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        this.version = dataVersion(db)
        this.replaceCache(this.options.enabled() ? new Map() : undefined)
        return removed
      } catch (error) {
        if (error instanceof ExperienceError) throw error
        throw new ExperienceError('storage')
      }
    })
  }
}
