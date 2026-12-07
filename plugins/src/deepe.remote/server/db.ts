/**
 * SQLite объекта Hub (docs/REMOTE_PLAN.md, раздел 12): схема, миграции и запросы.
 * Сервер хранит только привязки, сессии, журнал и счётчики попыток. Чатов, настроек,
 * файлов и подписок на уведомления здесь нет.
 * Записи считаются в пределе Workers Free (100 000 строк в сутки), поэтому запросы пишут
 * только при изменении: last_seen не чаще раза в 10 минут, счётчики без записи при отказе.
 */
import { isAuditKind, isRole, type AuditEntry, type AuditKind, type Role } from '../shared/protocol.ts'

/** Миграции по порядку: индекс + 1 это версия схемы после миграции. */
const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE devices(id TEXT PRIMARY KEY, name TEXT NOT NULL, sign_key TEXT NOT NULL, cert TEXT NOT NULL,
       added_at INTEGER NOT NULL, last_seen INTEGER NOT NULL)`,
    `CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL, role TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE INDEX sessions_device ON sessions(device_id)`,
    `CREATE TABLE pairings(id TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE audit(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL)`,
    `CREATE TABLE counters(key TEXT PRIMARY KEY, value INTEGER NOT NULL, until INTEGER NOT NULL)`
  ]
]

export const SCHEMA_VERSION = MIGRATIONS.length

/** Сколько записей журнала хранит сервер. */
const AUDIT_KEEP = 500
const TOUCH_EVERY_MS = 10 * 60_000

export type DeviceRow = {
  id: string
  name: string
  sign_key: string
  cert: string
  added_at: number
  last_seen: number
}

export type PairingRow = {
  id: string
  payload: string
  status: string
  created_at: number
}

type MetaRow = { value: string }
type SessionRow = { device_id: string; role: string; expires_at: number }
type CounterRow = { value: number; until: number }
type AuditRow = { ts: number; kind: string; detail: string }
type IdRow = { id: string }

export class Db {
  private readonly sql: SqlStorage

  constructor(storage: DurableObjectStorage) {
    this.sql = storage.sql
    storage.transactionSync(() => this.migrate())
  }

  /** Схема до SCHEMA_VERSION. Версия хранится в meta.schema_version. */
  private migrate(): void {
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    let version = Number(this.meta('schema_version') ?? '0')
    if (!Number.isInteger(version) || version < 0 || version > MIGRATIONS.length) {
      throw new Error(`Неизвестная версия схемы: ${version}`)
    }
    while (version < MIGRATIONS.length) {
      for (const query of MIGRATIONS[version]) this.sql.exec(query)
      version++
      this.setMeta('schema_version', String(version))
    }
  }

  meta(key: string): string | null {
    return this.sql.exec<MetaRow>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null
  }

  setMeta(key: string, value: string): void {
    this.sql.exec('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)', key, value)
  }

  /** Сервер привязан к другому ПК: устройства, сессии и привязки прошлого ПК не нужны. */
  reset(): void {
    this.sql.exec('DELETE FROM devices')
    this.sql.exec('DELETE FROM sessions')
    this.sql.exec('DELETE FROM pairings')
  }

  // ─── устройства ────────────────────────────────────────────────────────────

  device(id: string): DeviceRow | null {
    return this.sql.exec<DeviceRow>('SELECT * FROM devices WHERE id = ?', id).toArray()[0] ?? null
  }

  deviceIds(): string[] {
    return this.sql.exec<IdRow>('SELECT id FROM devices').toArray().map((row) => row.id)
  }

  putDevice(row: DeviceRow): void {
    this.sql.exec(
      'INSERT OR REPLACE INTO devices(id, name, sign_key, cert, added_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)',
      row.id,
      row.name,
      row.sign_key,
      row.cert,
      row.added_at,
      row.last_seen
    )
  }

  /** Удалить устройство и его сессии. Ответ: имя удалённого или null. */
  deleteDevice(id: string): string | null {
    const row = this.device(id)
    if (!row) return null
    this.sql.exec('DELETE FROM devices WHERE id = ?', id)
    this.sql.exec('DELETE FROM sessions WHERE device_id = ?', id)
    return row.name
  }

  /** last_seen не чаще раза в 10 минут. */
  touchDevice(row: DeviceRow, now: number): void {
    if (now - row.last_seen < TOUCH_EVERY_MS) return
    this.sql.exec('UPDATE devices SET last_seen = ? WHERE id = ?', now, row.id)
  }

  // ─── сессии ────────────────────────────────────────────────────────────────

  putSession(tokenHash: string, deviceId: string, role: Role, expiresAt: number, now: number): void {
    this.sql.exec('DELETE FROM sessions WHERE expires_at <= ?', now)
    this.sql.exec(
      'INSERT INTO sessions(token_hash, device_id, role, expires_at) VALUES (?, ?, ?, ?)',
      tokenHash,
      deviceId,
      role,
      expiresAt
    )
  }

  session(tokenHash: string, now: number): { deviceId: string; role: Role; expiresAt: number } | null {
    const row = this.sql
      .exec<SessionRow>('SELECT device_id, role, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?', tokenHash, now)
      .toArray()[0]
    return row && isRole(row.role) ? { deviceId: row.device_id, role: row.role, expiresAt: row.expires_at } : null
  }

  // ─── привязки ──────────────────────────────────────────────────────────────

  putPairing(id: string, payload: string, now: number, ttl: number): void {
    this.sql.exec('DELETE FROM pairings WHERE created_at <= ?', now - ttl * 12)
    this.sql.exec('INSERT INTO pairings(id, payload, status, created_at) VALUES (?, ?, ?, ?)', id, payload, 'pending', now)
  }

  pairing(id: string): PairingRow | null {
    return this.sql.exec<PairingRow>('SELECT * FROM pairings WHERE id = ?', id).toArray()[0] ?? null
  }

  /** Привязки, которые ещё ждут ответа ПК. */
  openPairings(since: number): PairingRow[] {
    return this.sql.exec<PairingRow>("SELECT * FROM pairings WHERE status = 'pending' AND created_at > ?", since).toArray()
  }

  setPairingStatus(id: string, status: string): void {
    this.sql.exec('UPDATE pairings SET status = ? WHERE id = ?', status, id)
  }

  // ─── журнал ────────────────────────────────────────────────────────────────

  audit(kind: AuditKind, detail: string, now: number): void {
    this.sql.exec('INSERT INTO audit(ts, kind, detail) VALUES (?, ?, ?)', now, kind, detail.slice(0, 200))
    this.sql.exec('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - ?', AUDIT_KEEP)
  }

  /** Последние записи, новые первыми. */
  auditList(limit: number): AuditEntry[] {
    return this.sql
      .exec<AuditRow>('SELECT ts, kind, detail FROM audit ORDER BY id DESC LIMIT ?', limit)
      .toArray()
      .flatMap((row) => (isAuditKind(row.kind) ? [{ ts: row.ts, kind: row.kind, detail: row.detail }] : []))
  }

  // ─── ограничение попыток ───────────────────────────────────────────────────

  /** Попытка по ключу: не больше limit за окно windowMs. Отказ ничего не пишет. */
  hit(key: string, limit: number, windowMs: number, now: number): boolean {
    const row = this.sql.exec<CounterRow>('SELECT value, until FROM counters WHERE key = ?', key).toArray()[0]
    if (!row || row.until <= now) {
      this.sql.exec('INSERT OR REPLACE INTO counters(key, value, until) VALUES (?, 1, ?)', key, now + windowMs)
      return true
    }
    if (row.value >= limit) return false
    this.sql.exec('UPDATE counters SET value = value + 1 WHERE key = ?', key)
    return true
  }
}
