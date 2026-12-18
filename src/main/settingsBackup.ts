/**
 * Полный файл настроек Deepe: кроме settings.json (все поля схемы) в него входят отдельные
 * хранилища приложения — «Погружение», расписание, серверы MCP, настройки плагинов и свои обои.
 * Секреты (ключ API и значения переменных/заголовков MCP) не экспортируются.
 *
 * Модуль без импортов Electron: его проверяют тесты (scripts/check-settings-transfer.cjs).
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'

export const BACKUP_APP = 'deepe'
export const BACKUP_KIND = 'full'
export const WALLPAPER_MAX_MB = 30

/** Свои обои окна приложения: расширение → тип картинки. */
export const WALLPAPER_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
}

export interface BackupWallpaper {
  ext: string
  data: string
}

export interface SettingsSnapshot {
  version: number
  values: Record<string, unknown>
}

export interface FullBackup {
  app: 'deepe'
  kind: 'full'
  version: number
  exportedAt: number
  appVersion?: string
  settings: SettingsSnapshot
  immersion: unknown
  schedule: unknown
  mcp: unknown
  plugins: unknown
  wallpaper: BackupWallpaper | null
}

export interface FullBackupInput {
  settings: SettingsSnapshot
  immersion: unknown
  schedule: unknown
  mcp: unknown
  plugins: unknown
  wallpaper: BackupWallpaper | null
}

export function wallpaperDir(userData: string): string {
  return join(userData, 'wallpaper')
}

/** Файл своих обоев (custom.<расширение>) или null, если его нет. */
export function findCustomWallpaper(userData: string): string | null {
  try {
    const dir = wallpaperDir(userData)
    const name = readdirSync(dir).find((f) => f.startsWith('custom.') && WALLPAPER_TYPES[extname(f).toLowerCase()])
    return name ? join(dir, name) : null
  } catch {
    return null
  }
}

/** Своя картинка обоев в base64 для полного файла настроек. */
export function readWallpaperBackup(userData: string): BackupWallpaper | null {
  const file = findCustomWallpaper(userData)
  if (!file) return null
  const ext = extname(file).toLowerCase()
  return { ext, data: readFileSync(file).toString('base64') }
}

/** Записать свои обои из полного файла; старую картинку убрать. */
export function writeWallpaperBackup(userData: string, part: unknown): boolean {
  if (!part || typeof part !== 'object' || Array.isArray(part)) return false
  const { ext, data } = part as { ext?: unknown; data?: unknown }
  if (typeof ext !== 'string' || !WALLPAPER_TYPES[ext.toLowerCase()]) throw new Error('Неверный формат обоев')
  if (typeof data !== 'string' || !data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) throw new Error('Повреждён файл обоев')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0) throw new Error('Пустой файл обоев')
  if (bytes.length > WALLPAPER_MAX_MB * 1024 * 1024) throw new Error(`Обои больше ${WALLPAPER_MAX_MB} МБ`)
  const dir = wallpaperDir(userData)
  mkdirSync(dir, { recursive: true })
  const target = join(dir, `custom${ext.toLowerCase()}`)
  const old = findCustomWallpaper(userData)
  writeFileSync(target, bytes)
  if (old && old !== target) rmSync(old, { force: true })
  return true
}

export function makeFullBackup(input: FullBackupInput, meta: { now: number; appVersion?: string }): FullBackup {
  return {
    app: BACKUP_APP,
    kind: BACKUP_KIND,
    version: input.settings.version,
    exportedAt: meta.now,
    ...(meta.appVersion ? { appVersion: meta.appVersion } : {}),
    settings: { version: input.settings.version, values: input.settings.values },
    immersion: input.immersion ?? null,
    schedule: input.schedule ?? null,
    mcp: input.mcp ?? null,
    plugins: input.plugins ?? null,
    wallpaper: input.wallpaper ?? null
  }
}

export function isFullBackup(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const r = raw as Record<string, unknown>
  return r.app === BACKUP_APP && r.kind === BACKUP_KIND
}

/** Проверить форму полного файла до того, как что-то менять в настройках. */
export function parseFullBackup(raw: unknown): FullBackup {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Это не файл настроек Deepe')
  const r = raw as Record<string, unknown>
  if (!isFullBackup(r)) {
    if (r.app === BACKUP_APP && r.values && typeof r.values === 'object') {
      throw new Error('Это обычный экспорт настроек. Нажмите «Импорт» в строке «Перенос настроек».')
    }
    throw new Error('Это не файл полного экспорта настроек Deepe')
  }
  const settings = r.settings as Record<string, unknown> | undefined
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('В файле нет блока настроек')
  const values = settings.values
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('В файле нет значений настроек')
  const wallpaper = r.wallpaper
  if (wallpaper !== null && wallpaper !== undefined) {
    if (typeof wallpaper !== 'object' || Array.isArray(wallpaper)) throw new Error('Неверный блок обоев')
    const w = wallpaper as Record<string, unknown>
    if (typeof w.ext !== 'string' || typeof w.data !== 'string') throw new Error('Неверный блок обоев')
  }
  return { ...(r as unknown as FullBackup), wallpaper: (wallpaper as BackupWallpaper | null | undefined) ?? null }
}
