/**
 * Текстовые файлы для read_file и edit_file: кодировка, переводы строк, номера строк и точные замены.
 *
 * Файл пишется обратно в той же кодировке и с теми же переводами строк, что были: правка одной строки
 * не превращает файл в windows-1251 из UTF-8 и не меняет CRLF на LF во всём файле.
 *
 * Модуль без Electron: проверяется юнит-тестами (scripts/check-files.cjs).
 */
import { plural } from '../shared/plural'

export type TextEncoding = 'utf8' | 'utf8-bom' | 'utf16le' | 'utf16be' | 'windows-1251'

export interface DecodedText {
  /** текст с переводами строк \n: CRLF файла сведён к \n, если в файле только CRLF */
  text: string
  encoding: TextEncoding
  /** перевод строк в файле: crlf, если все переводы CRLF; иначе текст хранится как есть */
  eol: 'crlf' | 'lf'
}

/** Байты не текст: NUL в начале файла без метки UTF-16. */
export function looksBinary(buffer: Buffer): boolean {
  if (bomOf(buffer)) return false
  return buffer.subarray(0, 8000).includes(0)
}

function bomOf(buffer: Buffer): TextEncoding | null {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return 'utf8-bom'
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return 'utf16le'
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return 'utf16be'
  return null
}

function swapBytes(buffer: Buffer): Buffer {
  const out = Buffer.from(buffer.subarray(0, buffer.length - (buffer.length % 2)))
  out.swap16()
  return out
}

/** Прочитать байты файла как текст: метка BOM, затем UTF-8, иначе windows-1251 (русская Windows). */
export function decodeText(buffer: Buffer): DecodedText {
  const bom = bomOf(buffer)
  let text: string
  let encoding: TextEncoding
  if (bom === 'utf8-bom') {
    text = buffer.subarray(3).toString('utf8')
    encoding = bom
  } else if (bom === 'utf16le') {
    text = buffer.subarray(2).toString('utf16le')
    encoding = bom
  } else if (bom === 'utf16be') {
    text = swapBytes(buffer.subarray(2)).toString('utf16le')
    encoding = bom
  } else {
    text = buffer.toString('utf8')
    encoding = 'utf8'
    if (text.includes('�')) {
      text = new TextDecoder('windows-1251').decode(buffer)
      encoding = 'windows-1251'
    }
  }
  const crlf = text.includes('\r\n') && !/(^|[^\r])\n/.test(text)
  return { text: crlf ? text.replace(/\r\n/g, '\n') : text, encoding, eol: crlf ? 'crlf' : 'lf' }
}

let cp1251: Map<string, number> | null = null

/** Таблица символ → байт для windows-1251: из декодера, своего кодировщика у Node нет. */
function cp1251Table(): Map<string, number> {
  if (cp1251) return cp1251
  const table = new Map<string, number>()
  const decoder = new TextDecoder('windows-1251')
  for (let b = 0x80; b <= 0xff; b++) {
    const ch = decoder.decode(Uint8Array.of(b))
    if (ch !== '�') table.set(ch, b)
  }
  cp1251 = table
  return table
}

/** Текст обратно в байты той же кодировки. Ошибка: символ, которого в windows-1251 нет. */
export function encodeText(decoded: Pick<DecodedText, 'encoding' | 'eol'>, text: string): Buffer | { error: string } {
  const body = decoded.eol === 'crlf' ? text.replace(/\r?\n/g, '\r\n') : text
  switch (decoded.encoding) {
    case 'utf8':
      return Buffer.from(body, 'utf8')
    case 'utf8-bom':
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')])
    case 'utf16le':
      return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')])
    case 'utf16be':
      return Buffer.concat([Buffer.from([0xfe, 0xff]), swapBytes(Buffer.from(body, 'utf16le'))])
    case 'windows-1251': {
      const table = cp1251Table()
      const out = Buffer.alloc(body.length)
      let n = 0
      for (const ch of body) {
        const code = ch.codePointAt(0) ?? 0
        if (code < 0x80) out[n++] = code
        else {
          const byte = table.get(ch)
          if (byte === undefined) return { error: `символ «${ch}» нельзя записать в кодировке файла windows-1251` }
          out[n++] = byte
        }
      }
      return out.subarray(0, n)
    }
  }
}

export function encodingLabel(encoding: TextEncoding): string {
  return { utf8: 'UTF-8', 'utf8-bom': 'UTF-8 с BOM', utf16le: 'UTF-16 LE', utf16be: 'UTF-16 BE', 'windows-1251': 'windows-1251' }[encoding]
}

/** Строки текста: последний перевод строки не даёт пустой строки в конце. */
export function splitLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Длинная строка (сжатый .js, база в одну строку) обрезается, чтобы не съесть весь ответ. */
const LINE_CUT = 2000

/** Строка с номером: номер, табуляция, текст. Ширина номера по самому большому номеру. */
export function numberedLine(n: number, line: string, width: number): string {
  const text = line.length > LINE_CUT ? `${line.slice(0, LINE_CUT)}… (+${line.length - LINE_CUT} символов)` : line
  return `${String(n).padStart(width)}\t${text.replace(/\r$/, '')}`
}

export interface LineRange {
  /** текст строк с номерами */
  text: string
  /** первая и последняя показанные строки, с 1 */
  from: number
  to: number
  total: number
}

/**
 * Строки from..from+count-1 с номерами, не длиннее maxChars: лишние строки с конца отбрасываются целиком.
 * from меньше 1 считается 1, from за концом файла даёт пустой текст.
 */
export function lineRange(text: string, from: number, count: number, maxChars: number): LineRange {
  const lines = splitLines(text)
  const total = text === '' ? 0 : lines.length
  const start = Math.max(1, Math.floor(from))
  const end = Math.min(total, start + Math.max(1, Math.floor(count)) - 1)
  const width = String(Math.max(end, 1)).length
  const out: string[] = []
  let size = 0
  let last = start - 1
  for (let n = start; n <= end; n++) {
    const row = numberedLine(n, lines[n - 1] ?? '', width)
    if (out.length > 0 && size + row.length + 1 > maxChars) break
    out.push(row)
    size += row.length + 1
    last = n
  }
  return { text: out.join('\n'), from: start, to: last, total }
}

/** Номер строки, на которой стоит символ index (с 1). */
export function lineAt(text: string, index: number): number {
  let n = 1
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) n += 1
  return n
}

export interface Edit {
  old: string
  new: string
  /** заменить все вхождения; иначе фрагмент должен встречаться ровно один раз */
  all?: boolean
}

export interface EditDone {
  text: string
  /** сколько замен сделано по каждой правке */
  counts: number[]
  /** строки результата, где стоит новый текст: [первая, последняя] для каждой замены */
  spans: Array<[number, number]>
}

/** Модель скопировала вывод read_file вместе с номерами: каждая строка начинается с «число табуляция». */
function hasLineNumbers(fragment: string): boolean {
  const lines = fragment.split('\n').filter((l) => l.trim() !== '')
  return lines.length > 0 && lines.every((l) => /^\s*\d+\t/.test(l))
}

function squash(line: string): string {
  return line.trim().replace(/\s+/g, ' ')
}

/**
 * Подсказка, почему фрагмент не найден: то же место с другими пробелами или отступами,
 * или первая строка фрагмента. Строки файла даются с номерами, их можно скопировать точно.
 */
export function missHint(text: string, fragment: string): string {
  if (hasLineNumbers(fragment)) {
    return 'В old_text попали номера строк из ответа read_file. Убери в начале каждой строки номер и табуляцию после него.'
  }
  const lines = splitLines(text)
  const want = splitLines(fragment.replace(/\r\n/g, '\n')).map(squash)
  while (want.length > 0 && want[0] === '') want.shift()
  while (want.length > 0 && want[want.length - 1] === '') want.pop()
  if (want.length === 0) return 'Фрагмент пустой.'
  const width = String(lines.length).length
  const show = (from: number, count: number): string =>
    lines
      .slice(from, from + count)
      .map((l, i) => numberedLine(from + i + 1, l, width))
      .join('\n')
  const similar: number[] = []
  for (let i = 0; i + want.length <= lines.length && similar.length < 3; i++) {
    if (want.every((w, k) => squash(lines[i + k] ?? '') === w)) similar.push(i)
  }
  if (similar.length === 1) {
    const at = similar[0] ?? 0
    return (
      `Точного совпадения нет. В строках ${at + 1}-${at + want.length} тот же текст с другими пробелами или отступами. ` +
      `Скопируй его точно, без номера и табуляции в начале строк:\n${show(at, Math.min(want.length, 30))}`
    )
  }
  if (similar.length > 1) {
    return `Точного совпадения нет. С другими пробелами этот текст есть в строках ${similar.map((i) => i + 1).join(', ')}. Прочитай нужное место read_file с offset и limit.`
  }
  const first = want[0] ?? ''
  const hits: number[] = []
  for (let i = 0; i < lines.length && hits.length < 5; i++) if (squash(lines[i] ?? '').includes(first)) hits.push(i)
  if (hits.length > 0 && first.length >= 4) {
    const at = hits[0] ?? 0
    const where = hits.length > 1 ? `строках ${hits.map((i) => i + 1).join(', ')}` : `строке ${at + 1}`
    return (
      `Точного совпадения нет. Первая строка фрагмента есть в ${where}, дальше текст в файле другой. ` +
      `Строки файла с ${at + 1}:\n${show(at, Math.min(want.length + 2, 30))}`
    )
  }
  return 'Фрагмент в файле не найден. Прочитай нужное место read_file с offset и limit и скопируй текст точно.'
}

function occurrences(text: string, fragment: string): number[] {
  const out: number[] = []
  for (let i = text.indexOf(fragment); i !== -1; i = text.indexOf(fragment, i + fragment.length)) out.push(i)
  return out
}

/**
 * Применить правки по порядку: каждая ищет свой фрагмент в результате предыдущих.
 * Все или ни одной: при первой ошибке текст не меняется. eol: crlf у файла, тогда \r\n во фрагментах сводится к \n.
 */
export function applyEdits(text: string, edits: Edit[], eol: 'crlf' | 'lf'): EditDone | { error: string } {
  if (edits.length === 0) return { error: 'Нет правок: укажи old_text и new_text.' }
  let current = text
  const counts: number[] = []
  const placed: Array<{ edit: number; index: number; length: number }> = []
  for (let e = 0; e < edits.length; e++) {
    const edit = edits[e] as Edit
    const label = edits.length > 1 ? `Правка ${e + 1}: ` : ''
    const fit = (s: string): string => (eol === 'crlf' ? s.replace(/\r\n/g, '\n') : s)
    const oldText = fit(String(edit.old ?? ''))
    const newText = fit(String(edit.new ?? ''))
    if (oldText === '') return { error: `${label}old_text пустой. Новый файл создаёт write_file, текст в конец дописывает write_file с append.` }
    if (oldText === newText) return { error: `${label}old_text и new_text одинаковые, менять нечего.` }
    const found = occurrences(current, oldText)
    if (found.length === 0) return { error: `${label}${missHint(current, oldText)}` }
    if (found.length > 1 && !edit.all) {
      const at = found.slice(0, 10).map((i) => lineAt(current, i))
      return {
        error:
          `${label}Фрагмент встречается ${plural(found.length, 'раз', 'раза', 'раз')} (строки ${at.join(', ')}${found.length > 10 ? ', …' : ''}). ` +
          'Добавь в old_text соседние строки, чтобы он стал единственным, или поставь replace_all: true, если менять нужно все.'
      }
    }
    // сдвиг уже сделанных замен: новая правка могла встать перед ними
    let shift = 0
    let rebuilt = ''
    let from = 0
    const mine: Array<{ index: number; length: number }> = []
    for (const at of found) {
      rebuilt += current.slice(from, at) + newText
      mine.push({ index: at + shift, length: newText.length })
      shift += newText.length - oldText.length
      from = at + oldText.length
    }
    rebuilt += current.slice(from)
    for (const p of placed) {
      // замены внутри прошлых правок или до них двигают позицию прошлой правки
      let delta = 0
      for (const at of found) if (at < p.index) delta += newText.length - oldText.length
      p.index += delta
    }
    for (const m of mine) placed.push({ edit: e, ...m })
    current = rebuilt
    counts.push(found.length)
  }
  const spans: Array<[number, number]> = placed
    .sort((a, b) => a.index - b.index)
    .map((p) => {
      const first = lineAt(current, p.index)
      const last = lineAt(current, p.index + Math.max(0, p.length - 1))
      return [first, Math.max(first, last)]
    })
  return { text: current, counts, spans }
}

/**
 * Строки результата вокруг замен с номерами: по 2 строки до и после, соседние куски сливаются.
 * Не больше maxLines строк: дальше пишется, сколько мест ещё изменено.
 */
export function editSnippet(text: string, spans: Array<[number, number]>, maxLines = 60): string {
  const lines = splitLines(text)
  const width = String(lines.length).length
  const merged: Array<[number, number]> = []
  for (const [a, b] of spans) {
    const from = Math.max(1, a - 2)
    const to = Math.min(lines.length, b + 2)
    const prev = merged[merged.length - 1]
    if (prev && from <= prev[1] + 1) prev[1] = Math.max(prev[1], to)
    else merged.push([from, to])
  }
  const out: string[] = []
  let used = 0
  for (let k = 0; k < merged.length; k++) {
    const [from, to] = merged[k] as [number, number]
    if (used >= maxLines) {
      out.push(`… и ещё ${plural(merged.length - k, 'место', 'места', 'мест')}`)
      break
    }
    if (out.length > 0) out.push('…')
    for (let n = from; n <= to && used < maxLines; n++, used++) out.push(numberedLine(n, lines[n - 1] ?? '', width))
  }
  return out.join('\n')
}
