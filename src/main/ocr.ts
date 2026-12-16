/**
 * Распознавание текста на картинке (OCR) для инструмента screen_text.
 *
 * Движок: Windows.Media.Ocr, встроенный в Windows 10 и 11. Его WinRT-классы доступны из Windows PowerShell 5.1
 * (powershell.exe): скрипт ниже декодирует картинку, распознаёт её и печатает JSON. helper пересобирать не нужно,
 * новых зависимостей нет. В PowerShell 7 (pwsh) проекции WinRT нет, поэтому только powershell.exe.
 *
 * Для проверок на Linux DEEPE_FAKE_OCR указывает на скрипт с тем же интерфейсом (scripts/fake-ocr.js):
 * картинка в файле DEEPE_OCR_IMAGE, язык в DEEPE_OCR_LANG, ответ JSON в stdout.
 *
 * Здесь же чистые функции: разбор ответа, пересчёт рамок в пиксели снимка, деление строки на надписи, поиск.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Слово и его рамка: в пикселях картинки после recognizeText, в пикселях снимка после toShot. */
export interface OcrWord {
  text: string
  x: number
  y: number
  width: number
  height: number
}

/** Распознанная страница: строки по порядку чтения, в строке слова слева направо. */
export interface OcrPage {
  language: string
  lines: OcrWord[][]
}

export type OcrErrorCode = 'platform' | 'nolang' | 'badlang' | 'toolarge' | 'exception' | 'output'

export interface OcrFailure {
  code: OcrErrorCode
  message: string
  /** языки распознавания, установленные в Windows */
  available: string[]
  /** для toolarge: наибольшая сторона картинки, которую принимает движок */
  max: number
}

export type OcrOutcome = { ok: true; page: OcrPage } | ({ ok: false } & OcrFailure)

/** Код языка от модели: ru, en, en-US, zh-Hans-CN. Попадает в переменную окружения, не в текст скрипта. */
export const OCR_LANG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/

/**
 * Скрипт для Windows PowerShell 5.1. JSON собирается вручную: ConvertTo-Json в 5.1 портит вложенные массивы,
 * а все символы вне ASCII идут как \uXXXX, поэтому кодовая страница консоли не важна. Числа целые: без десятичной
 * запятой русской локали.
 */
const OCR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Q([string]$s) {
  $b = New-Object System.Text.StringBuilder
  [void]$b.Append('"')
  foreach ($c in $s.ToCharArray()) {
    $n = [int]$c
    if ($n -eq 34 -or $n -eq 92) { [void]$b.Append('\').Append($c) }
    elseif ($n -lt 32 -or $n -gt 126) { [void]$b.Append('\u').Append($n.ToString('x4')) }
    else { [void]$b.Append($c) }
  }
  [void]$b.Append('"')
  return $b.ToString()
}
function Langs {
  $tags = @(foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) { Q $l.LanguageTag })
  return '[' + ($tags -join ',') + ']'
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
  } | Select-Object -First 1
  function Await($op, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(20000)) { throw 'OCR timeout' }
    return $task.Result
  }
  $want = [string]$env:DEEPE_OCR_LANG
  if ($want) {
    $tag = $null
    foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
      if (-not $tag -and ($l.LanguageTag -eq $want -or $l.LanguageTag -like ($want + '-*'))) { $tag = $l.LanguageTag }
    }
    if (-not $tag) { [Console]::Out.Write('{"error":"badlang","available":' + (Langs) + '}'); exit 0 }
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($tag))
  } else {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if ($null -eq $engine) { [Console]::Out.Write('{"error":"nolang","available":' + (Langs) + '}'); exit 0 }
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:DEEPE_OCR_IMAGE)) ([Windows.Storage.StorageFile])
  if ($env:DEEPE_OCR_PAGE) {
    [void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
    [void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    $page = $pdf.GetPage([uint32]([int]$env:DEEPE_OCR_PAGE - 1))
    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $opts = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
    $scale = 2400.0 / [Math]::Max([double]$page.Size.Width, [double]$page.Size.Height)
    $opts.DestinationWidth = [uint32][Math]::Max(1.0, $page.Size.Width * $scale)
    $opts.DestinationHeight = [uint32][Math]::Max(1.0, $page.Size.Height * $scale)
    $action = $page.RenderToStreamAsync($stream, $opts)
    # PowerShell 5.1 возвращает __ComObject. Передаём его нужной перегрузке без явного приведения.
    $asAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and -not $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.FullName -eq 'Windows.Foundation.IAsyncAction'
    } | Select-Object -First 1
    $job = $asAction.Invoke($null, @($action))
    if (-not $job.Wait(20000)) { throw 'PDF timeout' }
    if ($page -is [System.IDisposable]) { $page.Dispose() }
    $stream.Seek(0)
  } else {
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  }
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $max = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  if ($bitmap.PixelWidth -gt $max -or $bitmap.PixelHeight -gt $max) {
    [Console]::Out.Write('{"error":"toolarge","max":' + $max + '}'); exit 0
  }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $out = New-Object System.Text.StringBuilder
  [void]$out.Append('{"lang":').Append((Q $engine.RecognizerLanguage.LanguageTag)).Append(',"lines":[')
  $i = 0
  foreach ($line in $result.Lines) {
    if ($i -gt 0) { [void]$out.Append(',') }
    $i++
    [void]$out.Append('[')
    $j = 0
    foreach ($word in $line.Words) {
      if ($j -gt 0) { [void]$out.Append(',') }
      $j++
      $r = $word.BoundingRect
      [void]$out.Append('[').Append((Q $word.Text))
      foreach ($v in @($r.X, $r.Y, $r.Width, $r.Height)) { [void]$out.Append(',').Append([int][Math]::Round($v)) }
      [void]$out.Append(']')
    }
    [void]$out.Append(']')
  }
  [void]$out.Append(']}')
  [Console]::Out.Write($out.ToString())
} catch {
  [Console]::Out.Write('{"error":"exception","message":' + (Q $_.Exception.GetBaseException().Message) + '}')
}
`

/** Скрипт для проверок на Linux вместо PowerShell (scripts/fake-ocr.js). */
function fakeOcr(): string | null {
  const path = process.env['DEEPE_FAKE_OCR']
  return path && existsSync(path) ? path : null
}

/** Есть ли распознавание на этом компьютере: Windows или поддельный движок проверок. */
export function ocrAvailable(): boolean {
  return process.platform === 'win32' || fakeOcr() !== null
}

function failure(code: OcrErrorCode, message = '', available: string[] = [], max = 0): { ok: false } & OcrFailure {
  return { ok: false, code, message, available, max }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asWord(raw: unknown): OcrWord | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null
  const [text, x, y, width, height] = raw as unknown[]
  if (typeof text !== 'string' || !text.trim()) return null
  const nums = [x, y, width, height]
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return { text, x: Number(x), y: Number(y), width: Math.max(1, Number(width)), height: Math.max(1, Number(height)) }
}

/** Ответ скрипта (JSON в stdout) → страница или ошибка. */
export function parseOcrOutput(stdout: string): OcrOutcome {
  let data: unknown
  try {
    data = JSON.parse(stdout.trim())
  } catch {
    return failure('output', stdout.trim().slice(0, 300) || 'пустой ответ')
  }
  if (!isRecord(data)) return failure('output', stdout.trim().slice(0, 300))
  const available = Array.isArray(data.available) ? data.available.filter((l): l is string => typeof l === 'string') : []
  if (typeof data.error === 'string') {
    const code: OcrErrorCode = ['nolang', 'badlang', 'toolarge', 'exception'].includes(data.error) ? (data.error as OcrErrorCode) : 'output'
    const max = typeof data.max === 'number' && Number.isFinite(data.max) ? data.max : 0
    return failure(code, typeof data.message === 'string' ? data.message : '', available, max)
  }
  if (!Array.isArray(data.lines)) return failure('output', stdout.trim().slice(0, 300))
  const lines: OcrWord[][] = []
  for (const rawLine of data.lines) {
    if (!Array.isArray(rawLine)) continue
    const words = rawLine.map(asWord).filter((w): w is OcrWord => w !== null)
    if (words.length) lines.push(words)
  }
  return { ok: true, page: { language: typeof data.lang === 'string' ? data.lang : '', lines } }
}

/**
 * Распознать картинку (JPEG или PNG). size: её размер в пикселях, его видит поддельный движок проверок.
 * lang: код языка или пусто (язык из профиля Windows). Картинка пишется во временный файл и удаляется.
 */
export async function recognizeText(image: Buffer, size: { width: number; height: number }, lang: string, signal?: AbortSignal, pdfPage?: number): Promise<OcrOutcome> {
  const fake = fakeOcr()
  if (process.platform !== 'win32' && !fake) return failure('platform')
  const file = join(tmpdir(), `deepe-ocr-${randomUUID()}.${pdfPage ? 'pdf' : 'jpg'}`)
  await fs.writeFile(file, image)
  const env: NodeJS.ProcessEnv = { ...process.env, DEEPE_OCR_IMAGE: file, DEEPE_OCR_LANG: lang, DEEPE_OCR_SIZE: `${size.width}x${size.height}` }
  env.DEEPE_OCR_PAGE = pdfPage ? String(pdfPage) : ''
  const [command, args]: [string, string[]] = fake
    ? [process.execPath, [fake]]
    : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(OCR_SCRIPT, 'utf16le').toString('base64')]]
  if (fake) env['ELECTRON_RUN_AS_NODE'] = '1'
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(command, args, { env, windowsHide: true, timeout: 45_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', signal }, (err, out) => {
        if (err) reject(err)
        else resolve(out)
      })
    })
    return parseOcrOutput(stdout)
  } catch (err) {
    if (signal?.aborted) return failure('exception', 'остановлено')
    return failure('exception', err instanceof Error ? err.message.split('\n')[0] : String(err))
  } finally {
    await fs.unlink(file).catch(() => undefined)
  }
}

/** Прямоугольник в пикселях. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** Рамки слов из пикселей картинки в пиксели снимка: картинка снята с области region снимка в размере image. */
export function toShot(page: OcrPage, region: Box, image: { width: number; height: number }): OcrPage {
  const kx = region.width / image.width
  const ky = region.height / image.height
  return {
    language: page.language,
    lines: page.lines.map((line) =>
      line.map((w) => ({ text: w.text, x: region.x + w.x * kx, y: region.y + w.y * ky, width: w.width * kx, height: w.height * ky }))
    )
  }
}

function center(box: Box): { x: number; y: number } {
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
}

function union(words: OcrWord[]): Box {
  const x1 = Math.min(...words.map((w) => w.x))
  const y1 = Math.min(...words.map((w) => w.y))
  const x2 = Math.max(...words.map((w) => w.x + w.width))
  const y2 = Math.max(...words.map((w) => w.y + w.height))
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

/** Слова, чей центр внутри одного из прямоугольников (окна Дипи), убираются. dropped: сколько слов убрано. */
export function withoutAreas(page: OcrPage, areas: Box[]): { page: OcrPage; dropped: number } {
  if (!areas.length) return { page, dropped: 0 }
  let dropped = 0
  const lines = page.lines
    .map((line) =>
      line.filter((w) => {
        const c = center(w)
        const inside = areas.some((a) => c.x >= a.x && c.x < a.x + a.width && c.y >= a.y && c.y < a.y + a.height)
        if (inside) dropped += 1
        return !inside
      })
    )
    .filter((line) => line.length > 0)
  return { page: { language: page.language, lines }, dropped }
}

/**
 * Промежуток между словами больше высоты строки: это уже другая надпись (пункты меню, колонки таблицы).
 * Обычный пробел в тексте втрое меньше высоты строки.
 */
const SPLIT_GAP = 1

/** Строка OCR → надписи: соседние слова без большого промежутка. */
export function lineSegments(line: OcrWord[]): OcrWord[][] {
  const words = [...line].sort((a, b) => a.x - b.x)
  const height = Math.max(...words.map((w) => w.height))
  const out: OcrWord[][] = []
  for (const w of words) {
    const last = out[out.length - 1]
    const prev = last?.[last.length - 1]
    if (last && prev && w.x - (prev.x + prev.width) <= height * SPLIT_GAP) last.push(w)
    else out.push([w])
  }
  return out
}

/**
 * Строка ответа: надписи строки с центром и размером, «(25, 18) 40×22 Файл | (80, 18) 52×22 Правка».
 * Размер нужен, чтобы отличить поле ввода (широкое, высотой в строку шрифта) от подписи или превью списка.
 */
export function formatLine(line: OcrWord[]): string {
  return lineSegments(line)
    .map((seg) => {
      const box = union(seg)
      const c = center(box)
      return `(${c.x}, ${c.y}) ${Math.round(box.width)}×${Math.round(box.height)} ${seg.map((w) => w.text).join(' ')}`
    })
    .join(' | ')
}

/** Сравнение без регистра, ё как е, пробелы схлопнуты. */
export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()
}

export interface OcrMatch {
  /** центр найденных слов в пикселях снимка */
  x: number
  y: number
  /** размер найденной надписи в пикселях снимка: поле ввода широкое, превью списка узкое */
  width: number
  height: number
  /** найденные слова как распознаны */
  text: string
  /** вся строка OCR, где нашлось */
  line: string
}

/** Все места, где в строке есть needle. Найденный кусок может начинаться и кончаться внутри слова. */
export function findText(page: OcrPage, needle: string): OcrMatch[] {
  const want = normalizeText(needle)
  if (!want) return []
  const out: OcrMatch[] = []
  for (const line of page.lines) {
    const words = [...line].sort((a, b) => a.x - b.x)
    const parts = words.map((w) => normalizeText(w.text))
    const starts: number[] = []
    let text = ''
    for (const part of parts) {
      if (text) text += ' '
      starts.push(text.length)
      text += part
    }
    for (let at = text.indexOf(want); at !== -1; at = text.indexOf(want, at + Math.max(1, want.length))) {
      const end = at + want.length
      const hit = words.filter((_, i) => starts[i] < end && starts[i] + parts[i].length > at)
      if (!hit.length) continue
      const box = union(hit)
      const c = center(box)
      out.push({
        x: c.x,
        y: c.y,
        width: Math.round(box.width),
        height: Math.round(box.height),
        text: hit.map((w) => w.text).join(' '),
        line: words.map((w) => w.text).join(' ')
      })
    }
  }
  return out
}
