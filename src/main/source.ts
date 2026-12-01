import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

/**
 * Исходники Дипи на GitHub (публичный репозиторий whiskm/deepe): список файлов, чтение и поиск.
 *
 * Архив нужной версии (тег vX.Y.Z или ветка main) скачивается один раз с codeload.github.com, без токена,
 * и хранится в папке данных (source/). Из архива берутся только текстовые файлы до MAX_FILE байт.
 */

export const REPO = 'whiskm/deepe'
export const REPO_URL = `https://github.com/${REPO}`
const MAX_FILE = 1024 * 1024
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|exe|dll|node|zip|gz|7z|woff2?|ttf|otf|mp3|mp4|wav|pdf)$/i

type Files = Map<string, string>
const cache = new Map<string, Files>()

/** Ссылка архива: тег версии или ветка. */
function archiveUrl(ref: string): string {
  return ref === 'main' ? `https://codeload.github.com/${REPO}/tar.gz/refs/heads/main` : `https://codeload.github.com/${REPO}/tar.gz/refs/tags/${ref}`
}

/** Строка из заголовка tar: до первого нулевого байта. */
function field(buf: Buffer, start: number, length: number): string {
  const end = buf.indexOf(0, start)
  return buf.toString('utf8', start, end >= 0 && end < start + length ? end : start + length)
}

/**
 * Текстовые файлы из tar (ustar и pax-длинные имена GitHub). Путь без первой папки архива (deepe-0.17.1/).
 * Модуль без сети: проверяется юнит-тестом.
 */
export function readTar(tar: Buffer): Files {
  const files: Files = new Map()
  let offset = 0
  let longName: string | null = null
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    const name = field(header, 0, 100)
    const prefix = field(header, 345, 155)
    const size = parseInt(field(header, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const body = tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      // pax: «NN path=...\n» задаёт длинное имя следующего файла
      const m = /\d+ path=([^\n]+)\n/.exec(body.toString('utf8'))
      longName = m ? m[1] : null
      continue
    }
    if (type === 'g') continue
    const full = longName ?? (prefix ? `${prefix}/${name}` : name)
    longName = null
    if (type !== '0' && type !== '\0') continue
    const path = full.split('/').slice(1).join('/')
    if (!path || size > MAX_FILE || BINARY.test(path) || body.subarray(0, 8000).includes(0)) continue
    files.set(path, body.toString('utf8'))
  }
  return files
}

async function load(ref: string): Promise<Files> {
  const known = cache.get(ref)
  if (known) return known
  const dir = join(app.getPath('userData'), 'source')
  const file = join(dir, `${ref.replace(/[^\w.-]/g, '_')}.tar.gz`)
  let gz: Buffer | null = null
  // ветка main меняется: её архив скачиваем заново раз за запуск, архив тега версии хранится на диске
  if (ref !== 'main') gz = await fs.readFile(file).catch(() => null)
  if (!gz) {
    try {
      const res = await fetch(archiveUrl(ref), { signal: AbortSignal.timeout(60_000) })
      if (!res.ok) throw new Error(`GitHub не отдал архив ${ref}: HTTP ${res.status}.`)
      gz = Buffer.from(await res.arrayBuffer())
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(file, gz).catch(() => undefined)
    } catch (err) {
      // нет сети: ветка main из прошлой скачанной копии
      gz = ref === 'main' ? await fs.readFile(file).catch(() => null) : null
      if (!gz) throw err
    }
  }
  const files = readTar(gunzipSync(gz))
  cache.set(ref, files)
  return files
}

/** Версия, установленная у пользователя: тег vX.Y.Z. */
function installedRef(): string {
  return `v${app.getVersion()}`
}

export interface SourceArgs {
  action: string
  path?: string
  query?: string
  ref?: string
}

/** Инструмент source: list, read, search. Возвращает текст для модели. */
export async function sourceTool(args: SourceArgs): Promise<string> {
  let ref = args.ref === 'main' ? 'main' : installedRef()
  let files: Files
  try {
    files = await load(ref)
  } catch (err) {
    // тега этой версии на GitHub ещё нет (сборка из исходников): читаем ветку main
    if (ref === 'main') throw err
    ref = 'main'
    files = await load(ref)
  }
  const where = ref === 'main' ? 'ветка main' : `твоя версия (${ref})`
  const path = String(args.path ?? '').replace(/^\/+|\/+$/g, '')
  if (args.action === 'list') {
    const names = [...files.keys()].filter((p) => !path || p === path || p.startsWith(`${path}/`)).sort()
    if (names.length === 0) return `В ${where} нет файлов в «${path}».`
    return `${REPO_URL}, ${where}, ${names.length} текстовых файлов${path ? ` в ${path}` : ''}:\n${names.slice(0, 400).join('\n')}${names.length > 400 ? `\n… и ещё ${names.length - 400}` : ''}`
  }
  if (args.action === 'read') {
    const text = files.get(path)
    if (text === undefined) return `Нет файла «${path}» в ${where}. Список: action=list.`
    return `${path} (${where}):\n${text}`
  }
  if (args.action === 'search') {
    const q = String(args.query ?? '').trim()
    if (!q) return 'Нужен query: что искать.'
    const needle = q.toLowerCase()
    const hits: string[] = []
    for (const [name, text] of files) {
      if (path && !name.startsWith(path)) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length && hits.length < 120; i++) {
        if (lines[i].toLowerCase().includes(needle)) hits.push(`${name}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
      }
    }
    return hits.length ? `«${q}» в ${where}, ${hits.length} совпадений${hits.length >= 120 ? ' (первые 120)' : ''}:\n${hits.join('\n')}` : `«${q}» в ${where} не найдено.`
  }
  return 'action: list, read или search.'
}
