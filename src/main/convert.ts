import { produced } from './deliverables'
import { BrowserWindow, net, session, type Session } from 'electron'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ToolDef } from './tools'
import type { ToolContext } from './deepseekWeb'
import { isAllowed, isReadable } from './access'
import { beforeChange } from './checkpoints'
import { killTree } from './jobs'
import { ensureWorkspace, freePath } from './workspace'
import { formatBytes } from './outFiles'
import { decodeText } from './fileEdit'
import { pdfText } from './attachments'
import { jsonToRows, readEpub, readOdf, readPptx, readXlsx, rtfText, writeXlsx, type Sheet } from './docText'
import { blocksDocx, blocksHtml, escapeHtml, htmlToMarkdown, imageInfo, markdownToText, parseMarkdown, printableHtml, textBlocks, type Block, type DocxImage } from './markup'
import { csvSheet, ffmpegArgs, fitSize, formatOf, icoFromPngs, icoSizes, IMAGE_FFMPEG, parseTime, routeOf, sheetsToBlocks, sheetsToText, svgSize, tablesFromMarkdown, type Route } from './formats'
import { plural } from '../shared/plural'

/**
 * Инструмент convert: перевод файлов между форматами без новых зависимостей.
 *
 * Картинки декодирует и кодирует Chromium в скрытом окне (canvas): png, jpg, webp, gif, bmp, ico,
 * svg, avif на входе; png, jpg, webp, ico и PDF на выходе. PDF печатает скрытое окно без JavaScript.
 * Word пишет markup.ts, читает mammoth. Таблицы: docText.ts и formats.ts. Аудио, видео, tiff и heic
 * через ffmpeg, если он установлен. Окна конвертера живут в отдельной сессии без сети: файлы с диска
 * грузятся только из разрешённых папок.
 */

const IS_WIN = process.platform === 'win32'
const MAX_FILES = 100
const DOC_MAX = 100 * 1024 * 1024
const IMAGE_MAX = 50 * 1024 * 1024
const MEDIA_MAX = 8 * 1024 * 1024 * 1024
/** Больше стольких пикселей canvas не рисует (Chromium ограничивает площадь и сторону 16384). */
const MAX_PIXELS = 100_000_000
const MAX_SIDE = 16384
/** Таблицы больше стольких строк не превращаются в PDF, Word и HTML: это сотни страниц. */
const PRINT_ROWS = 5000
const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  avif: 'image/avif'
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}

function stemOf(path: string): string {
  return basename(path).replace(/\.[^.]+$/, '') || 'file'
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch {
    return false
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    work,
    new Promise<T>((_r, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: нет ответа за ${Math.round(ms / 1000)} с`)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

/* ------------------------------ сессия без сети ------------------------------ */

let convertSes: Session | null = null
/** Временные страницы конвертера: их окно грузит всегда. */
const ownFiles = new Set<string>()

/**
 * Сессия окон конвертера: сеть закрыта (документ не подгрузит счётчик или чужой скрипт), файлы
 * с диска только из разрешённых для чтения папок, разрешения браузера запрещены.
 */
function convertSession(): Session {
  if (convertSes) return convertSes
  const ses = session.fromPartition('deepe-convert')
  // сеть: только встроенные адреса страницы; file:// идёт через обработчик ниже
  ses.webRequest.onBeforeRequest((details, cb) => {
    cb({ cancel: !/^(data|blob|about|devtools|chrome|file):/i.test(details.url) })
  })
  // file:// webRequest не видит: файлы отдаёт свой обработчик, и только из разрешённых для чтения папок
  ses.protocol.handle('file', async (request) => {
    let path: string
    try {
      path = fileURLToPath(request.url)
    } catch {
      return new Response(null, { status: 400 })
    }
    const ok = ownFiles.has(path) || (await isReadable(path).catch(() => false))
    if (!ok) return new Response(null, { status: 403 })
    return net.fetch(pathToFileURL(path).href, { bypassCustomProtocolHandlers: true })
  })
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  convertSes = ses
  return ses
}

function hiddenWindow(javascript: boolean): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 1400,
    webPreferences: { session: convertSession(), javascript, sandbox: true, contextIsolation: true, nodeIntegration: false, webgl: false, spellcheck: false, backgroundThrottling: false }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  return win
}

/* ------------------------------ картинки ------------------------------ */

let imageWin: BrowserWindow | null = null
let imageIdle: NodeJS.Timeout | null = null
let imageQueue: Promise<unknown> = Promise.resolve()

async function imageWindow(): Promise<BrowserWindow> {
  if (imageIdle) clearTimeout(imageIdle)
  if (imageWin && !imageWin.isDestroyed()) return imageWin
  const win = hiddenWindow(true)
  await win.loadURL('about:blank')
  imageWin = win
  return win
}

function releaseImageWindow(): void {
  if (imageIdle) clearTimeout(imageIdle)
  // окно держится минуту: пачка картинок идёт без пересоздания
  imageIdle = setTimeout(() => {
    if (imageWin && !imageWin.isDestroyed()) imageWin.destroy()
    imageWin = null
  }, 60_000)
}

interface RenderTarget {
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
  quality?: number
  /** квадратный холст стороной square, картинка вписана по центру (для .ico) */
  square?: number
}

interface Decoded {
  width: number
  height: number
  outputs: Buffer[]
}

/**
 * Скрипт страницы: декодирует картинку из base64 и рисует её в каждый размер. Размеры 0 значат
 * «исходный». Возвращает исходный размер и data URL результатов.
 */
const RENDER_SCRIPT = `(async (job) => {
  const img = new Image()
  img.src = 'data:' + job.mime + ';base64,' + job.data
  await img.decode()
  const sw = img.naturalWidth || job.fallbackW
  const sh = img.naturalHeight || job.fallbackH
  if (!sw || !sh) throw new Error('у картинки нет размера')
  const out = []
  for (const t of job.targets) {
    const k = t.width || t.height ? Math.min((t.width || Infinity) / sw, (t.height || Infinity) / sh) : 1
    const w = t.square || Math.max(1, Math.round(t.width && t.height ? t.width : sw * k))
    const h = t.square || Math.max(1, Math.round(t.width && t.height ? t.height : sh * k))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    if (t.mime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h) }
    if (t.square) {
      const f = Math.min(t.square / sw, t.square / sh)
      const dw = Math.max(1, Math.round(sw * f)), dh = Math.max(1, Math.round(sh * f))
      ctx.drawImage(img, Math.floor((t.square - dw) / 2), Math.floor((t.square - dh) / 2), dw, dh)
    } else ctx.drawImage(img, 0, 0, w, h)
    out.push(canvas.toDataURL(t.mime, t.quality))
    canvas.width = 0
    canvas.height = 0
  }
  return { width: sw, height: sh, outputs: out }
})`

function dataUrlBuffer(url: string): Buffer {
  const comma = url.indexOf(',')
  return Buffer.from(url.slice(comma + 1), 'base64')
}

/** Декодировать картинку и нарисовать в нужные размеры. Очередь: окно одно. */
async function renderImage(data: Buffer, from: string, targets: RenderTarget[]): Promise<Decoded> {
  const fallback = from === 'svg' ? svgSize(data.toString('utf8')) : null
  const job = { data: data.toString('base64'), mime: MIME[from] ?? 'application/octet-stream', targets, fallbackW: fallback?.width ?? 0, fallbackH: fallback?.height ?? 0 }
  const run = imageQueue.then(async () => {
    const win = await imageWindow()
    try {
      const result = (await withTimeout(win.webContents.executeJavaScript(`${RENDER_SCRIPT}(${JSON.stringify(job)})`, true), 120_000, 'картинка')) as { width: number; height: number; outputs: string[] }
      return { width: result.width, height: result.height, outputs: result.outputs.map(dataUrlBuffer) }
    } catch (err) {
      // зависшая страница не должна держать очередь: следующая картинка получит новое окно
      if (/нет ответа/.test(errText(err)) && !win.isDestroyed()) {
        win.destroy()
        imageWin = null
      }
      throw err
    } finally {
      releaseImageWindow()
    }
  })
  imageQueue = run.catch(() => undefined)
  try {
    return await run
  } catch (err) {
    const msg = errText(err)
    if (/decode|EncodingError|source image/i.test(msg)) throw new Error(`не удалось открыть картинку (${from}): файл повреждён или это другой формат`)
    throw err
  }
}

/** Размер картинки без перерисовки: заголовок файла, иначе через окно. */
async function imageDims(data: Buffer, from: string): Promise<{ width: number; height: number }> {
  const quick = imageInfo(data)
  if (quick) return quick
  if (from === 'svg') {
    const s = svgSize(data.toString('utf8'))
    if (s) return s
  }
  const d = await renderImage(data, from, [])
  return { width: d.width, height: d.height }
}

/** Картинка для Word: png, jpeg и gif как есть, остальные (webp, svg, bmp) перерисовываются в png. */
async function docxImage(src: string, baseDir: string): Promise<DocxImage | null> {
  let data: Buffer
  let from: string
  const inline = /^data:image\/([a-z+]+);base64,(.*)$/i.exec(src)
  if (inline) {
    data = Buffer.from(inline[2], 'base64')
    from = formatOf(inline[1].replace('svg+xml', 'svg'))
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^file:/i.test(src) && !/^[a-z]:[\\/]/i.test(src)) return null
    const path = /^file:/i.test(src) ? fileURLToPath(src) : isAbsolute(src) ? src : resolve(baseDir, decodeURIComponent(src))
    if (!(await isReadable(path))) return null
    const st = await fs.stat(path).catch(() => null)
    if (!st || !st.isFile() || st.size > 20 * 1024 * 1024) return null
    data = await fs.readFile(path)
    from = formatOf(path)
  }
  const info = imageInfo(data)
  if (info) return { data, ...info }
  if (!MIME[from]) return null
  const png = await renderImage(data, from, [{ mime: 'image/png', width: 0, height: 0 }])
  return { data: png.outputs[0], type: 'png', width: png.width, height: png.height }
}

/* ------------------------------ PDF ------------------------------ */

/** Кодировка и папка картинок для страницы: meta charset и <base> в начале <head>. */
function prepareHtml(html: string, baseDir: string | null): string {
  const head = `<meta charset="utf-8">${baseDir ? `<base href="${escapeHtml(pathToFileURL(baseDir.endsWith(sep) ? baseDir : baseDir + sep).href)}">` : ''}`
  const clean = html.replace(/<meta\b[^>]*charset[^>]*>/gi, '').replace(/<base\b[^>]*>/gi, '')
  if (/<head\b[^>]*>/i.test(clean)) return clean.replace(/<head\b[^>]*>/i, (m) => `${m}${head}`)
  if (/<html\b[^>]*>/i.test(clean)) return clean.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${head}</head>`)
  return `<!doctype html><html><head>${head}</head><body>${clean}</body></html>`
}

/** Страница в PDF: скрытое окно без JavaScript и сети, A4, закладки по заголовкам. */
async function printPdf(html: string, baseDir: string | null, landscape: boolean): Promise<Buffer> {
  const page = join(tmpdir(), `deepe-convert-${randomUUID()}.html`)
  await fs.writeFile(page, prepareHtml(html, baseDir), 'utf8')
  ownFiles.add(page)
  const win = hiddenWindow(false)
  try {
    await withTimeout(win.loadFile(page), 90_000, 'страница для PDF')
    return await withTimeout(
      win.webContents.printToPDF({ pageSize: 'A4', landscape, printBackground: true, preferCSSPageSize: true, generateDocumentOutline: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } }),
      180_000,
      'печать PDF'
    )
  } finally {
    win.destroy()
    ownFiles.delete(page)
    await fs.rm(page, { force: true }).catch(() => undefined)
  }
}

/* ------------------------------ ffmpeg ------------------------------ */

let ffmpegFound: { path: string | null; at: number } | null = null

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/** ffmpeg из PATH, winget, Chocolatey, Scoop или C:\ffmpeg. Ненайденный ищется снова через минуту. */
export async function findFfmpeg(): Promise<string | null> {
  if (ffmpegFound && (ffmpegFound.path || Date.now() - ffmpegFound.at < 60_000)) return ffmpegFound.path
  const exe = IS_WIN ? 'ffmpeg.exe' : 'ffmpeg'
  const candidates = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d.replace(/^"|"$/g, ''), exe))
  if (IS_WIN) {
    const local = process.env.LOCALAPPDATA ?? ''
    const winget = join(local, 'Microsoft', 'WinGet', 'Packages')
    candidates.push(join(local, 'Microsoft', 'WinGet', 'Links', exe))
    for (const pkg of await fs.readdir(winget).catch(() => [] as string[])) {
      if (!/ffmpeg/i.test(pkg)) continue
      for (const sub of await fs.readdir(join(winget, pkg)).catch(() => [] as string[])) candidates.push(join(winget, pkg, sub, 'bin', exe))
    }
    candidates.push(
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'ffmpeg', 'bin', exe),
      join(process.env.ProgramData ?? 'C:\\ProgramData', 'chocolatey', 'bin', exe),
      join(process.env.USERPROFILE ?? '', 'scoop', 'shims', exe),
      'C:\\ffmpeg\\bin\\ffmpeg.exe'
    )
  }
  let found: string | null = null
  for (const c of candidates) {
    if (await isFile(c)) {
      found = c
      break
    }
  }
  ffmpegFound = { path: found, at: Date.now() }
  return found
}

const NO_FFMPEG = 'Для аудио, видео, tiff и heic нужен ffmpeg, а он не найден. Установить: shell_run «winget install --id Gyan.FFmpeg -e» (после установки перезапуск не нужен).'

async function runFfmpeg(exe: string, args: string[], signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolveRun, reject) => {
    const child = spawn(exe, args, { windowsHide: true, detached: !IS_WIN, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr?.on('data', (d: Buffer) => {
      if (err.length < 64 * 1024) err += d.toString('utf8')
    })
    const stop = (): void => killTree(child.pid, () => child.kill())
    const timer = setTimeout(stop, 60 * 60 * 1000)
    signal?.addEventListener('abort', stop, { once: true })
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) return reject(new Error('остановлено'))
      if (code === 0) return resolveRun()
      const lines = err.trim().split(/\r?\n/).filter(Boolean).slice(-6).join('\n')
      reject(new Error(`ffmpeg завершился с кодом ${code}${lines ? `:\n${lines}` : ''}`))
    })
  })
}

/* ------------------------------ документы ------------------------------ */

interface Doc {
  title: string
  /** Markdown документа (для текста это сам текст) */
  md: string
  /** простой текст: источник без разметки (txt, PDF, слайды) */
  text?: string
  /** HTML для печати и .html: исходная страница или Word через mammoth */
  html?: string
  /** откуда грузить картинки с относительными путями */
  baseDir: string
}

async function readDoc(path: string, from: string): Promise<Doc> {
  const buf = await fs.readFile(path)
  const title = stemOf(path)
  const baseDir = dirname(path)
  const plain = (text: string): Doc => {
    const clean = text.replace(/\r\n?/g, '\n').trim()
    if (!clean) throw new Error(from === 'pdf' ? 'в PDF нет текста: похоже на скан (страницы картинками)' : 'в файле нет текста')
    return { title, md: `${clean}\n`, text: `${clean}\n`, baseDir }
  }
  switch (from) {
    case 'md':
      return { title, md: decodeText(buf).text, baseDir }
    case 'txt':
      return plain(decodeText(buf).text)
    case 'html': {
      const html = decodeText(buf).text
      return { title: /<title\b[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || title, md: htmlToMarkdown(html), html, baseDir }
    }
    case 'docx': {
      const mammoth = await import('mammoth')
      const result = await mammoth.convertToHtml({ buffer: buf })
      return { title, md: htmlToMarkdown(result.value), html: result.value, baseDir }
    }
    case 'rtf':
      return plain(rtfText(buf.toString('latin1')))
    case 'odt':
    case 'odp':
      return plain(await readOdf(buf))
    case 'epub':
      return plain(await readEpub(buf))
    case 'pdf':
      return plain(await pdfText(buf))
    case 'pptx':
      return plain(await readPptx(buf))
    default:
      throw new Error(`формат ${from} не документ`)
  }
}

function docBlocks(doc: Doc): Block[] {
  return doc.text !== undefined ? textBlocks(doc.text) : parseMarkdown(doc.md)
}

/** Тело HTML документа: исходная страница целиком, Word через mammoth или блоки Markdown. */
function docPage(doc: Doc, from: string): string {
  if (from === 'html' && doc.html) return doc.html
  if (from === 'docx' && doc.html) return printableHtml(doc.title, doc.html)
  return printableHtml(doc.title, blocksHtml(docBlocks(doc)))
}

/* ------------------------------ таблицы ------------------------------ */

async function readSheets(path: string, from: string): Promise<Sheet[]> {
  const buf = await fs.readFile(path)
  const name = stemOf(path)
  switch (from) {
    case 'csv':
      return [csvSheet(decodeText(buf).text, name)]
    case 'tsv':
      return [csvSheet(decodeText(buf).text, name, true)]
    case 'xlsx':
      return readXlsx(buf)
    case 'json': {
      let data: unknown
      try {
        data = JSON.parse(decodeText(buf).text)
      } catch (err) {
        throw new Error(`JSON с ошибкой: ${errText(err)}`)
      }
      return [{ name, rows: jsonToRows(data) }]
    }
    default: {
      const doc = await readDoc(path, from)
      const sheets = tablesFromMarkdown(doc.md)
      if (sheets.length === 0) throw new Error('в документе нет таблиц')
      return sheets
    }
  }
}

function rowsCount(sheets: Sheet[]): number {
  return sheets.reduce((n, s) => n + s.rows.length, 0)
}

function widest(sheets: Sheet[]): number {
  return Math.max(0, ...sheets.flatMap((s) => s.rows.map((r) => r.length)))
}

/* ------------------------------ один файл ------------------------------ */

interface Options {
  to: string
  width?: number
  height?: number
  quality?: number
  sheet: string
  landscape?: boolean
  start: number | null
  end: number | null
  overwrite: boolean
}

interface Done {
  output: string
  note?: string
}

async function writeOut(ctx: ToolContext | undefined, output: string, data: Buffer | string): Promise<void> {
  await beforeChange(ctx?.sessionId, output)
  await fs.mkdir(dirname(output), { recursive: true })
  await fs.writeFile(output, data)
  produced(output)
}

async function convertImage(ctx: ToolContext | undefined, input: string, from: string, output: string, o: Options, signal?: AbortSignal): Promise<Done> {
  let data = await fs.readFile(input)
  let source = from
  if (IMAGE_FFMPEG.includes(from)) {
    // tiff и heic Chromium не открывает: сначала ffmpeg в png
    const exe = await findFfmpeg()
    if (!exe) throw new Error(NO_FFMPEG)
    const tmp = join(tmpdir(), `deepe-convert-${randomUUID()}.png`)
    try {
      await runFfmpeg(exe, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', input, '-frames:v', '1', tmp], signal)
      data = await fs.readFile(tmp)
      source = 'png'
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
    }
  }
  const dims = await imageDims(data, source)
  const size = fitSize(dims.width, dims.height, o.width, o.height)
  if (size.width * size.height > MAX_PIXELS || size.width > MAX_SIDE || size.height > MAX_SIDE) {
    throw new Error(`картинка ${size.width}×${size.height} слишком большая: до ${MAX_SIDE} px по стороне и ${MAX_PIXELS / 1_000_000} Мп. Уменьши width или height`)
  }
  const animated = (source === 'gif' || source === 'webp') && o.to !== 'pdf' ? ' Анимация: взят первый кадр (видео из gif: to mp4).' : ''
  if (o.to === 'pdf') {
    // картинка как есть на странице A4; широкая ложится альбомно
    const src = MIME[source] ? `data:${MIME[source]};base64,${data.toString('base64')}` : ''
    const page = `<!doctype html><html><head><style>@page{margin:10mm}html,body{margin:0}img{display:block;margin:0 auto;max-width:100%;max-height:${dims.width > dims.height ? 180 : 267}mm;object-fit:contain}</style></head><body><img src="${src}"></body></html>`
    await writeOut(ctx, output, await printPdf(page, null, dims.width > dims.height))
    return { output, note: `${dims.width}×${dims.height}` }
  }
  if (o.to === 'ico') {
    const sizes = o.width || o.height ? [Math.min(256, Math.max(o.width ?? 0, o.height ?? 0))] : icoSizes(dims.width, dims.height)
    const r = await renderImage(data, source, sizes.map((s) => ({ mime: 'image/png', width: s, height: s, square: s })))
    await writeOut(ctx, output, icoFromPngs(sizes.map((s, k) => ({ size: s, data: r.outputs[k] }))))
    return { output, note: `размеры ${sizes.join(', ')} px${dims.width !== dims.height ? ', картинка вписана в квадрат' : ''}.${animated}` }
  }
  const mime = o.to === 'jpg' ? 'image/jpeg' : o.to === 'webp' ? 'image/webp' : 'image/png'
  const quality = mime === 'image/png' ? undefined : (o.quality ?? 90) / 100
  const r = await renderImage(data, source, [{ mime, width: size.width, height: size.height, quality }])
  await writeOut(ctx, output, r.outputs[0])
  const resized = size.width !== dims.width || size.height !== dims.height ? `${dims.width}×${dims.height} → ${size.width}×${size.height}` : `${size.width}×${size.height}`
  const flat = mime === 'image/jpeg' && /png|webp|gif|svg|ico|avif/.test(source) ? ' Прозрачный фон стал белым (в jpg прозрачности нет).' : ''
  return { output, note: `${resized}.${flat}${animated}` }
}

async function convertDoc(ctx: ToolContext | undefined, input: string, from: string, output: string, o: Options): Promise<Done> {
  const doc = await readDoc(input, from)
  const lossy = doc.text !== undefined && o.to !== 'txt' && o.to !== 'md' ? ' Источник без разметки: перенесён текст по абзацам.' : ''
  switch (o.to) {
    case 'md':
      await writeOut(ctx, output, doc.md)
      return { output, note: lossy }
    case 'txt':
      await writeOut(ctx, output, doc.text ?? markdownToText(doc.md))
      return { output }
    case 'html':
      await writeOut(ctx, output, prepareHtml(docPage(doc, from), null))
      return { output, note: lossy }
    case 'pdf':
      await writeOut(ctx, output, await printPdf(docPage(doc, from), doc.baseDir, o.landscape === true))
      return { output, note: `${lossy}${from === 'html' ? ' Картинки и стили из интернета не загружаются.' : ''}` }
    case 'docx':
      await writeOut(ctx, output, await blocksDocx(docBlocks(doc), doc.title, (src) => docxImage(src, doc.baseDir)))
      return { output, note: `${lossy}${from === 'html' ? ' Перенесены текст, заголовки, списки, таблицы и картинки; оформление страницы нет.' : ''}` }
    default:
      throw new Error(`${from} → ${o.to} не умею`)
  }
}

async function convertTable(ctx: ToolContext | undefined, input: string, from: string, output: string, o: Options): Promise<Done> {
  const sheets = await readSheets(input, from)
  const rows = rowsCount(sheets)
  const many = sheets.length > 1 && (o.to === 'csv' || o.to === 'tsv') && !o.sheet ? ` В файле ${plural(sheets.length, 'лист', 'листа', 'листов')}: взят первый, «${sheets[0].name}» (другой: sheet).` : ''
  const summary = `${plural(rows, 'строка', 'строки', 'строк')}${sheets.length > 1 ? `, ${plural(sheets.length, 'лист', 'листа', 'листов')}` : ''}`
  if (o.to === 'xlsx') {
    await writeOut(ctx, output, await writeXlsx(sheets))
    return { output, note: summary }
  }
  if (o.to === 'csv' || o.to === 'tsv' || o.to === 'json' || o.to === 'md' || o.to === 'txt') {
    await writeOut(ctx, output, sheetsToText(sheets, o.to, o.sheet))
    return { output, note: `${summary}.${many}` }
  }
  if (rows > PRINT_ROWS) throw new Error(`${plural(rows, 'строка', 'строки', 'строк')}: для ${o.to} это сотни страниц. Предел ${PRINT_ROWS}; такую таблицу лучше в xlsx или csv`)
  const title = stemOf(input)
  const blocks: Block[] = [{ kind: 'heading', level: 1, spans: [{ text: title }] }, ...sheetsToBlocks(sheets)]
  if (o.to === 'docx') await writeOut(ctx, output, await blocksDocx(blocks, title))
  else {
    const page = printableHtml(title, blocksHtml(blocks))
    if (o.to === 'pdf') await writeOut(ctx, output, await printPdf(page, null, o.landscape ?? widest(sheets) > 6))
    else await writeOut(ctx, output, prepareHtml(page, null))
  }
  return { output, note: summary }
}

async function convertMedia(ctx: ToolContext | undefined, input: string, output: string, o: Options, signal?: AbortSignal): Promise<Done> {
  const exe = await findFfmpeg()
  if (!exe) throw new Error(NO_FFMPEG)
  const fresh = !(await exists(output))
  await beforeChange(ctx?.sessionId, output)
  await fs.mkdir(dirname(output), { recursive: true })
  try {
    await runFfmpeg(exe, ffmpegArgs(input, output, o.to, { start: o.start, end: o.end, width: o.width, height: o.height, quality: o.quality, overwrite: true }), signal)
  } catch (err) {
    // недоделанный файл не оставляем
    if (fresh) await fs.rm(output, { force: true }).catch(() => undefined)
    throw err
  }
  produced(output)
  const cut = o.start !== null || o.end !== null ? ` Отрезок ${o.start ?? 0} с … ${o.end ?? 'конец'}.` : ''
  return { output, note: cut.trim() }
}

/* ------------------------------ куда писать ------------------------------ */

function withExt(path: string, to: string): string {
  return formatOf(path) === to ? path : `${path.replace(/\.$/, '')}.${to}`
}

/**
 * Путь результата с именем name: output (файл или папка) или рабочая папка чата. Без output занятое
 * имя получает номер; с output существующий файл заменяется только с overwrite.
 */
async function targetPath(ctx: ToolContext | undefined, name: string, outArg: string, folder: boolean, overwrite: boolean, source?: string): Promise<string> {
  const to = formatOf(name)
  if (!outArg) {
    const dir = ctx?.sessionId ? await ensureWorkspace(ctx.sessionId) : dirname(source ?? '')
    if (!ctx?.sessionId && !(await isAllowed(join(dir, name)))) throw new Error('укажи output: абсолютный путь, куда сохранить')
    return freePath(dir, name)
  }
  if (!isAbsolute(outArg)) throw new Error(`нужен абсолютный путь output: ${outArg}`)
  const target = folder || /[\\/]$/.test(outArg) || (await isDir(outArg)) ? join(outArg, name) : withExt(outArg, to)
  if (source && resolve(target).toLowerCase() === resolve(source).toLowerCase()) throw new Error('output совпадает с исходным файлом')
  if (!(await isAllowed(target))) throw new Error(`запись запрещена: ${target}. Можно в «Разрешённых папках» (Настройки → Агент) и в рабочей папке чата`)
  if (!overwrite && (await exists(target))) throw new Error(`«${target}» уже есть: укажи другое имя или overwrite: true`)
  return target
}

async function checkInput(input: string, route: Route): Promise<number> {
  if (!isAbsolute(input)) throw new Error('нужен абсолютный путь')
  if (!(await isReadable(input))) throw new Error('доступ запрещён: можно в «Разрешённых папках» и в рабочей папке чата')
  const st = await fs.stat(input).catch(() => null)
  if (!st) throw new Error('нет такого файла')
  if (!st.isFile()) throw new Error('это папка: укажи файлы (или упакуй папку: archive)')
  const limit = route === 'media' ? MEDIA_MAX : route === 'image' ? IMAGE_MAX : DOC_MAX
  if (st.size > limit) throw new Error(`${formatBytes(st.size)}, больше предела ${formatBytes(limit)} для такого перевода`)
  return st.size
}

async function convertOne(ctx: ToolContext | undefined, input: string, outArg: string, many: boolean, o: Options, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
  const from = formatOf(input)
  const plan = routeOf(from, o.to)
  if ('error' in plan) return { ok: false, text: `${basename(input)}: ${plan.error}` }
  const route = plan.route
  try {
    await checkInput(input, route)
    const output = await targetPath(ctx, `${stemOf(input)}.${o.to}`, outArg, many, o.overwrite, input)
    const done =
      route === 'image'
        ? await convertImage(ctx, input, from, output, o, signal)
        : route === 'table'
          ? await convertTable(ctx, input, from, output, o)
          : route === 'media'
            ? await convertMedia(ctx, input, output, o, signal)
            : await convertDoc(ctx, input, from, output, o)
    const size = (await fs.stat(done.output)).size
    const note = done.note?.trim().replace(/^\.\s*/, '')
    return { ok: true, text: `${input} → ${done.output} (${formatBytes(size)})${note ? `. ${note}` : ''}` }
  } catch (err) {
    return { ok: false, text: `${basename(input)}: ${errText(err)}` }
  }
}

/* ------------------------------ склейка в один PDF ------------------------------ */

/** Несколько картинок и документов в один PDF: каждый файл с новой страницы. */
async function mergePdf(ctx: ToolContext | undefined, inputs: string[], outArg: string, o: Options): Promise<string> {
  const parts: string[] = []
  const skipped: string[] = []
  for (const input of inputs) {
    const from = formatOf(input)
    const plan = routeOf(from, 'pdf')
    if ('error' in plan || plan.route === 'media') {
      skipped.push(`${basename(input)} (${'error' in plan ? plan.error : 'не документ'})`)
      continue
    }
    const route = plan.route
    try {
      await checkInput(input, route)
      if (route === 'image') {
        let data: Buffer = await fs.readFile(input)
        let mime = MIME[from]
        if (!mime) {
          const r = await convertImageToPng(input, from)
          data = r
          mime = 'image/png'
        }
        parts.push(`<section class="pic"><img src="data:${mime};base64,${data.toString('base64')}"></section>`)
      } else if (route === 'table') {
        const sheets = await readSheets(input, from)
        if (rowsCount(sheets) > PRINT_ROWS) throw new Error(`больше ${PRINT_ROWS} строк`)
        parts.push(`<section><h1>${escapeHtml(stemOf(input))}</h1>${blocksHtml(sheetsToBlocks(sheets))}</section>`)
      } else {
        const doc = await readDoc(input, from)
        // относительные картинки каждого файла от его папки: у страницы одна <base>
        const blocks = docBlocks(doc).map((b) => absolutizeImages(b, doc.baseDir))
        parts.push(`<section>${from === 'docx' && doc.html ? doc.html : blocksHtml(blocks)}</section>`)
      }
    } catch (err) {
      skipped.push(`${basename(input)} (${errText(err)})`)
    }
  }
  if (parts.length === 0) return `Ни один файл не попал в PDF: ${skipped.join('; ')}`
  const output = await targetPath(ctx, `${stemOf(inputs[0])} и другие.pdf`, outArg, false, o.overwrite, inputs[0])
  const page = printableHtml(stemOf(output), parts.join('\n')).replace('</style>', 'section{break-after:page}section:last-child{break-after:auto}.pic img{display:block;margin:0 auto;max-width:100%;max-height:250mm;object-fit:contain}</style>')
  await writeOut(ctx, output, await printPdf(page, null, o.landscape === true))
  const size = (await fs.stat(output)).size
  return `Собран ${output} (${formatBytes(size)}): ${plural(parts.length, 'файл', 'файла', 'файлов')}.${skipped.length > 0 ? `\nНе вошло: ${skipped.join('; ')}` : ''}\nОтдать пользователю: send_file.`
}

async function convertImageToPng(input: string, from: string): Promise<Buffer> {
  const exe = await findFfmpeg()
  if (!exe) throw new Error(NO_FFMPEG)
  const tmp = join(tmpdir(), `deepe-convert-${randomUUID()}.png`)
  try {
    await runFfmpeg(exe, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', input, '-frames:v', '1', tmp])
    return await fs.readFile(tmp)
  } catch (err) {
    throw new Error(`${from}: ${errText(err)}`)
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

function absolutizeImages(b: Block, baseDir: string): Block {
  const fix = <T extends { image?: string }>(s: T): T =>
    s.image !== undefined && !/^([a-z][a-z0-9+.-]*:|[\\/])/i.test(s.image) ? { ...s, image: resolve(baseDir, decodeURIComponent(s.image)) } : s
  switch (b.kind) {
    case 'heading':
    case 'paragraph':
    case 'quote':
      return { ...b, spans: b.spans.map(fix) }
    case 'list':
      return { ...b, items: b.items.map((it) => ({ ...it, spans: it.spans.map(fix) })) }
    case 'table':
      return { ...b, head: b.head.map((c) => c.map(fix)), rows: b.rows.map((r) => r.map((c) => c.map(fix))) }
    default:
      return b
  }
}

/* ------------------------------ инструмент ------------------------------ */

function inputsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(str).filter(Boolean)
  const one = str(v)
  return one ? [one] : []
}

export const convert: ToolDef = {
  name: 'convert',
  description:
    'Перевести файл в другой формат. Картинки: png, jpg, webp, gif, bmp, ico, svg, avif (tiff и heic через ffmpeg) → png, jpg, webp, ico, pdf; ' +
    'width и height меняют размер с сохранением пропорций, quality 1-100 для jpg и webp. ' +
    'Документы: md, txt, html, docx, rtf, odt, epub, pdf, pptx, odp → md, txt, html, pdf, docx (из pdf, rtf, odt, epub и слайдов переносится только текст). ' +
    'Таблицы: csv, tsv, xlsx, json, а также таблицы из md, html и docx → csv, tsv, xlsx, json, md, html, pdf, docx (sheet: какой лист для csv). ' +
    'Аудио и видео через ffmpeg: mp3, wav, ogg, opus, m4a, flac, mp4, webm, mkv, mov, avi, gif; start и end вырезают отрезок, видео в mp3 даёт звук. ' +
    'input: путь или список путей (до 100). Без output результат ложится в рабочую папку чата; output: файл или папка. ' +
    'merge: true с to pdf собирает все input (картинки, документы, таблицы) в один PDF. Чужие файлы не заменяются без overwrite: true. ' +
    'Результат можно отдать send_file и откатить через undo.',
  dangerous: true,
  parameters: {
    type: 'object',
    properties: {
      input: {
        anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, maxItems: MAX_FILES }],
        description: 'Абсолютный путь к файлу или список путей'
      },
      to: { type: 'string', description: 'Формат результата: png, jpg, webp, ico, pdf, docx, md, html, txt, csv, tsv, xlsx, json, mp3, wav, ogg, opus, m4a, flac, mp4, webm, mkv, mov, avi, gif' },
      output: { type: 'string', description: 'Абсолютный путь файла результата или папки (для нескольких input папка)' },
      overwrite: { type: 'boolean', description: 'Заменить существующий файл результата' },
      merge: { type: 'boolean', description: 'С to pdf: все input в один PDF' },
      width: { type: 'number', description: 'Картинки и видео: ширина в px' },
      height: { type: 'number', description: 'Картинки и видео: высота в px' },
      quality: { type: 'number', description: 'Качество 1-100: jpg, webp, видео' },
      sheet: { type: 'string', description: 'Таблицы: имя или номер листа для csv, tsv и json' },
      landscape: { type: 'boolean', description: 'PDF: альбомная страница (широкие таблицы и картинки ложатся так сами)' },
      start: { type: 'string', description: 'Аудио и видео: начало отрезка, «90», «1:30» или «00:01:30»' },
      end: { type: 'string', description: 'Аудио и видео: конец отрезка' }
    },
    required: ['input', 'to'],
    additionalProperties: false
  },
  run: async (args, signal, ctx) => {
    const inputs = inputsOf(args.input)
    if (inputs.length === 0) return 'Укажи input: абсолютный путь к файлу.'
    if (inputs.length > MAX_FILES) return `Слишком много файлов: ${inputs.length}, за раз до ${MAX_FILES}.`
    const to = formatOf(str(args.to))
    if (!to) return 'Укажи to: в какой формат перевести (например pdf, docx, png, mp3).'
    const start = args.start === undefined || args.start === '' ? null : parseTime(args.start)
    const end = args.end === undefined || args.end === '' ? null : parseTime(args.end)
    if ((args.start !== undefined && args.start !== '' && start === null) || (args.end !== undefined && args.end !== '' && end === null)) return 'start и end: секунды («90») или время («1:30», «00:01:30»).'
    if (start !== null && end !== null && end <= start) return 'end должен быть позже start.'
    const quality = num(args.quality)
    const o: Options = {
      to,
      width: num(args.width),
      height: num(args.height),
      quality: quality ? Math.min(100, quality) : undefined,
      sheet: str(args.sheet),
      landscape: typeof args.landscape === 'boolean' ? args.landscape : undefined,
      start,
      end,
      overwrite: args.overwrite === true
    }
    const outArg = str(args.output)
    if (args.merge === true) {
      if (to !== 'pdf') return 'merge работает только с to: pdf.'
      try {
        return await mergePdf(ctx, inputs, outArg, o)
      } catch (err) {
        return `Не удалось собрать PDF: ${errText(err)}`
      }
    }
    const lines: string[] = []
    let ok = 0
    for (const input of inputs) {
      if (signal?.aborted) {
        lines.push('Остановлено пользователем.')
        break
      }
      const r = await convertOne(ctx, input, outArg, inputs.length > 1, o, signal)
      if (r.ok) ok += 1
      lines.push(r.text)
    }
    const head = inputs.length > 1 ? `Готово ${ok} из ${inputs.length}.\n` : ''
    return `${head}${lines.join('\n')}${ok > 0 ? '\nОтдать пользователю: send_file.' : ''}`
  }
}

export const CONVERT_TOOLS: ToolDef[] = [convert]
