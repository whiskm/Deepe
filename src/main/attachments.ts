import { nativeImage, type NativeImage } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, extname } from 'node:path'
import { get } from './settings'
import { plural } from '../shared/plural'
import type { Screenshot } from './tools'

/**
 * Файлы и фото, приложенные к сообщению: кнопка 📎, перетаскивание в окно чата или на модельку, Ctrl+V картинки.
 *
 * Картинки уменьшаются до 1920 px по большей стороне и уходят модели картинкой (с deepseek-v4-pro без зрения
 * их описывает модель зрения). Текст файлов (txt, md, код, csv, json, log, PDF, .docx) идёт в сообщение текстом,
 * обрезанный по «Пределу текста из файла». Пределы задаются в разделе «Файлы в чате».
 */

export type Attachment =
  | { kind: 'image'; name: string; shot: Screenshot; thumb: string }
  | { kind: 'text'; name: string; text: string; truncated: boolean; chars: number }

/** Подпись вложения в окне чата и в истории. */
export interface AttachmentInfo {
  name: string
  kind: 'image' | 'text'
  /** «1920×1080», «12 400 символов, обрезано» */
  note: string
  /** миниатюра картинки (data URL, около 96 px) */
  thumb?: string
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|ico)$/i
const MAX_SIDE = 1920
const THUMB_SIDE = 96

export function maxFiles(): number {
  return Math.max(1, Math.min(20, Math.round(Number(get<number>('files.maxCount') ?? 5)) || 5))
}

/** Предел размера файла из «Файлы в чате» (байты): один для входящих и исходящих файлов. */
export function maxBytes(): number {
  return Math.max(1, Number(get<number>('files.maxFileMb') ?? 20) || 20) * 1024 * 1024
}

function maxChars(): number {
  return Math.max(1, Number(get<number>('files.maxTextKb') ?? 100) || 100) * 1024
}

function thumbOf(img: NativeImage): string {
  const { width, height } = img.getSize()
  const k = THUMB_SIDE / Math.max(width, height, 1)
  const small = k < 1 ? img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) }) : img
  return `data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`
}

/** Картинка → вложение: не больше 1920 px по большей стороне, JPEG. */
export function imageAttachment(img: NativeImage, name: string): Attachment | string {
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

async function pdfText(buf: Buffer): Promise<string> {
  const pdfjs: PdfModule = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // обработчик pdfjs в том же процессе: файл воркера не нужен, всё в бандле main
  const g = globalThis as { pdfjsWorker?: unknown }
  if (!g.pdfjsWorker) g.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise
  const pages: string[] = []
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      const line = content.items.map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : '')).join('')
      pages.push(`[страница ${i}]\n${line.trim()}`)
    }
  } finally {
    await doc.destroy()
  }
  return pages.join('\n\n')
}

async function docxText(buf: Buffer): Promise<string> {
  const mammoth = await import('mammoth')
  const result = await mammoth.extractRawText({ buffer: buf })
  return result.value
}

/** Текст → вложение, обрезанное по «Пределу текста из файла». */
export function textAttachment(name: string, raw: string): Attachment | string {
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text) return `«${name}»: в файле нет текста${/\.pdf$/i.test(name) ? ' (возможно, это скан: страницы картинками)' : ''}.`
  const limit = maxChars()
  const truncated = text.length > limit
  return { kind: 'text', name, text: truncated ? text.slice(0, limit) : text, truncated, chars: text.length }
}

/** Файл с диска → вложение. При ошибке строка для пользователя. */
export async function readAttachment(path: string): Promise<Attachment | string> {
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
    if (IMAGE_EXT.test(ext)) return imageAttachment(nativeImage.createFromBuffer(buf), name)
    if (ext === '.pdf') return textAttachment(name, await pdfText(buf))
    if (ext === '.docx') return textAttachment(name, await docxText(buf))
    if (buf.subarray(0, 8000).includes(0)) return `«${name}»: это не текстовый файл, такие пока не читаю (подходят картинки, текст, код, PDF и .docx).`
    return textAttachment(name, decodeText(buf))
  } catch (err) {
    return `«${name}»: не удалось прочитать (${err instanceof Error ? err.message : String(err)}).`
  }
}

/** Подпись для окна чата и истории. */
export function infoOf(a: Attachment): AttachmentInfo {
  if (a.kind === 'image') return { name: a.name, kind: 'image', note: `${a.shot.width}×${a.shot.height}`, thumb: a.thumb }
  const chars = plural(a.chars, 'символ', 'символа', 'символов')
  return { name: a.name, kind: 'text', note: a.truncated ? `${chars}, в сообщение вошло ${a.text.length.toLocaleString('ru-RU')}` : chars }
}
