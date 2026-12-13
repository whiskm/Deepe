/**
 * Поиск файлов для file_search: по имени (шаблон вида *.ts, src/**\/*.md, или часть имени) и по тексту внутри.
 *
 * Обход идёт без ссылок и junction (не уходит за пределы папки), пропускает служебные папки
 * (.git, node_modules…), двоичные и слишком большие файлы. Работает в отдельном потоке
 * (fileSearchWorker.ts): регулярное выражение модели не может повесить главный процесс.
 *
 * Модуль без Electron: проверяется юнит-тестами (scripts/check-files.cjs).
 */
import { promises as fs, type Dirent } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { decodeText, looksBinary, splitLines } from './fileEdit'

export interface SearchOptions {
  root: string
  /** шаблон имени: *, ?, **, {a,b}, [abc]; без них ищется часть имени */
  name?: string
  /** текст или регулярное выражение для поиска внутри файлов */
  text?: string
  regex?: boolean
  caseSensitive?: boolean
  /** строк вокруг совпадения, 0..5 */
  context?: number
  /** пропустить первые N результатов (страница) */
  offset?: number
  /** результатов на страницу: файлов без text, совпадений с text */
  limit?: number
  /** пределы обхода */
  maxEntries?: number
  timeMs?: number
}

export interface FileHit {
  /** путь от root с разделителями / */
  path: string
  dir: boolean
  size: number
  mtime: number
}

export interface LineHit {
  line: number
  text: string
  /** строки вокруг: номер и текст */
  before: Array<[number, string]>
  after: Array<[number, string]>
}

export interface TextHit {
  path: string
  lines: LineHit[]
}

export interface SearchReport {
  files: FileHit[]
  texts: TextHit[]
  /** всего найдено (до offset и limit); при поиске текста не больше offset + limit */
  total: number
  /** поиск текста: совпадений больше, чем offset + limit */
  more?: boolean
  /** просмотрено файлов и папок */
  scanned: number
  /** обход остановлен пределом: why */
  stopped?: 'entries' | 'time'
  /** файлов пропущено при поиске текста: двоичные, большие, нечитаемые */
  skipped: number
  error?: string
}

/** Папки, где почти никогда нет нужного: зависимости, сборка, служебные папки систем. */
export const SKIP_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache', '.gradle',
  '.idea', '.vs', 'bower_components', '$recycle.bin', 'system volume information'
])

/** Текст ищется в файлах не больше этого: логи и дампы больше почти всегда не то. */
export const TEXT_MAX_BYTES = 4 * 1024 * 1024

const LINE_SHOW = 300

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Шаблон имени в регулярное выражение. Без символов шаблона: часть имени. */
export function globToRegex(pattern: string): { re: RegExp; byPath: boolean } {
  const p = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!/[*?[{]/.test(p)) return { re: new RegExp(escapeRegex(p), 'i'), byPath: p.includes('/') }
  let out = ''
  for (let i = 0; i < p.length; i++) {
    const c = p[i] as string
    if (c === '*') {
      if (p[i + 1] === '*') {
        // **/ : ноль или больше папок; ** в конце: всё
        if (p[i + 2] === '/') {
          out += '(?:[^/]*/)*'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else out += '[^/]*'
    } else if (c === '?') out += '[^/]'
    else if (c === '{') {
      const end = p.indexOf('}', i)
      if (end === -1) out += '\\{'
      else {
        out += `(?:${p
          .slice(i + 1, end)
          .split(',')
          .map((alt) => escapeRegex(alt))
          .join('|')})`
        i = end
      }
    } else if (c === '[') {
      const end = p.indexOf(']', i + 1)
      if (end === -1) out += '\\['
      else {
        const body = p.slice(i + 1, end).replace(/\\/g, '\\\\')
        out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
        i = end
      }
    } else out += escapeRegex(c)
  }
  return { re: new RegExp(`^${out}$`, 'i'), byPath: p.includes('/') }
}

/** Регулярное выражение для текста. Ошибка в выражении модели возвращается строкой. */
export function textMatcher(text: string, regex: boolean, caseSensitive: boolean): RegExp | string {
  try {
    return new RegExp(regex ? text : escapeRegex(text), caseSensitive ? '' : 'i')
  } catch (e) {
    return `Ошибка в регулярном выражении: ${e instanceof Error ? e.message : String(e)}`
  }
}

/** Длинная строка показывается куском вокруг совпадения. */
function showLine(line: string, re: RegExp | null): string {
  const clean = line.replace(/\r$/, '')
  if (clean.length <= LINE_SHOW) return clean
  const at = re ? Math.max(0, clean.search(re)) : 0
  const from = Math.max(0, at - 100)
  const piece = clean.slice(from, from + LINE_SHOW)
  return `${from > 0 ? '…' : ''}${piece}${from + LINE_SHOW < clean.length ? '…' : ''}`
}

/** Совпадения в тексте файла: номера строк и строки вокруг. */
export function matchLines(text: string, re: RegExp, context: number, max: number): LineHit[] {
  const lines = splitLines(text)
  const out: LineHit[] = []
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const line = lines[i] ?? ''
    // очень длинные строки проверяются по началу: сжатый код в одну строку не тормозит поиск
    if (!re.test(line.length > 20000 ? line.slice(0, 20000) : line)) continue
    const before: Array<[number, string]> = []
    const after: Array<[number, string]> = []
    for (let k = Math.max(0, i - context); k < i; k++) before.push([k + 1, showLine(lines[k] ?? '', null)])
    for (let k = i + 1; k <= Math.min(lines.length - 1, i + context); k++) after.push([k + 1, showLine(lines[k] ?? '', null)])
    out.push({ line: i + 1, text: showLine(line, re), before, after })
  }
  return out
}

function toSlash(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/')
}

/**
 * Обойти папку и найти файлы. cancelled проверяется между файлами: «Остановить» и предел времени.
 * Результаты по имени отсортированы от новых к старым, по тексту в порядке обхода (папки по алфавиту).
 */
export async function searchFiles(opts: SearchOptions, cancelled: () => boolean = () => false): Promise<SearchReport> {
  const report: SearchReport = { files: [], texts: [], total: 0, scanned: 0, skipped: 0 }
  const name = opts.name?.trim() ? globToRegex(opts.name) : null
  const text = opts.text ?? ''
  let re: RegExp | null = null
  if (text !== '') {
    const m = textMatcher(text, Boolean(opts.regex), Boolean(opts.caseSensitive))
    if (typeof m === 'string') return { ...report, error: m }
    re = m
  }
  const context = Math.min(5, Math.max(0, Math.floor(opts.context ?? 0)))
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  const limit = Math.max(1, Math.floor(opts.limit ?? (re ? 100 : 200)))
  const maxEntries = opts.maxEntries ?? 100000
  const deadline = Date.now() + (opts.timeMs ?? 15000)
  const wanted = offset + limit
  let lineHits = 0

  const matchesName = (rel: string, base: string): boolean => (name ? name.re.test(name.byPath ? rel : base) : true)

  const queue: string[] = [opts.root]
  while (queue.length > 0) {
    const dir = queue.shift() as string
    let entries: Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      if (dir === opts.root) return { ...report, error: `Папку не открыть: ${opts.root}` }
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const subdirs: string[] = []
    for (const entry of entries) {
      if (cancelled()) {
        report.stopped = 'time'
        return finish(report, offset, limit, Boolean(re))
      }
      if (report.scanned >= maxEntries) {
        report.stopped = 'entries'
        return finish(report, offset, limit, Boolean(re))
      }
      if (Date.now() > deadline) {
        report.stopped = 'time'
        return finish(report, offset, limit, Boolean(re))
      }
      report.scanned += 1
      // ссылки и junction не обходим: они ведут за пределы разрешённой папки
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      const rel = toSlash(relative(opts.root, full))
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue
        subdirs.push(full)
        if (!re && matchesName(rel, entry.name)) {
          report.total += 1
          report.files.push({ path: rel, dir: true, size: 0, mtime: await mtimeOf(full) })
        }
        continue
      }
      if (!entry.isFile() || !matchesName(rel, entry.name)) continue
      if (!re) {
        report.total += 1
        let size = 0
        let mtime = 0
        try {
          const st = await fs.stat(full)
          size = st.size
          mtime = st.mtimeMs
        } catch {
          /* файл исчез во время обхода */
        }
        report.files.push({ path: rel, dir: false, size, mtime })
        continue
      }
      let buffer: Buffer
      try {
        const st = await fs.stat(full)
        if (st.size > TEXT_MAX_BYTES) {
          report.skipped += 1
          continue
        }
        buffer = await fs.readFile(full)
      } catch {
        report.skipped += 1
        continue
      }
      if (looksBinary(buffer)) {
        report.skipped += 1
        continue
      }
      // на одно совпадение больше страницы: так видно, что есть следующая
      const hits = matchLines(decodeText(buffer).text, re, context, wanted + 1 - lineHits)
      if (hits.length === 0) continue
      lineHits += hits.length
      if (lineHits > wanted) {
        hits.pop()
        if (hits.length > 0) report.texts.push({ path: rel, lines: hits })
        report.total = wanted
        report.more = true
        return finish(report, offset, limit, true)
      }
      report.total = lineHits
      report.texts.push({ path: rel, lines: hits })
    }
    queue.push(...subdirs)
  }
  return finish(report, offset, limit, Boolean(re))
}

async function mtimeOf(path: string): Promise<number> {
  try {
    return (await fs.stat(path)).mtimeMs
  } catch {
    return 0
  }
}

/** Страница результатов: offset и limit по файлам (имя) или по строкам (текст). */
function finish(report: SearchReport, offset: number, limit: number, byText: boolean): SearchReport {
  if (!byText) {
    report.files.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
    report.files = report.files.slice(offset, offset + limit)
    return report
  }
  let skip = offset
  let left = limit
  const page: TextHit[] = []
  for (const file of report.texts) {
    if (left <= 0) break
    let lines = file.lines
    if (skip > 0) {
      const drop = Math.min(skip, lines.length)
      lines = lines.slice(drop)
      skip -= drop
    }
    if (lines.length === 0) continue
    page.push({ path: file.path, lines: lines.slice(0, left) })
    left -= Math.min(left, lines.length)
  }
  report.texts = page
  return report
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`
}

function dateText(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** Ответ file_search для модели: пути от папки поиска, строки с номерами, что делать дальше. */
export function formatSearch(report: SearchReport, opts: SearchOptions): string {
  if (report.error) return report.error
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  const what: string[] = []
  if (opts.name?.trim()) what.push(`имя «${opts.name.trim()}»`)
  if (opts.text) what.push(`${opts.regex ? 'выражение' : 'текст'} «${opts.text}»`)
  const head = `Папка ${opts.root} · ${what.join(', ')}`
  const out: string[] = []
  if (!opts.text) {
    if (report.total === 0) out.push(`${head}: ничего не найдено.`)
    else {
      const last = offset + report.files.length
      out.push(`${head}: найдено ${report.total}, показаны ${offset + 1}-${last}, сначала новые.`)
      for (const f of report.files) out.push(f.dir ? `[папка] ${f.path}` : `${f.path} · ${sizeText(f.size)} · ${dateText(f.mtime)}`)
      if (last < report.total) out.push(`Есть ещё ${report.total - last}: следующая страница offset ${last}.`)
    }
    if (report.total === 0) out.push('Без * ищется часть имени, «*.txt» ищет по расширению, «src/**/*.ts» по пути.')
  } else {
    const shown = report.texts.reduce((n, t) => n + t.lines.length, 0)
    if (report.total === 0) out.push(`${head}: ничего не найдено.`)
    else {
      const files = report.texts.length
      out.push(`${head}: совпадений ${report.more ? `больше ${offset + shown}` : report.total}, показаны ${offset + 1}-${offset + shown} в ${files} ${files === 1 ? 'файле' : 'файлах'}.`)
      for (const t of report.texts) {
        out.push(t.path)
        for (const hit of t.lines) {
          for (const [n, line] of hit.before) out.push(`  ${n}-${line}`)
          out.push(`  ${hit.line}:${hit.text}`)
          for (const [n, line] of hit.after) out.push(`  ${n}-${line}`)
        }
      }
      if (report.more) out.push(`Есть ещё совпадения: следующая страница offset ${offset + shown}.`)
    }
    if (report.skipped > 0) out.push(`Пропущено файлов: ${report.skipped} (двоичные, больше 4 МБ или нечитаемые).`)
  }
  if (report.stopped) {
    const why = report.stopped === 'time' ? 'по времени' : 'по числу файлов'
    out.push(`Обход остановлен ${why}: просмотрено ${report.scanned}. Результат неполный: укажи папку глубже или шаблон name.`)
  }
  return out.join('\n')
}
