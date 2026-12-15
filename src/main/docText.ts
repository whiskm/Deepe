import JSZip from 'jszip'

/**
 * Текст и таблицы из офисных и книжных форматов без лишних зависимостей: xlsx, pptx, OpenDocument
 * (odt, ods, odp), epub, rtf, html и csv. Все эти форматы, кроме rtf и csv, это zip с XML внутри:
 * jszip достаёт части, разбор XML простыми выражениями (файлы пишут программы, разметка ровная).
 *
 * Здесь же запись xlsx для convert (csv, json → xlsx). Модуль без Electron: юнит-тесты scripts/check-docs.cjs.
 */

export type Cell = string | number | boolean | null

export interface Sheet {
  name: string
  rows: Cell[][]
}

/* ------------------------------ XML и HTML ------------------------------ */

function safeChar(code: number): string {
  try {
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
  } catch {
    return ''
  }
}

export function decodeEntities(text: string): string {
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

export function escapeXml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // управляющие символы XML 1.0 не допускает
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

/** HTML → обычный текст с переносами между блоками. */
export function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim()
  const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html)
    .replace(/<(script|style|noscript|head|svg)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|section|article|blockquote|pre|table|ul|ol|header|footer)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<[^>]+>/g, '')
  const text = decodeEntities(body)
    .replace(/[ \f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\t+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return title && !text.startsWith(decodeEntities(title)) ? `${decodeEntities(title)}\n\n${text}` : text
}

/** Текст из XML-разметки: блоки (абзацы, строки таблиц) через переносы, ячейки через табуляцию. */
function xmlText(xml: string, blocks: RegExp, cells?: RegExp): string {
  let s = xml.replace(blocks, '\n')
  if (cells) s = s.replace(cells, '\t')
  s = s.replace(/<(?:text:tab|w:tab)\s*\/>/g, '\t').replace(/<(?:text:line-break|w:br|a:br)\b[^>]*\/>/g, '\n')
  s = s.replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_m, n: string | undefined) => ' '.repeat(Number(n ?? 1) || 1))
  return decodeEntities(s.replace(/<[^>]+>/g, ''))
    .replace(/[  ]+\n/g, '\n')
    .replace(/\t+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function loadZip(buf: Buffer): Promise<JSZip> {
  return JSZip.loadAsync(buf)
}

async function zipText(zip: JSZip, path: string): Promise<string | null> {
  const file = zip.file(path)
  return file ? file.async('string') : null
}

/* ------------------------------ xlsx ------------------------------ */

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase() ?? 'A'
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function columnName(index: number): string {
  let n = index + 1
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** Встроенные форматы дат Excel и свои форматы с d, m, y, h (но не [Red] и не 0.00). */
function dateFormats(styles: string | null): Set<number> {
  const out = new Set<number>()
  if (!styles) return out
  const custom = new Map<number, string>()
  for (const m of styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(Number(m[1]), decodeEntities(m[2]))
  const isDate = (id: number): boolean => {
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return true
    const code = custom.get(id)
    if (!code) return false
    const plain = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '')
    return /[dmyhs]/i.test(plain) && !/^[#0.,%\s]+$/.test(plain)
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? ''
  let index = 0
  for (const m of xfs.matchAll(/<xf\b([^>]*)\/?>/g)) {
    const id = Number(/numFmtId="(\d+)"/.exec(m[1])?.[1] ?? 0)
    if (isDate(id)) out.add(index)
    index += 1
  }
  return out
}

/** Дата Excel (дни от 1899-12-30) → «2025-03-14» или «2025-03-14 09:30». */
export function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400 * 1000)
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return String(serial)
  const iso = d.toISOString()
  const time = iso.slice(11, 16)
  return serial % 1 === 0 || time === '00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`
}

/** Листы xlsx: значения ячеек (формулы дают последнее посчитанное значение), даты строкой. */
export async function readXlsx(buf: Buffer, maxRows = 100000): Promise<Sheet[]> {
  const zip = await loadZip(buf)
  const workbook = await zipText(zip, 'xl/workbook.xml')
  if (!workbook) throw new Error('это не книга Excel (.xlsx): нет xl/workbook.xml')
  const rels = (await zipText(zip, 'xl/_rels/workbook.xml.rels')) ?? ''
  const targets = new Map<string, string>()
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[1])?.[1]
    const target = /\bTarget="([^"]+)"/.exec(m[1])?.[1]
    if (id && target) targets.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''))
  }
  const shared: string[] = []
  const sst = await zipText(zip, 'xl/sharedStrings.xml')
  if (sst) {
    for (const si of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      // фонетические подсказки (rPh) не текст ячейки
      const body = si[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
      shared.push(decodeEntities([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')))
    }
  }
  const dates = dateFormats(await zipText(zip, 'xl/styles.xml'))
  const sheets: Sheet[] = []
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = decodeEntities(/\bname="([^"]*)"/.exec(m[1])?.[1] ?? `Лист${sheets.length + 1}`)
    const rid = /\br:id="([^"]+)"/.exec(m[1])?.[1] ?? /\bid="([^"]+)"/.exec(m[1])?.[1]
    const target = rid ? targets.get(rid) : undefined
    const xml = target ? await zipText(zip, `xl/${target}`) : null
    if (!xml) continue
    const rows: Cell[][] = []
    for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
      const rAttr = /\br="(\d+)"/.exec(row[1] ?? row[3] ?? '')?.[1]
      const rowIndex = rAttr ? Number(rAttr) - 1 : rows.length
      if (rowIndex >= maxRows) break
      const cells: Cell[] = []
      let col = 0
      for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1]
        if (ref) col = columnIndex(ref)
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? 'n'
        const style = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1)
        const inner = c[2] ?? ''
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
        let value: Cell = null
        if (type === 's') value = v !== undefined ? shared[Number(v)] ?? '' : ''
        else if (type === 'inlineStr') value = decodeEntities([...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))
        else if (type === 'b') value = v === '1'
        else if (type === 'str' || type === 'e') value = v !== undefined ? decodeEntities(v) : ''
        else if (v !== undefined) {
          const n = Number(v)
          value = Number.isFinite(n) ? (dates.has(style) ? excelDate(n) : n) : decodeEntities(v)
        }
        cells[col] = value
        col += 1
      }
      while (rows.length < rowIndex) rows.push([])
      rows[rowIndex] = Array.from(cells, (x) => (x === undefined ? null : x))
    }
    // хвост пустых строк не нужен
    while (rows.length > 0 && rows[rows.length - 1].every((x) => x === null || x === '')) rows.pop()
    sheets.push({ name, rows })
  }
  return sheets
}

/** Имя листа по правилам Excel: до 31 символа, без []:*?/\ и уникальное. */
function sheetName(raw: string, used: Set<string>): string {
  let base = String(raw || 'Лист').replace(/[[\]:*?/\\]/g, '_').slice(0, 31) || 'Лист'
  let name = base
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const tail = ` (${i})`
    base = base.slice(0, 31 - tail.length)
    name = `${base}${tail}`
  }
  used.add(name.toLowerCase())
  return name
}

/** Книга xlsx из листов: числа числами, логические значения, остальное строками; первая строка жирная. */
export async function writeXlsx(sheets: Sheet[]): Promise<Buffer> {
  const zip = new JSZip()
  const used = new Set<string>()
  const names = sheets.map((s) => sheetName(s.name, used))
  zip.file('[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    names.map((_n, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '</Types>')
  zip.file('_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
  zip.file('xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    names.map((_n, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`)
  zip.file('xl/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '</styleSheet>')
  sheets.forEach((sheet, i) => {
    const width = Math.max(1, ...sheet.rows.map((r) => r.length))
    const widths = Array.from({ length: width }, (_v, c) =>
      Math.min(60, Math.max(8, ...sheet.rows.slice(0, 200).map((r) => String(r[c] ?? '').length + 2))))
    const cols = `<cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    const rows = sheet.rows.map((row, r) => {
      const cells = row.map((value, c) => {
        if (value === null || value === undefined || value === '') return ''
        const ref = `${columnName(c)}${r + 1}`
        const style = r === 0 ? ' s="1"' : ''
        if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${style}><v>${value}</v></c>`
        if (typeof value === 'boolean') return `<c r="${ref}"${style} t="b"><v>${value ? 1 : 0}</v></c>`
        return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`
      }).join('')
      return `<row r="${r + 1}">${cells}</row>`
    }).join('')
    zip.file(`xl/worksheets/sheet${i + 1}.xml`,
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `${sheet.rows.length > 0 ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''}` +
      `${cols}<sheetData>${rows}</sheetData></worksheet>`)
  })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}

/* ------------------------------ csv ------------------------------ */

/** Разделитель csv по первой строке: «;» (русский Excel), табуляция или «,». */
export function csvDelimiter(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const count = (ch: string): number => first.split(ch).length - 1
  const options: Array<[string, number]> = [[';', count(';')], ['\t', count('\t')], [',', count(',')]]
  options.sort((a, b) => b[1] - a[1])
  return options[0][1] > 0 ? options[0][0] : ','
}

/** Разбор csv с кавычками, «""» внутри кавычек и переносами строк внутри поля. */
export function parseCsv(text: string, delimiter = csvDelimiter(text)): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i += 1
        } else quoted = false
      } else field += ch
      continue
    }
    if (ch === '"' && field === '') quoted = true
    else if (ch === delimiter) {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/** Строка csv в число, если это число («1 234,5» и «1234.5»), иначе как есть. */
export function csvValue(raw: string): Cell {
  const s = raw.trim()
  if (s === '') return null
  if (/^-?\d+$/.test(s) && s.length < 16 && !/^-?0\d/.test(s)) return Number(s)
  const normalized = s.replace(/[\s ]/g, '').replace(',', '.')
  if (/^-?\d+\.\d+$/.test(normalized) && !/^-?0\d/.test(normalized)) return Number(normalized)
  return raw
}

export function toCsv(rows: Cell[][], delimiter = ','): string {
  const quote = (v: Cell): string => {
    const s = v === null || v === undefined ? '' : String(v)
    return s.includes(delimiter) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return rows.map((r) => r.map(quote).join(delimiter)).join('\r\n')
}

/** Таблица Markdown (первая строка заголовок). */
export function toMarkdownTable(rows: Cell[][]): string {
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const cell = (v: Cell): string => (v === null || v === undefined ? '' : String(v)).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  const line = (r: Cell[]): string => `| ${Array.from({ length: width }, (_v, i) => cell(r[i] ?? null)).join(' | ')} |`
  return [line(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n')
}

/** Таблица → массив объектов по заголовкам первой строки. */
export function rowsToObjects(rows: Cell[][]): Array<Record<string, Cell>> {
  const head = (rows[0] ?? []).map((h, i) => (h === null || h === '' ? `col${i + 1}` : String(h)))
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? null])))
}

/** JSON (массив объектов или массив массивов) → таблица. */
export function jsonToRows(data: unknown): Cell[][] {
  const scalar = (v: unknown): Cell => (v === null || v === undefined ? null : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? v : JSON.stringify(v))
  if (Array.isArray(data) && data.every((r) => Array.isArray(r))) return (data as unknown[][]).map((r) => r.map(scalar))
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? Object.values(data as Record<string, unknown>).find(Array.isArray) ?? [data] : [data]
  const head: string[] = []
  for (const item of list) if (item && typeof item === 'object' && !Array.isArray(item)) for (const k of Object.keys(item)) if (!head.includes(k)) head.push(k)
  if (head.length === 0) return (list as unknown[]).map((v) => [scalar(v)])
  return [head, ...(list as Array<Record<string, unknown>>).map((item) => head.map((k) => scalar(item?.[k])))]
}

/** Текст листов для модели: каждый лист таблицей csv с «;», не больше maxRows строк. */
export function sheetsText(sheets: Sheet[], maxRows = 500): string {
  return sheets.map((s) => {
    const shown = s.rows.slice(0, maxRows)
    const more = s.rows.length > maxRows ? `\n… ещё ${s.rows.length - maxRows} строк` : ''
    return `[лист «${s.name}», ${s.rows.length} строк]\n${toCsv(shown, ';')}${more}`
  }).join('\n\n')
}

/* ------------------------------ pptx, OpenDocument, epub, rtf ------------------------------ */

/** Текст слайдов pptx по порядку. */
export async function readPptx(buf: Buffer): Promise<string> {
  const zip = await loadZip(buf)
  const slides = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]))
  if (slides.length === 0) throw new Error('это не презентация PowerPoint (.pptx): нет слайдов')
  const out: string[] = []
  for (const [i, path] of slides.entries()) {
    const xml = (await zipText(zip, path)) ?? ''
    out.push(`[слайд ${i + 1}]\n${xmlText(xml, /<\/a:p>/g)}`)
  }
  return out.join('\n\n')
}

/** Текст документа OpenDocument (odt, ods, odp): абзацы, заголовки, строки таблиц. */
export async function readOdf(buf: Buffer): Promise<string> {
  const zip = await loadZip(buf)
  const xml = await zipText(zip, 'content.xml')
  if (!xml) throw new Error('это не документ OpenDocument: нет content.xml')
  const body = (/<office:body>([\s\S]*)<\/office:body>/.exec(xml)?.[1] ?? xml)
    // абзацы внутри ячейки таблицы: через пробел, иначе строка таблицы рвётся на части
    .replace(/<\/text:p>(?=\s*<text:p\b[^>]*>[\s\S]*?<\/table:table-cell>)/g, ' ')
    .replace(/<\/text:p>(\s*<\/table:table-cell>)/g, '$1')
  return xmlText(body.replace(/<draw:page\b[^>]*>/g, '\n[слайд]\n'), /<\/(text:p|text:h|table:table-row|text:list-item)>/g, /<\/table:table-cell>/g)
}

/** Текст книги epub по порядку глав (spine). */
export async function readEpub(buf: Buffer): Promise<string> {
  const zip = await loadZip(buf)
  const container = await zipText(zip, 'META-INF/container.xml')
  const opfPath = container ? /full-path="([^"]+)"/.exec(container)?.[1] : undefined
  if (!opfPath) throw new Error('это не книга epub: нет META-INF/container.xml')
  const opf = (await zipText(zip, opfPath)) ?? ''
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const items = new Map<string, string>()
  for (const m of opf.matchAll(/<item\b([^>]*)\/?>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[1])?.[1]
    const href = /\bhref="([^"]+)"/.exec(m[1])?.[1]
    if (id && href) items.set(id, decodeURIComponent(href))
  }
  const title = decodeEntities(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/.exec(opf)?.[1] ?? '').trim()
  const parts: string[] = title ? [title] : []
  for (const m of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)) {
    const href = items.get(m[1])
    if (!href) continue
    const html = await zipText(zip, `${base}${href}`.replace(/[^/]+\/\.\.\//g, ''))
    if (html) parts.push(htmlToText(html))
  }
  return parts.filter(Boolean).join('\n\n')
}

/** Кодовая страница rtf (\ansicpgN) → кодировка TextDecoder. */
function rtfDecoder(cp: number): TextDecoder {
  const name = cp === 1251 ? 'windows-1251' : cp === 1252 ? 'windows-1252' : cp === 866 ? 'ibm866' : cp === 65001 ? 'utf-8' : `windows-${cp}`
  try {
    return new TextDecoder(name)
  } catch {
    return new TextDecoder('windows-1252')
  }
}

/** Текст rtf: абзацы, \'hh в кодовой странице документа, \uN, без служебных групп (шрифты, картинки). */
export function rtfText(src: string): string {
  const cp = Number(/\\ansicpg(\d+)/.exec(src)?.[1] ?? 1252)
  const decoder = rtfDecoder(cp)
  let out = ''
  let bytes: number[] = []
  const flush = (): void => {
    if (bytes.length > 0) out += decoder.decode(Uint8Array.from(bytes))
    bytes = []
  }
  const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'pgdsctbl', 'filetbl'])
  const stack: Array<{ skip: boolean; uc: number }> = [{ skip: false, uc: 1 }]
  let skipChars = 0
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    const state = stack[stack.length - 1]
    if (ch === '{') {
      stack.push({ ...state })
      i += 1
      if (src.startsWith('\\*', i)) {
        stack[stack.length - 1].skip = true
      }
      continue
    }
    if (ch === '}') {
      flush()
      if (stack.length > 1) stack.pop()
      i += 1
      continue
    }
    if (ch === '\\') {
      const next = src[i + 1]
      if (next === "'") {
        const hex = src.slice(i + 2, i + 4)
        i += 4
        if (skipChars > 0) {
          skipChars -= 1
          continue
        }
        if (!state.skip) bytes.push(parseInt(hex, 16))
        continue
      }
      if (next === '\\' || next === '{' || next === '}') {
        flush()
        if (!state.skip) out += next
        i += 2
        continue
      }
      const m = /^\\([a-z]+)(-?\d+)? ?/i.exec(src.slice(i, i + 40))
      if (!m) {
        // \~ неразрывный пробел, \- мягкий перенос, \_ неразрывный дефис
        flush()
        if (!state.skip && next === '~') out += ' '
        if (!state.skip && next === '_') out += '-'
        i += 2
        continue
      }
      i += m[0].length
      const word = m[1]
      const param = m[2] !== undefined ? Number(m[2]) : undefined
      if (SKIP.has(word)) {
        state.skip = true
        continue
      }
      if (state.skip) continue
      flush()
      if (word === 'par' || word === 'line' || word === 'sect' || word === 'page') out += '\n'
      else if (word === 'tab' || word === 'cell') out += '\t'
      else if (word === 'row') out += '\n'
      else if (word === 'uc' && param !== undefined) state.uc = param
      else if (word === 'u' && param !== undefined) {
        out += String.fromCharCode(param < 0 ? param + 65536 : param)
        skipChars = state.uc
      } else if (word === 'emdash') out += '\u2014'
      else if (word === 'endash') out += '\u2013'
      else if (word === 'bullet') out += '•'
      else if (word === 'lquote' || word === 'rquote') out += "'"
      else if (word === 'ldblquote' || word === 'rdblquote') out += '"'
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (skipChars > 0) {
      skipChars -= 1
      i += 1
      continue
    }
    flush()
    if (!state.skip) out += ch
    i += 1
  }
  flush()
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
