import { parseMarkdown, type Block, type Span } from './markup'
import { csvValue, parseCsv, rowsToObjects, toCsv, toMarkdownTable, type Cell, type Sheet } from './docText'

/**
 * Форматы инструмента convert без Electron: какой формат во что переводится, таблицы между csv, json,
 * Markdown и блоками документа, значок .ico из png, размер svg и аргументы ffmpeg.
 * Проверяется юнит-тестами (scripts/check-convert.cjs).
 */

export type Route = 'image' | 'doc' | 'table' | 'media'

const ALIASES: Record<string, string> = {
  jpeg: 'jpg',
  jpe: 'jpg',
  jfif: 'jpg',
  htm: 'html',
  xhtml: 'html',
  markdown: 'md',
  text: 'txt',
  log: 'txt',
  tif: 'tiff',
  xlsm: 'xlsx',
  oga: 'ogg',
  mpg: 'mpeg',
  m4v: 'mp4'
}

/** Картинки, которые Chromium открывает сам. tiff и heic только через ffmpeg. */
export const IMAGE_IN = ['png', 'jpg', 'webp', 'gif', 'bmp', 'ico', 'svg', 'avif']
export const IMAGE_FFMPEG = ['tiff', 'heic', 'heif']
export const IMAGE_OUT = ['png', 'jpg', 'webp', 'ico', 'pdf']
/** Документы: всё переводится в текст, Markdown, HTML, PDF и Word. */
export const DOC_IN = ['md', 'txt', 'html', 'docx', 'rtf', 'odt', 'epub', 'pdf', 'pptx', 'odp']
export const DOC_OUT = ['md', 'txt', 'html', 'pdf', 'docx']
export const TABLE_IN = ['csv', 'tsv', 'xlsx', 'json']
export const TABLE_OUT = ['csv', 'tsv', 'xlsx', 'json', 'md', 'html', 'pdf', 'docx', 'txt']
export const AUDIO = ['mp3', 'wav', 'ogg', 'opus', 'm4a', 'aac', 'flac', 'wma']
export const VIDEO = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'wmv', '3gp', 'flv', 'mpeg', 'ts']
export const AUDIO_OUT = ['mp3', 'wav', 'ogg', 'opus', 'm4a', 'flac', 'aac']
export const VIDEO_OUT = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'gif']

/** Формат по имени или пути: расширение в нижнем регистре, синонимы сведены (jpeg → jpg). */
export function formatOf(pathOrName: string): string {
  const raw = pathOrName.trim().toLowerCase().replace(/^\./, '')
  const ext = raw.includes('.') || raw.includes('/') || raw.includes('\\') ? (/\.([a-z0-9]+)$/.exec(raw)?.[1] ?? '') : raw
  return ALIASES[ext] ?? ext
}

/** Во что можно перевести формат. Пустой список: формат не поддерживается. */
export function targetsOf(from: string): string[] {
  const out = new Set<string>()
  if (IMAGE_IN.includes(from) || IMAGE_FFMPEG.includes(from)) IMAGE_OUT.forEach((f) => out.add(f))
  if (DOC_IN.includes(from)) DOC_OUT.forEach((f) => out.add(f))
  // таблицы из документа: Markdown и HTML с таблицами
  if (from === 'md' || from === 'html' || from === 'docx') ['csv', 'tsv', 'xlsx', 'json'].forEach((f) => out.add(f))
  if (TABLE_IN.includes(from)) TABLE_OUT.forEach((f) => out.add(f))
  if (AUDIO.includes(from)) AUDIO_OUT.forEach((f) => out.add(f))
  if (VIDEO.includes(from)) [...VIDEO_OUT, ...AUDIO_OUT].forEach((f) => out.add(f))
  if (from === 'gif') VIDEO_OUT.filter((f) => f !== 'gif').forEach((f) => out.add(f))
  out.delete(from)
  return [...out]
}

/**
 * Каким путём переводить from → to, или почему нельзя (с тем, что можно).
 * Порядок важен: gif → mp4 это видео, gif → png картинка; md → csv это таблица из документа.
 */
export function routeOf(from: string, to: string): { route: Route } | { error: string } {
  if (!from) return { error: 'У файла нет расширения: формат не понять. Переименуй файл с нужным расширением (file_manage).' }
  if (from === to) return { error: `Файл уже в формате ${to}.` }
  const targets = targetsOf(from)
  if (targets.length === 0) return { error: `Формат ${from} не поддерживается. Умею: картинки (${[...IMAGE_IN, ...IMAGE_FFMPEG].join(', ')}), документы (${DOC_IN.join(', ')}), таблицы (${TABLE_IN.join(', ')}), аудио и видео через ffmpeg (${[...AUDIO, ...VIDEO].join(', ')}).` }
  if (!targets.includes(to)) return { error: `${from} → ${to} не умею. Из ${from} можно в: ${targets.join(', ')}.` }
  if ((AUDIO.includes(from) || VIDEO.includes(from) || from === 'gif') && (AUDIO_OUT.includes(to) || VIDEO_OUT.includes(to))) return { route: 'media' }
  if (IMAGE_IN.includes(from) || IMAGE_FFMPEG.includes(from)) return { route: 'image' }
  if (TABLE_IN.includes(from) || ['csv', 'tsv', 'xlsx', 'json'].includes(to)) return { route: 'table' }
  return { route: 'doc' }
}

/* ------------------------------ таблицы ------------------------------ */

/** csv или tsv в лист: числа становятся числами, разделитель определяется сам (tsv всегда табуляция). */
export function csvSheet(text: string, name: string, tsv = false): Sheet {
  const rows = (tsv ? parseCsv(text, '\t') : parseCsv(text)).map((r) => r.map(csvValue))
  // хвостовая пустая строка файла
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c === null)) rows.pop()
  return { name, rows }
}

/** Таблицы документа (Markdown, HTML, Word) листами «Таблица 1», «Таблица 2». */
export function tablesFromBlocks(blocks: Block[]): Sheet[] {
  const plain = (spans: Span[]): string => spans.map((s) => s.text).join('').trim()
  return blocks
    .filter((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table')
    .map((t, k) => ({ name: `Таблица ${k + 1}`, rows: [t.head, ...t.rows].map((r) => t.head.map((_h, i) => csvValue(plain(r[i] ?? [])))) }))
}

export function tablesFromMarkdown(md: string): Sheet[] {
  return tablesFromBlocks(parseMarkdown(md))
}

function cellText(v: Cell): string {
  return v === null || v === undefined ? '' : String(v)
}

/** Листы в блоки документа: заголовок с именем листа (если листов несколько) и таблица. */
export function sheetsToBlocks(sheets: Sheet[]): Block[] {
  const blocks: Block[] = []
  for (const s of sheets) {
    if (sheets.length > 1) blocks.push({ kind: 'heading', level: 2, spans: [{ text: s.name }] })
    if (s.rows.length === 0) {
      blocks.push({ kind: 'paragraph', spans: [{ text: '(пустой лист)' }] })
      continue
    }
    const width = Math.max(...s.rows.map((r) => r.length))
    const row = (r: Cell[]): Span[][] => Array.from({ length: width }, (_v, i) => [{ text: cellText(r[i] ?? null) }])
    blocks.push({ kind: 'table', head: row(s.rows[0]), rows: s.rows.slice(1).map(row) })
  }
  return blocks
}

/** Какой лист брать для формата с одним листом (csv, tsv): по имени или номеру с 1, иначе первый. */
export function pickSheet(sheets: Sheet[], wanted: string): Sheet | string {
  if (sheets.length === 0) return 'В файле нет таблиц.'
  if (!wanted) return sheets[0]
  const byName = sheets.find((s) => s.name.toLowerCase() === wanted.toLowerCase())
  if (byName) return byName
  const index = Number(wanted)
  if (Number.isInteger(index) && index >= 1 && index <= sheets.length) return sheets[index - 1]
  return `Нет листа «${wanted}». Листы: ${sheets.map((s) => s.name).join(', ')}.`
}

/** Листы в текстовый формат таблицы. csv и tsv берут один лист, json и md все. */
export function sheetsToText(sheets: Sheet[], to: 'csv' | 'tsv' | 'json' | 'md' | 'txt', wanted = ''): string {
  if (to === 'csv' || to === 'tsv') {
    const sheet = pickSheet(sheets, wanted)
    if (typeof sheet === 'string') throw new Error(sheet)
    // csv с «;»: так его открывает русский Excel двойным щелчком
    return `﻿${toCsv(sheet.rows, to === 'tsv' ? '\t' : ';')}\r\n`
  }
  if (to === 'json') {
    const one = (s: Sheet): Array<Record<string, Cell>> => rowsToObjects(s.rows)
    const data = sheets.length === 1 || wanted ? one(typeof pickSheet(sheets, wanted) === 'string' ? sheets[0] : (pickSheet(sheets, wanted) as Sheet)) : Object.fromEntries(sheets.map((s) => [s.name, one(s)]))
    return `${JSON.stringify(data, null, 2)}\n`
  }
  if (to === 'txt') return `${sheets.map((s) => `${sheets.length > 1 ? `${s.name}\n` : ''}${s.rows.map((r) => r.map(cellText).join('\t')).join('\n')}`).join('\n\n')}\n`
  return `${sheets.map((s) => `${sheets.length > 1 ? `## ${s.name}\n\n` : ''}${toMarkdownTable(s.rows)}`).join('\n\n')}\n`
}

/* ------------------------------ картинки ------------------------------ */

/** Значок .ico из png разных размеров (до 256): PNG внутри ICO понимают Windows Vista и новее. */
export function icoFromPngs(images: Array<{ size: number; data: Buffer }>): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach((img, k) => {
    const at = 6 + 16 * k
    // 256 записывается нулём
    head.writeUInt8(img.size >= 256 ? 0 : img.size, at)
    head.writeUInt8(img.size >= 256 ? 0 : img.size, at + 1)
    head.writeUInt8(0, at + 2)
    head.writeUInt8(0, at + 3)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(img.data.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += img.data.length
  })
  return Buffer.concat([head, ...images.map((i) => i.data)])
}

/** Стандартные размеры значка, не больше исходной картинки (но хотя бы 16). */
export function icoSizes(width: number, height: number): number[] {
  const side = Math.max(width, height)
  const sizes = [16, 24, 32, 48, 64, 128, 256].filter((s) => s <= Math.max(16, side))
  return sizes.length > 0 ? sizes : [16]
}

/**
 * Размер svg из атрибутов width, height и viewBox. Единицы px, pt, mm, cm, in; проценты и em не
 * считаются размером. Без размера: viewBox с длинной стороной fallback, иначе null.
 */
export function svgSize(svg: string, fallback = 1024): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*>/i.exec(svg)?.[0]
  if (!tag) return null
  const attr = (name: string): string => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]?.trim() ?? ''
  const UNITS: Record<string, number> = { '': 1, px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }
  const length = (v: string): number | null => {
    const m = /^([\d.]+)\s*(px|pt|pc|mm|cm|in)?$/i.exec(v)
    if (!m) return null
    const n = Number(m[1]) * (UNITS[(m[2] ?? '').toLowerCase()] ?? 1)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null
  }
  const box = attr('viewBox').split(/[\s,]+/).map(Number)
  const ratio = box.length === 4 && box[2] > 0 && box[3] > 0 ? box[2] / box[3] : null
  const w = length(attr('width'))
  const h = length(attr('height'))
  if (w && h) return { width: w, height: h }
  if (w && ratio) return { width: w, height: Math.round(w / ratio) }
  if (h && ratio) return { width: Math.round(h * ratio), height: h }
  if (ratio) return ratio >= 1 ? { width: fallback, height: Math.round(fallback / ratio) } : { width: Math.round(fallback * ratio), height: fallback }
  return null
}

/**
 * Итоговый размер картинки: width и height вписывают с сохранением пропорций (одна сторона:
 * другая по пропорции). Без них размер исходный.
 */
export function fitSize(srcW: number, srcH: number, width?: number, height?: number): { width: number; height: number } {
  if (width && height) {
    const k = Math.min(width / srcW, height / srcH)
    return { width: Math.max(1, Math.round(srcW * k)), height: Math.max(1, Math.round(srcH * k)) }
  }
  if (width) return { width, height: Math.max(1, Math.round((srcH * width) / srcW)) }
  if (height) return { width: Math.max(1, Math.round((srcW * height) / srcH)), height }
  return { width: srcW, height: srcH }
}

/* ------------------------------ ffmpeg ------------------------------ */

/** Время «90», «1:30», «00:01:30.5» в секундах. null: не время. */
export function parseTime(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null
  if (typeof v !== 'string' || !v.trim()) return null
  const parts = v.trim().replace(',', '.').split(':')
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0)
}

export interface MediaOptions {
  start?: number | null
  end?: number | null
  width?: number
  height?: number
  /** качество 1-100: для видео переводится в CRF, для mp3 в VBR */
  quality?: number
  overwrite?: boolean
}

/** Аргументы ffmpeg для перевода input → output. Формат выхода по расширению output. */
export function ffmpegArgs(input: string, output: string, to: string, opts: MediaOptions = {}): string[] {
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', opts.overwrite ? '-y' : '-n']
  if (opts.start) args.push('-ss', String(opts.start))
  args.push('-i', input)
  if (opts.end !== null && opts.end !== undefined) args.push('-t', String(Math.max(0, opts.end - (opts.start ?? 0))))
  const q = opts.quality ? Math.min(100, Math.max(1, Math.round(opts.quality))) : null
  const scale = opts.width || opts.height ? `scale=${opts.width ? opts.width : -2}:${opts.height ? opts.height : -2}` : ''
  if (AUDIO_OUT.includes(to)) {
    args.push('-vn')
    if (to === 'mp3') args.push('-c:a', 'libmp3lame', ...(q ? ['-q:a', String(Math.round(9 - (q / 100) * 9))] : ['-b:a', '192k']))
    else if (to === 'ogg') args.push('-c:a', 'libvorbis', '-q:a', String(q ? Math.round((q / 100) * 10) : 6))
    else if (to === 'opus') args.push('-c:a', 'libopus', '-b:a', '128k')
    else if (to === 'm4a' || to === 'aac') args.push('-c:a', 'aac', '-b:a', '192k')
    else if (to === 'flac') args.push('-c:a', 'flac')
    else if (to === 'wav') args.push('-c:a', 'pcm_s16le')
  } else if (to === 'gif') {
    // палитра под ролик: иначе gif выходит пятнистым
    const fps = 'fps=12'
    const size = scale || 'scale=480:-2:flags=lanczos'
    args.push('-filter_complex', `[0:v]${fps},${size},split[a][b];[a]palettegen[p];[b][p]paletteuse`, '-an')
  } else {
    const crf = q ? String(Math.round(51 - (q / 100) * 33)) : to === 'webm' ? '32' : '23'
    if (scale) args.push('-vf', scale)
    if (to === 'webm') args.push('-c:v', 'libvpx-vp9', '-crf', crf, '-b:v', '0', '-c:a', 'libopus')
    else if (to === 'avi') args.push('-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'libmp3lame')
    else args.push('-c:v', 'libx264', '-crf', crf, '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', ...(to === 'mp4' || to === 'mov' ? ['-movflags', '+faststart'] : []))
  }
  args.push(output)
  return args
}
