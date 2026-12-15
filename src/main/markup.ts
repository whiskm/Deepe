import JSZip from 'jszip'
import { pathToFileURL } from 'node:url'
import { decodeEntities, escapeXml } from './docText'

/**
 * Разметка для инструмента convert: Markdown разбирается в блоки один раз, а из блоков получаются
 * HTML (для PDF и .html) и документ Word (.docx). Обратно HTML (в том числе из Word через mammoth)
 * превращается в Markdown. Без зависимостей: заголовки, абзацы, списки с вложенностью, цитаты, код,
 * таблицы, ссылки, картинки, жирный, курсив и код в строке.
 */

export interface Span {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  href?: string
  /** картинка: адрес как в Markdown, text это подпись (alt) */
  image?: string
}

export type Block =
  | { kind: 'heading'; level: number; spans: Span[] }
  | { kind: 'paragraph'; spans: Span[] }
  | { kind: 'list'; ordered: boolean; start: number; items: Array<{ spans: Span[]; depth: number; ordered: boolean }> }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; spans: Span[] }
  | { kind: 'hr' }
  | { kind: 'table'; head: Span[][]; rows: Span[][][] }

/* ------------------------------ Markdown → блоки ------------------------------ */

/** Строка в куски: `код`, **жирный**, *курсив* и _курсив_, ![картинка](адрес), [ссылка](адрес). */
export function parseInline(text: string): Span[] {
  const out: Span[] = []
  const push = (span: Span): void => {
    if (!span.text && !span.image) return
    const last = out[out.length - 1]
    if (last && !last.code && !span.code && !last.image && !span.image && last.bold === span.bold && last.italic === span.italic && last.href === span.href) last.text += span.text
    else out.push(span)
  }
  const walk = (src: string, style: { bold?: boolean; italic?: boolean; href?: string }): void => {
    const re = /`([^`]+)`|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|(?<![\p{L}\d])_([^_\s][^_]*?)_(?![\p{L}\d])|!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)\s]+)\)/gu
    let at = 0
    for (let m = re.exec(src); m; m = re.exec(src)) {
      if (m.index > at) push({ text: src.slice(at, m.index), ...style })
      if (m[1] !== undefined) push({ text: m[1], code: true, ...(style.href ? { href: style.href } : {}) })
      else if (m[2] !== undefined || m[3] !== undefined) walk(m[2] ?? m[3], { ...style, bold: true })
      else if (m[4] !== undefined || m[5] !== undefined) walk(m[4] ?? m[5], { ...style, italic: true })
      else if (m[7] !== undefined) push({ text: m[6], image: m[7] })
      else walk(m[8], { ...style, href: m[9] })
      at = m.index + m[0].length
    }
    if (at < src.length) push({ text: src.slice(at), ...style })
  }
  walk(text, {})
  return out
}

function splitRow(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length === 0) return
    blocks.push({ kind: 'paragraph', spans: parseInline(paragraph.join(' ')) })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '')
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence) {
      flush()
      const code: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) code.push(lines[i++])
      blocks.push({ kind: 'code', text: code.join('\n') })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    if (heading) {
      flush()
      blocks.push({ kind: 'heading', level: heading[1].length, spans: parseInline(heading[2]) })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      blocks.push({ kind: 'hr' })
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      const parts = [quote[1]]
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) parts.push(lines[++i].replace(/^\s*>\s?/, ''))
      blocks.push({ kind: 'quote', spans: parseInline(parts.join(' ')) })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      flush()
      const head = splitRow(line).map(parseInline)
      const rows: Span[][][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]).map(parseInline))
      i -= 1
      blocks.push({ kind: 'table', head, rows })
      continue
    }
    const item = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/.exec(line)
    if (item) {
      flush()
      const ordered = /\d/.test(item[2])
      const list: Extract<Block, { kind: 'list' }> = { kind: 'list', ordered, start: ordered ? Number.parseInt(item[2], 10) : 1, items: [] }
      const base = item[1].replace(/\t/g, '    ').length
      let j = i
      for (; j < lines.length; j++) {
        const m = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/.exec(lines[j])
        if (m) {
          const indent = m[1].replace(/\t/g, '    ').length
          // другой вид списка на том же уровне: новый список
          if (indent <= base && /\d/.test(m[2]) !== ordered && j > i) break
          const depth = Math.max(0, Math.min(4, Math.floor((indent - base) / 2)))
          // вложенный пункт со своим маркером: «- » внутри «1. » остаётся точкой
          list.items.push({ spans: parseInline(m[3]), depth, ordered: depth === 0 ? ordered : /\d/.test(m[2]) })
        } else if (lines[j].trim() && /^\s{2,}/.test(lines[j]) && list.items.length > 0) {
          // продолжение пункта на следующей строке
          const last = list.items[list.items.length - 1]
          last.spans = [...last.spans, { text: ' ' }, ...parseInline(lines[j].trim())]
        } else break
      }
      i = j - 1
      blocks.push(list)
      continue
    }
    paragraph.push(line.trim())
  }
  flush()
  return blocks
}

/** Простой текст в блоки: абзацы через пустую строку, переводы строк внутри абзаца сохраняются как есть. */
export function textBlocks(text: string): Block[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({ kind: 'paragraph', spans: [{ text: p }] }))
}

/* ------------------------------ блоки → HTML ------------------------------ */

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function safeHref(href: string): string | null {
  return /^(https?:|mailto:|#)/i.test(href) ? href : null
}

/**
 * Адрес картинки для HTML: сеть и data: как есть, путь Windows или Unix в file:, относительный путь
 * как есть (его разрешает <base> страницы). javascript: и прочие схемы отбрасываются.
 */
export function imageSrc(src: string): string | null {
  if (/^(https?:|data:image\/)/i.test(src)) return src
  // путь Windows собирается вручную: так же и в проверках на Linux
  if (/^[a-z]:[\\/]/i.test(src)) return `file:///${src.replace(/\\/g, '/').split('/').map((part, k) => (k === 0 ? part : encodeURIComponent(part))).join('/')}`
  if (src.startsWith('/') || src.startsWith('\\\\')) return pathToFileURL(src).href
  if (/^file:/i.test(src)) return src
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return null
  return src.replace(/\\/g, '/')
}

export function spansHtml(spans: Span[]): string {
  return spans
    .map((s) => {
      if (s.image !== undefined) {
        const src = imageSrc(s.image)
        return src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(s.text)}">` : escapeHtml(s.text ? `[${s.text}]` : '')
      }
      let html = escapeHtml(s.text).replace(/\n/g, '<br>')
      if (s.code) html = `<code>${html}</code>`
      if (s.italic) html = `<em>${html}</em>`
      if (s.bold) html = `<strong>${html}</strong>`
      const href = s.href ? safeHref(s.href) : null
      if (href) html = `<a href="${escapeHtml(href)}">${html}</a>`
      return html
    })
    .join('')
}

function listHtml(block: Extract<Block, { kind: 'list' }>): string {
  // стек открытых списков: у вложенного уровня свой тег (ul внутри ol и наоборот)
  const tags: string[] = []
  const open = (ordered: boolean, top: boolean): string => {
    const tag = ordered ? 'ol' : 'ul'
    tags.push(tag)
    return top && ordered && block.start !== 1 ? `<ol start="${block.start}">` : `<${tag}>`
  }
  let html = open(block.ordered, true)
  let depth = 0
  block.items.forEach((item, k) => {
    if (k > 0) {
      if (item.depth > depth) {
        for (let d = depth; d < item.depth; d++) html += open(item.ordered, false)
      } else {
        html += '</li>'
        for (; depth > item.depth; depth--) html += `</${tags.pop() ?? 'ul'}></li>`
      }
    }
    depth = item.depth
    html += `<li>${spansHtml(item.spans)}`
  })
  html += '</li>'
  for (; depth > 0; depth--) html += `</${tags.pop() ?? 'ul'}></li>`
  return `${html}</${tags.pop() ?? 'ul'}>`
}

export function blocksHtml(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.kind) {
        case 'heading':
          return `<h${b.level}>${spansHtml(b.spans)}</h${b.level}>`
        case 'paragraph':
          return `<p>${spansHtml(b.spans)}</p>`
        case 'list':
          return listHtml(b)
        case 'code':
          return `<pre><code>${escapeHtml(b.text)}</code></pre>`
        case 'quote':
          return `<blockquote>${spansHtml(b.spans)}</blockquote>`
        case 'hr':
          return '<hr>'
        case 'table':
          return `<table><thead><tr>${b.head.map((c) => `<th>${spansHtml(c)}</th>`).join('')}</tr></thead><tbody>${b.rows
            .map((r) => `<tr>${b.head.map((_h, k) => `<td>${spansHtml(r[k] ?? [])}</td>`).join('')}</tr>`)
            .join('')}</tbody></table>`
      }
    })
    .join('\n')
}

/** Страница для печати в PDF: шрифт Segoe UI, поля, таблицы с рамками. */
export function printableHtml(title: string, body: string): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font-family:'Segoe UI',Arial,sans-serif;font-size:11pt;line-height:1.45;color:#111;margin:0}
h1{font-size:20pt;margin:0 0 10pt}h2{font-size:15pt;margin:16pt 0 6pt}h3{font-size:12.5pt;margin:12pt 0 4pt}h4,h5,h6{font-size:11pt;margin:10pt 0 4pt}
p{margin:0 0 7pt}ul,ol{margin:0 0 7pt;padding-left:20pt}li{margin:2pt 0}
blockquote{margin:0 0 7pt;padding:2pt 10pt;border-left:3pt solid #bbb;color:#444}
pre{background:#f4f4f4;padding:6pt 8pt;border-radius:3pt;white-space:pre-wrap;font-size:9.5pt}
code{font-family:Consolas,'Cascadia Mono',monospace;font-size:9.5pt}
table{border-collapse:collapse;margin:0 0 9pt;width:auto;max-width:100%}th,td{border:1px solid #999;padding:3pt 6pt;vertical-align:top;text-align:left}th{background:#eee}
img{max-width:100%}hr{border:none;border-top:1px solid #bbb;margin:10pt 0}a{color:#1a56c4}
</style></head><body>${body}</body></html>`
}

/* ------------------------------ блоки → Word ------------------------------ */

/** Картинка в документе Word: данные, вид и размер в пикселях. */
export interface DocxImage {
  data: Buffer
  type: 'png' | 'jpeg' | 'gif'
  width: number
  height: number
}

/** Вид и размер картинки по заголовку файла (png, jpeg, gif). null: другой формат или битый файл. */
export function imageInfo(buf: Buffer): Omit<DocxImage, 'data'> | null {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  if (buf.length >= 10 && buf.toString('latin1', 0, 4) === 'GIF8') return { type: 'gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  // jpeg: размер в первом маркере SOF (C0-CF, кроме C4 DHT, C8 и CC DAC)
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null
    const marker = buf[i + 1]
    if (marker === 0xff || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += marker === 0xff ? 1 : 2
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { type: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
    }
    i += 2 + buf.readUInt16BE(i + 2)
  }
  return null
}

interface Pic {
  rid: string
  id: number
  cx: number
  cy: number
}

/** Ширина текста страницы A4 с полями документа, в EMU (1 px при 96 dpi = 9525 EMU). */
const PAGE_EMU = 6120000

function drawingXml(pic: Pic, alt: string): string {
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${pic.cx}" cy="${pic.cy}"/><wp:docPr id="${pic.id}" name="Picture ${pic.id}" descr="${escapeXml(alt)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${A}" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="${A}"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${pic.id}" name="image${pic.id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${pic.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${pic.cx}" cy="${pic.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

type Pics = Map<string, Pic | null>

function runsXml(spans: Span[], pics: Pics, extra = ''): string {
  return spans
    .map((s) => {
      if (s.image !== undefined) {
        const pic = pics.get(s.image)
        if (pic) return drawingXml(pic, s.text)
        return `<w:r><w:rPr><w:i/><w:color w:val="777777"/></w:rPr><w:t xml:space="preserve">${escapeXml(`[картинка${s.text ? `: ${s.text}` : ''}]`)}</w:t></w:r>`
      }
      const props = [s.bold ? '<w:b/>' : '', s.italic ? '<w:i/>' : '', s.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : '', s.href ? '<w:color w:val="1A56C4"/><w:u w:val="single"/>' : '', extra].join('')
      const parts = s.text.split('\n')
      const body = parts.map((p, k) => `${k > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(p)}</w:t>`).join('')
      return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${body}</w:r>`
    })
    .join('')
}

function para(spans: Span[], pics: Pics, style?: string, extraProps = ''): string {
  const props = `${style ? `<w:pStyle w:val="${style}"/>` : ''}${extraProps}`
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runsXml(spans, pics)}</w:p>`
}

function tableXml(head: Span[][], rows: Span[][][], pics: Pics): string {
  const cell = (spans: Span[], header: boolean): string =>
    `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${header ? '<w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>' : ''}</w:tcPr><w:p>${runsXml(spans, pics, header ? '<w:b/>' : '')}</w:p></w:tc>`
  const border = '<w:top w:val="single" w:sz="4" w:color="999999"/><w:left w:val="single" w:sz="4" w:color="999999"/><w:bottom w:val="single" w:sz="4" w:color="999999"/><w:right w:val="single" w:sz="4" w:color="999999"/><w:insideH w:val="single" w:sz="4" w:color="999999"/><w:insideV w:val="single" w:sz="4" w:color="999999"/>'
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${border}</w:tblBorders><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>${[
    `<w:tr>${head.map((c) => cell(c, true)).join('')}</w:tr>`,
    ...rows.map((r) => `<w:tr>${head.map((_h, k) => cell(r[k] ?? [], false)).join('')}</w:tr>`)
  ].join('')}</w:tbl><w:p/>`
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
${[1, 2, 3, 4, 5, 6]
  .map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${n === 1 ? 240 : 200}" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[36, 30, 26, 24, 22, 22][n - 1]}"/></w:rPr></w:style>`)
  .join('\n')}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BBBBBB"/></w:pBdr></w:pPr><w:rPr><w:color w:val="444444"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F4F4"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style>
</w:styles>`

function numberingXml(): string {
  const levels = (ordered: boolean): string =>
    [0, 1, 2, 3, 4]
      .map((l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? (l % 2 ? 'lowerLetter' : 'decimal') : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${l + 1}.` : ['•', '◦', '▪', '•', '◦'][l]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (l + 1) + 360}" w:hanging="360"/></w:pPr></w:lvl>`)
      .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels(false)}</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels(true)}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
NUMBERED
</w:numbering>`
}

function blockSpans(b: Block): Span[] {
  switch (b.kind) {
    case 'heading':
    case 'paragraph':
    case 'quote':
      return b.spans
    case 'list':
      return b.items.flatMap((it) => it.spans)
    case 'table':
      return [...b.head.flat(), ...b.rows.flat(2)]
    default:
      return []
  }
}

/**
 * Документ Word из блоков. Каждый нумерованный список нумеруется с начала. Картинки (png, jpeg, gif)
 * даёт loadImage по адресу из Markdown; без неё или при ошибке на месте картинки её подпись.
 */
export async function blocksDocx(blocks: Block[], title = '', loadImage?: (src: string) => Promise<DocxImage | null>): Promise<Buffer> {
  const body: string[] = []
  const numbered: string[] = []
  const pics: Pics = new Map()
  const media: Array<{ name: string; data: Buffer; rid: string }> = []
  for (const span of blocks.flatMap(blockSpans)) {
    if (span.image === undefined || pics.has(span.image)) continue
    const img = loadImage ? await loadImage(span.image).catch(() => null) : null
    if (!img || img.width <= 0 || img.height <= 0) {
      pics.set(span.image, null)
      continue
    }
    const id = media.length + 1
    const rid = `rIdImg${id}`
    let cx = img.width * 9525
    let cy = img.height * 9525
    if (cx > PAGE_EMU) {
      cy = Math.round((cy * PAGE_EMU) / cx)
      cx = PAGE_EMU
    }
    pics.set(span.image, { rid, id, cx, cy })
    media.push({ name: `image${id}.${img.type === 'jpeg' ? 'jpeg' : img.type}`, data: img.data, rid })
  }
  for (const b of blocks) {
    switch (b.kind) {
      case 'heading':
        body.push(para(b.spans, pics, `Heading${b.level}`))
        break
      case 'paragraph':
        body.push(para(b.spans, pics))
        break
      case 'quote':
        body.push(para(b.spans, pics, 'Quote'))
        break
      case 'code':
        for (const line of b.text.split('\n')) body.push(para([{ text: line }], pics, 'Code'))
        body.push('<w:p/>')
        break
      case 'hr':
        body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BBBBBB"/></w:pBdr></w:pPr></w:p>')
        break
      case 'table':
        body.push(tableXml(b.head, b.rows, pics))
        break
      case 'list': {
        // нумерация своя у каждого списка; маркированные пункты берут общий numId 1
        let numId = 1
        if (b.items.some((it) => it.ordered)) {
          numId = 2 + numbered.length
          numbered.push(`<w:num w:numId="${numId}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${b.start}"/></w:lvlOverride></w:num>`)
        }
        for (const item of b.items) body.push(para(item.spans, pics, 'ListParagraph', `<w:numPr><w:ilvl w:val="${item.depth}"/><w:numId w:val="${item.ordered ? numId : 1}"/></w:numPr>`))
        break
      }
    }
  }
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1418" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`)
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`)
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${media.map((m) => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join('')}</Relationships>`)
  for (const m of media) zip.file(`word/media/${m.name}`, m.data)
  zip.file('word/document.xml', document)
  zip.file('word/styles.xml', STYLES)
  zip.file('word/numbering.xml', numberingXml().replace('NUMBERED', numbered.join('\n')))
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dc:creator>Deepe</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/* ------------------------------ HTML → Markdown ------------------------------ */

function inlineMd(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '  \n')
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => (inner.trim() ? `**${inner.trim()}**` : inner))
      .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => (inner.trim() ? `*${inner.trim()}*` : inner))
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => `\`${inner}\``)
      .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => (/^(https?:|mailto:)/i.test(href) ? `[${inner.trim()}](${href})` : inner))
      .replace(/<img\b[^>]*>/gi, (tag: string) => {
        const alt = /\balt="([^"]*)"/i.exec(tag)?.[1] ?? ''
        const src = /\bsrc="([^"]*)"/i.exec(tag)?.[1] ?? ''
        // встроенные картинки (data:) в Markdown не переносятся: это мегабайты base64
        if (src && !/^data:/i.test(src)) return `![${alt}](${src.replace(/ /g, '%20')})`
        return alt ? `[картинка: ${alt}]` : '[картинка]'
      })
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t ]+/g, ' ')
    .trim()
}

function listMd(html: string, ordered: boolean, depth: number): string {
  // вложенные списки прячутся метками изнутри наружу: пункты верхнего уровня ищутся простым поиском
  const stash: Array<{ ordered: boolean; body: string }> = []
  let flat = html
  for (;;) {
    const next = flat.replace(/<(ul|ol)\b[^>]*>((?:(?!<(?:ul|ol)\b)[\s\S])*?)<\/\1>/i, (_m, tag: string, body: string) => `\u0001${stash.push({ ordered: tag.toLowerCase() === 'ol', body }) - 1}\u0001`)
    if (next === flat) break
    flat = next
  }
  const render = (body: string, isOrdered: boolean, level: number): string => {
    const items: string[] = []
    let n = 1
    for (const m of body.matchAll(/<li\b[^>]*>([\s\S]*?)(?:<\/li>|(?=<li\b)|$)/gi)) {
      const marks = [...m[1].matchAll(/\u0001(\d+)\u0001/g)].map((x) => stash[Number(x[1])])
      const text = inlineMd(m[1].replace(/\u0001\d+\u0001/g, ' ').replace(/<\/?p\b[^>]*>/gi, ' '))
      items.push(`${'  '.repeat(level)}${isOrdered ? `${n++}.` : '-'} ${text}`)
      for (const sub of marks) items.push(render(sub.body, sub.ordered, level + 1))
    }
    return items.filter(Boolean).join('\n')
  }
  return render(flat, ordered, depth)
}

function tableMd(html: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
    [...r[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => inlineMd(c[1].replace(/<\/?p\b[^>]*>/gi, ' ')).replace(/\|/g, '\\|').replace(/\n+/g, ' '))
  )
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const norm = rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')])
  return [`| ${norm[0].join(' | ')} |`, `|${' --- |'.repeat(width)}`, ...norm.slice(1).map((r) => `| ${r.join(' | ')} |`)].join('\n')
}

/** HTML (страница, письмо, вывод mammoth) в Markdown. Скрипты, стили и формы отбрасываются. */
export function htmlToMarkdown(html: string): string {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html
  const clean = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|svg|head|form|button|select|iframe)\b[\s\S]*?<\/\1>/gi, '')
  const out: string[] = []
  const block = /<(h[1-6]|p|ul|ol|pre|blockquote|table|hr|div|section|article|header|footer|main)\b[^>]*>([\s\S]*?)(<\/\1>|$)|<hr\b[^>]*\/?>/gi
  let at = 0
  const loose = (text: string): void => {
    const t = inlineMd(text)
    if (t) out.push(t)
  }
  // блоки со вложенными тегами того же типа (список в списке, div в div) берутся целиком
  const takeBalanced = (tag: string, from: number): { inner: string; end: number } => {
    const open = new RegExp(`<${tag}\\b[^>]*>`, 'gi')
    const close = new RegExp(`</${tag}>`, 'gi')
    let depth = 0
    let pos = from
    for (;;) {
      open.lastIndex = pos
      close.lastIndex = pos
      const o = open.exec(clean)
      const c = close.exec(clean)
      if (!c) return { inner: clean.slice(clean.indexOf('>', from) + 1), end: clean.length }
      if (o && o.index < c.index) {
        depth += 1
        pos = o.index + o[0].length
      } else {
        depth -= 1
        pos = c.index + c[0].length
        if (depth === 0) return { inner: clean.slice(clean.indexOf('>', from) + 1, c.index), end: pos }
      }
    }
  }
  for (let m = block.exec(clean); m; m = block.exec(clean)) {
    if (m.index < at) continue
    loose(clean.slice(at, m.index))
    if (!m[1]) {
      out.push('---')
      at = m.index + m[0].length
      continue
    }
    const tag = m[1].toLowerCase()
    const { inner, end } = takeBalanced(tag, m.index)
    at = end
    block.lastIndex = end
    if (/^h[1-6]$/.test(tag)) out.push(`${'#'.repeat(Number(tag[1]))} ${inlineMd(inner)}`)
    else if (tag === 'p') loose(inner)
    else if (tag === 'ul' || tag === 'ol') out.push(listMd(inner, tag === 'ol', 0))
    else if (tag === 'pre') out.push(`\`\`\`\n${decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\n$/, '')}\n\`\`\``)
    else if (tag === 'blockquote') out.push(`> ${inlineMd(inner.replace(/<\/?p\b[^>]*>/gi, ' '))}`)
    else if (tag === 'table') out.push(tableMd(inner))
    else if (tag === 'hr') out.push('---')
    else {
      const nestedMd = htmlToMarkdown(inner)
      if (nestedMd) out.push(nestedMd)
    }
  }
  loose(clean.slice(at))
  return out.filter((s) => s.trim()).join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

/** Markdown в простой текст: без разметки, списки с тире, таблицы через табуляцию. */
export function markdownToText(md: string): string {
  const plain = (spans: Span[]): string =>
    spans.map((s) => (s.image !== undefined ? `[картинка${s.text ? `: ${s.text}` : ''}]` : s.href && s.href !== s.text ? `${s.text} (${s.href})` : s.text)).join('')
  return (
    parseMarkdown(md)
      .map((b) => {
        switch (b.kind) {
          case 'heading':
          case 'paragraph':
            return plain(b.spans)
          case 'quote':
            return `\u00ab${plain(b.spans)}\u00bb`
          case 'code':
            return b.text
          case 'hr':
            return '\u2014'.repeat(3)
          case 'list': {
            // номера считаются на каждом уровне отдельно
            const counters: number[] = []
            return b.items
              .map((it) => {
                counters.length = it.depth + 1
                counters[it.depth] = (counters[it.depth] ?? (it.depth === 0 ? b.start - 1 : 0)) + 1
                return `${'  '.repeat(it.depth)}${it.ordered ? `${counters[it.depth]}.` : '\u2013'} ${plain(it.spans)}`
              })
              .join('\n')
          }
          case 'table':
            return [b.head, ...b.rows].map((r) => r.map(plain).join('\t')).join('\n')
        }
      })
      .join('\n\n') + '\n'
  )
}
