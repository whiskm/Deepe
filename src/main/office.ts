import { DOMParser, XMLSerializer, type Element, type Document } from '@xmldom/xmldom'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { extname, isAbsolute, posix } from 'node:path'
import JSZip from 'jszip'
import { isAllowed, realPath } from './access'
import { beforeChange } from './checkpoints'
import { produced } from './deliverables'
import type { ToolDef } from './tools'

type Edit = Record<string, unknown>
const xml = new XMLSerializer()
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const nodes = (root: Element | Document, name: string) => Array.from(root.getElementsByTagNameNS('*', name))
const children = (parent: Element, name: string) => Array.from(parent.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).localName === name)
function check(v: unknown, error: string): asserts v {
  if (!v) throw new Error(error)
}
async function read(zip: JSZip, path: string): Promise<Document> {
  const entry = zip.file(path)
  check(entry, 'Нет части документа ' + path)
  const s = await entry.async('string')
  check(!/<!DOCTYPE|<!ENTITY/i.test(s), 'Недопустимые определения XML')
  return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message) } }).parseFromString(s, 'application/xml')
}
function text(v: unknown): string {
  check(typeof v === 'string' && !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(v), 'Ожидается текст')
  return v
}
function setText(e: Element, s: string): void {
  e.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
  e.textContent = s
}
async function editWord(zip: JSZip, edits: Edit[]): Promise<void> {
  const doc = await read(zip, 'word/document.xml')
  const paras = nodes(doc, 'p').filter(p => p.namespaceURI === word)
  for (const e of edits) {
    const index = Number(e.paragraph) - 1
    const search = e.find === undefined ? '' : text(e.find)
    check(e.paragraph !== undefined || search, 'Нужен номер абзаца или точный фрагмент find')
    const matches = paras.filter((p,i) => (e.paragraph === undefined || i === index) && nodes(p,'t').map(t=>t.textContent).join('').includes(search))
    check(matches.length === 1, 'Ожидался один абзац, найдено ' + matches.length)
    const p = matches[0]
    check(!nodes(p,'fldChar').length && !nodes(p,'p').length, 'В абзаце есть сложные поля или вложенный текст')
    if (e.text !== undefined) {
      const value = text(e.text)
      const runs = nodes(p,'t').filter(n => n.namespaceURI === word)
      const all = runs.map(n => n.textContent).join('')
      const start = all.indexOf(search)
      check(start >= 0 && (!search || start === all.lastIndexOf(search)), 'Уточните фрагмент внутри абзаца')
      const end = search ? start + search.length : all.length
      if (!runs.length) {
        const r = doc.createElementNS(word,'w:r')
        const t = doc.createElementNS(word,'w:t')
        r.appendChild(t); p.appendChild(r); runs.push(t)
      }
      let offset = 0, inserted = false
      for (const node of runs) {
        const before = node.textContent ?? ''
        const next = offset + before.length
        if ((next > start && offset < end) || (!all && !inserted)) {
          setText(node, before.slice(0,Math.max(0,start-offset)) + (inserted ? '' : value) + before.slice(Math.max(0,end-offset)))
          inserted = true
        }
        offset = next
      }
    }
    if (e.paragraphStyle !== undefined) {
      const id = text(e.paragraphStyle)
      const styles = await read(zip,'word/styles.xml')
      check(nodes(styles,'style').some(n => n.getAttributeNS(word,'styleId') === id && n.getAttributeNS(word,'type') === 'paragraph'), 'Стиль абзаца не найден')
      const pp = children(p,'pPr')[0] ?? p.insertBefore(doc.createElementNS(word,'w:pPr'),p.firstChild)
      const st = children(pp,'pStyle')[0] ?? pp.insertBefore(doc.createElementNS(word,'w:pStyle'),pp.firstChild)
      st.setAttributeNS(word,'w:val',id)
    }
    check(e.text !== undefined || e.paragraphStyle !== undefined, 'Нужен text или paragraphStyle')
  }
  zip.file('word/document.xml',xml.serializeToString(doc))
}
function address(v: unknown) {
  const ref = text(v).toUpperCase()
  const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
  check(m, 'Нужен адрес ячейки A1')
  const col = [...m[1]].reduce((x,c)=>x*26+c.charCodeAt(0)-64,0)
  check(col<=16384 && +m[2]<=1048576, 'Адрес за пределами листа')
  return {ref,col,row:+m[2]}
}
function sheetPath(sheet: Element, rels: Document): string {
  const id = Array.from(sheet.attributes).find(a=>a.localName==='id')?.value
  const rel = nodes(rels,'Relationship').find(r=>r.getAttribute('Id')===id)
  const target = rel?.getAttribute('Target') ?? ''
  const path = posix.normalize(target.startsWith('/') ? target.slice(1) : 'xl/'+target)
  check(/^xl\/worksheets\/[^/]+\.xml$/.test(path), 'Неизвестный путь листа')
  return path
}

async function editExcel(zip: JSZip, edits: Edit[]): Promise<void> {
  const book = await read(zip,'xl/workbook.xml')
  const rels = await read(zip,'xl/_rels/workbook.xml.rels')
  const opened = new Map<string,Document>()
  for (const e of edits) {
    const sheet = nodes(book,'sheet').find(s => e.sheet === undefined || s.getAttribute('name')===e.sheet)
    check(sheet, 'Лист не найден')
    const path = sheetPath(sheet,rels)
    const doc = opened.get(path) ?? await read(zip,path)
    opened.set(path,doc)
    const data = nodes(doc,'sheetData')[0]
    check(data,'Нет таблицы ячеек')
    const make = (tag: string) => doc.createElementNS(data.namespaceURI,tag)
    const a = address(e.cell)
    const rows = children(data,'row')
    let row = rows.find(r=>Number(r.getAttribute('r')) === a.row)
    if (!row) {
      row = make('row')
      row.setAttribute('r',String(a.row))
      data.insertBefore(row, rows.find(r=>Number(r.getAttribute('r'))>a.row) ?? null)
    }
    const cells = children(row,'c')
    let c = cells.find(n=>n.getAttribute('r')===a.ref)
    if (!c) {
      c = make('c')
      c.setAttribute('r',a.ref)
      row.insertBefore(c,cells.find(n=>address(n.getAttribute('r')).col>a.col) ?? children(row,'extLst')[0] ?? null)
      nodes(doc,'dimension')[0]?.parentNode?.removeChild(nodes(doc,'dimension')[0])
      row.removeAttribute('spans')
    }
    check(['formula','value','styleFrom'].some(k=>k in e), 'Укажите value, formula или styleFrom')
    if (e.styleFrom !== undefined) {
      const ref = address(e.styleFrom).ref
      const from = nodes(data,'c').find(n=>n.getAttribute('r')===ref)
      check(from, 'Нет ячейки-образца ' + ref)
      c.setAttribute('s',from.getAttribute('s') ?? '0')
    }
    if (!('formula' in e || 'value' in e)) continue
    check(!('formula' in e && 'value' in e),'Нельзя одновременно задать значение и формулу')
    const old = children(c,'f')[0]
    check(!old || !old.hasAttribute('t') || old.getAttribute('t')==='normal','Общую или массивную формулу менять нельзя')
    for (const tag of ['f','v','is']) for (const el of children(c,tag)) c.removeChild(el)
    c.removeAttribute('t')
    const add = (tag: string) => c.insertBefore(make(tag),children(c,'extLst')[0] ?? null)
    if ('formula' in e) {
      const f = text(e.formula).trim().replace(/^=/,'')
      check(f && f.length <= 8192,'Проверьте длину формулы')
      add('f').textContent = f
    } else if (typeof e.value==='string') {
      check(e.value.length <= 32767,'Текст ячейки слишком длинный')
      c.setAttribute('t','inlineStr')
      const t = make('t')
      setText(t, text(e.value)); add('is').appendChild(t)
    } else if (e.value !== null) {
      check(typeof e.value==='boolean' || Number.isFinite(e.value),'Неверное значение ячейки')
      if (typeof e.value==='boolean') c.setAttribute('t','b')
      add('v').textContent = String(Number(e.value))
    }
  }
  for (const [path,doc] of opened) zip.file(path,xml.serializeToString(doc))
  const root = book.documentElement!
  const calc = nodes(book,'calcPr')[0] ?? root.insertBefore(book.createElementNS(root.namespaceURI,'calcPr'),children(root,'extLst')[0] ?? null)
  calc.setAttribute('fullCalcOnLoad','1')
  zip.file('xl/workbook.xml',xml.serializeToString(book))
  if (zip.file('xl/calcChain.xml')) {
    zip.remove('xl/calcChain.xml')
    for (const [file,doc] of [['xl/_rels/workbook.xml.rels',rels],['[Content_Types].xml',await read(zip,'[Content_Types].xml')]] as const) {
      for (const el of nodes(doc,'*')) if (/\/calcChain$/.test(el.getAttribute('Type') ?? '') || el.getAttribute('PartName')==='/xl/calcChain.xml') el.parentNode?.removeChild(el)
      zip.file(file,xml.serializeToString(doc))
    }
  }
}
async function openOffice(input: Buffer): Promise<JSZip> {
  const z = await JSZip.loadAsync(input)
  let total = 0
  for (const f of Object.values(z.files)) {
    total += (f as { _data?: {uncompressedSize:number} })._data?.uncompressedSize ?? 0
    check(total<128*1024*1024 && !f.name.startsWith('_xmlsignatures/'), 'Подписанный или слишком большой документ')
  }
  return z
}

/** Тот же порядок абзацев и те же адреса ячеек, что и при office_edit. */
export async function officeText(input: Buffer, kind: string): Promise<string> {
  const zip = await openOffice(input)
  const lines: string[] = []
  let count = 0
  function add(line: string): void {
    count += line.length + 1
    check(count <= 8 * 1024 * 1024 && lines.length < 200000, 'Слишком большой документ для чтения целиком')
    lines.push(line)
  }
  const inline = (el: Element) => nodes(el,'t').map(t => t.textContent).join('')
  if (kind === '.docx') {
    const doc = await read(zip,'word/document.xml')
    const paras = nodes(doc,'p').filter(p => p.namespaceURI === word)
    for (const [i, p] of paras.entries()) {
      const style = children(children(p,'pPr')[0] ?? p,'pStyle')[0]?.getAttributeNS(word,'val')
      add('¶' + (i+1) + (style ? ' [' + style + ']' : '') + ' ' + inline(p))
    }
  } else {
    check(kind === '.xlsx', 'Поддерживаются DOCX и XLSX')
    const book = await read(zip,'xl/workbook.xml')
    const rels = await read(zip,'xl/_rels/workbook.xml.rels')
    const strings = zip.file('xl/sharedStrings.xml')
      ? nodes(await read(zip,'xl/sharedStrings.xml'),'si').map(inline) : []
    const seen = new Set<string>()
    for (const sheet of nodes(book,'sheet')) {
      const path = sheetPath(sheet,rels)
      check(!seen.has(path),'Дублирующийся лист')
      seen.add(path)
      const doc = await read(zip,path)
      add('Лист «' + sheet.getAttribute('name') + '»')
      const data = nodes(doc,'sheetData')[0]
      if (!data) continue
      for (const c of nodes(data,'c')) {
        const type = c.getAttribute('t')
        const raw = children(c,'v')[0]?.textContent ?? ''
        const formula = children(c,'f')[0]?.textContent
        const style = c.getAttribute('s') || '0'
        const value = formula ? '=' + formula
          : type === 's' ? JSON.stringify(strings[Number(raw)] ?? '')
          : type === 'inlineStr' ? JSON.stringify(inline(c))
          : type === 'b' ? (raw === '1' ? 'TRUE' : 'FALSE') : raw
        add(c.getAttribute('r') + ' [стиль ' + style + '] ' + value)
      }
    }
  }
  return lines.join('\n')
}

export async function readOfficeFile(path: string): Promise<string> {
  const stat = await fs.stat(path)
  check(stat.isFile() && stat.size < 48*1024*1024, 'Документ должен быть меньше 48 МБ')
  return officeText(await fs.readFile(path),extname(path).toLowerCase())
}

export async function patchOffice(input: Buffer, kind: string, edits: Edit[]): Promise<Buffer> {
  check(edits.length && edits.length <= 500 && edits.every(e=>e && typeof e==='object'), 'Нужно от 1 до 500 правок')
  const z = await openOffice(input)
  if (kind==='.docx') await editWord(z,edits)
  else if (kind==='.xlsx') await editExcel(z,edits)
  else throw new Error('Поддерживаются DOCX и XLSX')
  return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'})
}
export const officeTool: ToolDef = {
  name:'office_edit', dangerous:true,
  description:'Изменить на месте существующий DOCX или XLSX с откатом. Для Word paragraph с 1 или однозначный find, text заменяет фрагмент или абзац, paragraphStyle — ID стиля. Для Excel sheet по имени, cell A1, value (null очищает), formula на английском или styleFrom с адресом образца того же листа. Пересчёт при открытии в Excel.',
  parameters:{type:'object',required:['path','edits'],properties:{path:{type:'string'},edits:{type:'array',items:{type:'object',properties:{
    paragraph:{type:'integer'},find:{type:'string'},text:{type:'string'},paragraphStyle:{type:'string'},sheet:{type:'string'},cell:{type:'string'},value:{},formula:{type:'string'},styleFrom:{type:'string'}
  }}}}},
  run:async (a,signal,ctx)=>{
    const raw = String(a.path ?? '')
    if (!isAbsolute(raw) || !await isAllowed(raw) || !Array.isArray(a.edits)) return 'Проверь путь, разрешения и edits'
    const path = await realPath(raw)
    const st = await fs.stat(path)
    check(st.isFile() && st.size<48*1024*1024,'Документ должен быть меньше 48 МБ')
    const bytes = await fs.readFile(path)
    const out = await patchOffice(bytes,extname(path).toLowerCase(),a.edits)
    const temp = path+'.'+randomUUID()+'.tmp'
    try {
      await fs.writeFile(temp,out,{flag:'wx',mode:st.mode})
      await beforeChange(ctx?.sessionId,path)
      signal?.throwIfAborted()
      check(await isAllowed(path) && bytes.equals(await fs.readFile(path)), 'Файл изменился во время правки')
      await fs.rename(temp,path)
      produced(path)
      return 'Документ сохранён. Правок — '+a.edits.length
    } finally { await fs.rm(temp,{force:true}) }
  }
}
