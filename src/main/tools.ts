import { produced, pendingOutput, outputPaths } from './deliverables'
import { app, BrowserWindow, clipboard, desktopCapturer, nativeImage, screen, shell } from 'electron'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { get } from './settings'
import { briefMode, getTurnEconomy, noteSaved, smartTruncate } from './economy'
import { maxBytes, maxFiles } from './attachments'
import { copyOutFile, formatBytes, outTurnCount } from './outFiles'
import { appControlDescription, appControlParameters, runAbility } from '../shared/abilities'
import { helperPath, input, inputLogPath, type InputOutcome, type WindowDiag } from './input'
import { withShieldHidden } from './pilot'
import { experienceToolNames } from './experienceContext'
import { clearMemory, forget, listMemory, memoryEnabled, remember } from './memory'
import { hasUntrustedExperienceSources } from '../shared/experienceLearn'
import { promisify } from 'node:util'
import { lastForeground } from './watcher'
import { sourceTool, REPO_URL } from './source'
import { closeAppWindow, knownWindow, listAppWindows, noteDeepeAction, openedByDeepe, pickWindow } from './appWindows'
import { animationCatalog } from '../shared/animations'
import { installFromCatalog, pluginRunTool, pluginToolCatalog, pluginTools, pluginsView, reserveToolNames, setPluginEnabled, setPluginSetting, uninstallPlugin } from './plugins'
import type { PluginValue } from '../shared/plugins'
import { PERMISSIONS } from '../shared/plugin-api'
import { parseKey } from '../shared/keyNames'
import { plural } from '../shared/plural'
import { drawGrid, gridLines } from './shotGrid'
import { BROWSER_ACTIONS, browserAction } from './browser'
import { OCR_LANG, findText, formatLine, ocrAvailable, recognizeText, toShot, withoutAreas, type Box, type OcrFailure } from './ocr'
import { deepResearch, deepseekFetch, deepseekSearch, deepseekWebOrigin, type ToolContext } from './deepseekWeb'
import { formatSearchHits, pageSlice, readsDirect } from '../shared/webSearch'
import { MAX_WAIT_SEC, jobOutput, killTree, listJobs, spawnShell, startJob, stopJobText, type ShellKind } from './jobs'
import { applyEdits, decodeText, editSnippet, encodeText, encodingLabel, lineAt, lineRange, looksBinary, splitLines, type DecodedText, type Edit } from './fileEdit'
import { formatSearch, type SearchOptions, type SearchReport } from './fileSearch'
import { allowedDirs, installDir, isAllowed, isReadable, realPath, startsWithPath, userDirs } from './access'
import { beforeChange, sealChanges } from './checkpoints'
import { FILE_TOOLS } from './fileTools'
import { CODE_TOOLS } from './runCode'
import { sandboxCheck, sandboxCheckVisible } from './sandboxCheckTool'
import { CONVERT_TOOLS } from './convert'
import { DELEGATE_TOOLS } from './delegate'
import { scheduleTool } from './scheduleTool'
import { MCP_TOOLS, isMcpTool, mcpToolDefs, runMcpTool } from './mcp'
import { projectDir } from './project'
import createSearchWorker from './fileSearchWorker?nodeWorker'

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  dangerous?: boolean
  /**
   * signal: пользователь нажал «Остановить»; долгие инструменты (команды) по нему завершаются.
   * ctx: чат или задача «Погружения», на которые записать расход платного инструмента (поиск DeepSeek).
   */
  run: (args: Record<string, unknown>, signal?: AbortSignal, ctx?: ToolContext) => Promise<string>
}

const MAX_RESULT = 20000
/** Сколько вывода команды хранить, байт. */
const MAX_OUTPUT = 2 * 1024 * 1024
const IS_WIN = process.platform === 'win32'

const BLOCKED = [
  /\bdel\b/i,
  /\berase\b/i,
  /\brd\b/i,
  /\brmdir\b/i,
  /(^|[\s&|;(])format(\.com)?\s+[a-z]:/i,
  /\bformat-volume\b/i,
  /\bclear-disk\b/i,
  /\bremove-partition\b/i,
  /\bshutdown\b/i,
  /\brestart-computer\b/i,
  /\bstop-computer\b/i,
  /\btaskkill\b/i,
  /\bstop-process\b/i,
  /\bdiskpart\b/i,
  /\bmkfs\b/i,
  /\bremove-item\b/i,
  /(^|[\s;&|])(rm|ri|rmdir)\s+/i,
  /\brm\s+-rf\b/i,
  /\breg\s+(delete|add)\b/i,
  /\bnet\s+user\b/i,
  /\bcipher\s+\/w\b/i,
  /\bbcdedit\b/i,
  /\bvssadmin\b/i
]

const READONLY = [
  /^dir\b/i,
  /^ls\b/i,
  /^tree\b/i,
  /^type\b/i,
  /^cat\b/i,
  /^more\b/i,
  /^findstr\b/i,
  /^get-childitem\b/i,
  /^get-content\b/i,
  /^get-item\b/i,
  /^get-location\b/i,
  /^get-date\b/i,
  /^get-process\b/i,
  /^get-computerinfo\b/i,
  /^test-path\b/i,
  /^select-string\b/i,
  /^pwd\b/i,
  /^where\b/i,
  /^whereis\b/i,
  /^whoami\b/i,
  /^echo\b/i,
  /^ver\b/i,
  /^ipconfig\b/i,
  /^systeminfo\b/i,
  /^tasklist\b/i,
  /^hostname\b/i,
  /^(node|npm|python|py|git|dotnet|java)\s+(--version|-v|-V|version)\b/i,
  /^git\s+(status|log|diff|show|branch|remote\s+-v)\b/i
]

/** Перенаправления, конвейеры и цепочки команд: в режиме «только чтение» запрещены. */
const SHELL_OPERATORS = /[<>|&;`\r\n]|\$\(/

function isPowerShellCommand(command: string): boolean {
  return /^[a-z]+-[a-z]+\b/i.test(command.trim())
}

export interface Screenshot {
  data: Buffer
  mime: string
  width: number
  height: number
  /** увеличенный фрагмент прошлого снимка: координаты кликов по-прежнему с полного снимка */
  zoom?: boolean
}

/** Как пересчитать координаты снимка в координаты экрана для ui_*. */
interface ShotMapping {
  scale: number
  offsetX: number
  offsetY: number
  primary: boolean
}

let lastScreenshot: Screenshot | null = null
let shotMapping: ShotMapping | null = null
/** Размер последнего снимка всего монитора: по нему проверяются координаты ui_click и ui_move. */
let screenShotSize: { width: number; height: number } | null = null
/** Последний снимок был только окна: его пиксели не совпадают с экраном, кликать по нему нельзя. */
let windowShotLast = false

/** Грубый отпечаток последнего кадра для screen_capture if_changed (C): 16×16 отсчётов яркости. */
let prevShotHash: { key: 'screen' | 'window'; hash: number[] } | null = null

/** 16×16 отпечаток кадра: nativeImage уменьшает до 16×16, по пикселям — яркость. Без декодеров. */
function frameHash(data: Buffer): number[] {
  try {
    const img = nativeImage.createFromBuffer(data)
    if (img.isEmpty()) return []
    const small = img.resize({ width: 16, height: 16 })
    const bmp = small.toBitmap()
    const out: number[] = []
    const samples = Math.floor(bmp.length / 4)
    const stride = Math.max(1, Math.floor(samples / (16 * 16)))
    for (let i = 0; i < 16 * 16; i++) {
      const off = Math.min(bmp.length - 4, i * 4 * stride)
      const b = bmp[off] ?? 0
      const g = bmp[off + 1] ?? 0
      const r = bmp[off + 2] ?? 0
      out.push(Math.round((r * 3 + g * 6 + b) / 10))
    }
    return out
  } catch {
    return []
  }
}

/** Доля заметно изменившихся отсчётов: 0 — тот же кадр, 1 — всё поменялось. */
function framesDiffer(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 1
  let diff = 0
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 8) diff += 1
  return diff / a.length
}

/* ---------------- защита от циклов кликов (B) ---------------- */

/** Память кликов: точка, время, была ли видимая реакция (changed из helper v4). */
interface ClickMemory {
  x: number
  y: number
  at: number
  changed: boolean
}

let clickMemory: ClickMemory[] = []
/** Клик в пределах 6 px от прежнего: тот же клик в ту же точку. */
const SAME_POINT_RADIUS = 6
/**
 * Область повтора: модель целится по уменьшенному снимку, и повторный клик в ту же кнопку уходит на 10-30 px.
 * При радиусе 6 px такие повторы не считались повтором и шли по кругу.
 */
const LOOP_RADIUS = 40
/** Промахи в области: после SOFT клик ждёт нового взгляда на экран, после HARD только с force. */
const SOFT_MISSES = 2
const HARD_MISSES = 4
const LOOP_WINDOW_MS = 5 * 60_000

/** Когда модель последний раз смотрела на экран: screen_capture или window_elements «Пилот+». */
let lastLookAt = 0
/** Когда пользователь нажал «Продолжить» после паузы по TAB: ввод ждёт взгляда после этого момента. */
let lookNeededSince = 0

/** Новый ход (сообщение пользователя): память кликов чистая, свежий снимок не требуется. */
export function resetInputMemory(): void {
  clickMemory = []
  lookNeededSince = 0
}

/** Модель посмотрела на экран: снимок или список элементов окна. */
export function noteScreenLook(): void {
  lastLookAt = Date.now()
}

/**
 * После паузы по TAB экран другой: старые промахи не считаются, а мышь и клавиатура
 * ждут свежего screen_capture или window_elements (LOOK_FIRST).
 */
export function resumeAfterPause(): void {
  clickMemory = []
  lookNeededSince = Date.now()
}

/** Ввод, который идёт в точку снимка или в окно в фокусе: после паузы сначала взгляд на экран. */
const LOOK_FIRST = new Set(['ui_click', 'ui_drag', 'ui_move', 'ui_scroll', 'ui_type', 'ui_key'])

function lookAfterPause(): string | null {
  if (lookNeededSince === 0 || lastLookAt >= lookNeededSince) return null
  return (
    'Действие не выполнено: после паузы экран и окно в фокусе могли смениться. ' +
    'Сначала screen_capture (или window_elements для окна), потом действие по новым координатам.'
  )
}

/**
 * Защита от кликов по кругу, считаются клики без видимой реакции за 5 минут.
 * В области 40 px: после 2 промахов клик ждёт нового снимка, после 4 только с force.
 * В точке 6 px: после 2 промахов только с force. Новый снимок force не заменяет.
 */
function loopGuard(x: number, y: number, force: boolean): string | null {
  clickMemory = clickMemory.filter((c) => Date.now() - c.at < LOOP_WINDOW_MS)
  const near = (radius: number) => (c: ClickMemory): boolean => !c.changed && Math.abs(c.x - x) <= radius && Math.abs(c.y - y) <= radius
  const zone = clickMemory.filter(near(LOOP_RADIUS))
  const same = zone.filter(near(SAME_POINT_RADIUS))
  const stop = 'Остановись: спроси пользователя или попробуй другой путь (клавиатура ui_key, window_click_element).'
  if (!force && same.length >= 2) {
    return `Два клика в эту точку уже не дали видимой реакции. ${stop} Третий клик в эту точку только с параметром force: true.`
  }
  if (!force && zone.length >= HARD_MISSES) {
    return `${HARD_MISSES} клика в эту область (${LOOP_RADIUS} px) не дали видимой реакции. ${stop} Ещё один клик сюда только с параметром force: true.`
  }
  const lastMiss = Math.max(0, ...zone.map((c) => c.at))
  if (zone.length >= SOFT_MISSES && lastLookAt < lastMiss) {
    return (
      `Два клика в эту область (${LOOP_RADIUS} px) уже не дали видимой реакции. Клик не выполнен: сначала посмотри, ` +
      'что там, через screen_capture (лучше с zoom_x и zoom_y вокруг цели), потом кликай по новым координатам.'
    )
  }
  return null
}

/** Для плагинов («Пилот+»): проверить клик по экранным координатам перед выполнением. */
export function clickLoopGuard(x: number, y: number, force = false): string | null {
  return lookAfterPause() ?? loopGuard(x, y, force)
}

/** Для плагинов («Пилот+»): запомнить клик по экранным координатам с признаком видимой реакции. */
export function clickRemember(x: number, y: number, changed: boolean | undefined): void {
  clickMemory.push({ x, y, at: Date.now(), changed: changed !== false })
  if (clickMemory.length > 24) clickMemory.splice(0, clickMemory.length - 24)
}

export function takeScreenshot(): Screenshot | null {
  const shot = lastScreenshot
  lastScreenshot = null
  return shot
}

/** Текстовый файл для read_file и edit_file: размер, двоичное содержимое, кодировка и переводы строк. */
async function loadText(path: string): Promise<{ decoded: DecodedText; size: number } | string> {
  let stat
  try {
    stat = await fs.stat(path)
  } catch {
    return `Файл не найден: ${path}. Проверь путь через list_dir или file_search.`
  }
  if (stat.isDirectory()) return 'Это папка, а не файл. Используй list_dir или file_search.'
  if (stat.size > 8 * 1024 * 1024) return `Файл слишком большой (${Math.round(stat.size / 1024 / 1024)} МБ).`
  const buffer = await fs.readFile(path)
  if (looksBinary(buffer)) return `Это двоичный файл (${Math.round(stat.size / 1024)} КБ), текст прочитать нельзя.`
  return { decoded: decodeText(buffer), size: stat.size }
}

/** Предел ответа инструмента из настроек чата (плагин «Расширенные возможности»): только на время хода. */
let turnResultLimit: number | null = null
let baselineResultLimit: number | null = null

export function setTurnResultLimit(limit: number | null, baseline: number | null = limit): void {
  baselineResultLimit = baseline
  turnResultLimit = limit !== null && Number.isFinite(limit) ? limit : null
}

/** Предел ответа инструмента для модели: настройка «Расход токенов → Ответ инструмента не длиннее». */
function resultLimit(override = turnResultLimit): number {
  const n = Number(override ?? get<number>('tokens.toolResultChars') ?? MAX_RESULT)
  return Number.isFinite(n) ? Math.min(60000, Math.max(2000, n)) : MAX_RESULT
}

function truncate(text: string, limit = resultLimit()): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n\n… обрезано, всего ${text.length} символов`
}

/**
 * Ответ инструмента с учётом «Экономии»: при smartTruncate режется по смыслу (хвост команды, строки списка,
 * offset read_file) и записывает, сколько символов сэкономлено. Без экономии — как раньше, начало.
 */
function finishResult(name: string, args: Record<string, unknown>, text: string): string {
  const eco = getTurnEconomy()
  const limit = resultLimit()
  if (eco && eco.smartTruncate) {
    const r = smartTruncate(name, text, args, eco, limit)
    noteSaved('truncate', Math.min(text.length, resultLimit(baselineResultLimit)) - r.text.length)
    return r.text
  }
  const out = truncate(text, limit)
  if (eco) noteSaved('truncate', Math.min(text.length, resultLimit(baselineResultLimit)) - out.length)
  return out
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => safeChar(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => safeChar(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
}

function safeChar(code: number): string {
  try {
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
  } catch {
    return ''
  }
}

function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim()
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ')
  const text = decodeEntities(body)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return title ? `${decodeEntities(title)}\n\n${text}` : text
}

/** Читает тело ответа не больше `limit` байт и декодирует с учётом charset (windows-1251 и т.п.). */
async function readBody(res: Response, limit = 2 * 1024 * 1024): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  if (res.body) {
    const reader = res.body.getReader()
    while (size < limit) {
      const { done, value } = await reader.read()
      if (done || !value) break
      chunks.push(value)
      size += value.length
    }
    try {
      await reader.cancel()
    } catch {
      /* ignore */
    }
  }
  const bytes = Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, limit)
  const header = res.headers.get('content-type') ?? ''
  let charset = /charset=["']?([\w-]+)/i.exec(header)?.[1]
  if (!charset) {
    const head = bytes.subarray(0, 4096).toString('latin1')
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1]
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

function runProcess(command: string, kind: ShellKind, cwd: string, timeoutMs: number, signal?: AbortSignal, onExit?: (code: number) => void): Promise<string> {
  return new Promise((resolvePromise) => {
    const child = spawnShell(command, kind, cwd)
    const out: Buffer[] = []
    const err: Buffer[] = []
    const keepTail = getTurnEconomy()?.smartTruncate
    let size = 0
    const collect = (into: Buffer[]) => {
      let retained = 0
      return (chunk: Buffer): void => {
        if (!keepTail) {
          if (size >= MAX_OUTPUT) return
          size += chunk.length
          into.push(chunk)
          return
        }
        // Не теряем конец stderr даже при переполнении stdout.
        retained += chunk.length
        into.push(chunk)
        while (retained > MAX_OUTPUT / 2 && into.length > 1) retained -= into.shift()!.length
      }
    }
    child.stdout?.on('data', collect(out))
    child.stderr?.on('data', collect(err))
    let stopped: 'timeout' | 'user' | null = null
    let finished = false
    const done = (code: number | null, failure?: Error): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      const stdout = Buffer.concat(out).toString('utf8')
      const stderr = Buffer.concat(err).toString('utf8')
      const parts: string[] = []
      if (stdout.trim()) parts.push(stdout.trim())
      if (stderr.trim()) parts.push(`stderr:\n${stderr.trim()}`)
      if (stopped === 'user') parts.push('остановлено пользователем')
      else if (stopped === 'timeout') {
        parts.push(`остановлено по таймауту (${Math.round(timeoutMs / 1000)} с). Долгую команду или сервер запускай с background: true и читай вывод shell_job.`)
      } else if (failure) parts.push(`не удалось запустить: ${failure.message}`)
      else if (code !== 0) parts.push(`код выхода: ${code ?? 'ошибка'}`)
      // код от ОС отдельно от текста: вывод команды может напечатать «код выхода: 0» сам
      if (!stopped && !failure && typeof code === 'number') onExit?.(code)
      const output = parts.join('\n\n') || '(пустой вывод)'
      resolvePromise(keepTail ? output : truncate(output))
    }
    child.on('error', (e) => done(null, e))
    child.on('close', (code) => done(code))
    // остановленная команда: запущенное из неё может держать вывод открытым, ждать его не нужно
    child.on('exit', (code) => {
      if (stopped) done(code)
    })
    const stop = (why: 'timeout' | 'user'): void => {
      if (stopped || finished) return
      stopped = why
      // «Остановить» завершает и то, что запустила команда. Таймаут завершает только саму оболочку:
      // программа с окном, открытая без start, остаётся у пользователя, как раньше
      if (why === 'user') killTree(child.pid, () => child.kill())
      else child.kill()
      // оболочка уже вышла, вывод держит фоновый процесс («cmd &»): ответ сразу
      if (child.exitCode !== null || child.signalCode !== null) done(child.exitCode)
    }
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    const onAbort = (): void => stop('user')
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

let animationHandler: ((names: string[], seconds: number) => string) | null = null

/** Показ анимаций персонажа по просьбе из чата (main передаёт очередь в окно персонажа). */
export function setAnimationHandler(handler: (names: string[], seconds: number) => string): void {
  animationHandler = handler
}

/**
 * Можно ли кликнуть в точку последнего снимка. Ошибка: текст для модели, что сделать.
 * Без снимка, после снимка одного окна или мимо снимка клик ушёл бы не туда: такие точки не принимаются.
 */
function shotPointError(x: number, y: number): string | null {
  if (windowShotLast) {
    return 'Последний снимок был только окна: его пиксели не совпадают с экраном. Сделай screen_capture всего экрана (target: screen) и бери координаты с него.'
  }
  if (!shotMapping || !screenShotSize) return 'Сначала сделай screen_capture: координаты для ui_click и ui_move берутся с последнего снимка экрана.'
  const { width, height } = screenShotSize
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return `Точка (${Math.round(x)}, ${Math.round(y)}) вне снимка ${width}×${height}: X от 0 до ${width - 1}, Y от 0 до ${height - 1}. Проверь координаты по последнему снимку.`
  }
  return null
}

/** Координаты снимка → логические координаты экрана (DIP); в физические пиксели их переводит input.ts. */
function toScreen(x: number, y: number): { x: number; y: number; error?: string } {
  const error = shotPointError(x, y)
  if (!shotMapping) return { x, y, error: error ?? undefined }
  return {
    x: shotMapping.offsetX + x / shotMapping.scale,
    y: shotMapping.offsetY + y / shotMapping.scale,
    error: error ?? undefined
  }
}

/** Точка последнего снимка screen_capture в координатах экрана (без снимка — уже экранные координаты). */
export function shotPoint(x: number, y: number): { x: number; y: number } {
  const p = toScreen(x, y)
  return { x: Math.round(p.x), y: Math.round(p.y) }
}

const HELPER_MISSING = 'Управление ПК недоступно: helper не запустился.'

function windowLabel(w?: WindowDiag): string {
  if (!w) return '?'
  const title = w.title ? `«${w.title.slice(0, 60)}»` : 'без заголовка'
  const exe = w.exe ? `, ${w.exe}.exe` : ''
  return `${title} (${w.cls || w.rootCls || '?'}${exe})`
}

const INPUT_REASONS: Record<string, string> = {
  desktop: 'Windows сейчас не принимает ввод: открыт защищённый рабочий стол (экран блокировки, запрос UAC или Ctrl+Alt+Del).',
  uipi: 'окно запущено с правами администратора, а Deepe без них. Windows молча отбрасывает такой ввод (UIPI). Нужно запустить Deepe от имени администратора.',
  sendinput: 'SendInput не принял события.',
  position: 'курсор не встал в нужную точку (её закрывает край экрана или программа держит курсор). Проверь координаты по свежему снимку.',
  offscreen: 'точка за пределами экрана. Координаты бери с последнего снимка screen_capture.',
  covered: 'элемент закрыт другим окном. Закрой или сдвинь это окно, либо нажми элемент клавиатурой.',
  owner: 'под курсором окно самого Deepe.',
  reclaimed: 'пользователь нажал TAB: ввод отпущен, действие прервано.',
  hooks: 'не удалось заблокировать мышь и клавиатуру пользователя.',
  timeout: 'helper не ответил вовремя.',
  'old-helper': 'старая версия helper, нужна v3 (пересобери build/helper/deepe-input.exe).',
  'focus-changed': 'активное окно сменилось во время ввода, часть ввода могла уйти не туда. Укажи окно параметром window, для текста используй paste: true.',
  'no-window': 'окно не найдено по заголовку или классу.',
  'no-focus': 'не удалось вывести окно на передний план.',
  exception: 'ошибка внутри helper.',
  'unknown-command': 'helper старой версии не знает эту команду. Нужен helper v7: обнови Deepe или пересобери build/helper/deepe-input.exe.'
}

/** Вставка текста через буфер обмена: надёжнее посимвольного ввода (Shift-символы, длинный текст). */
async function pasteText(text: string, window?: string): Promise<string> {
  if (window) {
    const f = await input.focusWindow(window)
    if (f.missing) return 'Управление ПК недоступно: helper не запущен.'
    if (!f.result?.ok) return `Окно «${window}» не найдено или не удалось вывести его на передний план.`
  }
  const items = await clipboard.read()
  if (items.some(item => item.types.some(type => type !== 'text/plain'))) {
    return describeInput('Ввод без изменения содержимого буфера обмена', await input.type(text, window))
  }
  const previous = await clipboard.readText()
  await clipboard.writeText(text)
  try {
    const outcome = await input.key(0x56, ['ctrl'], window)
    await new Promise(resolve => setTimeout(resolve, 1200))
    return describeInput(`Вставка ${text.length} символов через буфер обмена`, outcome)
  } finally {
    const current = await clipboard.read()
    if (current.every(item => item.types.every(type => type === 'text/plain')) && await clipboard.readText() === text) {
      if (items.length) await clipboard.writeText(previous)
      else clipboard.clear()
    }
  }
}

/** Текст для модели: доставлено ли действие и что было под курсором. Без «готово», если ввод не прошёл. */
export function describeInput(action: string, outcome: InputOutcome): string {
  if (outcome.missing) return HELPER_MISSING
  const r = outcome.result ?? { event: 'result' }
  const parts: string[] = []
  if (outcome.ok) {
    const count = r.expected ? `, событий ${r.sent}/${r.expected}` : ''
    parts.push(`${action}: ввод доставлен в Windows (${r.method ?? 'sendinput'}${count}).`)
  } else {
    parts.push(`${action}: НЕ выполнено, ${INPUT_REASONS[String(r.reason ?? '')] ?? `причина: ${r.reason ?? 'неизвестна'}.`}`)
    if (r.err) parts.push(`Код ошибки Windows: ${r.err}.`)
    if (r.message) parts.push(String(r.message).slice(0, 200))
  }
  if (r.reached === false && r.target && r.after) {
    parts.push(`Курсор встал в (${r.after.join(', ')}) вместо (${r.target.join(', ')}) в физических пикселях.`)
  }
  if (r.fgAfter && r.fgAfter.title !== r.fg?.title) {
    parts.push(`Активное окно теперь: ${windowLabel(r.fgAfter)} — ввод уйдёт сюда.`)
  } else if (r.fg) {
    const sameAsUnder = Boolean(r.under && r.under.title === r.fg.title && r.under.cls === r.fg.cls)
    parts.push(
      `Ввод доставляется в активное окно: ${windowLabel(r.fg)}.` +
        (sameAsUnder || !r.under ? '' : ` Окно под курсором другое: ${windowLabel(r.under)}.`)
    )
  } else if (r.under) {
    parts.push(`Под курсором: ${windowLabel(r.under)}.`)
  }
  if (r.noisy === true) {
    // сцена сама шевелится: «есть» и «нет» одинаково соврут, поэтому так и говорим
    const rates =
      r.diffPm !== undefined && r.noisePm !== undefined
        ? ` (шум ${(r.noisePm / 100).toFixed(1)}%, изменение ${(r.diffPm / 100).toFixed(1)}%)`
        : ''
    parts.push(
      `Реакцию по этой точке не определить: там всё меняется само — анимация, мигающий курсор или видео${rates}. ` +
        'Это не «сработало» и не «не сработало»: проверь результат новым screen_capture или screen_text.'
    )
  } else if (r.changed === true) {
    parts.push('Видимая реакция в точке есть.')
  } else if (r.changed === false) {
    // changedScreen не упоминаем: экран меняют часы, анимации и сама Дипи, а модель читала это как «сработало».
    // Фразу «Видимой реакции нет» ищет защита от циклов (src/main/loops.ts)
    parts.push('Видимой реакции нет: не повторяй действие в ту же точку, сделай screen_capture и посмотри.')
  } else {
    parts.push(
      outcome.ok
        ? 'Доставка не гарантирует реакцию программы: проверь результат новым screen_capture.'
        : 'Не говори пользователю, что действие выполнено. Подробности в журнале input.log.'
    )
  }
  return parts.join(' ')
}

/**
 * Ответ перетаскивания для модели. Реакция есть, если изменилась любая из двух точек:
 * предмет ушёл из начальной или появился в конечной. Промах курсора считается от точки нажатия.
 */
export function describeDrag(action: string, outcome: InputOutcome): string {
  const r = outcome.result
  if (!r || outcome.missing) return describeInput(action, outcome)
  const changed = r.changed === true || r.changedFrom === true ? true : r.changed
  const text = describeInput(action, { ...outcome, result: { ...r, changed, target: r.from ?? r.target } })
  if (!r.end) return text
  const extra: string[] = []
  if (r.changedFrom !== undefined && r.changed !== undefined) {
    extra.push(`Начальная точка ${r.changedFrom ? 'изменилась' : 'не изменилась'}, конечная ${r.changed ? 'изменилась' : 'не изменилась'}.`)
  }
  if (r.drop && r.under && (r.drop.title !== r.under.title || r.drop.cls !== r.under.cls)) extra.push(`Отпущено над окном ${windowLabel(r.drop)}.`)
  if ((r.endMiss ?? 0) > 4 && r.target) extra.push(`Кнопка отпущена в (${r.end.join(', ')}) вместо (${r.target.join(', ')}) в физических пикселях.`)
  return extra.length ? `${text} ${extra.join(' ')}` : text
}

/** Читаемый отчёт о том, может ли Deepe управлять этим компьютером (команда «проверь управление»). */
export async function inputDiagnosticsReport(): Promise<string> {
  if (process.platform !== 'win32') return 'Управление ПК работает только в Windows.'
  const outcome = await input.diagnose()
  if (outcome.missing) return `${HELPER_MISSING} Файл: build/helper/deepe-input.exe или resources/helper.`
  const r = (outcome.result ?? { event: 'result' }) as Record<string, unknown> & { under?: WindowDiag; fg?: WindowDiag }
  const mark = (ok: boolean): string => (ok ? '✅' : '❌')
  const desktop = String(r.desktop ?? '?')
  const screenBox = Array.isArray(r.screen) ? (r.screen as number[]) : []
  const sent = Number(r.sendInputTest ?? 0)
  const lines = [
    `**Проверка управления ПК** (helper v${r.version ?? '?'})`,
    `- ${mark(!desktop.startsWith('unavailable'))} Рабочий стол ввода: ${desktop}`,
    `- ${mark(sent === 1)} SendInput (пустое движение мыши): ${sent}/1${r.err ? `, код ${r.err}` : ''}`,
    `- ${mark(r.setCursorPos === true)} SetCursorPos на месте курсора${r.setCursorErr ? `, код ${r.setCursorErr}` : ''}`,
    `- ${mark(r.hookKeyboard === true && r.hookMouse === true)} Хуки блокировки: клавиатура ${r.hookKeyboard ? 'да' : 'нет'}, мышь ${r.hookMouse ? 'да' : 'нет'}`,
    `- ${mark(Number(r.inputSize) === (Number(r.ptr) === 8 ? 40 : 28))} Структура INPUT: ${r.inputSize} байт, указатель ${r.ptr} байт`,
    `- Права Deepe: ${r.selfIl ?? '?'}; DPI: ${r.dpi ?? '?'} (${r.dpiMode ?? '?'}); экран: ${screenBox.length === 4 ? `${screenBox[2]}×${screenBox[3]} с (${screenBox[0]}, ${screenBox[1]})` : '?'}`,
    `- Курсор: ${Array.isArray(r.cursor) ? (r.cursor as number[]).join(', ') : '?'}; под ним: ${windowLabel(r.under)}`,
    `- Активное окно: ${windowLabel(r.fg)}${r.fg?.il === 'high' ? ' ⚠️ запущено от администратора: клики в него Windows отбросит' : ''}`,
    `- Журнал команд: \`${inputLogPath()}\``
  ]
  if (!outcome.ok) lines.push('', `Итог: ❌ ${INPUT_REASONS[String(r.reason ?? '')] ?? String(r.reason ?? 'неизвестная причина')}`)
  else lines.push('', 'Итог: ✅ Windows принимает ввод от Deepe. Если клик всё равно не срабатывает, пришли input.log.')
  return lines.join('\n')
}

interface SearchResult {
  title: string
  url: string
  snippet: string
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

/** Разбор выдачи DuckDuckGo (html-версия): по одному блоку на результат. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = []
  for (const block of html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/).slice(1)) {
    const tag = /<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>/.exec(block)
    if (!tag) continue
    const href = /href="([^"]+)"/.exec(tag[0])?.[1]
    if (!href) continue
    const rest = block.slice(tag.index + tag[0].length)
    const title = stripTags(rest.slice(0, Math.max(0, rest.indexOf('</a>'))))
    const snippet = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(block)?.[1] ?? ''
    let url = decodeEntities(href)
    const redirect = /[?&]uddg=([^&]+)/.exec(url)
    if (redirect) url = decodeURIComponent(redirect[1])
    if (url.startsWith('//')) url = `https:${url}`
    if (/duckduckgo\.com\/y\.js|ad_domain=/.test(url) || !/^https?:\/\//.test(url)) continue // реклама и служебные ссылки
    results.push({ title, url, snippet: stripTags(snippet) })
    if (results.length >= 8) break
  }
  return results
}

/** Разбор выдачи Bing: блоки li.b_algo. */
export function parseBing(html: string): SearchResult[] {
  const results: SearchResult[] = []
  for (const block of html.split(/<li[^>]+class="b_algo[^"]*"/).slice(1)) {
    const link = /<h2[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!link) continue
    const snippet = /<p\b[^>]*>([\s\S]*?)<\/p>/.exec(block)?.[1] ?? ''
    const url = decodeEntities(link[1])
    if (!/^https?:\/\//.test(url)) continue
    results.push({ title: stripTags(link[2]), url, snippet: stripTags(snippet) })
    if (results.length >= 8) break
  }
  return results
}

const SEARCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Accept: 'text/html',
  'Accept-Language': 'ru,en;q=0.8'
}

/** Прочитанные страницы для продолжения с offset: 8 последних, 10 минут. */
const PAGE_CACHE_MS = 10 * 60_000
const pageCache = new Map<string, { text: string; at: number }>()

function cachedPage(url: string): string | null {
  const hit = pageCache.get(url)
  if (!hit || Date.now() - hit.at > PAGE_CACHE_MS) return null
  return hit.text
}

function rememberPage(url: string, text: string): string {
  pageCache.delete(url)
  pageCache.set(url, { text, at: Date.now() })
  while (pageCache.size > 8) pageCache.delete(pageCache.keys().next().value as string)
  return text
}

async function fetchDirect(url: string, signal?: AbortSignal): Promise<{ text: string; ok: boolean }> {
  const timeout = AbortSignal.timeout(20000)
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Deepe',
      Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ru,en;q=0.8'
    },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  })
  const contentType = res.headers.get('content-type') ?? ''
  if (/^(image|video|audio)\/|application\/(pdf|zip|octet-stream)/i.test(contentType)) {
    return { text: `HTTP ${res.status} ${url}\n\nЭто не текстовая страница (${contentType}).`, ok: false }
  }
  const raw = await readBody(res)
  const body = /json|text\/plain/i.test(contentType) ? raw : htmlToText(raw)
  return { text: `HTTP ${res.status} ${res.url || url}\n\n${body}`, ok: res.ok }
}

/**
 * Текст страницы: через DeepSeek Fetch API (Markdown с заголовками, списками и таблицами), при его ошибке напрямую.
 * Адреса домашней сети, сырые файлы с кодом и данными и API всегда напрямую (readsDirect).
 */
async function loadPage(url: string, signal?: AbortSignal, ctx?: ToolContext): Promise<string> {
  const origin = readsDirect(url) ? null : deepseekWebOrigin()
  let serviceError = ''
  if (origin) {
    try {
      const page = await deepseekFetch(origin, url, signal, ctx)
      return rememberPage(url, `${url}${page.title ? `\n${page.title}` : ''}\n\n${page.content}`)
    } catch (err) {
      if (signal?.aborted) throw err
      serviceError = err instanceof Error ? err.message : String(err)
    }
  }
  try {
    const direct = await fetchDirect(url, signal)
    return direct.ok ? rememberPage(url, direct.text) : direct.text
  } catch (err) {
    if (!serviceError || signal?.aborted) throw err
    throw new Error(`${serviceError}; напрямую: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function searchDuckDuckGo(query: string): Promise<SearchResult[]> {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=ru-ru`, {
    headers: SEARCH_HEADERS,
    signal: AbortSignal.timeout(15000)
  })
  if (!res.ok) throw new Error(`DuckDuckGo: HTTP ${res.status}`)
  return parseDuckDuckGo(await readBody(res))
}

async function searchBing(query: string): Promise<SearchResult[]> {
  const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=ru`, {
    headers: SEARCH_HEADERS,
    signal: AbortSignal.timeout(15000)
  })
  if (!res.ok) throw new Error(`Bing: HTTP ${res.status}`)
  return parseBing(await readBody(res))
}

async function saveScreenshot(jpeg: Buffer): Promise<void> {
  const keep = Math.max(0, Math.floor(Number(get<number>('vision.keepScreenshots') ?? 0)))
  if (keep <= 0) return
  try {
    const dir = join(app.getPath('userData'), 'screenshots')
    await fs.mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await fs.writeFile(join(dir, `shot-${stamp}.jpg`), jpeg)
    const files = (await fs.readdir(dir)).filter((f) => /^shot-.*\.jpg$/.test(f)).sort()
    for (const old of files.slice(0, Math.max(0, files.length - keep))) {
      await fs.unlink(join(dir, old)).catch(() => undefined)
    }
  } catch (err) {
    console.error('[vision] cannot keep screenshot', err)
  }
}

/** agent — снимок, который делает сама Дипи (screen_capture); hotkey — снимок по горячей клавише пользователя. */
export type CaptureKind = 'agent' | 'hotkey'
type CaptureWrapper = <T>(kind: CaptureKind, take: () => Promise<T>) => Promise<T>
let withCapture: CaptureWrapper = (_kind, take) => take()

export function setCaptureWrapper(wrapper: CaptureWrapper): void {
  withCapture = wrapper
}

/** Окно Дипи на экране: подпись для модели, рамка в координатах экрана и как его закрыть. */
export interface SelfWindow {
  label: string
  bounds: { x: number; y: number; width: number; height: number }
  hint?: string
}
let selfWindows: () => SelfWindow[] = () => []
/** Окна Дипи, видимые на её снимке: моделька и её окна чата. */
export function setSelfWindows(fn: () => SelfWindow[]): void {
  selfWindows = fn
}

/** Клик насквозь через модельку: на время клика окно Дипи пропускает мышь в окно под ней. */
type PassThrough = <T>(fn: () => Promise<T>) => Promise<T>
let passThrough: PassThrough = (fn) => fn()
export function setClickThrough(wrapper: PassThrough): void {
  passThrough = wrapper
}

/** Где на последнем снимке Дипи и её окна, в пикселях снимка. Пусто, если их на снимке нет. */
function selfNote(display: Electron.Display): string {
  const lines = selfBoxes(display).map(({ win, box: r }) =>
    `${win.label} на снимке в (${r.x}, ${r.y})…(${r.x + r.width}, ${r.y + r.height}).${win.hint ? ` ${win.hint}` : ''}`)
  return lines.length ? `\n${lines.join('\n')}` : ''
}

/** Окна Дипи на мониторе display: рамки в пикселях последнего снимка (нужен shotMapping этого монитора). */
function selfBoxes(display: Electron.Display): { win: SelfWindow; box: Box }[] {
  if (!shotMapping) return []
  const m = shotMapping
  const b = display.bounds
  const out: { win: SelfWindow; box: Box }[] = []
  for (const w of selfWindows()) {
    const r = w.bounds
    const x1 = Math.max(r.x, b.x)
    const y1 = Math.max(r.y, b.y)
    const x2 = Math.min(r.x + r.width, b.x + b.width)
    const y2 = Math.min(r.y + r.height, b.y + b.height)
    if (x2 <= x1 || y2 <= y1) continue
    const px = (v: number, o: number): number => Math.round((v - o) * m.scale)
    out.push({ win: w, box: { x: px(x1, b.x), y: px(y1, b.y), width: px(x2, b.x) - px(x1, b.x), height: px(y2, b.y) - px(y1, b.y) } })
  }
  return out
}

function captureSize(display: Electron.Display): Electron.Size {
  const scale = Math.min(1, 1920 / display.size.width)
  return { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) }
}

async function captureMonitor(target: Electron.Display): Promise<Screenshot> {
  const size = captureSize(target)
  let shot: Screenshot
  if (IS_WIN) {
    const rect = screen.dipToScreenRect(null, target.bounds)
    const args = [rect.x, rect.y, rect.width, rect.height, size.width, size.height].map(String)
    const helper = join(dirname(helperPath()), 'deepe-capture.exe')
    const { stdout } = await promisify(execFile)(helper, args, {
      windowsHide: true, encoding: 'buffer', timeout: 10_000, maxBuffer: 32 * 1024 * 1024
    })
    if (!stdout.length) throw new Error('Пустой снимок экрана.')
    shot = { data: stdout, mime: 'image/jpeg', ...size }
  } else {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
    const source = sources.find((s) => String(s.display_id) === String(target.id)) ?? sources[0]
    if (!source || source.thumbnail.isEmpty()) throw new Error('Не удалось получить изображение экрана.')
    shot = { data: source.thumbnail.toJPEG(82), mime: 'image/jpeg', ...source.thumbnail.getSize() }
  }
  shotMapping = {
    scale: shot.width / target.size.width,
    offsetX: target.bounds.x,
    offsetY: target.bounds.y,
    primary: target.id === screen.getPrimaryDisplay().id
  }
  return shot
}

/**
 * Пространство снимка монитора без самого снимка: тот же размер и пересчёт в экран, что дал бы screen_capture.
 * После этого ui_click принимает координаты в пикселях такого снимка (screen_text, снимок окна по заголовку).
 */
function mapDisplay(target: Electron.Display): { size: Electron.Size; mapping: ShotMapping } {
  const size = captureSize(target)
  const mapping = {
    scale: size.width / target.size.width,
    offsetX: target.bounds.x,
    offsetY: target.bounds.y,
    primary: target.id === screen.getPrimaryDisplay().id
  }
  shotMapping = mapping
  screenShotSize = size
  windowShotLast = false
  return { size, mapping }
}

/** Сетка координат: параметр grid, без него настройка «Сетка координат на снимке». */
function gridWanted(arg: unknown): boolean {
  if (typeof arg === 'boolean') return arg
  return get<boolean>('vision.grid') !== false
}

interface ShotRegion {
  x: number
  y: number
  width: number
  height: number
}

/** Сетка на снимке. region: какая часть полного снимка на картинке, в его пикселях (src/main/shotGrid.ts). */
function withGrid(shot: Screenshot, region: ShotRegion): Screenshot {
  try {
    const img = nativeImage.createFromBuffer(shot.data)
    if (img.isEmpty()) return shot
    const size = img.getSize()
    const bitmap = { data: img.toBitmap(), width: size.width, height: size.height }
    drawGrid(bitmap, { vertical: gridLines(region.x, region.width, size.width), horizontal: gridLines(region.y, region.height, size.height) })
    const out = nativeImage.createFromBitmap(bitmap.data, { width: size.width, height: size.height })
    return { ...shot, data: out.toJPEG(85), mime: 'image/jpeg' }
  } catch (err) {
    console.error('[vision] grid failed', err)
    return shot
  }
}

/** Ширина увеличенного фрагмента в пикселях картинки. */
const ZOOM_OUT_WIDTH = 1024

/**
 * Увеличенный фрагмент вокруг точки последнего снимка экрана, снятый заново в полном разрешении монитора.
 * Координаты кликов не меняются: подписи сетки на фрагменте показывают координаты полного снимка.
 */
async function captureZoom(cx: number, cy: number, side: number, grid: boolean): Promise<{ shot: Screenshot; region: ShotRegion; factor: number } | string> {
  if (windowShotLast || !shotMapping || !screenShotSize) {
    return 'Для zoom сначала сделай обычный screen_capture всего экрана: увеличивается часть последнего снимка.'
  }
  const W = screenShotSize.width
  const H = screenShotSize.height
  const width = Math.min(W, Math.max(80, Math.round(side)))
  const height = Math.min(H, Math.round(width * 0.75))
  const x = Math.max(0, Math.min(W - width, Math.round(cx - width / 2)))
  const y = Math.max(0, Math.min(H - height, Math.round(cy - height / 2)))
  const factor = Math.min(4, ZOOM_OUT_WIDTH / width)
  const out = { width: Math.round(width * factor), height: Math.round(height * factor) }
  const region = { x, y, width, height }
  const shot = await captureShotRegion(region, out)
  return { shot: { ...(grid ? withGrid(shot, region) : shot), zoom: true }, region, factor }
}

/** Часть последнего снимка экрана (в его пикселях), снятая заново в разрешении out. Нужен shotMapping. */
async function captureShotRegion(region: ShotRegion, out: Electron.Size): Promise<Screenshot> {
  const m = shotMapping
  if (!m) throw new Error('Нет снимка экрана.')
  const dip = {
    x: Math.round(m.offsetX + region.x / m.scale),
    y: Math.round(m.offsetY + region.y / m.scale),
    width: Math.max(1, Math.round(region.width / m.scale)),
    height: Math.max(1, Math.round(region.height / m.scale))
  }
  let shot: Screenshot
  if (IS_WIN) {
    const rect = screen.dipToScreenRect(null, dip)
    const args = [rect.x, rect.y, rect.width, rect.height, out.width, out.height].map(String)
    const helper = join(dirname(helperPath()), 'deepe-capture.exe')
    const { stdout } = await promisify(execFile)(helper, args, {
      windowsHide: true, encoding: 'buffer', timeout: 10_000, maxBuffer: 32 * 1024 * 1024
    })
    if (!stdout.length) throw new Error('Пустой снимок экрана.')
    shot = { data: stdout, mime: 'image/jpeg', ...out }
  } else {
    const display = screen.getDisplayNearestPoint({ x: dip.x, y: dip.y })
    const full = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: full })
    const source = sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0]
    if (!source || source.thumbnail.isEmpty()) throw new Error('Не удалось получить изображение экрана.')
    const k = source.thumbnail.getSize().width / display.size.width
    const crop = source.thumbnail.crop({
      x: Math.round((dip.x - display.bounds.x) * k),
      y: Math.round((dip.y - display.bounds.y) * k),
      width: Math.round(dip.width * k),
      height: Math.round(dip.height * k)
    })
    shot = { data: crop.resize({ ...out, quality: 'best' }).toJPEG(85), mime: 'image/jpeg', ...out }
  }
  return shot
}

/** Ширина снимка одного окна в пикселях картинки: меньше токенов, чем весь экран. */
const WINDOW_SHOT_WIDTH = 1280

/**
 * Снимок одного окна по части заголовка (P0-5). Это фрагмент снимка экрана: числа сетки остаются
 * координатами всего экрана, поэтому по нему можно кликать ui_click, как по обычному снимку.
 */
/** Окно по части заголовка на снимке экрана: область в пикселях снимка его монитора и монитор. */
interface WindowArea {
  name: string
  region: ShotRegion
  display: Electron.Display
  /** активно другое окно: оно может перекрывать это */
  coveredBy: string
}

/** Найти окно по заголовку и задать пространство снимка его монитора (mapDisplay). Строка: ответ модели. */
async function windowArea(title: string, what: string): Promise<WindowArea | string> {
  const found = await input.windowRect(title)
  if (found.missing) return `${what} по заголовку недоступен: нет helper управления ПК (только Windows). Сделай screen_capture всего экрана.`
  const r = found.result
  if (!found.ok || !r?.rect) return `Окно «${title}» не найдено (${INPUT_REASONS[String(r?.reason ?? 'no-window')] ?? r?.reason}). Список окон: window_list.`
  const [px, py, pw, ph] = r.rect
  const physical = { x: px, y: py, width: pw, height: ph }
  const dip = IS_WIN ? screen.screenToDipRect(null, physical) : physical
  const display = screen.getDisplayMatching(dip)
  const { size: full, mapping: m } = mapDisplay(display)
  const x1 = Math.max(0, Math.round((dip.x - m.offsetX) * m.scale))
  const y1 = Math.max(0, Math.round((dip.y - m.offsetY) * m.scale))
  const x2 = Math.min(full.width, Math.round((dip.x + dip.width - m.offsetX) * m.scale))
  const y2 = Math.min(full.height, Math.round((dip.y + dip.height - m.offsetY) * m.scale))
  const name = r.window?.title || title
  if (x2 - x1 < 8 || y2 - y1 < 8) return `Окно «${name}» не видно на экране (свёрнуто или за краем). Разверни его: window_focus.`
  const other = r.fg && r.window && (r.fg.title !== r.window.title || r.fg.cls !== r.window.cls)
  return { name, region: { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }, display, coveredBy: other && r.fg ? windowLabel(r.fg) : '' }
}

async function captureWindowShot(title: string, grid: boolean): Promise<string> {
  const area = await windowArea(title, 'Снимок окна')
  if (typeof area === 'string') return area
  const { name, region } = area
  const [x1, y1, x2, y2] = [region.x, region.y, region.x + region.width, region.y + region.height]
  const factor = Math.min(2, WINDOW_SHOT_WIDTH / region.width)
  const out = { width: Math.round(region.width * factor), height: Math.round(region.height * factor) }
  const shot = await captureShotRegion(region, out)
  lastScreenshot = { ...(grid ? withGrid(shot, region) : shot), zoom: true }
  prevShotHash = { key: 'window', hash: frameHash(shot.data) }
  void saveScreenshot(lastScreenshot.data)
  return (
    `Снимок окна «${name}» готов: область экрана от (${x1}, ${y1}) до (${x2}, ${y2}).` +
    (grid
      ? ' Числа на сетке: координаты всего экрана, по ним кликай ui_click и ui_move.'
      : ` Пиксель (px, py) картинки: точка (${x1} + px / ${factor.toFixed(2)}, ${y1} + py / ${factor.toFixed(2)}) экрана, её передавай в ui_click.`) +
    (area.coveredBy ? ` Активное сейчас другое окно (${area.coveredBy}): если оно перекрывает это, на снимке будет оно. Сначала window_focus.` : '')
  )
}

/** Пауза, которую прерывает «Остановить». */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** Отпечаток основного монитора 64×36 для wait: без своих окон не прячем, моделька занимает доли процента. */
async function quickScreenHash(): Promise<number[]> {
  try {
    const display = screen.getPrimaryDisplay()
    if (IS_WIN) {
      const rect = screen.dipToScreenRect(null, display.bounds)
      const helper = join(dirname(helperPath()), 'deepe-capture.exe')
      const { stdout } = await promisify(execFile)(helper, [rect.x, rect.y, rect.width, rect.height, 64, 36].map(String), {
        windowsHide: true, encoding: 'buffer', timeout: 5000, maxBuffer: 1024 * 1024
      })
      return stdout.length ? frameHash(stdout) : []
    }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 64, height: 36 } })
    const source = sources.find((x) => String(x.display_id) === String(display.id)) ?? sources[0]
    return source && !source.thumbnail.isEmpty() ? frameHash(source.thumbnail.toJPEG(80)) : []
  } catch {
    return []
  }
}

/** Окна других программ или пустой список (не Windows, PowerShell не ответил). */
async function windowsOrEmpty(): Promise<Awaited<ReturnType<typeof listAppWindows>>> {
  try {
    return await listAppWindows()
  } catch {
    return []
  }
}

/** wait: подождать время, появления окна или изменения экрана. */
async function waitTool(seconds: number, windowText: string, screenChange: boolean, signal?: AbortSignal): Promise<string> {
  const total = Math.max(1, Math.min(30, Number.isFinite(seconds) && seconds > 0 ? seconds : 3))
  const start = Date.now()
  const needle = windowText.trim().toLowerCase()
  const took = (): string => ((Date.now() - start) / 1000).toFixed(1).replace(/\.0$/, '')
  const baseline = screenChange ? await quickScreenHash() : []
  while (Date.now() - start < total * 1000) {
    if (signal?.aborted) return 'Ожидание прервано.'
    if (needle) {
      const found = (await windowsOrEmpty()).find((w) => w.title.toLowerCase().includes(needle))
      if (found) return `Окно «${found.title}» (${found.program}) есть, ждала ${took()} с.`
    }
    if (baseline.length > 0) {
      const now = await quickScreenHash()
      if (now.length > 0 && framesDiffer(baseline, now) >= 0.02) return `Экран изменился через ${took()} с. Сделай screen_capture, чтобы посмотреть.`
    }
    await pause(needle ? 400 : 500, signal)
  }
  if (needle) return `За ${total} с окна с «${windowText.trim()}» в заголовке нет. Проверь window_list или screen_capture.`
  if (screenChange) return `За ${total} с экран не изменился.`
  return `Подождала ${total} с.`
}

/** Имя программы для open: буквы, цифры, пробел, точка, дефис, подчёркивание. Без кавычек и знаков оболочки. */
const PROGRAM_NAME = /^[\p{L}\p{N} ._-]{1,80}$/u

/** Запустить программу по имени, как «Выполнить» (Win+R). Пустая строка: запущена; иначе ошибка. */
async function startProgram(name: string): Promise<string> {
  try {
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${name}'`], {
      windowsHide: true, timeout: 15_000
    })
    return ''
  } catch (err) {
    const stderr = (err as { stderr?: unknown }).stderr
    const text = typeof stderr === 'string' && stderr.trim() ? stderr.trim().split(/\r?\n/)[0] : err instanceof Error ? err.message : String(err)
    return `Windows не нашла или не смогла запустить «${name}»: ${text.slice(0, 200)}. Проверь имя (notepad, calc, chrome, winword) или открой через полный путь к файлу.`
  }
}

/** open: сайт, файл, папка, ссылка или программа. Ответ говорит, какое окно появилось. */
async function openTool(raw: string, signal?: AbortSignal): Promise<string> {
  const target = raw.trim()
  if (!target) return 'Нужен target: адрес сайта, путь к файлу или папке, имя программы.'
  const before = new Set((await windowsOrEmpty()).map((w) => `${w.id}:${w.title}`))
  noteDeepeAction()
  if (/^https?:\/\//i.test(target) || /^[a-z][a-z0-9+.-]*:(?![\\/])/i.test(target)) {
    try {
      await shell.openExternal(target)
    } catch (err) {
      return `Не удалось открыть «${target}»: ${err instanceof Error ? err.message : String(err)}`
    }
  } else if (isAbsolute(target)) {
    try {
      await fs.stat(target)
    } catch {
      return `Нет такого файла или папки: ${target}. Проверь путь через list_dir.`
    }
    const error = await shell.openPath(target)
    if (error) return `Не удалось открыть «${target}»: ${error}`
  } else {
    if (!PROGRAM_NAME.test(target)) return 'Имя программы пишется без кавычек и знаков & | < > ^ %: notepad, calc, chrome. Файл или папку открывай по полному пути.'
    if (!IS_WIN) return 'Запуск программы по имени есть только в Windows.'
    const error = await startProgram(target)
    if (error) return error
  }
  if (!IS_WIN) return `Открыто: ${target}.`
  // новое окно появляется не сразу: ждём до 6 секунд
  const start = Date.now()
  while (Date.now() - start < 6000 && !signal?.aborted) {
    await pause(500, signal)
    const fresh = (await windowsOrEmpty()).find((w) => !before.has(`${w.id}:${w.title}`))
    if (fresh) {
      noteDeepeAction()
      const short = fresh.title.length > 40 ? fresh.title.slice(0, 40) : fresh.title
      return `Открыто. Появилось окно «${fresh.title}» (${fresh.program}). Дальше: ui_type или ui_key с window: "${short}", или screen_capture.`
    }
  }
  return 'Команда открытия выполнена, но нового окна за 6 с не появилось: программа ещё запускается или открылась вкладкой в уже открытом окне. Проверь: wait с window или screen_capture.'
}

/** Инструмент plugins: обзор системы плагинов — установленные, каталог, подробности о плагине. */
function pluginsTool(action: string, id: string): string {
  const view = pluginsView()
  const maskValue = (f: { type: string; key: string }, v: string | number | boolean): string => {
    if (f.type === 'password') return '•••'
    return String(v)
  }
  const settingsLine = (p: { settings: { schema: Array<{ type: string; key: string; label: string }>; values: Record<string, string | number | boolean>; modified: boolean } }): string => {
    if (p.settings.schema.length === 0) return 'настроек нет'
    const parts = p.settings.schema.map((f) => `${f.key}=${maskValue(f, p.settings.values[f.key])}`)
    return `${parts.join(', ')}${p.settings.modified ? ' (изменены)' : ''}`
  }
  if (action === 'list') {
    if (view.installed.length === 0) return 'Плагины не установлены. Что доступно: plugins catalog.'
    const lines = view.installed.map((p) => {
      const state = p.enabled ? (p.error ? 'включён, но не загрузился' : 'включён') : 'выключен'
      const upd = p.hasUpdate ? `, есть обновление до v${p.latestVersion}${p.updateNeedsApp ? ` (нужна Deepe ${p.updateNeedsApp})` : ''}` : ''
      return `- ${p.name} (${p.id}) v${p.version}: ${state}${upd}. ${p.aiDescription} Настройки: ${settingsLine(p)}`
    })
    return `Установленные плагины (${view.installed.length}):\n${lines.join('\n')}\nПодробно об одном — plugins info <id>. Каталог (включая неустановленные) — plugins catalog.`
  }
  if (action === 'catalog') {
    if (view.catalog.length === 0) return 'Каталог пуст.'
    const lines = view.catalog.map((c) => {
      const inst = view.installed.find((p) => p.id === c.id)
      const state = inst
        ? (inst.enabled ? 'установлен, включён' : 'установлен, выключен') + (inst.hasUpdate ? `, есть обновление до v${inst.latestVersion}` : '')
        : 'не установлен'
      const needs = c.needsApp ? ` (нужна Deepe ${c.needsApp}: установить или обновить нельзя, пока пользователь не обновит Deepe)` : ''
      return `- ${c.name} (${c.id}) v${c.version}: ${state}${needs}. ${c.aiDescription || c.description || ''}`
    })
    return `Каталог плагинов (${view.catalog.length}):\n${lines.join('\n')}\nУстановить: plugin_control install <id> (пользователь подтвердит карточкой). Подробно — plugins info <id>.`
  }
  if (action === 'info') {
    const q = id.trim().toLowerCase()
    if (!q) return 'Нужен id плагина: plugins info <id>. Список id — в plugins list или plugins catalog.'
    const p = view.installed.find((x) => x.id.toLowerCase() === q) ?? view.installed.find((x) => x.name.toLowerCase().includes(q))
    if (p) {
      const lines = [`${p.name} (${p.id}) v${p.version}${p.builtin ? ', встроенный' : ''}`]
      lines.push(`Состояние: ${p.enabled ? (p.error ? `включён, но не загрузился: ${p.error}` : 'включён') : 'выключен — его инструменты тебе недоступны, пока плагин не включит пользователь'}`)
      if (p.hasUpdate && p.latestVersion) lines.push(`Доступно обновление: v${p.latestVersion}${p.updateNeedsApp ? `, но ему нужна Deepe ${p.updateNeedsApp}` : ''}`)
      if (p.aiDescription) lines.push(`Что делает: ${p.aiDescription}`)
      if (!p.builtin) lines.push(p.trust === 'official' ? 'Доверие: официальный (каталог Deepe), все разрешения манифеста.' : 'Доверие: локальный, работает в песочнице.')
      if (p.permissions.length > 0) {
        const granted = p.permissions.filter((x) => x.granted).map((x) => x.label)
        const denied = p.permissions.filter((x) => !x.granted).map((x) => x.label)
        lines.push(`Разрешения: ${granted.length ? `выданы ${granted.join(', ')}` : 'ни одно не выдано'}${denied.length ? `; не выданы ${denied.join(', ')} (выдаёт пользователь на карточке плагина)` : ''}.`)
      }
      const extras = [
        p.views.length ? `окна ${p.views.map((v) => `«${v.title}»`).join(', ')}` : '',
        p.skins.length ? `скины ${p.skins.map((v) => `«${v.name}»`).join(', ')} (настройка character.skin)` : ''
      ].filter(Boolean)
      if (extras.length) lines.push(`Ещё добавляет: ${extras.join('; ')}.`)
      if (p.enabled && !p.error) {
        const tools = pluginToolCatalog().filter((t) => t.plugin === p.id)
        if (tools.length > 0) lines.push(`Инструменты этого плагина, которые тебе доступны: ${tools.map((t) => t.name).join(', ')}. Используй их по назначению.`)
        else lines.push('Инструментов модели плагин не добавляет.')
      }
      lines.push(`Настройки: ${settingsLine(p)}`)
      if (p.homepage) lines.push(`Подробнее: ${p.homepage}`)
      return lines.join('\n')
    }
    const c = view.catalog.find((x) => x.id.toLowerCase() === q) ?? view.catalog.find((x) => x.name.toLowerCase().includes(q))
    if (c) {
      return [
        `${c.name} (${c.id}) v${c.version} — не установлен`,
        c.aiDescription || c.description ? `Что делает: ${c.aiDescription || c.description}` : '',
        c.author ? `Автор: ${c.author}` : '',
        c.trust === 'local' ? 'Из стороннего каталога: будет работать в песочнице.' : '',
        c.permissions?.length ? `Просит разрешения: ${c.permissions.map((x) => PERMISSIONS[x].label).join(', ')}.` : '',
        c.homepage ? `Подробнее: ${c.homepage}` : '',
        'Установить: plugin_control install <id> — пользователь подтвердит карточкой.'
      ].filter(Boolean).join('\n')
    }
    return `Плагин «${id}» не найден ни в установленных, ни в каталоге.`
  }
  return 'action: list (установленные), catalog (каталог с неустановленными) или info (подробно о плагине, plugins info <id>).'
}

/** Заголовок карточки подтверждения для plugin_control: что именно будет сделано и с каким плагином. */
export function pluginControlConfirmText(rawArgs: string): string {
  let args: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(rawArgs || '{}') as unknown
    args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    /* покажем общий текст */
  }
  const action = String(args.action ?? '')
  const q = String(args.id ?? '').trim().toLowerCase()
  const view = pluginsView()
  const p = view.installed.find((x) => x.id.toLowerCase() === q) ?? view.installed.find((x) => x.name.toLowerCase().includes(q))
  const c = view.catalog.find((x) => x.id.toLowerCase() === q) ?? view.catalog.find((x) => x.name.toLowerCase().includes(q))
  const name = (p ?? c)?.name ?? String(args.id ?? '')
  const ver = (p ?? c) ? ` v${(p ?? c)!.version}` : ''
  if (action === 'install') {
    const perms = (c?.permissions ?? []).map((id) => PERMISSIONS[id].label)
    const asks = perms.length > 0 ? ` Просит: ${perms.join(', ')}.` : ''
    // плагин стороннего каталога ставится выключенным, если просит разрешения: их выдают на карточке
    if (c?.trust === 'local') return `Установить плагин «${name}»${ver} из стороннего каталога? Он будет работать в песочнице.${asks}${perms.length > 0 ? ' Разрешения выдаются на его карточке.' : ''}`
    return `Установить плагин «${name}»${ver} из каталога Deepe? Его код будет выполняться с правами Deepe.${asks}`
  }
  if (action === 'uninstall') return `Удалить плагин «${name}»? Его файлы и настройки будут стёрты безвозвратно.`
  if (action === 'disable') return `Выключить плагин «${name}»? Его инструменты станут недоступны.`
  if (action === 'enable') return `Включить плагин «${name}»? У Дипи появятся его инструменты.`
  if (action === 'set') {
    const key = String(args.key ?? '')
    const value = String(args.value ?? '')
    const field = p?.settings.schema.find((f) => f.key === key)
    if (field?.type === 'password') return 'Пароль задаётся пользователем в настройках плагина.'
    const label = field?.label || key
    const before = field ? String(p!.settings.values[key] ?? field.default) : '?'
    return `Изменить настройку «${label}» плагина «${name}»: было «${before}», станет «${value}»?`
  }
  return 'Изменить плагины?'
}

/** Действия с плагинами: включить, выключить, установить из каталога, изменить настройку. Подтверждается карточкой. */
async function pluginControlTool(action: string, id: string, key = '', value = ''): Promise<string> {
  const q = id.trim().toLowerCase()
  if (!q) return 'Нужен id плагина (его можно взять из plugins list или plugins catalog).'
  const view = pluginsView()
  const p = view.installed.find((x) => x.id.toLowerCase() === q) ?? view.installed.find((x) => x.name.toLowerCase().includes(q))
  const c = view.catalog.find((x) => x.id.toLowerCase() === q) ?? view.catalog.find((x) => x.name.toLowerCase().includes(q))
  if (action === 'enable') {
    if (!p) return `Плагин «${id}» не установлен. Установить можно действием install (пользователь подтвердит карточкой).`
    if (p.enabled && !p.error) return `Плагин «${p.name}» уже включён.`
    const r = await setPluginEnabled(p.id, true, true)
    return r.ok ? `Плагин «${p.name}» включён: его инструменты снова доступны.` : `Не удалось включить «${p.name}»: ${r.error ?? 'неизвестная ошибка'}`
  }
  if (action === 'disable') {
    if (!p) return `Плагин «${id}» не установлен.`
    if (!p.enabled) return `Плагин «${p.name}» уже выключен.`
    const r = await setPluginEnabled(p.id, false, true)
    return r.ok ? `Плагин «${p.name}» выключен: его инструменты больше недоступны.` : `Не удалось выключить «${p.name}»: ${r.error ?? 'неизвестная ошибка'}`
  }
  if (action === 'install') {
    if (p) return `Плагин «${p.name}» уже установлен (v${p.version}). Обновление делает пользователь на вкладке «Плагины».`
    if (!c) return `Плагина «${id}» нет в каталоге. Что доступно: plugins catalog.`
    if (c.builtin) return `«${c.name}» — встроенный плагин, он всегда установлен.`
    const r = await installFromCatalog(c.id, true)
    return r.ok ? `Плагин «${c.name}» v${c.version} установлен и включён. Его возможности — в plugins info ${c.id}.` : `Не удалось установить «${c.name}»: ${r.error ?? 'неизвестная ошибка'}`
  }
  if (action === 'uninstall') {
    if (!p) return `Плагин «${id}» не установлен.`
    if (p.builtin) return `«${p.name}» — встроенный плагин, удалить нельзя (только выключить).`
    const r = await uninstallPlugin(p.id, false, true)
    return r.ok ? `Плагин «${p.name}» удалён: файлы и настройки стёрты, инструменты недоступны.` : `Не удалось удалить «${p.name}»: ${r.error ?? 'неизвестная ошибка'}`
  }
  if (action === 'set') {
    if (!p) return `Плагин «${id}» не установлен.`
    if (!key) return 'Нужен key: имя настройки (из plugins info или plugins list).'
    const field = p.settings.schema.find((f) => f.key === key)
    if (!field) return `Настройки «${key}» у плагина «${p.name}» нет. Доступные: ${p.settings.schema.map((f) => f.key).join(', ') || 'нет'}.`
    if (field.type === 'password' || field.hidden) return 'Эта настройка недоступна из чата.'
    // значение из аргументов приходит строкой — приводим к типу поля (Boolean('false') === true!)
    let coerced: PluginValue = value
    if (field.type === 'number' || field.type === 'range') {
      coerced = Number(String(value).replace(',', '.'))
      if (!Number.isFinite(coerced)) return `«${value}» не похоже на число для настройки «${field.label}».`
    } else if (field.type === 'boolean') {
      coerced = String(value).toLowerCase() === 'true' || String(value) === '1' || String(value).toLowerCase() === 'да'
    }
    const r = setPluginSetting(p.id, key, coerced)
    const fresh = pluginsView().installed.find((x) => x.id === p.id)
    const now = fresh ? String(fresh.settings.values[key] ?? '') : ''
    return r.ok ? `Настройка «${field.label}» плагина «${p.name}» изменена на «${now}».` : `Не удалось изменить настройку: ${r.error ?? 'неизвестная ошибка'}`
  }
  return 'action: enable (включить), disable (выключить), install (установить), uninstall (удалить) или set (изменить настройку).'
}

/** Правки edit_file из аргументов: одна (old_text, new_text) или список edits. */
function editsFrom(args: Record<string, unknown>): Edit[] | string {
  if (Array.isArray(args.edits) && args.edits.length > 0) {
    if (args.edits.length > 50) return 'Не больше 50 правок за раз.'
    const out: Edit[] = []
    for (const [i, raw] of args.edits.entries()) {
      const e = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
      if (!e || typeof e.old_text !== 'string' || typeof e.new_text !== 'string') return `Правка ${i + 1}: нужны old_text и new_text строками.`
      out.push({ old: e.old_text, new: e.new_text, all: e.replace_all === true })
    }
    return out
  }
  if (typeof args.old_text !== 'string' || typeof args.new_text !== 'string') return 'Нужны old_text и new_text или edits со списком правок.'
  return [{ old: args.old_text, new: args.new_text, all: args.replace_all === true }]
}

/** Запас поверх предела обхода: поток, который не ответил за это время, завис (тяжёлое регулярное выражение). */
const SEARCH_GRACE_MS = 5000

/** Поиск в отдельном потоке: предел времени и «Остановить» завершают поток, даже если выражение зависло. */
function searchInWorker(opts: SearchOptions, signal?: AbortSignal): Promise<SearchReport | string> {
  return new Promise((resolvePromise) => {
    let worker: ReturnType<typeof createSearchWorker>
    try {
      worker = createSearchWorker({ workerData: opts })
    } catch (err) {
      resolvePromise(`Поиск не запустился: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    let settled = false
    const finish = (value: SearchReport | string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      void worker.terminate()
      resolvePromise(value)
    }
    const limitMs = (opts.timeMs ?? 15000) + SEARCH_GRACE_MS
    const timer = setTimeout(
      () => finish(`Поиск не уложился в ${Math.round(limitMs / 1000)} с: регулярное выражение слишком тяжёлое или папка огромная. Упрости выражение или укажи папку глубже.`),
      limitMs
    )
    const onAbort = (): void => finish('Поиск остановлен пользователем.')
    worker.once('message', (report: SearchReport) => finish(report))
    worker.once('error', (err) => finish(`Поиск не удался: ${err.message}`))
    worker.once('exit', (code) => finish(`Поиск прервался (код ${code}).`))
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

import { loadTools } from './toolCatalog'
import { officeTool, readOfficeFile } from './office'
export const TOOLS: ToolDef[] = [
  loadTools, officeTool,
  {
    name: 'app_control',
    // действия, параметры и список настроек собираются из src/shared/abilities.ts
    description: appControlDescription(),
    parameters: appControlParameters(),
    run: async (args) => {
      const { action, ...rest } = args
      if (!action) return 'Не указано действие.'
      return await runAbility(String(action), rest, 'agent')
    }
  },
  {
    name: 'memory',
    description:
      'Долговременная память, общая для всех чатов. remember: сохранить короткий факт о пользователе (одно предложение от третьего лица). ' +
        'forget: забыть факты по ключевым словам. list: показать всё. clear: забыть всё (только по прямой просьбе пользователя).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['remember', 'forget', 'list', 'clear'] },
        text: { type: 'string', description: 'Для remember: факт. Для forget: о чём забыть' },
        all: { type: 'boolean', description: 'Для forget: забыть все подходящие факты, если их несколько' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args, _signal, ctx) => {
      const action = String(args.action ?? '')
      const text = String(args.text ?? '')
      // Без сведений об источниках (вызов не из чата) факт помечается с запасом.
      if (action === 'remember') return remember(text, ctx?.sources ? hasUntrustedExperienceSources(ctx.sources()) : true)
      if (action === 'forget') return forget(text, args.all === true)
      if (action === 'clear') return clearMemory()
      if (action === 'list') return listMemory()
      return 'Неизвестное действие памяти.'
    }
  },
  {
    name: 'show_animation',
    // описание и схема пересобираются в toolsSchema(): каталог включает анимации плагинов
    description: '',
    parameters: {
      type: 'object',
      properties: {
        names: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 60,
          description: 'Имена анимаций по порядку показа, или ["all"]'
        },
        seconds: {
          type: 'number',
          minimum: 1,
          maximum: 15,
          description: 'Сколько секунд держать фоновые позы (thinking, sleep, read…). По умолчанию 3'
        }
      },
      required: ['names'],
      additionalProperties: false
    },
    run: async (args) => {
      const raw = Array.isArray(args.names) ? args.names : typeof args.names === 'string' ? [args.names] : []
      const names = raw.map((n) => String(n)).filter(Boolean)
      if (names.length === 0) return 'Не указано, какую анимацию показать.'
      if (!animationHandler) return 'Персонаж сейчас недоступен.'
      return animationHandler(names, Number(args.seconds ?? 0) || 0)
    }
  },
  {
    name: 'get_time',
    description: 'Текущие дата и время на компьютере пользователя.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => new Date().toLocaleString('ru-RU', { dateStyle: 'full', timeStyle: 'medium' })
  },
  {
    name: 'list_dir',
    description: 'Показать содержимое папки. Возвращает имена файлов и папок с размерами. При включённой «Экономии» отвечает кратко (имена, папки с «/»), полный вид — brief: false.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к папке' },
        brief: { type: 'boolean', description: 'false: полный вид с размерами и пометками [папка]/[файл]' }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args) => {
      const path = String(args.path ?? '')
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!(await isReadable(path))) return `Доступ к папке запрещён настройками: ${path}`
      const entries = await fs.readdir(path, { withFileTypes: true })
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      const brief = briefMode(args)
      if (brief) {
        // кратко: только имена, без размеров; папка — с «/» в конце (и без лишних stat)
        const names = entries.slice(0, 300).map((entry) => `${entry.name}${entry.isDirectory() ? '/' : ''}`)
        const more = entries.length > 300 ? `\n… и ещё ${entries.length - 300}` : ''
        return `${path}\n${names.join('\n') || '(пусто)'}${more}`
      }
      const rows = await Promise.all(
        entries.slice(0, 300).map(async (entry) => {
          let size = ''
          try {
            if (entry.isFile()) {
              const stat = await fs.stat(resolve(path, entry.name))
              size = ` — ${Math.max(1, Math.round(stat.size / 1024))} КБ`
            }
          } catch {
            /* ignore */
          }
          return `${entry.isDirectory() ? '[папка]' : '[файл]'} ${entry.name}${size}`
        })
      )
      const more = entries.length > 300 ? `\n… и ещё ${entries.length - 300}` : ''
      return `${path}\n\n${rows.join('\n') || '(пусто)'}${more}`
    }
  },
  {
    name: 'read_file',
    description:
      'Прочитать текстовый файл, абзацы DOCX или ячейки XLSX с формулами и номерами стилей. Без offset и limit: весь файл, у большого начало и конец. ' +
      'С offset (первая строка, с 1) и limit (сколько строк): только эти строки, каждая с номером и табуляцией перед текстом. ' +
      'Номер и табуляция в файл не входят: в edit_file текст копируй без них.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к файлу' },
        offset: { type: 'number', description: 'С какой строки читать, с 1' },
        limit: { type: 'number', description: 'Сколько строк прочитать (по умолчанию 400)' },
        maxChars: { type: 'number', description: 'Сколько символов прочитать (по умолчанию 12000)' }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args) => {
      const path = String(args.path ?? '')
      const maxChars = Math.min(60000, Math.max(500, Number(args.maxChars ?? 12000) || 12000))
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!(await isReadable(path))) return `Доступ к файлу запрещён настройками: ${path}`
      let text: string
      if (/\.(docx|xlsx)$/i.test(path)) {
        text = await readOfficeFile(path)
      } else {
        const loaded = await loadText(path)
        if (typeof loaded === 'string') return loaded
        text = loaded.decoded.text
      }
      const offset = Number(args.offset)
      const limit = Number(args.limit)
      if (Number.isFinite(offset) || Number.isFinite(limit)) {
        const from = Number.isFinite(offset) ? Math.max(1, Math.floor(offset)) : 1
        const count = Number.isFinite(limit) ? Math.min(5000, Math.max(1, Math.floor(limit))) : 400
        const range = lineRange(text, from, count, maxChars)
        if (range.total === 0) return `${path}: файл пустой.`
        if (from > range.total) return `${path}: в файле ${plural(range.total, 'строка', 'строки', 'строк')}, строки ${from} нет.`
        const more = range.to < range.total ? `\n… дальше строки ${range.to + 1}-${range.total}: offset ${range.to + 1}` : ''
        return `${path} · строки ${range.from}-${range.to} из ${range.total}\n${range.text}${more}`
      }
      if (text.length <= maxChars) return text
      const headEnd = Math.floor(maxChars * 0.7)
      const tailStart = text.length - Math.floor(maxChars * 0.3)
      const head = text.slice(0, headEnd)
      const tail = text.slice(tailStart)
      const total = splitLines(text).length
      const skipped = `строки ${lineAt(text, headEnd)}-${lineAt(text, tailStart)} из ${total}`
      return `${head}\n\n… пропущено ${tailStart - headEnd} символов (${skipped}): прочитай их с offset и limit …\n\n${tail}`
    }
  },
  {
    name: 'send_file',
    description:
      'Отправить пользователю файл: он появится в чате карточкой, и пользователь сохранит его кнопкой. ' +
      'Файл должен быть в разрешённых папках, рабочей папке чата, файлах чата или папке снимков Дипи; не больше предела «Файл больше этого не прикрепится» и «Файлов в одном сообщении».',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к файлу' },
        caption: { type: 'string', description: 'Короткая подпись к файлу (необязательно)' }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args) => {
      const path = String(args.path ?? '').trim()
      const caption = String(args.caption ?? '').trim()
      if (!path) return 'Ошибка: нужен путь к файлу.'
      if (!isAbsolute(path)) return `Ошибка: нужен абсолютный путь к файлу: ${path}`
      // исходник — только из разрешённых папок и папки файлов чата Дипи; путь показываем в ошибке
      const real = await realPath(path)
      const dirs = await userDirs()
      const dataDir = await realPath(app.getPath('userData'))
      const generatedDirs = ['workspaces', 'chat-files', 'screenshots'].map(dir => join(dataDir, dir))
      const allowed = [...dirs, ...generatedDirs].some(dir => startsWithPath(real, dir))
      if (!allowed) {
        return [
          `Ошибка: файл вне разрешённых папок: ${path}`,
          `Разрешённые папки: ${dirs.length > 0 ? dirs.join('; ') : 'не настроены (Настройки → Агент → Разрешённые папки)'}`,
          `Рабочие папки, файлы чата и снимки: ${generatedDirs.join('; ')}`
        ].join('\n')
      }
      let stat
      try {
        stat = await fs.stat(real)
      } catch {
        return `Ошибка: файл не найден: ${path}`
      }
      if (!stat.isFile()) return `Ошибка: отправить можно только обычный файл: ${path}`
      const limit = maxBytes()
      if (stat.size > limit) {
        return `«${basename(path)}»: ${formatBytes(stat.size)}, больше предела ${formatBytes(limit)} (Настройки → Файлы в чате).`
      }
      if (outTurnCount() >= maxFiles()) {
        return `«${basename(path)}»: не больше ${maxFiles()} файлов в одном сообщении (Настройки → Файлы в чате).`
      }
      if (pendingOutput(path)) return 'Файл будет приложен к итоговому ответу после всех правок.'
      const copied = await copyOutFile(real)
      if (!copied.ok) return copied.error
      const note = `«${copied.file.name}» (${formatBytes(copied.file.size)}) отправлен в чат`
      return caption ? `${note}. Подпись: ${caption}` : `${note}.`
    }
  },
  {
    name: 'write_file',
    description:
      'Создать или перезаписать текстовый файл. Новый текстовый файл пишется сразу; перезапись существующего файла и запускаемые файлы (.bat, .ps1, .exe…) требуют подтверждения.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к файлу' },
        content: { type: 'string', description: 'Новый текст файла' },
        append: { type: 'boolean', description: 'Дописать в конец вместо перезаписи' }
      },
      required: ['path', 'content'],
      additionalProperties: false
    },
    run: async (args, _signal, ctx) => {
      const path = String(args.path ?? '')
      const content = String(args.content ?? '')
      const append = Boolean(args.append)
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!(await isAllowed(path))) return `Доступ к файлу запрещён настройками: ${path}`
      if (content.length > 2 * 1024 * 1024) return 'Слишком большой файл для записи.'
      // прежняя версия (или «файла не было») для отката; новая папка тоже уберётся откатом
      const parent = dirname(path)
      try {
        await fs.access(parent)
      } catch {
        await beforeChange(ctx?.sessionId, parent)
      }
      await beforeChange(ctx?.sessionId, path)
      await fs.mkdir(dirname(path), { recursive: true })
      if (append) await fs.appendFile(path, content, 'utf8')
      else await fs.writeFile(path, content, 'utf8')
      produced(path)
      return `${append ? 'Дописано в' : 'Записано в'} ${path} (${content.length} символов).`
    }
  },
  {
    name: 'edit_file',
    description:
      'Изменить текстовый файл точной заменой фрагмента: остальной файл не трогается. old_text: фрагмент из файла символ в символ, с отступами; new_text: чем заменить. ' +
      'Фрагмент должен встречаться в файле один раз: иначе добавь в old_text соседние строки или поставь replace_all: true. Несколько правок за раз: edits, они применяются по порядку, все или ни одной. ' +
      'Сначала прочитай нужное место read_file. Кодировка и переводы строк файла сохраняются. Новый файл создаёт write_file.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к файлу' },
        old_text: { type: 'string', description: 'Фрагмент из файла, точно как в файле' },
        new_text: { type: 'string', description: 'Новый текст на место фрагмента (пустая строка удаляет фрагмент)' },
        replace_all: { type: 'boolean', description: 'Заменить все вхождения фрагмента' },
        edits: {
          type: 'array',
          maxItems: 50,
          description: 'Несколько правок по порядку вместо old_text и new_text',
          items: {
            type: 'object',
            properties: {
              old_text: { type: 'string' },
              new_text: { type: 'string' },
              replace_all: { type: 'boolean' }
            },
            required: ['old_text', 'new_text'],
            additionalProperties: false
          }
        }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args, _signal, ctx) => {
      const path = String(args.path ?? '')
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!(await isAllowed(path))) return `Доступ к файлу запрещён настройками: ${path}`
      const edits = editsFrom(args)
      if (typeof edits === 'string') return edits
      const loaded = await loadText(path)
      if (typeof loaded === 'string') return loaded
      const { decoded } = loaded
      const done = applyEdits(decoded.text, edits, decoded.eol)
      if ('error' in done) return `Файл не изменён. ${done.error}`
      const bytes = encodeText(decoded, done.text)
      if (!Buffer.isBuffer(bytes)) return `Файл не изменён: ${bytes.error}.`
      await beforeChange(ctx?.sessionId, path)
      await fs.writeFile(path, bytes)
      produced(path)
      const replaced = done.counts.reduce((a, b) => a + b, 0)
      const where = done.spans.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(', ')
      const format = `${encodingLabel(decoded.encoding)}${decoded.eol === 'crlf' ? ', переводы строк CRLF' : ''}`
      const lines = done.spans.length === 1 && done.spans[0]?.[0] === done.spans[0]?.[1] ? 'строка' : 'строки'
      return `Изменён ${path}: ${plural(replaced, 'замена', 'замены', 'замен')} (${lines} ${where}), ${format}. Строки после правки:\n${editSnippet(done.text, done.spans)}`
    }
  },
  ...FILE_TOOLS,
  ...CODE_TOOLS,
  sandboxCheck,
  ...CONVERT_TOOLS,
  ...DELEGATE_TOOLS,
  ...MCP_TOOLS,
  scheduleTool,
  {
    name: 'file_search',
    description:
      'Найти файлы в папке и во вложенных папках: по имени (name) и по тексту внутри (text). Надёжнее dir /s и findstr: понимает UTF-8, windows-1251 и UTF-16. ' +
      'name: часть имени («отчёт») или шаблон («*.docx», «src/**/*.ts»). text: что искать в файлах, у каждой строки номер; regex: true, если text регулярное выражение. ' +
      'Без text выдаёт файлы и папки, сначала новые. Пропускает .git, node_modules, двоичные файлы и файлы больше 4 МБ.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к папке, где искать' },
        name: { type: 'string', description: 'Часть имени или шаблон: *, ?, ** (любые папки), {a,b}' },
        text: { type: 'string', description: 'Что искать внутри файлов' },
        regex: { type: 'boolean', description: 'text: регулярное выражение JavaScript' },
        case_sensitive: { type: 'boolean', description: 'Различать большие и маленькие буквы (по умолчанию нет)' },
        context: { type: 'number', description: 'Строк вокруг каждого совпадения, 0-5' },
        offset: { type: 'number', description: 'Пропустить столько результатов: следующая страница' }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args, signal) => {
      const root = resolve(String(args.path ?? '').trim() || '.')
      if (!isAbsolute(String(args.path ?? '').trim())) return 'Ошибка: нужен абсолютный путь к папке.'
      if (!(await isReadable(root))) return `Доступ к папке запрещён настройками: ${root}`
      try {
        if (!(await fs.stat(root)).isDirectory()) return `Это файл, а не папка: ${root}. Файл читает read_file.`
      } catch {
        return `Папка не найдена: ${root}`
      }
      const name = typeof args.name === 'string' ? args.name.trim() : ''
      const text = typeof args.text === 'string' ? args.text : ''
      if (!name && !text) return 'Укажи name (часть имени или шаблон) или text (что искать внутри файлов).'
      const opts: SearchOptions = {
        root,
        name,
        text,
        regex: args.regex === true,
        caseSensitive: args.case_sensitive === true,
        context: Number(args.context ?? 0) || 0,
        offset: Number(args.offset ?? 0) || 0
      }
      const report = await searchInWorker(opts, signal)
      return typeof report === 'string' ? report : truncate(formatSearch(report, opts))
    }
  },
  {
    name: 'shell_run',
    description:
      'Выполнить команду Windows. По умолчанию cmd.exe; командлеты вида Get-ChildItem запускаются в PowerShell. Возвращает stdout и stderr. ' +
      'Просмотр и чтение (dir, type, git status, ipconfig) выполняются сразу; скачивание, установка, запуск программ и скриптов, удаление, перезапись файлов и изменение системы требуют подтверждения пользователя. ' +
      'Программу с окном открывай через start: иначе команда ждёт, пока её закроют. ' +
      'Сервер, долгую сборку, установку и тесты запускай с background: true: ответ придёт сразу с номером команды, дальше вывод читает shell_job.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Команда' },
        shell: { type: 'string', enum: ['cmd', 'powershell'], description: 'Где выполнить (по умолчанию определяется по команде)' },
        cwd: { type: 'string', description: 'Рабочая папка (абсолютный путь внутри разрешённых)' },
        background: { type: 'boolean', description: 'Запустить в фоне и не ждать завершения' }
      },
      required: ['command'],
      additionalProperties: false
    },
    run: async (args, signal, ctx) => {
      const command = String(args.command ?? '').trim()
      if (!command) return 'Пустая команда.'
      const mode = String(get<string>('agent.shellMode') ?? 'readonly')
      if (mode === 'off') return 'Командная строка запрещена в настройках Deepe.'
      if (BLOCKED.some((pattern) => pattern.test(command))) return 'Команда заблокирована политикой безопасности Deepe.'
      if (mode === 'readonly') {
        if (SHELL_OPERATORS.test(command)) {
          return 'Включён режим «только чтение»: перенаправления (>), конвейеры (|) и цепочки команд (&, ;) запрещены.'
        }
        if (!READONLY.some((pattern) => pattern.test(command))) {
          return 'Включён режим «только чтение»: разрешены лишь безопасные команды (dir, type, git status и т.п.).'
        }
      }
      const cwdArg = String(args.cwd ?? '').trim()
      const dirs = await userDirs()
      // папка проекта чата, иначе первая разрешённая папка (как раньше)
      let cwd = projectDir(ctx?.sessionId) || dirs[0] || process.env.USERPROFILE || process.cwd()
      if (cwdArg) {
        if (!isAbsolute(cwdArg) || !(await isAllowed(cwdArg))) return `Рабочая папка вне разрешённых: ${cwdArg}`
        cwd = cwdArg
      }
      try {
        const stat = await fs.stat(cwd)
        if (!stat.isDirectory()) cwd = process.env.USERPROFILE || process.cwd()
      } catch {
        cwd = process.env.USERPROFILE || process.cwd()
      }
      const kind = args.shell === 'powershell' || args.shell === 'cmd' ? args.shell : isPowerShellCommand(command) ? 'powershell' : 'cmd'
      if (args.background === true) {
        // «Остановить» этой задачи завершает и фоновую команду; первые секунды вывода сразу: ошибка запуска видна
        const started = startJob(command, kind, cwd, signal)
        if (started.id === undefined) return started.error ?? 'Не удалось запустить.'
        return `Запущено в фоне. ${await jobOutput(started.id, { wait: 3, signal, maxChars: resultLimit() })}`
      }
      const timeoutMs = Math.min(600, Math.max(5, Number(get<number>('agent.commandTimeoutSec') ?? 60))) * 1000
      return runProcess(command, kind, cwd, timeoutMs, signal, ctx?.onExit)
    }
  },
  {
    name: 'shell_job',
    description:
      'Фоновые команды, запущенные shell_run с background: true. output: новый вывод с прошлого чтения; wait (секунд, до 120) ждёт завершения ' +
      'или пока в выводе появится until («ready», «Local:», «error»). stop: остановить команду вместе со всем, что она запустила. list: все фоновые команды. ' +
      'Сервер, который больше не нужен, останавливай.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['output', 'stop', 'list'] },
        id: { type: 'number', description: 'Номер фоновой команды из ответа shell_run' },
        wait: { type: 'number', description: `Сколько секунд ждать, до ${MAX_WAIT_SEC}` },
        until: { type: 'string', description: 'Ждать, пока в выводе появится этот текст' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args, signal) => {
      const action = String(args.action ?? '')
      if (action === 'list') return listJobs()
      const id = Number(args.id)
      if (!Number.isInteger(id)) return 'Укажи id: номер фоновой команды из ответа shell_run. Все номера покажет list.'
      if (action === 'stop') return stopJobText(id)
      if (action === 'output') {
        return jobOutput(id, { wait: Number(args.wait ?? 0), until: String(args.until ?? ''), signal, maxChars: resultLimit() })
      }
      return 'Действие: output, stop или list.'
    }
  },
  {
    name: 'web_search',
    description: 'Найти в интернете. Возвращает заголовки, ссылки и описания результатов. Чтобы прочитать страницу, затем вызови web_fetch.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Поисковый запрос' } },
      required: ['query'],
      additionalProperties: false
    },
    run: async (args, signal, ctx) => {
      const query = String(args.query ?? '').trim()
      if (!query) return 'Пустой запрос.'
      // DeepSeek Search API: выжимки для модели, даты, авторитетность; ошибка или пустая выдача: бесплатный поиск
      const origin = deepseekWebOrigin()
      let serviceError = ''
      if (origin) {
        try {
          const hits = await deepseekSearch(origin, query, signal, ctx)
          if (hits.length > 0) return formatSearchHits(hits)
        } catch (err) {
          if (signal?.aborted) throw err
          serviceError = err instanceof Error ? err.message : String(err)
        }
      }
      let results: SearchResult[] = []
      const errors: string[] = serviceError ? [serviceError] : []
      for (const engine of [searchDuckDuckGo, searchBing]) {
        try {
          results = await engine(query)
          if (results.length > 0) break
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err))
        }
      }
      if (results.length === 0) {
        return errors.length > 0 ? `Поиск не удался: ${errors.join('; ')}` : 'Ничего не найдено.'
      }
      const list = results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}${r.snippet ? `\n${r.snippet}` : ''}`).join('\n\n')
      return serviceError ? `${list}\n\n(${serviceError}: это выдача DuckDuckGo или Bing)` : list
    }
  },
  {
    name: 'web_fetch',
    description:
      'Прочитать страницу по URL: текст без HTML-разметки. Длинная страница приходит частями: продолжение запрашивай с offset из подсказки в конце ответа.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Полный http(s)-адрес' },
        offset: { type: 'number', description: 'С какого символа читать длинную страницу (число из подсказки «дальше»)' }
      },
      required: ['url'],
      additionalProperties: false
    },
    run: async (args, signal, ctx) => {
      const url = String(args.url ?? '').trim()
      if (!/^https?:\/\//i.test(url)) return 'Ошибка: нужен http(s)-адрес.'
      const offset = Number(args.offset ?? 0)
      // продолжение длинной страницы берётся из памяти: без повторной загрузки и повторной оплаты
      const text = (offset > 0 ? cachedPage(url) : null) ?? (await loadPage(url, signal, ctx))
      return pageSlice(text, offset, resultLimit())
    }
  },
  {
    name: 'deep_research',
    description:
      'Глубокий поиск на стороне DeepSeek: сервис сам ищет несколькими запросами (до 20 шагов), открывает страницы, сверяет факты ' +
      'и возвращает вывод со списком источников. Идёт 1-3 минуты и тратит токены модели (обычно несколько центов). ' +
      'Бери для вопросов, где нужны свежие данные из нескольких источников, сравнение вариантов или проверка спорного факта. Простой факт быстрее найдёт web_search.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Вопрос полностью: что узнать и зачем, уточнения (страна, год, версия)' }
      },
      required: ['question'],
      additionalProperties: false
    },
    run: async (args, signal, ctx) => {
      const question = String(args.question ?? '').trim()
      if (!question) return 'Пустой вопрос.'
      const origin = deepseekWebOrigin()
      if (!origin) return 'Глубокий поиск работает только через DeepSeek, а настройка «Поиск в интернете» сейчас без него. Ищи через web_search.'
      return deepResearch(origin, question, signal, ctx)
    }
  },
  {
    name: 'browser',
    description:
      'Твой браузер: отдельный Chrome или Edge со своим профилем. Открыть сайт, прочитать страницу, нажимать кнопки и ссылки, заполнять формы. ' +
      'Работает без мыши и снимков экрана, пользователь в это время может работать. Для сайтов бери его, а не ui_* и screen_capture; web_fetch проще для чтения статьи по ссылке. ' +
      'Действия: open (url, new_tab) открыть адрес; read: начало текста и элементы с номерами (filter, offset); text: весь текст частями (offset) или поиск фразы (find); ' +
      'click (index) нажать элемент по номеру; type (index, text, enter, clear) ввести текст в поле, clear по умолчанию true; select (index, option) выбрать вариант в списке select; ' +
      'key (key: enter, tab, esc, down, ctrl+a); hover (index); scroll (direction, index); ' +
      'drag: перетащить элемент index (или точку x, y снимка) на элемент to_index, на видимый текст to_text (колонка доски, зона загрузки) или в точку to_x, to_y снимка; ' +
      'back, forward, reload; tabs: вкладки; switch (tab); close (tab); ' +
      'screenshot: снимок страницы, по нему click с x и y (картинки, капча, canvas, фреймы чужих сайтов); dialog (accept, text): ответить на окно alert, confirm, prompt. ' +
      'Ответ click, type, select, key и drag уже содержит свежий список: номера берутся только из последнего списка. ' +
      'Входы пользователя из его обычного браузера здесь не действуют: если сайт просит войти, попроси пользователя войти в окне твоего браузера, вход сохранится.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...BROWSER_ACTIONS] },
        url: { type: 'string', description: 'open: адрес сайта' },
        new_tab: { type: 'boolean', description: 'open: в новой вкладке' },
        index: { type: 'integer', minimum: 1, description: 'Номер элемента из последнего списка (drag: что тащить)' },
        text: { type: 'string', description: 'type: что ввести; dialog: ответ для prompt' },
        enter: { type: 'boolean', description: 'type: нажать Enter после ввода' },
        clear: { type: 'boolean', description: 'type: сначала стереть поле (по умолчанию true)' },
        option: { type: 'string', description: 'select: текст варианта' },
        key: { type: 'string', description: 'key: клавиша или сочетание' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'scroll: куда' },
        filter: { type: 'string', description: 'read: только элементы с этим текстом' },
        offset: { type: 'integer', minimum: 0, description: 'read: с какого элемента списка; text: с какого символа' },
        find: { type: 'string', description: 'text: найти фразу на странице' },
        tab: { type: 'integer', minimum: 1, description: 'switch, close: номер вкладки из tabs' },
        x: { type: 'number', description: 'click, drag: точка на снимке screenshot' },
        y: { type: 'number', description: 'click, drag: точка на снимке screenshot' },
        to_index: { type: 'integer', minimum: 1, description: 'drag: номер элемента, на который отпустить' },
        to_text: { type: 'string', description: 'drag: видимый текст, на который отпустить (заголовок колонки, надпись зоны)' },
        to_x: { type: 'number', description: 'drag: куда отпустить, точка на снимке screenshot' },
        to_y: { type: 'number', description: 'drag: куда отпустить, точка на снимке screenshot' },
        force: { type: 'boolean', description: 'click: нажать, даже если элемент закрыт другим' },
        accept: { type: 'boolean', description: 'dialog: true это ОК, false это Отмена' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args, signal) => {
      const res = await browserAction(args, signal)
      if (res.shot) {
        // снимок страницы уходит модели как screen_capture, но кликать по нему можно только через browser
        const shot: Screenshot = res.shot
        lastScreenshot = gridWanted(undefined) ? withGrid(shot, { x: 0, y: 0, width: shot.width, height: shot.height }) : shot
      }
      return res.text
    }
  },
  {
    name: 'source',
    description:
      `Твои исходники на GitHub (${REPO_URL}, публичный репозиторий): list — список файлов (можно папку path), read — прочитать файл path, search — найти текст query. ` +
      'По умолчанию твоя установленная версия; ref=main — последняя ветка main. Только чтение: править исходники можно в копии репозитория на ПК (настройка «Папка исходников»).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'search'] },
        path: { type: 'string', description: 'Путь в репозитории, например src/main/index.ts или src/main' },
        query: { type: 'string', description: 'search: что искать (без учёта регистра)' },
        ref: { type: 'string', enum: ['installed', 'main'], description: 'installed — твоя версия (по умолчанию), main — ветка main' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args) =>
      sourceTool({ action: String(args.action ?? ''), path: String(args.path ?? ''), query: String(args.query ?? ''), ref: String(args.ref ?? 'installed') })
  },
  {
    name: 'plugins',
    description:
      'Система плагинов Дипи: узнать, какие плагины установлены и что умеют, какие есть в каталоге (включая неустановленные), и подробности о конкретном плагине. ' +
      'Инструменты включённых плагинов видны тебе как обычные инструменты (например window_focus/window_click/window_elements/window_click_element от «Пилот+») — сначала смотри plugins list/info, чтобы знать, что доступно и как этим пользоваться. ' +
      'Изменить состояние (включить/выключить/установить) — инструментом plugin_control: пользователь подтверждает карточкой.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'catalog', 'info'], description: 'list — установленные с состоянием и настройками; catalog — весь каталог с неустановленными; info — подробно об одном плагине' },
        id: { type: 'string', description: 'Для info: id или имя плагина (из list/catalog)' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args) => pluginsTool(String(args.action ?? ''), String(args.id ?? ''))
  },
  {
    name: 'plugin_control',
    description:
      'Включить или выключить плагин, установить плагин из каталога, изменить настройку плагина. Каждое действие пользователь подтверждает карточкой — выполняй его, только когда он явно попросил про плагины, или предложи и дождись разрешения. ' +
      'Сначала смотри plugins list/catalog/info, чтобы взять правильный id и имена настроек.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['enable', 'disable', 'install', 'uninstall', 'set'], description: 'enable — включить установленный, disable — выключить, install — установить из каталога, uninstall — удалить с настройками, set — изменить настройку плагина' },
        id: { type: 'string', description: 'id или имя плагина (из plugins list/catalog)' },
        key: { type: 'string', description: 'Для set: имя настройки (из plugins info)' },
        value: { type: 'string', description: 'Для set: новое значение настройки (число или строка по типу поля)' }
      },
      required: ['action', 'id'],
      additionalProperties: false
    },
    run: async (args) => pluginControlTool(String(args.action ?? ''), String(args.id ?? ''), String(args.key ?? ''), String(args.value ?? ''))
  },
  {
    name: 'window_list',
    description:
      'Окна других программ на компьютере: id, программа, заголовок, пометки «активное» (в него сейчас идёт ввод с клавиатуры) и «открыла ты». ' +
      'Часть заголовка отсюда подходит для параметра window в ui_type и ui_key. Свои окна Дипи (диалог и большое окно) закрывай через app_control close_windows.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const list = await listAppWindows()
      if (list.length === 0) return 'Окон других программ с заголовком нет.'
      const active = lastForeground()
      const activeTitle = active && !active.own ? active.title : ''
      return list
        .map((w) => `${w.id} · ${w.program} · «${w.title}»${w.title === activeTitle ? ' · активное' : ''}${openedByDeepe(w.started) ? ' · открыла ты' : ''}`)
        .join('\n')
    }
  },
  {
    name: 'window_close',
    description:
      'Закрыть окно другой программы как кнопкой ✕ (id из window_list или часть заголовка title). Программа сама спросит про несохранённые данные. ' +
      'Окна, которые открыла ты, закрываются без вопроса; про остальные пользователь решает по настройке «Подтверждения».',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'id окна из window_list' },
        title: { type: 'string', description: 'Часть заголовка окна, если id неизвестен' }
      },
      additionalProperties: false
    },
    run: async (args) => {
      // по заголовку: то окно, о котором спросили в карточке подтверждения (по прошлому списку), а не новое с похожим заголовком
      const asked = knownWindow(args)
      const list = await listAppWindows()
      const id = args.id !== undefined && Number.isInteger(Number(args.id)) ? Number(args.id) : asked?.id ?? null
      const picked = pickWindow(list, id, String(args.title ?? ''))
      if (typeof picked === 'string') return picked
      return closeAppWindow(picked)
    }
  },
  {
    name: 'open',
    description:
      'Открыть сайт, файл, папку или программу, как двойным кликом или через «Выполнить» (Win+R). Это надёжнее, чем искать ярлык мышью. ' +
      'Примеры target: "https://youtube.com", "C:\\Users\\Имя\\Documents\\отчёт.docx", "C:\\Users\\Имя\\Downloads", "notepad", "calc", "mspaint", "chrome", "ms-settings:display". ' +
      'Ответ скажет, какое окно появилось: дальше работай с ним (ui_type или ui_key с window, screen_capture).',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Адрес сайта (https://…), полный путь к файлу или папке, имя программы или ссылка ms-settings:' }
      },
      required: ['target'],
      additionalProperties: false
    },
    run: (args, signal) => openTool(String(args.target ?? ''), signal)
  },
  {
    name: 'wait',
    description:
      'Подождать загрузку программы, окна или страницы вместо снимков экрана подряд. seconds: сколько ждать, от 1 до 30. ' +
      'window: закончить, как только появится окно с этим текстом в заголовке. screen_change: true закончит, как только экран изменится.',
    parameters: {
      type: 'object',
      properties: {
        seconds: { type: 'number', description: 'Сколько ждать самое большее, секунд (по умолчанию 3)' },
        window: { type: 'string', description: 'Ждать окно с этим текстом в заголовке' },
        screen_change: { type: 'boolean', description: 'Закончить, как только экран изменится' }
      },
      additionalProperties: false
    },
    run: (args, signal) => waitTool(Number(args.seconds ?? 3), String(args.window ?? ''), args.screen_change === true, signal)
  },
  {
    name: 'clipboard',
    description:
      'Буфер обмена. read: прочитать текст из буфера. Чтобы точно взять текст из программы, выдели его (ctrl+a или мышью), нажми ctrl+c (ui_key) и прочитай буфер: это точнее, чем читать текст со снимка. ' +
      'write: положить текст в буфер, потом вставить ctrl+v.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'write'], description: 'read: прочитать, write: записать' },
        text: { type: 'string', description: 'Для write: какой текст положить' }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args) => {
      if (args.action === 'write') {
        const text = String(args.text ?? '')
        if (!text) return 'Для write нужен text.'
        await clipboard.writeText(text)
        return `В буфере обмена ${plural(text.length, 'символ', 'символа', 'символов')}. Вставить: ui_key "ctrl+v".`
      }
      const text = await clipboard.readText()
      if (text) return text
      const items = await clipboard.read()
      return items.some((item) => item.types.some((type) => type.startsWith('image/'))) ? 'В буфере обмена картинка, текста нет.' : 'В буфере обмена пусто.'
    }
  },
  {
    name: 'ui_move',
    description: 'Переместить курсор мыши, не кликая (навести, чтобы появилась подсказка или меню). Координаты: пиксели последнего снимка screen_capture всего экрана.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Координата X в пикселях снимка' },
        y: { type: 'number', description: 'Координата Y в пикселях снимка' }
      },
      required: ['x', 'y'],
      additionalProperties: false
    },
    run: async (args) => {
      const x = Number(args.x)
      const y = Number(args.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Нужны числовые координаты.'
      const p = toScreen(x, y)
      if (p.error) return p.error
      return describeInput(`Курсор в (${Math.round(x)}, ${Math.round(y)})`, await input.move(p.x, p.y))
    }
  },
  {
    name: 'ui_click',
    description:
      'Кликнуть мышью в точку последнего снимка screen_capture всего экрана. Целься в середину кнопки или надписи, координаты считай по сетке снимка. ' +
      'Ответ скажет, была ли видимая реакция. Нет реакции: не кликай туда же снова, а сделай screen_capture (можно с zoom) и уточни точку, или используй клавиатуру (ui_key).',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X в пикселях последнего снимка' },
        y: { type: 'number', description: 'Y в пикселях последнего снимка' },
        button: { type: 'string', enum: ['left', 'right'], description: 'left (обычный клик) или right (контекстное меню)' },
        double: { type: 'boolean', description: 'Двойной клик: открыть файл или папку, выделить слово' },
        force: { type: 'boolean', description: 'Кликнуть туда, где клики уже не дали реакции (2 в ту же точку или 4 рядом). Только если уверена, что точка верная. Новый снимок не заменяет' }
      },
      required: ['x', 'y'],
      additionalProperties: false
    },
    run: async (args) => {
      const x = Number(args.x)
      const y = Number(args.y)
      const button = args.button === 'right' ? 'right' : 'left'
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Нужны числовые координаты.'
      const p = toScreen(x, y)
      if (p.error) return p.error
      const blocked = loopGuard(x, y, args.force === true)
      if (blocked) return blocked
      const count = args.double ? 2 : 1
      let outcome = await input.click(p.x, p.y, button, count)
      if (outcome.result?.reason === 'owner') {
        // под курсором оказался щит или виджет Deepe: прячем щит на время клика и кликаем насквозь
        // моделька пропускает клик в окно под ней, маленький диалог и большое окно получают его сами
        outcome = await withShieldHidden(() => passThrough(() => input.click(p.x, p.y, button, count, true)))
      }
      // помним: без «changed» (старый helper) считаем реакцию неизвестной — цикл не блокируем
      clickMemory.push({ x, y, at: Date.now(), changed: outcome.result?.changed !== false })
      if (clickMemory.length > 24) clickMemory.splice(0, clickMemory.length - 24)
      const label = `${count === 2 ? 'Двойной клик' : button === 'right' ? 'Правый клик' : 'Клик'} (${Math.round(x)}, ${Math.round(y)})`
      return describeInput(label, outcome)
    }
  },
  {
    name: 'ui_drag',
    description:
      'Перетащить мышью: нажать в точке from, довести до точки to и отпустить. Файл в папку, ползунок, карточка в другой столбец, выделение текста. ' +
      'Координаты: пиксели последнего снимка screen_capture всего экрана. Ответ скажет, изменилось ли что-то в начальной и конечной точке. ' +
      'Окно программы перетаскивай за заголовок. Элементы окна по номерам перетаскивает window_drag, страницу браузера Дипи browser с action drag.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        from_x: { type: 'number', description: 'X точки, где нажать, в пикселях последнего снимка' },
        from_y: { type: 'number', description: 'Y точки, где нажать' },
        to_x: { type: 'number', description: 'X точки, где отпустить' },
        to_y: { type: 'number', description: 'Y точки, где отпустить' },
        button: { type: 'string', enum: ['left', 'right'], description: 'left (обычно) или right (в Проводнике после отпускания появится меню «Копировать/Переместить»)' }
      },
      required: ['from_x', 'from_y', 'to_x', 'to_y'],
      additionalProperties: false
    },
    run: async (args) => {
      const [fx, fy, tx, ty] = [args.from_x, args.from_y, args.to_x, args.to_y].map(Number)
      if (![fx, fy, tx, ty].every(Number.isFinite)) return 'Нужны четыре числа: from_x, from_y, to_x, to_y.'
      if (Math.max(Math.abs(fx - tx), Math.abs(fy - ty)) < 3) return 'Точки from и to совпадают. Для клика есть ui_click.'
      const a = toScreen(fx, fy)
      if (a.error) return a.error
      const b = toScreen(tx, ty)
      if (b.error) return b.error
      const button = args.button === 'right' ? 'right' : 'left'
      let outcome = await input.drag(a.x, a.y, b.x, b.y, button)
      if (outcome.result?.reason === 'owner') {
        // начальная или конечная точка под окном Дипи: как у ui_click, перетаскиваем насквозь
        outcome = await withShieldHidden(() => passThrough(() => input.drag(a.x, a.y, b.x, b.y, button, true)))
      }
      return describeDrag(`Перетаскивание (${Math.round(fx)}, ${Math.round(fy)}) в (${Math.round(tx)}, ${Math.round(ty)})`, outcome)
    }
  },
  {
    name: 'ui_type',
    description:
      'Ввести текст в окно. Сначала поставь курсор в нужное поле (ui_click по полю), или укажи окно параметром window: оно выйдет на передний план. ' +
      'Для любого текста в чужую программу (браузер, мессенджер, документ) ставь paste: true: вставка через буфер обмена не теряет символы. ' +
      'enter: true нажмёт Enter после текста (отправить сообщение, начать поиск).',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Текст для ввода' },
        window: { type: 'string', description: 'Часть заголовка окна: вводить именно в него (из window_list)' },
        paste: { type: 'boolean', description: 'Вставить через буфер обмена (Ctrl+V). Надёжно для любого текста, буфер вернётся как был' },
        enter: { type: 'boolean', description: 'Нажать Enter после текста' }
      },
      required: ['text'],
      additionalProperties: false
    },
    run: async (args) => {
      const text = String(args.text ?? '')
      if (!text) return 'Пустой текст.'
      if (text.length > 2000) return 'Слишком длинный текст для ввода (максимум 2000 символов). Длинный текст запиши в файл (write_file) или вставь частями.'
      const win = args.window ? String(args.window) : undefined
      const typed = args.paste === true ? await pasteText(text, win) : describeInput(`Ввод ${text.length} символов`, await input.type(text, win))
      if (args.enter !== true || typed.includes('НЕ выполнено') || typed === HELPER_MISSING) return typed
      return `${typed}\n${describeInput('Enter после текста', await input.key(13, [], win))}`
    }
  },
  {
    name: 'ui_key',
    description:
      'Нажать клавишу или сочетание по имени: "enter", "esc", "tab", "ctrl+c", "ctrl+v", "ctrl+a", "alt+tab", "alt+f4", "win", "f5", "down". ' +
      'repeat: сколько раз нажать (например, down 5 раз по списку). window: часть заголовка окна, в которое нажать. ' +
      'Клавиатура часто надёжнее мыши: Tab между полями, Enter вместо кнопки «ОК», ctrl+l в браузере для адресной строки.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Клавиша или сочетание через +: enter, esc, tab, space, backspace, delete, up, down, left, right, home, end, pageup, pagedown, f1..f12, a..z, 0..9, ctrl+c, shift+tab, win' },
        repeat: { type: 'number', description: 'Сколько раз нажать, от 1 до 20 (по умолчанию 1)' },
        window: { type: 'string', description: 'Часть заголовка окна: сначала вывести его вперёд' },
        vk: { type: 'number', description: 'Старый способ: виртуальный код Windows вместо key (13 Enter, 27 Esc)' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['ctrl', 'alt', 'shift', 'win'] },
          description: 'Только вместе с vk: зажать вместе с клавишей'
        }
      },
      additionalProperties: false
    },
    run: async (args) => {
      let vk: number
      let modifiers: string[]
      let name: string
      if (typeof args.key === 'string' && args.key.trim()) {
        const parsed = parseKey(args.key)
        if (typeof parsed === 'string') return parsed
        vk = parsed.vk
        modifiers = parsed.modifiers
        name = args.key.trim()
      } else {
        vk = Number(args.vk)
        if (!Number.isFinite(vk) || vk < 1 || vk > 255) return 'Нужна клавиша: key, например "enter", "esc" или "ctrl+c".'
        modifiers = Array.isArray(args.modifiers) ? args.modifiers.map((m) => String(m)) : []
        name = `${modifiers.length > 0 ? `${modifiers.join('+')}+` : ''}VK ${Math.round(vk)}`
      }
      const times = Math.max(1, Math.min(20, Math.round(Number(args.repeat ?? 1)) || 1))
      const win = args.window ? String(args.window) : undefined
      if (win) {
        const focused = await input.focusWindow(win)
        if (focused.missing) return HELPER_MISSING
        if (!focused.result?.ok) return `Окно «${win}» не найдено или не вышло на передний план. Посмотри названия окон в window_list.`
      }
      let outcome = await input.key(vk, modifiers, win)
      let done = outcome.ok ? 1 : 0
      while (outcome.ok && done < times) {
        await new Promise((resolve) => setTimeout(resolve, 60))
        outcome = await input.key(vk, modifiers, win)
        if (outcome.ok) done += 1
      }
      const label = times > 1 ? `Клавиша ${name} ×${times}${done < times ? ` (нажата ${done} раз)` : ''}` : `Клавиша ${name}`
      return describeInput(label, outcome)
    }
  },
  {
    name: 'ui_scroll',
    description:
      'Прокрутить колесом мыши. clicks: щелчки колеса, больше нуля вверх, меньше нуля вниз (-5: на пять щелчков вниз). ' +
      'x и y: точка последнего снимка, над которой крутить (список, страница). Без них крутится там, где сейчас курсор.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        clicks: { type: 'number', description: 'Щелчки колеса: 3 вверх, -3 вниз' },
        x: { type: 'number', description: 'X точки снимка, над которой крутить' },
        y: { type: 'number', description: 'Y точки снимка, над которой крутить' },
        delta: { type: 'number', description: 'Старый способ: 120 за щелчок, положительное вверх' }
      },
      additionalProperties: false
    },
    run: async (args) => {
      const delta = args.clicks !== undefined ? Number(args.clicks) * 120 : Number(args.delta ?? 0)
      if (!Number.isFinite(delta) || delta === 0) return 'Нужно число щелчков clicks: 3 вверх, -3 вниз.'
      const bounded = Math.max(-2400, Math.min(2400, Math.round(delta)))
      if (args.x !== undefined || args.y !== undefined) {
        const x = Number(args.x)
        const y = Number(args.y)
        if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Для прокрутки в точке нужны оба числа: x и y.'
        const p = toScreen(x, y)
        if (p.error) return p.error
        const moved = await input.move(p.x, p.y)
        if (!moved.ok) return describeInput(`Курсор в (${Math.round(x)}, ${Math.round(y)}) перед прокруткой`, moved)
      }
      const notches = Math.round(bounded / 120)
      return describeInput(`Прокрутка ${bounded > 0 ? 'вверх' : 'вниз'} на ${plural(Math.abs(notches) || 1, 'щелчок', 'щелчка', 'щелчков')}`, await input.scroll(bounded))
    }
  },
  {
    name: 'screen_capture',
    description:
      'Снимок экрана: увидеть, что сейчас на мониторе. Делай его перед кликами и после действия, чтобы проверить результат. ' +
      'На снимке сетка координат: пурпурные линии через каждые 100 пикселей и числа на них. Координату цели считай от ближайших чисел. ' +
      'Мелкую цель (кнопку, ссылку, пункт меню) сначала увеличь: zoom_x и zoom_y в её районе. На увеличенном фрагменте числа сетки остаются координатами полного снимка, их и передавай в ui_click.',
    parameters: {
      type: 'object',
      properties: {
        display: { type: 'number', description: 'Номер монитора, начиная с 1 (по умолчанию 1, основной)' },
        target: { type: 'string', enum: ['screen', 'window'], description: 'screen: весь монитор, window: только активное окно (по нему кликать нельзя). Для одного окна лучше title' },
        title: { type: 'string', description: 'Снять одно окно по части заголовка: меньше пикселей, без чужих окон. Числа сетки на нём остаются координатами экрана, по ним можно кликать' },
        if_changed: { type: 'boolean', description: 'true: если экран не изменился с прошлого снимка, вернуть текст без картинки (дешевле)' },
        grid: { type: 'boolean', description: 'Сетка координат на снимке. По умолчанию по настройке (обычно включена)' },
        zoom_x: { type: 'number', description: 'Увеличить район вокруг этой точки последнего снимка: X' },
        zoom_y: { type: 'number', description: 'Увеличить район вокруг этой точки последнего снимка: Y' },
        zoom_size: { type: 'number', description: 'Ширина увеличиваемого района в пикселях последнего снимка, от 80 до 900 (по умолчанию 320)' }
      },
      additionalProperties: false
    },
    run: async (args) => {
      const out = await captureForAgent(args)
      // снимок получился: клики после паузы и после двух промахов ждут именно его
      if (lastScreenshot || out.startsWith(UNCHANGED_SCREEN)) noteScreenLook()
      return out
    }
  },
  {
    name: 'screen_text',
    description:
      'Прочитать текст на экране распознаванием (OCR), без картинки: дешевле снимка, буквы и числа точнее. ' +
      'Ответ: строки текста, у каждой надписи центр (x, y) в пикселях снимка экрана. Эту точку сразу передавай в ui_click или ui_move, screen_capture для этого не нужен. ' +
      'find: найти надпись и получить точку для клика. title: читать одно окно. Значки, картинки и цвета распознавание не видит: для них screen_capture. ' +
      'Для сайтов лучше browser, для окон с элементами UI Automation лучше window_elements. Работает в Windows 10 и 11.',
    parameters: {
      type: 'object',
      properties: {
        find: { type: 'string', description: 'Найти надпись (без учёта регистра, можно часть слова): ответ даст точки для ui_click. Не нашлась: весь распознанный текст' },
        title: { type: 'string', description: 'Читать только окно с этой частью заголовка. Координаты в ответе всё равно в пикселях снимка всего экрана' },
        display: { type: 'number', description: 'Номер монитора, начиная с 1 (по умолчанию 1, основной). Без title' },
        lang: { type: 'string', description: 'Язык распознавания: ru, en и другие, установленные в Windows. По умолчанию язык Windows. Английский текст на русской Windows точнее читается с en' }
      },
      additionalProperties: false
    },
    run: (args, signal) => readScreenText(args, signal)
  }
]

const UNCHANGED_SCREEN = 'Экран не изменился с прошлого снимка'

/** Монитор по номеру из аргумента display: 1 основной, дальше остальные. */
function displayByNumber(arg: unknown): Electron.Display {
  const primary = screen.getPrimaryDisplay()
  const displays = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)]
  const index = Math.max(0, Math.floor(Number(arg ?? 1)) - 1)
  return displays[index] ?? primary
}

/**
 * Плотность картинки для распознавания: пикселей картинки на логический пиксель экрана. Мелкий шрифт при масштабе
 * 100% Windows OCR читает с ошибками, вдвое увеличенный читает уверенно. На мониторе с масштабом больше 200%
 * берутся его физические пиксели.
 */
const OCR_DENSITY = 2
/** Наибольшая сторона картинки для распознавания: время растёт с площадью, движок принимает не больше своего предела. */
const OCR_MAX_SIDE = 4000
/** Строк в ответе screen_text без find: экран текста, дальше сужать title или find. */
const OCR_ROWS = 150

function ocrFailureText(f: OcrFailure): string {
  const langs = f.available.length ? ` Установлены: ${f.available.join(', ')}.` : ''
  switch (f.code) {
    case 'platform':
      return 'Распознавание текста есть только в Windows 10 и 11. Сделай screen_capture.'
    case 'nolang':
      return 'В Windows нет языка для распознавания текста. Его добавляет пользователь: Параметры, Время и язык, Язык и регион, язык с компонентом «Оптическое распознавание символов». Пока что: screen_capture.' + langs
    case 'badlang':
      return `Для этого языка распознавания в Windows нет.${langs || ' Других языков распознавания тоже нет.'} Вызови screen_text без lang или с одним из них.`
    case 'toolarge':
      return `Картинка больше, чем принимает распознавание (${f.max} px). Прочитай одно окно: screen_text с title.`
    default:
      return `Распознать текст не вышло: ${f.message || 'нет ответа'}. Сделай screen_capture.`
  }
}

/**
 * screen_text: текст экрана или одного окна распознаванием Windows (OCR). Координаты в ответе в пикселях снимка
 * того монитора, как у screen_capture: ui_click принимает их сразу, снимок для этого не нужен.
 */
async function readScreenText(args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const find = typeof args.find === 'string' ? args.find.trim() : ''
  const lang = typeof args.lang === 'string' ? args.lang.trim() : ''
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (lang && !OCR_LANG.test(lang)) return `Язык «${lang.slice(0, 40)}» не подходит: нужен код вроде ru, en или en-US.`
  if (!ocrAvailable()) return ocrFailureText({ code: 'platform', message: '', available: [], max: 0 })
  let region: ShotRegion
  let display: Electron.Display
  let where: string
  let covered = ''
  if (title) {
    const area = await windowArea(title, 'Текст окна')
    if (typeof area === 'string') return area
    region = area.region
    display = area.display
    where = `окна «${area.name}» (область экрана от (${region.x}, ${region.y}) до (${region.x + region.width}, ${region.y + region.height}))`
    if (area.coveredBy) covered = ` Активно другое окно (${area.coveredBy}): если оно перекрывает это, прочитан его текст. Сначала window_focus.`
  } else {
    display = displayByNumber(args.display)
    const { size } = mapDisplay(display)
    region = { x: 0, y: 0, width: size.width, height: size.height }
    where = `экрана ${size.width}×${size.height}`
  }
  const scale = shotMapping?.scale ?? 1
  const dip = { width: region.width / scale, height: region.height / scale }
  let density = Math.min(Math.max(OCR_DENSITY, display.scaleFactor), OCR_MAX_SIDE / Math.max(dip.width, dip.height))
  let image = { width: Math.max(1, Math.round(dip.width * density)), height: Math.max(1, Math.round(dip.height * density)) }
  // окна Дипи прячутся (настройка «Видеть себя») только на время съёмки, распознавание идёт уже без этого
  const capture = (size: Electron.Size): Promise<Screenshot> => withCapture('agent', () => captureShotRegion(region, size))
  let res = await recognizeText((await capture(image)).data, image, lang, signal)
  if (!res.ok && res.code === 'toolarge' && res.max > 0) {
    density *= res.max / Math.max(image.width, image.height)
    image = { width: Math.max(1, Math.floor(dip.width * density)), height: Math.max(1, Math.floor(dip.height * density)) }
    res = await recognizeText((await capture(image)).data, image, lang, signal)
  }
  if (!res.ok) return ocrFailureText(res)
  // модель посмотрела на экран: клики по точкам ответа принимаются без screen_capture (пространство снимка задано выше)
  noteScreenLook()
  const own = selfBoxes(display).map((b) => b.box)
  const { page, dropped } = withoutAreas(toShot(res.page, region, image), own)
  const ownNote = dropped ? ' Надписи в окнах Дипи пропущены.' : ''
  const langNote = page.language ? `, язык ${page.language}` : ''
  if (find) {
    const hits = findText(page, find)
    if (hits.length) {
      const list = hits.slice(0, 20).map((h, i) => `${i + 1}. (${h.x}, ${h.y}) ${h.width}×${h.height} «${h.text}» в строке «${h.line}»`)
      return (
        `«${find}» в тексте ${where}${langNote}: ${plural(hits.length, 'место', 'места', 'мест')}. ` +
        `(x, y): центр надписи, Ш×В: её размер в пикселях снимка; ширину сравнивай с шириной поля ввода (обычно сотни пикселей). Точку передавай в ui_click.${covered}${ownNote}\n${list.join('\n')}` +
        (hits.length > 20 ? `\nПоказаны первые 20 из ${hits.length}.` : '')
      )
    }
  }
  if (!page.lines.length) {
    return `Текста ${where} не распознано${find ? `, «${find}» нет` : ''}. Если он есть, он мелкий или на пёстром фоне: screen_capture с zoom_x и zoom_y.${covered}${ownNote}`
  }
  const rows = page.lines.slice(0, OCR_ROWS).map(formatLine)
  const head = find
    ? `«${find}» в тексте ${where} не нашлось (распознавание иногда путает буквы: поищи часть слова). Весь распознанный текст, ${plural(page.lines.length, 'строка', 'строки', 'строк')}${langNote}.`
    : `Текст ${where}, распознано ${plural(page.lines.length, 'строка', 'строки', 'строк')}${langNote}.`
  return (
    `${head} (x, y): центр надписи, Ш×В: размер в пикселях снимка. Поле ввода — широкая надпись (сотни пикселей), превью и подписи — узкие. Точку передавай в ui_click. Надписи одной строки разделены «|».${covered}${ownNote}\n` +
    rows.join('\n') +
    (page.lines.length > OCR_ROWS ? `\nПоказаны первые ${OCR_ROWS} строк: сузь чтение (title, find).` : '')
  )
}

/** screen_capture: весь монитор, увеличение, окно по заголовку или активное окно. */
function captureForAgent(args: Record<string, unknown>): Promise<string> {
  return withCapture('agent', async () => {
    lastScreenshot = null
    const grid = gridWanted(args.grid)
    if (args.zoom_x !== undefined || args.zoom_y !== undefined) {
      const zx = Number(args.zoom_x)
      const zy = Number(args.zoom_y)
      if (!Number.isFinite(zx) || !Number.isFinite(zy)) return 'Для увеличения нужны оба числа: zoom_x и zoom_y.'
      const zoomed = await captureZoom(zx, zy, Number(args.zoom_size ?? 320) || 320, grid)
      if (typeof zoomed === 'string') return zoomed
      const { region: r, factor } = zoomed
      lastScreenshot = zoomed.shot
      void saveScreenshot(zoomed.shot.data)
      const scale = factor.toFixed(1).replace(/\.0$/, '')
      return (
        `Увеличенный фрагмент последнего снимка: от (${r.x}, ${r.y}) до (${r.x + r.width}, ${r.y + r.height}), крупнее в ${scale} раза. ` +
        (grid
          ? 'Числа на сетке фрагмента: координаты полного снимка. Для ui_click бери их, а не пиксели этой картинки.'
          : `Пиксель (px, py) этой картинки: точка (${r.x} + px / ${scale}, ${r.y} + py / ${scale}) полного снимка, её и передавай в ui_click.`)
      )
    }
    const title = typeof args.title === 'string' ? args.title.trim() : ''
    if (title) return captureWindowShot(title, grid)
    const wantDelta = args.if_changed === true
    const target = displayByNumber(args.display)
    const defaultTarget = String(get<string>('vision.captureMode') ?? 'full-screen') === 'active-window' ? 'window' : 'screen'
    const wantWindow = (args.target ?? defaultTarget) === 'window'

    const size = captureSize(target)

    if (wantWindow) {
      const title = lastForeground()?.title ?? ''
      if (title) {
        const own = new Set(BrowserWindow.getAllWindows().map(w => w.getMediaSourceId()))
        const windows = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: size })).filter(w => !own.has(w.id))
        const win = windows.find((s) => s.name === title) ?? windows.find((s) => title && s.name.includes(title))
        if (win && !win.thumbnail.isEmpty()) {
          const jpeg = win.thumbnail.toJPEG(82)
          const s = win.thumbnail.getSize()
          lastScreenshot = { data: jpeg, mime: 'image/jpeg', width: s.width, height: s.height }
          prevShotHash = { key: 'window', hash: frameHash(jpeg) }
          shotMapping = null
          windowShotLast = true
          void saveScreenshot(jpeg)
          return `Снимок активного окна «${title}» готов (${s.width}×${s.height}). По нему кликать нельзя: для кликов мышью сделай снимок всего экрана (target: screen).`
        }
      }
    }

    // окно не нашлось: снимаем весь экран и говорим об этом, чтобы модель не думала, что видит окно
    const fallbackNote = wantWindow ? ' Активное окно снять не вышло, это снимок всего экрана.' : ''
    const shot = await captureMonitor(target)
    screenShotSize = { width: shot.width, height: shot.height }
    windowShotLast = false
    const hash = frameHash(shot.data)
    const prev = prevShotHash && prevShotHash.key === 'screen' ? prevShotHash.hash : null
    prevShotHash = { key: 'screen', hash }
    // курсор на снимке не рисуется: сообщаем его место словами, чтобы модель видела, куда он встал
    const cursor = screen.getCursorScreenPoint()
    const b = target.bounds
    const scale = shotMapping?.scale ?? 1
    const inside = cursor.x >= b.x && cursor.x < b.x + b.width && cursor.y >= b.y && cursor.y < b.y + b.height
    const cursorNote = inside
      ? ` Курсор мыши (на снимке не нарисован) сейчас в (${Math.round((cursor.x - b.x) * scale)}, ${Math.round((cursor.y - b.y) * scale)}).`
      : ' Курсор мыши сейчас на другом мониторе.'
    if (wantDelta && prev && framesDiffer(prev, hash) < 0.005) {
      // экран не изменился: картинку в модель не отправляем, текст дешевле
      return `${UNCHANGED_SCREEN}, координаты прежние.${cursorNote}`
    }
    lastScreenshot = grid ? withGrid(shot, { x: 0, y: 0, width: shot.width, height: shot.height }) : shot
    // в папку снимков идёт то, что увидела модель: с сеткой
    void saveScreenshot(lastScreenshot.data)
    const gridNote = grid ? ' На нём сетка: пурпурные линии через каждые 100 пикселей, числа на линиях. Координату цели считай от ближайших чисел.' : ''
    return (
      `Снимок экрана готов (${shot.width}×${shot.height}).${fallbackNote}${gridNote} Координаты для ui_click и ui_move: пиксели этого снимка. ` +
      `Мелкую цель сначала увеличь: screen_capture с zoom_x и zoom_y.${cursorNote}${selfNote(target)}`
    )
  })
}

/** Снимок всего основного экрана прямо сейчас (хоткей «Снимок экрана для Deepe»). */
export async function captureScreenNow(): Promise<Screenshot | null> {
  try {
    const shot = await withCapture('hotkey', () => captureMonitor(screen.getPrimaryDisplay()))
    void saveScreenshot(shot.data)
    return shot
  } catch (err) {
    console.error('[vision] capture failed', err)
    return null
  }
}

/** Операторы запроса, которые понимает DeepSeek Search API. */
const SEARCH_OPERATORS =
  ' Операторы запроса: site:сайт (несколько через OR), -site:сайт, "точная фраза", -слово, lang:ru,en, after:2025-01-01, before:2026. ' +
  'У результатов дата, сайт и пометка «авторитетный источник».'

export async function collectOutputs(): Promise<string[]> {
  const skipped: string[] = []
  for (const path of outputPaths().reverse()) {
    try {
      const real = await realPath(path)
      const st = await fs.lstat(path)
      if (!st.isFile() || st.nlink > 1 || !(await isAllowed(real))) continue
      if (outTurnCount() >= maxFiles() || st.size > maxBytes() || !(await copyOutFile(real)).ok) skipped.push(basename(path))
    } catch { /* временный файл уже убран */ }
  }
  return skipped
}

export function toolsSchema(include: (name: string) => boolean = () => true): unknown[] {
  const deepseekWeb = deepseekWebOrigin() !== null
  // выключенная память: модель и не видит инструмента; глубокий поиск есть только у DeepSeek
  // инструменты серверов MCP (src/main/mcp.ts) идут последними: mcp_<сервер>_<инструмент>
  return [...TOOLS, ...pluginTools(), ...mcpToolDefs()]
    .filter(tool => include(tool.name))
    .filter((tool) => tool.name !== 'memory' || memoryEnabled())
    .filter((tool) => tool.name !== 'deep_research' || deepseekWeb)
    // проверка в копии: только если пользователь включил её и есть помощник изоляции
    .filter((tool) => tool.name !== 'sandbox_check' || sandboxCheckVisible())
    .map((tool) => {
      let description = tool.description
      let parameters = tool.parameters
      if (tool.name === 'web_search' && deepseekWeb) {
        description += SEARCH_OPERATORS
      } else if (tool.name === 'app_control') {
        // действия плагинов (host.app.register) попадают в схему сразу
        description = appControlDescription()
        parameters = appControlParameters()
      } else if (tool.name === 'show_animation') {
        // каталог анимаций включает анимации плагинов (host.chibi.addAnimation)
        // в облике «Сфера» те же имена: сфера показывает их светом, кольцами и формой ядра
        const who =
          get('character.form') === 'orb'
            ? 'твой облик сейчас светящаяся сфера: она показывает те же анимации светом, цветом, кольцами и формой ядра, описания ниже написаны для модельки'
            : 'ты анимированный персонаж'
        description =
          `Показать на экране свою анимацию (${who}). Используй, когда просят показать эмоцию, позу, движение, эффект или все анимации. ` +
          'Подбирай имя по смыслу, даже если описание примерное: «покажи как ты плачешь» → cry, «изобрази испуг» → scared, «покажи как ищешь» → search. ' +
          'Несколько имён проиграются по очереди; all — все анимации подряд. Анимация играет на месте: чтобы правда пройтись или пробежаться по экрану, вызови app_control walk. Доступные: ' +
          animationCatalog()
            .map((a) => `${a.name} (${a.ru})`)
            .join('; ')
      }
      return {
        type: 'function',
        function: { name: tool.name, description, parameters }
      }
    })
}

export function isPluginTool(name: string): boolean {
  return pluginTools().some(t => t.name === name)
}

export function controlsComputer(name: string): boolean {
  const tool = pluginTools().find(t => t.name === name)
  if (!tool) return name.startsWith('ui_')
  // Pilot+ 1.1 predates the controlsComputer flag.
  return tool.controlsComputer === true || pluginToolCatalog().some(t =>
    t.plugin === 'pilot.plus' && t.name === name && ['window_click', 'window_click_element', 'window_focus'].includes(name))
}

export function toolIsDangerous(name: string): boolean {
  return Boolean([...TOOLS, ...pluginTools(), ...mcpToolDefs()].find((t) => t.name === name)?.dangerous)
}

/** Действия, после которых может открыться окно программы. */
const OPENS_WINDOWS = new Set(['shell_run', 'ui_click', 'ui_key', 'ui_type', 'open', 'browser'])

export async function runTool(name: string, rawArgs: string, signal?: AbortSignal, ctx?: ToolContext): Promise<string> {
  let args: Record<string, unknown> = {}
  try {
    const parsed = rawArgs.trim() ? (JSON.parse(rawArgs) as unknown) : {}
    args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return `Не удалось разобрать аргументы: ${rawArgs.slice(0, 300)}`
  }
  // инструмент плагина: плагины не могут переопределить имена ядра (reserveToolNames)
  const plugin = pluginTools().find((t) => t.name === name)
  if (plugin) {
    try {
      return finishResult(name, args, await pluginRunTool(name, args) ?? '')
    } catch (err) {
      return `Ошибка инструмента ${name}: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  // инструмент сервера MCP: вызов уходит программе или адресу сервера
  if (isMcpTool(name)) {
    try {
      return finishResult(name, args, await runMcpTool(name, args, signal, ctx))
    } catch (err) {
      return `Ошибка инструмента ${name}: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) return `Неизвестный инструмент: ${name}`
  if (LOOK_FIRST.has(name)) {
    const stale = lookAfterPause()
    if (stale) return stale
  }
  // после команды, клика или клавиш могут открыться окна: их Дипи потом закрывает без вопроса
  const opens = OPENS_WINDOWS.has(name)
  if (opens) noteDeepeAction()
  try {
    return finishResult(name, args, await tool.run(args, signal, ctx))
  } catch (err) {
    return `Ошибка инструмента ${name}: ${err instanceof Error ? err.message : String(err)}`
  } finally {
    // долгая команда (сборка, установка) открывает окно в конце: отсчёт и от её завершения
    if (opens) noteDeepeAction()
    // вид изменённых файлов после вызова: перед откатом его сверяют с файлами на диске
    await sealChanges(ctx?.sessionId).catch((err) => console.error('[checkpoints] seal failed', err))
  }
}

// плагины не могут переопределить инструменты ядра
reserveToolNames([...TOOLS.map((t) => t.name), ...experienceToolNames])
