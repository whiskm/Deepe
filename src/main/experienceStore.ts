import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { duplicateExperience, experienceDraft, ExperienceError, readExperience, type Experience } from '../shared/experience'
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

type Context = Pick<ToolContext, 'sources'>
const MAX_RECORDS = 2000

function trusted(ctx: Context): void {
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

function dataVersion(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA data_version').get()?.data_version)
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

  private change<T extends Experience | null>(ctx: Context, target: { id: string; revision: number } | null,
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

  add(ctx: Context, raw: unknown): Promise<Experience> {
    return this.change(ctx, null, (_, now) => ({
      ...experienceDraft(raw), id: 'ex-' + randomUUID().replaceAll('-', ''), revision: 1,
      createdAt: now, updatedAt: now, archivedAt: null, successes: 0, failures: 0, lastUsedAt: null
    }))
  }

  update(ctx: Context, id: string, revision: number, patch: unknown): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => ({
      ...before!, ...experienceDraft(patch, before), revision: revision + 1, updatedAt: now,
      // Подтверждения старого решения не переносим на изменённый текст.
      successes: 0, failures: 0, lastUsedAt: null
    }))
  }

  archive(ctx: Context, id: string, revision: number, archived: boolean): Promise<Experience> {
    return this.change(ctx, { id, revision }, (before, now) => ({
      ...before!, revision: revision + 1, updatedAt: now, archivedAt: archived ? now : null
    }))
  }

  async delete(ctx: Context, id: string, revision: number): Promise<void> {
    await this.change(ctx, { id, revision }, () => null)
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
