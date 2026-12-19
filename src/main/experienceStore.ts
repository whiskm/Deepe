import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  duplicateExperience,
  experienceDraft,
  ExperienceError,
  readExperience,
  sanitizeExperienceNote,
  type Experience,
  type ExperienceDraft,
  type ExperienceOutcomeEntry,
  type ExperienceOutcomeKind,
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
import { untrustedSources } from '../shared/lessons'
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

const MAX_RECORDS = 2000
const MAX_APPLIED_EVENTS = 5000
const MAX_META_BYTES = 512 * 1024

function hashEventKey(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function trusted(ctx: StoreContext): void {
  let sources
  try {
    sources = ctx?.sources?.()
  } catch {
    throw new ExperienceError('untrusted')
  }
  // Метка «файл …» сама по себе не отличает вложение от созданного Дипи файла.
  if (!Array.isArray(sources) || sources.some(s => typeof s !== 'string' || s.startsWith('файл ') || s === 'поиск по файлам') ||
      untrustedSources(sources).length) {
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

  get(id: string): Promise<Experience | undefined> {
    return this.access((_, items) => items.get(id))
  }

  list(archived = false): Promise<Experience[]> {
    return this.access((_, items) => [...items.values()]
      .filter(item => (item.archivedAt !== null) === archived)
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
        }
        if (changes !== 1) throw new ExperienceError('conflict')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      this.generation++
      if (next) items.set(next.id, next)
      else if (before) items.delete(before.id)
      return next
    }, () => trusted(ctx))
  }

  add(ctx: StoreContext, raw: unknown): Promise<Experience> {
    return this.change(ctx, null, (_, now) => ({
      ...experienceDraft(raw),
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
      restoredAt: null
    }))
  }

  update(ctx: StoreContext, id: string, revision: number, patch: unknown): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => ({
      ...before!,
      ...experienceDraft(patch, before),
      revision: revision + 1,
      updatedAt: now,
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

  archive(
    ctx: StoreContext,
    id: string,
    revision: number,
    archived: boolean,
    meta?: { reason?: string; replacedById?: string | null }
  ): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => {
      if (archived) {
        const archiveReason = sanitizeExperienceNote(meta?.reason, 200) ?? 'Архивировано пользователем'
        const replacedById = meta?.replacedById && /^ex-[a-f0-9]{32}$/.test(meta.replacedById)
          ? meta.replacedById
          : before!.replacedById
        return {
          ...before!,
          revision: revision + 1,
          updatedAt: now,
          archivedAt: now,
          archiveReason,
          replacedById: replacedById ?? null
        }
      }
      // Восстановление снимает прежние признаки устаревания и задаёт точку restoredAt,
      // чтобы карточка не ушла обратно в архив по старым основаниям.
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
    await this.change(ctx, { id, revision }, () => null)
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
      if (before.revision !== input.revision) return { status: 'conflict' }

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
        // Повторные подтверждённые успехи восстанавливают доверие и снимают пометку пересмотра.
        // Сигнал better_alternative тоже снимаем: он выставлялся из-за прежних серий сбоев.
        needsReview = false
        reviewReason = null
        signals = signals.filter(s => s.kind !== 'repeated_failures' && s.kind !== 'better_alternative')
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
   * обратимая автоархивация). При изменении карточки пользователем возвращает conflict.
   */
  applyReviewDecision(ctx: StoreContext, input: ReviewCardUpdateInput): Promise<ReviewCardUpdateResult> {
    return this.access(async (db, items) => {
      const before = items.get(input.id)
      if (!before) return { status: 'missing' }
      if (before.archivedAt !== null) return { status: 'already_archived' }
      if (before.revision !== input.revision) return { status: 'conflict' }

      const now = Math.max(input.at ?? Date.now(), before.updatedAt)
      const signals = sanitizeSignals(input.stalenessSignals, before.createdAt, now)
      const reviewReason = input.needsReview ? sanitizeExperienceNote(input.reviewReason, 200) : null
      const archiveReason = input.archive ? (sanitizeExperienceNote(input.archive.reason, 200) ?? 'Устаревшее решение') : null
      const replacedById = input.archive?.replacedById && /^ex-[a-f0-9]{32}$/.test(input.archive.replacedById)
        ? input.archive.replacedById
        : before.replacedById

      const next: Experience = {
        ...before,
        revision: before.revision + 1,
        updatedAt: now,
        stalenessSignals: signals,
        needsReview: input.archive ? false : input.needsReview,
        reviewReason: input.archive ? null : reviewReason,
        archivedAt: input.archive ? now : null,
        archiveReason: input.archive ? archiveReason : before.archiveReason,
        replacedById: input.archive ? (replacedById ?? null) : before.replacedById,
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
      return { status: input.archive ? 'archived' : 'updated', item: next }
    }, () => trusted(ctx))
  }

  /**
   * Транзакционное объединение двух дубликатов: сохраняет полезную информацию и статистику
   * без двойного учёта, а вторичную запись обратимо архивирует со ссылкой replacedById.
   */
  mergeCards(ctx: StoreContext, input: MergeCardsInput): Promise<MergeCardsResult> {
    return this.access(async (db, items) => {
      if (input.targetId === input.sourceId) throw new ExperienceError('invalid')
      const targetBefore = items.get(input.targetId)
      const sourceBefore = items.get(input.sourceId)
      if (!targetBefore || !sourceBefore) throw new ExperienceError('missing')
      if (targetBefore.archivedAt !== null || sourceBefore.archivedAt !== null) throw new ExperienceError('conflict')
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
        draft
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

  /** Чтение зашифрованных служебных метаданных (состояние ревизии, отчёты, предложения). */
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
   * Полная очистка хранилища (вызывается при очистке памяти).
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
