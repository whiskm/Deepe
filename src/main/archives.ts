import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { createGunzip } from 'node:zlib'
import { basename, dirname, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { openPromise, type Entry, type ZipFile } from 'yauzl'
import JSZip from 'jszip'

/**
 * Архивы для Дипи: zip (yauzl читает потоком, jszip пишет), tar и tar.gz (свой разбор потоком).
 *
 * Распаковка защищена от «zip-slip» (пути с .. и дисками), ссылок, зашифрованных записей и архивных
 * бомб: число записей, общий распакованный объём и сжатие одной записи ограничены. Имена из старых
 * русских zip (без флага UTF-8) читаются в кодировке DOS 866, как их пишет «Сжатая папка» Windows.
 *
 * Модуль без Electron: проверяется юнит-тестами (scripts/check-archives.cjs).
 */

export type ArchiveKind = 'zip' | 'tar' | 'tgz'

export interface ArchiveEntry {
  /** путь внутри архива через «/», уже проверенный и очищенный */
  name: string
  size: number
  /** сжатый размер (у tar совпадает с size) */
  packed: number
  dir: boolean
  mtime?: number
  /** почему запись не распаковывается: зашифрована, ссылка, служебная папка macOS */
  skip?: string
}

export interface ExtractLimits {
  entries: number
  /** сумма распакованных размеров, байт */
  bytes: number
}

export const DEFAULT_LIMITS: ExtractLimits = { entries: 20000, bytes: 2 * 1024 * 1024 * 1024 }
/** Во сколько раз запись может сжаться, прежде чем считаться бомбой (при размере больше 64 МБ). */
const BOMB_RATIO = 1000
const BOMB_MIN = 64 * 1024 * 1024

const IS_WIN = process.platform === 'win32'
const ILLEGAL = /[<>:"|?*\u0000-\u001f]/g
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i

/** Вид архива по подписи файла и расширению. null: не архив. */
export async function archiveKind(path: string): Promise<ArchiveKind | null> {
  const lower = path.toLowerCase()
  let head: Buffer
  try {
    const handle = await fs.open(path, 'r')
    try {
      head = Buffer.alloc(512)
      const { bytesRead } = await handle.read(head, 0, 512, 0)
      head = head.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5) && (head[3] === 4 || head[3] === 6)) return 'zip'
  // gzip: считаем tar.gz; одиночный .gz без tar внутри разбор tar отвергнет с понятной ошибкой
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) return 'tgz'
  if (head.length >= 262 && head.toString('latin1', 257, 262) === 'ustar') return 'tar'
  if (/\.tar$/.test(lower) && head.length >= 512) return 'tar'
  return null
}

/**
 * Путь записи архива → части пути для диска или null, если запись опасна (абсолютный путь, диск, «..»).
 * Запрещённые в Windows символы заменяются на «_», служебные имена (CON, NUL…) получают «_» спереди.
 */
export function safeEntryParts(raw: string): string[] | null {
  const name = String(raw).replace(/\\/g, '/')
  if (name.startsWith('/') || /^[a-z]:/i.test(name)) return null
  const parts: string[] = []
  for (const piece of name.split('/')) {
    if (piece === '' || piece === '.') continue
    if (piece === '..') return null
    let clean = piece.replace(ILLEGAL, '_').replace(/[. ]+$/g, '')
    if (!clean) clean = '_'
    if (RESERVED.test(clean)) clean = `_${clean}`
    parts.push(clean.slice(0, 200))
  }
  return parts.length > 0 ? parts : null
}

/** Имя записи zip: UTF-8 (флаг 11 или поле Info-ZIP 0x7075), иначе DOS 866. */
export function decodeZipName(raw: Buffer, utf8Flag: boolean, extra: Array<{ id: number; data: Buffer }> = []): string {
  const unicode = extra.find((f) => f.id === 0x7075 && f.data.length > 5 && f.data[0] === 1)
  if (unicode) return unicode.data.subarray(5).toString('utf8')
  if (utf8Flag) return raw.toString('utf8')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    return new TextDecoder('ibm866').decode(raw)
  }
}

function zipEntryInfo(entry: Entry): ArchiveEntry | null {
  const rawName = entry.fileName as unknown as Buffer | string
  const decoded = Buffer.isBuffer(rawName)
    ? decodeZipName(rawName, (entry.generalPurposeBitFlag & 0x800) !== 0, entry.extraFields)
    : String(rawName)
  const dir = decoded.endsWith('/') || decoded.endsWith('\\')
  const parts = safeEntryParts(decoded)
  if (!parts) return { name: decoded, size: entry.uncompressedSize, packed: entry.compressedSize, dir, skip: 'опасный путь' }
  const name = parts.join('/')
  const kind = (entry.externalFileAttributes >>> 16) & 0o170000
  let skip: string | undefined
  if (kind === 0o120000) skip = 'ссылка'
  else if (entry.isEncrypted()) skip = 'зашифрован паролем'
  else if (parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store') skip = 'служебный файл macOS'
  else if (!dir && entry.uncompressedSize > BOMB_MIN && entry.uncompressedSize > entry.compressedSize * BOMB_RATIO) skip = 'подозрительно сильное сжатие'
  let mtime: number | undefined
  try {
    mtime = entry.getLastModDate().getTime()
  } catch {
    mtime = undefined
  }
  return { name, size: entry.uncompressedSize, packed: entry.compressedSize, dir, mtime, skip }
}

async function openZip(path: string): Promise<ZipFile> {
  return openPromise(path, { decodeStrings: false, validateEntrySizes: true, strictFileNames: false })
}

/* ------------------------------ tar ------------------------------ */

interface TarHeader {
  name: string
  size: number
  type: string
  mtime?: number
}

function tarField(buf: Buffer, start: number, length: number): string {
  const end = buf.indexOf(0, start)
  return buf.toString('utf8', start, end >= 0 && end < start + length ? end : start + length)
}

function tarNumber(buf: Buffer, start: number, length: number): number {
  // base-256 (GNU) для больших файлов: старший бит первого байта
  if (buf[start] & 0x80) {
    let n = 0
    for (let i = start + 1; i < start + length; i++) n = n * 256 + buf[i]
    return n
  }
  return parseInt(tarField(buf, start, length).trim() || '0', 8) || 0
}

/**
 * Обход tar потоком: для каждой записи onEntry(header, body). body: поток данных записи, его нужно
 * прочитать или пропустить (resume). Длинные имена: pax (x) и GNU (L).
 */
async function walkTar(source: Readable, onEntry: (h: TarHeader, body: Readable | null) => Promise<void>): Promise<void> {
  let buffer: Buffer = Buffer.alloc(0)
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  let done = false
  const fill = async (n: number): Promise<boolean> => {
    while (buffer.length < n && !done) {
      const next = await chunks.next()
      if (next.done) done = true
      else buffer = buffer.length === 0 ? next.value : Buffer.concat([buffer, next.value])
    }
    return buffer.length >= n
  }
  const take = (n: number): Buffer => {
    const out = buffer.subarray(0, n)
    buffer = buffer.subarray(n)
    return out
  }
  let longName: string | null = null
  for (;;) {
    if (!(await fill(512))) break
    const header = take(512)
    if (header.every((b) => b === 0)) break
    const name = tarField(header, 0, 100)
    const prefix = header.toString('latin1', 257, 262) === 'ustar' ? tarField(header, 345, 155) : ''
    const size = tarNumber(header, 124, 12)
    const type = String.fromCharCode(header[156] || 48)
    const mtime = tarNumber(header, 136, 12) * 1000 || undefined
    const padded = Math.ceil(size / 512) * 512
    if (type === 'x' || type === 'L' || type === 'g') {
      if (!(await fill(padded))) break
      const body = take(padded).subarray(0, size)
      if (type === 'x') {
        const m = /\d+ path=([^\n]+)\n/.exec(body.toString('utf8'))
        longName = m ? m[1] : longName
      } else if (type === 'L') {
        longName = body.toString('utf8').replace(/\0+$/, '')
      }
      continue
    }
    const full = longName ?? (prefix ? `${prefix}/${name}` : name)
    longName = null
    // тело записи: отдаём потоком по кускам, не держа весь файл в памяти
    let left = size
    const body = size > 0
      ? Readable.from((async function* () {
          while (left > 0) {
            if (buffer.length === 0 && !(await fill(1))) throw new Error('tar оборвался посреди файла')
            const piece = take(Math.min(left, buffer.length))
            left -= piece.length
            yield piece
          }
        })())
      : null
    await onEntry({ name: full, size, type, mtime }, body)
    // запись не прочитана (пропущена): дочитываем её байты
    while (left > 0) {
      if (buffer.length === 0 && !(await fill(1))) throw new Error('tar оборвался посреди файла')
      const piece = take(Math.min(left, buffer.length))
      left -= piece.length
    }
    const pad = padded - size
    if (pad > 0 && !(await fill(pad))) break
    take(pad)
  }
}

function tarStream(path: string, kind: 'tar' | 'tgz'): Readable {
  const file = createReadStream(path)
  if (kind === 'tar') return file
  const gunzip = createGunzip()
  file.on('error', (err) => gunzip.destroy(err))
  return file.pipe(gunzip)
}

function tarEntryInfo(h: TarHeader): ArchiveEntry | null {
  // 0 и NUL: файл, 5: папка; остальное (ссылки, устройства) не распаковывается
  const dir = h.type === '5'
  const file = h.type === '0' || h.type === '\0' || h.type === '7'
  const parts = safeEntryParts(h.name)
  if (!parts) return { name: h.name, size: h.size, packed: h.size, dir, skip: 'опасный путь' }
  const skip = dir || file ? undefined : h.type === '1' || h.type === '2' ? 'ссылка' : 'особый файл'
  return { name: parts.join('/'), size: h.size, packed: h.size, dir, mtime: h.mtime, skip }
}

/* ------------------------------ общий API ------------------------------ */

/** Список записей архива. */
export async function listArchive(path: string, kind: ArchiveKind, max = 100000): Promise<ArchiveEntry[]> {
  const out: ArchiveEntry[] = []
  if (kind === 'zip') {
    const zip = await openZip(path)
    try {
      for await (const entry of zip.eachEntry()) {
        const info = zipEntryInfo(entry)
        if (info) out.push(info)
        if (out.length >= max) break
      }
    } finally {
      zip.close()
    }
    return out
  }
  await walkTar(tarStream(path, kind), async (h) => {
    const info = tarEntryInfo(h)
    if (info && out.length < max) out.push(info)
  })
  return out
}

export interface ExtractResult {
  /** записанные файлы: путь от папки назначения */
  written: string[]
  /** файлы, которые уже были и не перезаписаны */
  existed: string[]
  /** пропущенные записи с причиной */
  skipped: Array<{ name: string; why: string }>
  bytes: number
}

export interface ExtractOptions {
  /** только эти записи (точный путь или папка с «/» в конце) */
  only?: string[]
  overwrite?: boolean
  limits?: ExtractLimits
  /** перед перезаписью существующего файла: снимок для отката */
  beforeOverwrite?: (path: string) => Promise<void>
  /** перед созданием нового файла: пометка для отката (новый файл откат удалит) */
  beforeCreate?: (path: string) => Promise<void>
  signal?: AbortSignal
}

function wanted(name: string, only: string[] | undefined): boolean {
  if (!only || only.length === 0) return true
  return only.some((o) => {
    const p = o.replace(/\\/g, '/').replace(/^\/+/, '')
    return name === p || name === p.replace(/\/+$/, '') || name.startsWith(p.endsWith('/') ? p : `${p}/`)
  })
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch {
    return false
  }
}

/** Внутри ли target папки root (после нормализации). */
function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !rel.includes(`..${sep}`) && !/^[a-z]:/i.test(rel) && !rel.startsWith(sep)
}

/** Распаковать архив в папку dest. Ошибка: при нарушении пределов (распакованное до этого остаётся). */
export async function extractArchive(path: string, kind: ArchiveKind, dest: string, opts: ExtractOptions = {}): Promise<ExtractResult> {
  const limits = opts.limits ?? DEFAULT_LIMITS
  const result: ExtractResult = { written: [], existed: [], skipped: [], bytes: 0 }
  let count = 0
  await fs.mkdir(dest, { recursive: true })
  const root = await fs.realpath(dest)

  const place = async (info: ArchiveEntry, open: () => Promise<Readable | null>): Promise<void> => {
    if (opts.signal?.aborted) throw new Error('Распаковка остановлена.')
    if (!wanted(info.name, opts.only)) return
    if (info.skip) {
      // папки без файлов в отчёт не идут: их файлы попадут туда сами, с той же причиной
      if (!info.dir) result.skipped.push({ name: info.name, why: info.skip })
      return
    }
    count += 1
    if (count > limits.entries) throw new Error(`В архиве больше ${limits.entries} записей: распаковка остановлена.`)
    const target = join(root, ...info.name.split('/'))
    if (!inside(root, target)) {
      result.skipped.push({ name: info.name, why: 'путь вне папки распаковки' })
      return
    }
    if (info.dir) {
      await fs.mkdir(target, { recursive: true })
      return
    }
    result.bytes += info.size
    if (result.bytes > limits.bytes) throw new Error(`Распакованный объём больше ${Math.round(limits.bytes / 1024 / 1024)} МБ: распаковка остановлена.`)
    await fs.mkdir(dirname(target), { recursive: true })
    // родительская папка могла оказаться ссылкой из прошлой распаковки: проверяем реальный путь
    const parent = await fs.realpath(dirname(target))
    if (parent !== root && !inside(root, parent)) {
      result.skipped.push({ name: info.name, why: 'путь вне папки распаковки' })
      return
    }
    if (await exists(target)) {
      if (!opts.overwrite) {
        result.existed.push(info.name)
        return
      }
      await opts.beforeOverwrite?.(target)
    } else await opts.beforeCreate?.(target)
    const body = await open()
    await pipeline(body ?? Readable.from([]), createWriteStream(target, { flags: 'w' }))
    if (info.mtime) await fs.utimes(target, new Date(), new Date(info.mtime)).catch(() => undefined)
    result.written.push(info.name)
  }

  if (kind === 'zip') {
    const zip = await openZip(path)
    try {
      for await (const entry of zip.eachEntry()) {
        const info = zipEntryInfo(entry)
        if (!info) continue
        await place(info, async () => zip.openReadStreamPromise(entry))
      }
    } finally {
      zip.close()
    }
  } else {
    await walkTar(tarStream(path, kind), async (h, body) => {
      const info = tarEntryInfo(h)
      if (!info) return
      await place(info, async () => body)
    })
  }
  return result
}

/** Прочитать одну запись архива в память (не больше maxBytes). */
export async function readArchiveEntry(path: string, kind: ArchiveKind, name: string, maxBytes: number): Promise<Buffer | string> {
  const want = name.replace(/\\/g, '/').replace(/^\/+/, '')
  let found: Buffer | string = `В архиве нет файла «${name}». Список: action list.`
  const collect = async (body: Readable | null): Promise<Buffer> => {
    const parts: Buffer[] = []
    let size = 0
    for await (const chunk of body ?? Readable.from([])) {
      size += (chunk as Buffer).length
      if (size > maxBytes) throw new Error(`Файл в архиве больше ${Math.round(maxBytes / 1024 / 1024)} МБ: распакуй его (action extract) и читай с диска.`)
      parts.push(chunk as Buffer)
    }
    return Buffer.concat(parts)
  }
  if (kind === 'zip') {
    const zip = await openZip(path)
    try {
      for await (const entry of zip.eachEntry()) {
        const info = zipEntryInfo(entry)
        if (!info || info.dir || info.name !== want) continue
        if (info.skip) return `«${info.name}»: ${info.skip}, прочитать нельзя.`
        found = await collect(await zip.openReadStreamPromise(entry))
        break
      }
    } finally {
      zip.close()
    }
    return found
  }
  await walkTar(tarStream(path, kind), async (h, body) => {
    const info = tarEntryInfo(h)
    if (typeof found !== 'string' || !info || info.dir || info.name !== want) return
    found = info.skip ? `«${info.name}»: ${info.skip}, прочитать нельзя.` : await collect(body)
  })
  return found
}

export interface PackItem {
  /** файл на диске */
  abs: string
  /** путь внутри архива через «/» */
  rel: string
}

/** Что положить в архив: файлы и папки целиком (без .git и node_modules, без ссылок). */
export async function collectPackItems(sources: string[], limits: ExtractLimits = DEFAULT_LIMITS): Promise<{ items: PackItem[]; skipped: string[]; bytes: number }> {
  const items: PackItem[] = []
  const skipped: string[] = []
  let bytes = 0
  const walk = async (abs: string, rel: string): Promise<void> => {
    const stat = await fs.lstat(abs)
    if (stat.isSymbolicLink()) {
      skipped.push(`${rel} (ссылка)`)
      return
    }
    if (stat.isDirectory()) {
      const name = basename(abs)
      if (name === '.git' || name === 'node_modules') {
        skipped.push(`${rel}/ (служебная папка)`)
        return
      }
      const entries = await fs.readdir(abs)
      if (entries.length === 0) items.push({ abs, rel: `${rel}/` })
      for (const entry of entries.sort()) await walk(join(abs, entry), `${rel}/${entry}`)
      return
    }
    if (!stat.isFile()) return
    bytes += stat.size
    if (items.length >= limits.entries) throw new Error(`Больше ${limits.entries} файлов: возьми папку поменьше.`)
    if (bytes > limits.bytes) throw new Error(`Больше ${Math.round(limits.bytes / 1024 / 1024)} МБ: возьми папку поменьше.`)
    items.push({ abs, rel })
  }
  for (const source of sources) await walk(source, basename(source))
  return { items, skipped, bytes }
}

/**
 * Файл, который открывается при первом чтении. JSZip принимает поток каждого файла заранее, а
 * createReadStream открыл бы все файлы сразу: на тысячах файлов это EMFILE.
 */
class LazyFileStream extends Readable {
  private handle: FileHandle | null = null

  constructor(private readonly path: string) {
    super({ highWaterMark: 256 * 1024 })
  }

  override _read(size: number): void {
    void this.pull(size)
  }

  private async pull(size: number): Promise<void> {
    try {
      if (!this.handle) this.handle = await fs.open(this.path, 'r')
      const buf = Buffer.allocUnsafe(Math.max(size, 64 * 1024))
      const { bytesRead } = await this.handle.read(buf, 0, buf.length, null)
      if (bytesRead === 0) {
        await this.release()
        this.push(null)
        return
      }
      this.push(buf.subarray(0, bytesRead))
    } catch (err) {
      this.destroy(err instanceof Error ? err : new Error(String(err)))
    }
  }

  private async release(): Promise<void> {
    const handle = this.handle
    this.handle = null
    await handle?.close().catch(() => undefined)
  }

  override _destroy(err: Error | null, cb: (err?: Error | null) => void): void {
    this.release().then(() => cb(err), () => cb(err))
  }
}

/** Самый большой zip, в который можно дописать: JSZip читает его в память целиком. */
const APPEND_MAX = 512 * 1024 * 1024

/**
 * Создать zip (или дописать в существующий: append). Имена в UTF-8 с флагом 11: их правильно
 * показывает Проводник Windows. Пишется во временный файл и переименовывается: при ошибке старый
 * архив не портится.
 */
export async function writeZip(dest: string, items: PackItem[], opts: { append?: boolean; level?: number; signal?: AbortSignal } = {}): Promise<{ count: number }> {
  if (opts.append && (await fs.stat(dest)).size > APPEND_MAX) throw new Error(`Архив больше ${APPEND_MAX / 1024 / 1024} МБ: дописать в него нельзя, создай новый.`)
  const zip = opts.append ? await JSZip.loadAsync(await fs.readFile(dest)) : new JSZip()
  let count = 0
  for (const item of items) {
    if (opts.signal?.aborted) throw new Error('Упаковка остановлена.')
    const rel = item.rel.replace(/\\/g, '/').replace(/^\/+/, '')
    if (rel.endsWith('/')) {
      zip.folder(rel.replace(/\/+$/, ''))
      continue
    }
    const stat = await fs.stat(item.abs)
    // ZIP DOS хранит местное время без часового пояса; JSZip берёт UTC-поля Date.
    const m = stat.mtime
    const dosLocal = new Date(Date.UTC(m.getFullYear(), m.getMonth(), m.getDate(),
      m.getHours(), m.getMinutes(), m.getSeconds(), m.getMilliseconds()))
    zip.file(rel, new LazyFileStream(item.abs), { date: dosLocal, binary: true })
    count += 1
  }
  const tmp = join(dirname(dest), `.${basename(dest)}.${process.pid}.${Date.now()}.tmp`)
  try {
    const level = Math.min(9, Math.max(0, Math.round(opts.level ?? 6)))
    const stream = zip.generateNodeStream({
      type: 'nodebuffer',
      streamFiles: true,
      compression: level === 0 ? 'STORE' : 'DEFLATE',
      compressionOptions: { level },
      platform: IS_WIN ? 'DOS' : 'UNIX'
    })
    await pipeline(stream, createWriteStream(tmp))
    await fs.rename(tmp, dest)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
  return { count }
}

/* ------------------------------ текст для модели ------------------------------ */

function sizeText(n: number): string {
  if (n < 1024) return `${n} Б`
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} КБ`
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

/** Дерево записей архива: «папка/файл · 12 КБ», не больше limit строк. */
export function entriesText(entries: ArchiveEntry[], limit = 200): string {
  const files = entries.filter((e) => !e.dir)
  const total = files.reduce((s, e) => s + e.size, 0)
  const rows = files.slice(0, limit).map((e) => `${e.name} · ${sizeText(e.size)}${e.skip ? ` (${e.skip})` : ''}`)
  const more = files.length > limit ? `\n… и ещё ${files.length - limit}` : ''
  return `${files.length} файлов, ${sizeText(total)} в распакованном виде\n${rows.join('\n')}${more}`
}

/** Итог распаковки одной строкой и списком пропущенного. */
export function extractSummary(dest: string, r: ExtractResult): string {
  const lines = [`Распаковано ${r.written.length} файлов (${sizeText(r.bytes)}) в ${dest}`]
  if (r.existed.length > 0) lines.push(`Уже были и не перезаписаны (${r.existed.length}): ${r.existed.slice(0, 20).join(', ')}${r.existed.length > 20 ? ' …' : ''}. Перезаписать: overwrite: true.`)
  if (r.skipped.length > 0) lines.push(`Пропущено (${r.skipped.length}): ${r.skipped.slice(0, 20).map((s) => `${s.name} (${s.why})`).join(', ')}${r.skipped.length > 20 ? ' …' : ''}`)
  return lines.join('\n')
}
