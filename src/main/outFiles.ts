import { clearOutputs } from './deliverables'
import { app, dialog, shell, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { OutFileInfo } from '../shared/api'

/**
 * Исходящие файлы: Дипи отдаёт пользователю файл, он появляется в чате карточкой и сохраняется по кнопке.
 *
 * Копия лежит в userData/chat-files/out/<id>-<имя> (рядом с входящими файлами чата). Окну и истории
 * отдаётся только id: абсолютный путь наружу не уходит, раздача идёт через IPC по id. Пределы —
 * «Файлов в одном сообщении» (files.maxCount) и «Предел размера файла» (files.maxFileMb).
 */

const MAX_NAME = 120
/** MAX_PATH в Windows — 260 символов вместе с завершающим нулём. */
const MAX_PATH = 259
const MAX_EXT = 20
/** Сколько дней хранить исходящие файлы, прежде чем удалять. */
const OUT_KEEP_DAYS = 30
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|ico)$/i
/** Запрещённые в именах Windows символы и управляющие коды. */
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g
/** Служебные имена устройств: NUL.txt тоже нельзя. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Человекочитаемый размер: «512 Б», «12 КБ», «1,5 МБ». */
export function formatBytes(size: number): string {
  const bytes = Math.max(0, Math.round(Number(size) || 0))
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

function clampName(name: string, limit = MAX_NAME): string {
  if (name.length <= limit) return name
  const ext = extname(name)
  const tail = ext && ext.length <= MAX_EXT ? ext : ''
  const stem = tail ? name.slice(0, name.length - tail.length) : name
  return `${stem.slice(0, Math.max(1, limit - tail.length))}${tail}`
}

/**
 * Имя файла по правилам Windows: без < > : " / \ | ? * и управляющих символов, без «..» и хвостовых
 * точек и пробелов, не служебное (CON, PRN, AUX, NUL, COM1–9, LPT1–9), не длиннее 120 символов.
 * Путь отбрасывается: остаётся только имя.
 */
export function sanitizeName(raw: string): string {
  const leaf = basename(String(raw ?? '').replace(/\\/g, '/'))
  let name = leaf.replace(ILLEGAL, '_')
  // «..» внутри имени ломает путь: заменяем на подчёркивание
  name = name.replace(/\.{2,}/g, '_')
  name = name.replace(/[. ]+$/g, '')
  if (!name) name = 'file'
  name = clampName(name)
  if (RESERVED.test(name)) {
    name = clampName(`_${name}`)
    name = name.replace(/[. ]+$/g, '') || 'file'
  }
  return name
}

/** Папка исходящих файлов (рядом с входящими: userData/chat-files/out). */
export function outDir(): string {
  return join(app.getPath('userData'), 'chat-files', 'out')
}

async function ensureOutDir(): Promise<string> {
  const dir = outDir()
  await fs.mkdir(dir, { recursive: true })
  return dir
}

/** Уникальный id: время + случайный суффикс. В истории и окне — только он, не путь. */
function newOutId(): string {
  return `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
}

function isImage(name: string): boolean {
  return IMAGE_EXT.test(extname(name))
}

/** Вид файла: картинка по расширению, иначе текст или двоичный (по нулевому байту в начале). */
async function kindOf(path: string, name: string): Promise<OutFileInfo['kind']> {
  if (isImage(name)) return 'image'
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(path, 'r')
    const buffer = Buffer.alloc(8000)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).includes(0) ? 'binary' : 'text'
  } catch {
    return 'binary'
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Файлы, отправленные за текущий ход: не больше files.maxCount на одно сообщение. */
let turnFiles: OutFileInfo[] = []
let turnCount = 0

/** Начать ход: счётчик и буфер исходящих файлов пустые. */
export function resetOutTurn(): void {
  clearOutputs()
  turnFiles = []
  turnCount = 0
}

/** Сколько файлов уже отправлено в этом сообщении. */
export function outTurnCount(): number {
  return turnCount
}

/** Забрать файлы, созданные с прошлого вызова (для события чата file). */
export function takeTurnFiles(): OutFileInfo[] {
  return turnFiles.splice(0, turnFiles.length)
}

export type CopyResult = { ok: true; file: OutFileInfo } | { ok: false; error: string }

/**
 * Скопировать файл в папку исходящих и вернуть описание для чата.
 * Исходник уже проверен вызывающим (существует, файл, разрешён, размер).
 */
export async function copyOutFile(source: string): Promise<CopyResult> {
  const dir = await ensureOutDir()
  const id = newOutId()
  const prefix = `${id}-`
  const sourceName = sanitizeName(basename(source))
  // полный путь не должен вылезти за MAX_PATH: урезаем имя, сохраняя расширение
  const room = MAX_PATH - dir.length - 1 - prefix.length
  const name = sanitizeName(clampName(sourceName, Math.max(8, room)))
  const target = resolve(dir, `${prefix}${name}`)
  try {
    await fs.copyFile(source, target)
    // Windows при копировании сохраняет дату изменения исходника: старый файл иначе удалился бы при следующем запуске
    const now = new Date()
    await fs.utimes(target, now, now).catch(() => undefined)
    const stat = await fs.stat(target)
    const file: OutFileInfo = {
      id,
      name,
      size: Math.max(0, Math.trunc(stat.size)),
      kind: await kindOf(target, name)
    }
    turnCount += 1
    turnFiles.push(file)
    return { ok: true, file }
  } catch (err) {
    return { ok: false, error: `Не удалось скопировать файл «${sanitizeName(basename(source))}»: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** Путь по id: только файл из папки исходящих, с проверкой, что resolve не выходит за её пределы. */
async function fileOf(id: string): Promise<{ path: string; name: string } | null> {
  // id приходит из окна: только буквы и цифры, никаких путей
  if (!/^[0-9a-z]{4,64}$/.test(id)) return null
  const dir = outDir()
  let entries: string[]
  try {
    entries = await fs.readdir(dir)
  } catch {
    return null
  }
  const stored = entries.find((entry) => entry.startsWith(`${id}-`))
  if (!stored) return null
  const full = resolve(dir, stored)
  const rel = relative(dir, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return { path: full, name: stored.slice(id.length + 1) }
}

export interface SaveResult {
  ok: boolean
  canceled?: boolean
  error?: string
}

/**
 * «Сохранить»: диалог выбора места и копирование. Отмена — тихо (ok, canceled).
 * Ошибка копирования или диалога возвращается текстом: окно показывает её в ленте.
 */
/** Копия файла Дипи по id: путь и имя для скачивания на телефон; null, если файла нет. */
export async function outFilePath(id: string): Promise<{ path: string; name: string } | null> {
  const found = await fileOf(String(id ?? ''))
  if (!found) return null
  try {
    await fs.access(found.path)
    return found
  } catch {
    return null
  }
}

export async function saveOutFile(win: BrowserWindow | null, id: string): Promise<SaveResult> {
  const found = await fileOf(id)
  if (!found) return { ok: false, error: 'Файл не найден: возможно, его уже удалили из папки чата.' }
  const options = { title: 'Сохранить файл', defaultPath: join(app.getPath('downloads'), found.name) }
  try {
    const result = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { ok: true, canceled: true }
    await fs.copyFile(found.path, result.filePath)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `Не удалось сохранить файл: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** «Показать в папке»: открыть проводник на копии файла. */
export async function showOutFile(id: string): Promise<{ ok: boolean; error?: string }> {
  const found = await fileOf(id)
  if (!found) return { ok: false, error: 'Файл не найден: возможно, его уже удалили из папки чата.' }
  try {
    await fs.access(found.path)
  } catch {
    return { ok: false, error: 'Файл не найден: возможно, его уже удалили из папки чата.' }
  }
  try {
    shell.showItemInFolder(found.path)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `Не удалось открыть папку: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** Когда файл отправлен: время из id (newOutId), без id: null. */
function sentAt(stored: string): number | null {
  const dash = stored.indexOf('-')
  if (dash <= 8) return null
  const time = parseInt(stored.slice(0, dash - 8), 36)
  return Number.isFinite(time) && time > 1.5e12 && time < Date.now() + 86_400_000 ? time : null
}

/** Удалить исходящие файлы старше OUT_KEEP_DAYS дней. Вызывается при старте приложения. */
export async function cleanupOutFiles(): Promise<void> {
  const dir = outDir()
  let entries: string[]
  try {
    entries = await fs.readdir(dir)
  } catch {
    return
  }
  const cutoff = Date.now() - OUT_KEEP_DAYS * 24 * 3600 * 1000
  for (const name of entries) {
    const full = join(dir, name)
    try {
      const stat = await fs.stat(full)
      // время отправки берётся из id: у старых копий дата изменения бывает датой исходника
      if (stat.isFile() && (sentAt(name) ?? stat.mtimeMs) < cutoff) await fs.rm(full)
    } catch {
      // файл исчез или занят — пропускаем
    }
  }
}
