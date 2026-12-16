import { recognizeText, ocrAvailable, formatLine } from './ocr'
import { nativeImage, type NativeImage } from 'electron'
import { existsSync, promises as fs, renameSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { basename, extname, join } from 'node:path'
import { get } from './settings'
import { plural } from '../shared/plural'
import type { Screenshot } from './tools'
import { archiveKind, entriesText, extractArchive, extractSummary, listArchive, type ArchiveKind } from './archives'
import { readEpub, readOdf, readPptx, readXlsx, rtfText, sheetsText } from './docText'
import { copyFolder, measureFolder, treeText, workspacesRoot } from './workspace'

/**
 * Файлы, фото и папки, приложенные к сообщению: кнопка 📎, перетаскивание в окно чата или на модельку,
 * Ctrl+V картинки.
 *
 * Каждое вложение сначала ложится в «приёмную» (userData/workspaces/_pending), а при отправке
 * переезжает в рабочую папку чата (src/main/workspace.ts): Дипи может читать, менять, конвертировать
 * и упаковывать оригиналы инструментами. Модель получает:
 * - картинки картинкой (до 1920 px; оригинал в рабочей папке);
 * - текст файлов (txt, код, csv, PDF, Word, Excel, PowerPoint, OpenDocument, epub, rtf) в сообщении,
 *   обрезанный по «Пределу текста из файла»;
 * - zip, tar и tar.gz распакованными, с деревом файлов;
 * - папку копией (без .git и node_modules), с деревом файлов;
 * - любой другой файл (видео, звук, программы) путём и размером.
 * Пределы задаются в разделе «Файлы в чате».
 */

export type Attachment =
  | { kind: 'image'; ocr?: string; name: string; shot: Screenshot; thumb: string; staged?: string }
  | { kind: 'text'; name: string; text: string; truncated: boolean; chars: number; staged?: string; format?: string }
  | { kind: 'file'; name: string; size: number; staged: string; note: string }
  | { kind: 'archive'; name: string; size: number; staged: string; extracted?: string; listing: string; note: string }
  | { kind: 'folder'; name: string; staged: string; listing: string; note: string }

export type AttachmentKind = Attachment['kind']
export type ImageAttachment = Extract<Attachment, { kind: 'image' }>
export type TextAttachment = Extract<Attachment, { kind: 'text' }>

/** Подпись вложения в окне чата и в истории. */
export interface AttachmentInfo {
  name: string
  kind: AttachmentKind
  /** «1920×1080», «12 400 символов, обрезано», «zip, 34 файла» */
  note: string
  /** миниатюра картинки (data URL, около 96 px) */
  thumb?: string
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|ico)$/i
const MAX_SIDE = 1920
const THUMB_SIDE = 96

export function maxFiles(): number {
  return Math.max(1, Math.min(50, Math.round(Number(get<number>('files.maxCount') ?? 10)) || 10))
}

/** Предел размера файла из «Файлы в чате» (байты): один для входящих и исходящих файлов. */
export function maxBytes(): number {
  return Math.max(1, Number(get<number>('files.maxFileMb') ?? 50) || 50) * 1024 * 1024
}

export function maxChars(): number {
  return Math.max(1, Number(get<number>('files.maxTextKb') ?? 100) || 100) * 1024
}

function sizeText(n: number): string {
  if (n < 1024) return `${n} Б`
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} КБ`
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

function thumbOf(img: NativeImage): string {
  const { width, height } = img.getSize()
  const k = THUMB_SIDE / Math.max(width, height, 1)
  const small = k < 1 ? img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) }) : img
  return `data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`
}

/** Картинка → вложение: не больше 1920 px по большей стороне, JPEG. */
export function imageAttachment(img: NativeImage, name: string): ImageAttachment | string {
  if (img.isEmpty()) return `«${name}»: картинку не удалось открыть.`
  const { width, height } = img.getSize()
  const k = MAX_SIDE / Math.max(width, height)
  const fit = k < 1 ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' }) : img
  const size = fit.getSize()
  const shot: Screenshot = { data: fit.toJPEG(85), mime: 'image/jpeg', width: size.width, height: size.height }
  return { kind: 'image', name, shot, thumb: thumbOf(fit) }
}

/** Текст: UTF-8, а если не он, windows-1251 (русская Windows). */
function decodeText(buf: Buffer): string {
  const text = buf.toString('utf8').replace(/^﻿/, '')
  return text.includes('�') ? new TextDecoder('windows-1251').decode(buf) : text
}

type PdfModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs')

async function scan(buf: Buffer, size: {width: number; height: number}, page?: number): Promise<string> {
  if (!ocrAvailable()) return ''
  try {
    const result = await recognizeText(buf, size, '', undefined, page)
    if (result.ok) return result.page.lines.map(formatLine).join('\n').trim().slice(0, maxChars())
  } catch { /* оставляем исходное вложение */ }
  return ''
}

async function withOcr(img: ImageAttachment | string): Promise<ImageAttachment | string> {
  if (typeof img !== 'string') img.ocr = await scan(img.shot.data, img.shot)
  return img
}

export async function pdfText(buf: Buffer): Promise<string> {
  const pdfjs: PdfModule = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // обработчик pdfjs в том же процессе: файл воркера не нужен, всё в бандле main
  const g = globalThis as { pdfjsWorker?: unknown }
  if (!g.pdfjsWorker) g.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise
  const pages: string[] = []
  let scans = 0
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      const line = content.items.map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : '')).join('')
      const text = line.trim() || (++scans <= 20 ? await scan(buf, page.getViewport({ scale: 1 }), i) : '')
      const note = text || (scans > 20 ? '[предел OCR — 20 страниц без текста]' : '[текст не распознан]')
      pages.push('[страница ' + i + ']\n' + note)
      page.cleanup()
    }
  } finally {
    await doc.destroy()
  }
  return pages.join('\n\n')
}

export async function docxText(buf: Buffer): Promise<string> {
  const mammoth = await import('mammoth')
  const result = await mammoth.extractRawText({ buffer: buf })
  return result.value
}

/** Текст → вложение, обрезанное по «Пределу текста из файла». */
export function textAttachment(name: string, raw: string, format?: string): TextAttachment | string {
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text) return `«${name}»: в файле нет текста${/\.pdf$/i.test(name) ? ' (возможно, это скан: страницы картинками)' : ''}.`
  const limit = maxChars()
  const truncated = text.length > limit
  return { kind: 'text', name, text: truncated ? text.slice(0, limit) : text, truncated, chars: text.length, format }
}

/** Форматы документов, текст которых достаётся разбором, а не чтением байтов. */
const DOC_READERS: Record<string, { label: string; read: (buf: Buffer) => Promise<string> }> = {
  '.pdf': { label: 'PDF', read: pdfText },
  '.docx': { label: 'Word', read: docxText },
  '.xlsx': { label: 'Excel', read: async (buf) => sheetsText(await readXlsx(buf)) },
  '.xlsm': { label: 'Excel', read: async (buf) => sheetsText(await readXlsx(buf)) },
  '.pptx': { label: 'PowerPoint', read: readPptx },
  '.odt': { label: 'OpenDocument', read: readOdf },
  '.ods': { label: 'OpenDocument', read: readOdf },
  '.odp': { label: 'OpenDocument', read: readOdf },
  '.epub': { label: 'epub', read: readEpub },
  '.rtf': { label: 'RTF', read: async (buf) => rtfText(buf.toString('latin1')) }
}

/** Двоичные форматы, у которых текста нет: подпись для модели. */
const BINARY_KINDS: Array<[RegExp, string]> = [
  [/\.(mp4|mkv|mov|avi|webm|wmv|flv|m4v)$/i, 'видео'],
  [/\.(mp3|wav|ogg|oga|flac|m4a|aac|wma|opus)$/i, 'звук'],
  [/\.(exe|msi|dll|bat|cmd|ps1|scr|com)$/i, 'программа или скрипт (Дипи его не запускает без разрешения)'],
  [/\.(doc|xls|ppt)$/i, 'документ старого формата Office (текст не читается, его можно открыть программой)'],
  [/\.(psd|ai|sketch|fig|xcf|tiff?|heic|avif|svg|raw|cr2|nef)$/i, 'изображение'],
  [/\.(7z|rar|iso|cab|bz2|xz)$/i, 'архив (этот формат Дипи не распаковывает сама)'],
  [/\.(ttf|otf|woff2?)$/i, 'шрифт'],
  [/\.(db|sqlite|mdb|accdb)$/i, 'база данных']
]

/** Файл с диска → вложение с текстом или картинкой (для закреплённого и для чата). Ошибка строкой. */
export async function readAttachment(path: string): Promise<ImageAttachment | TextAttachment | string> {
  const name = basename(path)
  let stat
  try {
    stat = await fs.stat(path)
  } catch {
    return `«${name}»: файл не найден.`
  }
  if (stat.isDirectory()) return `«${name}»: это папка, приложить можно только файлы.`
  const limitMb = Math.round(maxBytes() / 1024 / 1024)
  if (stat.size > maxBytes()) return `«${name}»: ${Math.round(stat.size / 1024 / 1024)} МБ, больше предела ${limitMb} МБ (Настройки → Файлы в чате).`
  const buf = await fs.readFile(path)
  const ext = extname(name).toLowerCase()
  try {
    if (IMAGE_EXT.test(ext)) return withOcr(imageAttachment(nativeImage.createFromBuffer(buf), name))
    const reader = DOC_READERS[ext]
    if (reader) return textAttachment(name, await reader.read(buf), reader.label)
    if (buf.subarray(0, 8000).includes(0)) return `«${name}»: это не текстовый файл, такие пока не читаю (подходят картинки, текст, код, PDF, Word, Excel и PowerPoint).`
    return textAttachment(name, decodeText(buf))
  } catch (err) {
    return `«${name}»: не удалось прочитать (${err instanceof Error ? err.message : String(err)}).`
  }
}

/* ------------------------------ приёмная ------------------------------ */

/** Приёмная: вложения, которые ещё не отправлены. При старте её содержимое удаляется. */
export function pendingRoot(): string {
  return join(workspacesRoot(), '_pending')
}

export async function clearPending(): Promise<void> {
  await fs.rm(pendingRoot(), { recursive: true, force: true }).catch(() => undefined)
}

async function stagingDir(): Promise<string> {
  const dir = join(pendingRoot(), randomBytes(6).toString('hex'))
  await fs.mkdir(dir, { recursive: true })
  return dir
}

/** Убрать неотправленное вложение из приёмной (крестик на миниатюре). */
export function dropStaged(a: Attachment): void {
  const staged = 'staged' in a ? a.staged : undefined
  if (!staged || !staged.startsWith(pendingRoot())) return
  try {
    rmSync(join(staged, '..'), { recursive: true, force: true })
  } catch {
    /* удалится при следующем запуске */
  }
}

/** Пределы распаковки вложенного архива: больше этого Дипи распакует сама по просьбе (archive extract). */
const ATTACH_EXTRACT = { entries: 5000, bytes: 1024 * 1024 * 1024 }

function stemOf(name: string): string {
  const lower = name.toLowerCase()
  for (const ext of ['.tar.gz', '.tgz', '.tar', '.zip']) if (lower.endsWith(ext)) return name.slice(0, name.length - ext.length) || 'archive'
  return name.replace(/\.[^.]+$/, '') || name
}

/**
 * Файл или папка с диска → вложение чата: копия в приёмной плюс то, что увидит модель.
 * Картинки и тексты как в readAttachment, архивы распакованы, папки скопированы, остальное путём.
 */
export async function stageAttachment(path: string): Promise<Attachment | string> {
  const name = basename(path)
  let stat
  try {
    stat = await fs.stat(path)
  } catch {
    return `«${name}»: файл не найден.`
  }
  if (stat.isDirectory()) {
    const measured = await measureFolder(path)
    if (measured.tooBig) return `«${name}»: в папке ${measured.tooBig}. Приложи папку поменьше или добавь её в «Разрешённые папки»: тогда Дипи прочитает её на месте.`
    const dir = await stagingDir()
    const target = join(dir, name)
    const copied = await copyFolder(path, target)
    const listing = await treeText(target)
    const skipped = copied.skipped.length > 0 ? `, без ${copied.skipped.slice(0, 3).join(', ')}` : ''
    return { kind: 'folder', name, staged: target, listing, note: `папка, ${plural(copied.files, 'файл', 'файла', 'файлов')}, ${sizeText(copied.bytes)}${skipped}` }
  }
  if (stat.size > maxBytes()) {
    return `«${name}»: ${sizeText(stat.size)}, больше предела ${Math.round(maxBytes() / 1024 / 1024)} МБ (Настройки → Файлы в чате).`
  }
  const dir = await stagingDir()
  const staged = join(dir, name)
  await fs.copyFile(path, staged)
  const kind: ArchiveKind | null = /\.(docx|xlsx|xlsm|pptx|odt|ods|odp|epub|jar|apk)$/i.test(name) ? null : await archiveKind(staged)
  if (kind) {
    const entries = await listArchive(staged, kind).catch((err: unknown) => err instanceof Error ? err.message : String(err))
    if (typeof entries === 'string') return { kind: 'file', name, size: stat.size, staged, note: `архив не читается: ${entries}` }
    const files = entries.filter((e) => !e.dir)
    const expanded = files.reduce((s, e) => s + e.size, 0)
    const label = kind === 'zip' ? 'zip' : kind === 'tar' ? 'tar' : 'tar.gz'
    if (files.length > ATTACH_EXTRACT.entries || expanded > ATTACH_EXTRACT.bytes) {
      return { kind: 'archive', name, size: stat.size, staged, listing: entriesText(entries, 150), note: `${label}, ${plural(files.length, 'файл', 'файла', 'файлов')}, не распакован (большой)` }
    }
    const out = join(dir, stemOf(name))
    try {
      const result = await extractArchive(staged, kind, out, { limits: ATTACH_EXTRACT })
      const listing = `${extractSummary('папку архива', result)}\n${await treeText(out)}`
      return { kind: 'archive', name, size: stat.size, staged, extracted: out, listing, note: `${label}, ${plural(result.written.length, 'файл', 'файла', 'файлов')}` }
    } catch (err) {
      return { kind: 'archive', name, size: stat.size, staged, listing: entriesText(entries, 150), note: `${label}, не распакован: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  const content = await readAttachment(staged)
  if (typeof content !== 'string') return { ...content, staged }
  // текст не читается: файл всё равно приходит, модель видит путь, размер и причину
  const reader = DOC_READERS[extname(name).toLowerCase()]
  const label = reader ? `${reader.label}: ${content.replace(/^«[^»]*»: /, '').replace(/\.$/, '')}` : BINARY_KINDS.find(([re]) => re.test(name))?.[1] ?? 'двоичный файл'
  return { kind: 'file', name, size: stat.size, staged, note: `${label}, ${sizeText(stat.size)}` }
}

/** Картинка из буфера обмена → вложение с оригиналом в приёмной. */
export async function stageImage(img: NativeImage, name: string): Promise<Attachment | string> {
  const att = await withOcr(imageAttachment(img, name))
  if (typeof att === 'string') return att
  const dir = await stagingDir()
  const staged = join(dir, name.replace(/\.(jpe?g|png)$/i, '') + '.png')
  await fs.writeFile(staged, img.toPNG())
  return { ...att, staged }
}

/** Куда переехало вложение при отправке. */
export interface Committed {
  path?: string
  extracted?: string
}

function freeSync(dir: string, name: string): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 1; i < 1000; i++) {
    const candidate = join(dir, i === 1 ? name : `${stem} (${i})${ext}`)
    if (!existsSync(candidate)) return candidate
  }
  return join(dir, `${stem}-${Date.now()}${ext}`)
}

/**
 * Перенести вложение из приёмной в рабочую папку чата (одно переименование на том же диске,
 * без копирования). Вложение без копии (снимок экрана по горячей клавише) остаётся без пути.
 */
export function commitStaged(a: Attachment, workspace: string): Committed {
  const staged = 'staged' in a ? a.staged : undefined
  if (!staged || !existsSync(staged)) return {}
  const out: Committed = {}
  try {
    const target = freeSync(workspace, basename(staged))
    renameSync(staged, target)
    out.path = target
    if (a.kind === 'archive' && a.extracted && existsSync(a.extracted)) {
      const dir = freeSync(workspace, basename(a.extracted))
      renameSync(a.extracted, dir)
      out.extracted = dir
    }
    rmSync(join(staged, '..'), { recursive: true, force: true })
  } catch (err) {
    console.error('[attachments] commit failed', err)
  }
  return out
}

/** Подпись для окна чата и истории. */
export function infoOf(a: Attachment): AttachmentInfo {
  if (a.kind === 'image') return { name: a.name, kind: 'image', note: `${a.shot.width}×${a.shot.height}`, thumb: a.thumb }
  if (a.kind === 'text') {
    const chars = plural(a.chars, 'символ', 'символа', 'символов')
    const format = a.format ? `${a.format}, ` : ''
    return { name: a.name, kind: 'text', note: a.truncated ? `${format}${chars}, в сообщение вошло ${a.text.length.toLocaleString('ru-RU')}` : `${format}${chars}` }
  }
  return { name: a.name, kind: a.kind, note: a.note }
}
