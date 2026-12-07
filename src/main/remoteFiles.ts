/**
 * Файлы телефона в ядре: папка входящих и токены скачивания.
 *
 * Плагин «Удалённое подключение» кладёт файлы с телефона в `userData/remote-inbox/`. Ядро берёт
 * оттуда вложения, импорт настроек и плагин из файла и проверяет, что путь не выходит из папки.
 * Экспорт для телефона пишется в папку ПК как обычно, а телефон получает токен на этот файл.
 */
import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdirSync, promises as fs } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import type { RemoteDownloadRef } from '../shared/api'

/** Сколько живёт токен скачивания. */
const DOWNLOAD_TTL_MS = 10 * 60 * 1000
/** Не больше стольких токенов одновременно: старые вытесняются. */
const MAX_DOWNLOADS = 50

const downloads = new Map<string, { path: string; at: number }>()

export function remoteInboxDir(): string {
  const dir = join(app.getPath('userData'), 'remote-inbox')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Настоящий путь файла внутри папки входящих; null, если путь ведёт наружу или файла нет. */
export async function inboxFile(path: unknown): Promise<string | null> {
  if (typeof path !== 'string' || !path) return null
  try {
    const root = await fs.realpath(remoteInboxDir())
    const real = await fs.realpath(path)
    const rel = relative(root, real)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    const stat = await fs.stat(real)
    return stat.isFile() ? real : null
  } catch {
    return null
  }
}

/** Токен на файл ПК для скачивания на телефон. */
export function addDownload(path: string): RemoteDownloadRef {
  const now = Date.now()
  for (const [token, entry] of downloads) if (now - entry.at > DOWNLOAD_TTL_MS) downloads.delete(token)
  while (downloads.size >= MAX_DOWNLOADS) {
    const oldest = downloads.keys().next().value
    if (oldest === undefined) break
    downloads.delete(oldest)
  }
  const token = randomBytes(16).toString('hex')
  downloads.set(token, { path, at: now })
  return { kind: 'download', token }
}

/** Путь по токену скачивания; null, если токена нет или он истёк. */
export function downloadPath(token: string): string | null {
  const entry = downloads.get(String(token ?? ''))
  if (!entry) return null
  if (Date.now() - entry.at > DOWNLOAD_TTL_MS) {
    downloads.delete(token)
    return null
  }
  return entry.path
}
