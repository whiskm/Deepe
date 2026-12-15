// Unit tests for archives and documents: zip, tar and tar.gz (src/main/archives.ts), Excel, csv, pptx,
// OpenDocument, epub and rtf (src/main/docText.ts), folders of the chat workspace (src/main/workspace.ts).
// Run: node --test scripts/check-archives.cjs
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { gzipSync } = require('node:zlib')
const ts = require('typescript')
const JSZip = require('jszip')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const ar = require('../src/main/archives.ts')
const doc = require('../src/main/docText.ts')
const ws = require('../src/main/workspace.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const tmp = mkdtempSync(join(tmpdir(), 'deepe-archives-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const fresh = (name) => {
  const dir = join(tmp, `${++n}-${name}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** tar без внешних программ: заголовки ustar по 512 байт, длинные имена записью GNU «L». */
function tarOf(entries) {
  const blocks = []
  const header = (name, size, type, mtime = 1700000000) => {
    const h = Buffer.alloc(512)
    h.write(name.slice(0, 100), 0, 'utf8')
    h.write('0000644\0', 100)
    h.write('0000000\0', 108)
    h.write('0000000\0', 116)
    h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
    h.write(`${mtime.toString(8).padStart(11, '0')}\0`, 136)
    h.write('        ', 148)
    h.write(type, 156)
    h.write('ustar\0', 257)
    h.write('00', 263)
    let sum = 0
    for (const b of h) sum += b
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    return h
  }
  const pad = (buf) => Buffer.concat([buf, Buffer.alloc((512 - (buf.length % 512)) % 512)])
  for (const e of entries) {
    const body = Buffer.from(e.body ?? '')
    const nameBytes = Buffer.from(e.name, 'utf8')
    if (nameBytes.length > 100) {
      blocks.push(header('././@LongLink', nameBytes.length + 1, 'L'), pad(Buffer.concat([nameBytes, Buffer.from([0])])))
    }
    blocks.push(header(e.name, e.type === '5' ? 0 : body.length, e.type ?? '0'))
    if (e.type !== '5' && body.length > 0) blocks.push(pad(body))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

/* ---------------- пути записей ---------------- */

test('entry paths: «..», absolute paths and drives are refused, Windows names are cleaned', () => {
  assert.deepEqual(ar.safeEntryParts('папка/файл.txt'), ['папка', 'файл.txt'])
  assert.deepEqual(ar.safeEntryParts('a\\b\\c.txt'), ['a', 'b', 'c.txt'])
  assert.deepEqual(ar.safeEntryParts('./a//b/'), ['a', 'b'])
  assert.equal(ar.safeEntryParts('../evil.txt'), null)
  assert.equal(ar.safeEntryParts('a/../../evil.txt'), null)
  assert.equal(ar.safeEntryParts('/etc/passwd'), null)
  assert.equal(ar.safeEntryParts('C:/Windows/x.dll'), null)
  assert.deepEqual(ar.safeEntryParts('отчёт: итог?.txt'), ['отчёт_ итог_.txt'])
  assert.deepEqual(ar.safeEntryParts('con.txt'), ['_con.txt'])
  assert.deepEqual(ar.safeEntryParts('nul'), ['_nul'])
  assert.deepEqual(ar.safeEntryParts('имя с точкой в конце.'), ['имя с точкой в конце'])
  assert.equal(ar.safeEntryParts(''), null)
})

test('zip names: Info-ZIP unicode field, UTF-8 flag, UTF-8 without the flag, DOS 866', () => {
  const name = 'Отчёт.docx'
  const utf8 = Buffer.from(name, 'utf8')
  const cp866 = Buffer.from([0x8e, 0xe2, 0xe7, 0xf1, 0xe2, 0x2e, 0x64, 0x6f, 0x63, 0x78]) // «Отчёт.docx» в 866
  assert.equal(ar.decodeZipName(utf8, true), name)
  assert.equal(ar.decodeZipName(utf8, false), name)
  assert.equal(ar.decodeZipName(cp866, false), name)
  const field = { id: 0x7075, data: Buffer.concat([Buffer.from([1, 0, 0, 0, 0]), utf8]) }
  assert.equal(ar.decodeZipName(Buffer.from('????.docx'), false, [field]), name)
})

/* ---------------- zip ---------------- */

test('a folder packs into zip and unpacks back with Russian names, nested folders and dates', async () => {
  const src = fresh('src')
  mkdirSync(join(src, 'Проект', 'код', 'пусто'), { recursive: true })
  mkdirSync(join(src, 'Проект', 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(src, 'Проект', 'читай меня.txt'), 'Привет, мир')
  writeFileSync(join(src, 'Проект', 'код', 'main.js'), 'console.log(1)\n'.repeat(1000))
  writeFileSync(join(src, 'Проект', 'node_modules', 'x', 'big.js'), 'x')
  const bin = Buffer.from(Array.from({ length: 70000 }, (_v, i) => (i * 7) % 256))
  writeFileSync(join(src, 'Проект', 'данные.bin'), bin)
  const packed = await ar.collectPackItems([join(src, 'Проект')])
  assert.ok(packed.skipped.some((s) => s.includes('node_modules')), 'node_modules пропущена')
  assert.ok(packed.items.some((i) => i.rel === 'Проект/код/пусто/'), 'пустая папка в архиве есть')
  const zipPath = join(src, 'проект.zip')
  const made = await ar.writeZip(zipPath, packed.items)
  assert.equal(made.count, 3)
  assert.equal(await ar.archiveKind(zipPath), 'zip')

  const entries = await ar.listArchive(zipPath, 'zip')
  const names = entries.filter((e) => !e.dir).map((e) => e.name).sort()
  assert.deepEqual(names, ['Проект/данные.bin', 'Проект/код/main.js', 'Проект/читай меня.txt'])
  assert.ok(entries.find((e) => e.name === 'Проект/код/main.js').packed < 15000, 'сжато')

  const out = fresh('out')
  const r = await ar.extractArchive(zipPath, 'zip', out)
  assert.equal(r.written.length, 3)
  assert.equal(readFileSync(join(out, 'Проект', 'читай меня.txt'), 'utf8'), 'Привет, мир')
  assert.deepEqual(readFileSync(join(out, 'Проект', 'данные.bin')), bin)
  assert.ok(existsSync(join(out, 'Проект', 'код', 'пусто')))
  const before = statSync(join(src, 'Проект', 'читай меня.txt')).mtimeMs
  const after = statSync(join(out, 'Проект', 'читай меня.txt')).mtimeMs
  assert.ok(Math.abs(before - after) < 3000, 'дата файла сохранена (DOS время с точностью 2 с)')

  const one = await ar.readArchiveEntry(zipPath, 'zip', 'Проект/читай меня.txt', 1024)
  assert.equal(one.toString('utf8'), 'Привет, мир')
  assert.match(String(await ar.readArchiveEntry(zipPath, 'zip', 'нет.txt', 1024)), /нет файла/)
  assert.match(String(await ar.readArchiveEntry(zipPath, 'zip', 'Проект/код/main.js', 100).catch((e) => e.message)), /больше/)
})

test('appending to a zip keeps old entries, a broken write leaves the old archive whole', async () => {
  const dir = fresh('append')
  writeFileSync(join(dir, 'a.txt'), 'A')
  writeFileSync(join(dir, 'b.txt'), 'B')
  const zipPath = join(dir, 'x.zip')
  await ar.writeZip(zipPath, [{ abs: join(dir, 'a.txt'), rel: 'a.txt' }])
  await ar.writeZip(zipPath, [{ abs: join(dir, 'b.txt'), rel: 'docs/b.txt' }], { append: true })
  const names = (await ar.listArchive(zipPath, 'zip')).filter((e) => !e.dir).map((e) => e.name).sort()
  assert.deepEqual(names, ['a.txt', 'docs/b.txt'])
  const size = statSync(zipPath).size
  await assert.rejects(ar.writeZip(zipPath, [{ abs: join(dir, 'нет такого.txt'), rel: 'c.txt' }], { append: true }))
  assert.equal(statSync(zipPath).size, size, 'архив не испорчен')
  assert.deepEqual(require('node:fs').readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'временный файл убран')
})

test('thousands of files pack without opening them all at once', async () => {
  const dir = fresh('many')
  const items = []
  for (let i = 0; i < 3000; i++) {
    const p = join(dir, `f${i}.txt`)
    writeFileSync(p, `file ${i}`)
    items.push({ abs: p, rel: `many/f${i}.txt` })
  }
  const zipPath = join(fresh('many-out'), 'many.zip')
  const r = await ar.writeZip(zipPath, items, { level: 1 })
  assert.equal(r.count, 3000)
  const list = await ar.listArchive(zipPath, 'zip')
  assert.equal(list.filter((e) => !e.dir).length, 3000)
  assert.equal((await ar.readArchiveEntry(zipPath, 'zip', 'many/f2999.txt', 100)).toString(), 'file 2999')
})

test('zip-slip, links, macOS litter and encrypted entries are skipped, the rest unpacks', async () => {
  const zip = new JSZip()
  zip.file('../evil.txt', 'злое')
  zip.file('ok/../../../evil2.txt', 'злое')
  zip.file('good/файл.txt', 'хорошее')
  zip.file('__MACOSX/good/._файл.txt', 'мусор')
  zip.file('good/.DS_Store', 'мусор')
  zip.file('link', 'target', { unixPermissions: 0o120777 })
  const dir = fresh('slip')
  const zipPath = join(dir, 'slip.zip')
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }))
  const out = join(dir, 'out')
  const r = await ar.extractArchive(zipPath, 'zip', out)
  assert.deepEqual(r.written, ['good/файл.txt'])
  const why = Object.fromEntries(r.skipped.map((s) => [s.name, s.why]))
  assert.equal(why['../evil.txt'], 'опасный путь')
  assert.equal(why['ok/../../../evil2.txt'], 'опасный путь')
  assert.equal(why['link'], 'ссылка')
  assert.equal(why['good/.DS_Store'], 'служебный файл macOS')
  assert.equal(why['__MACOSX/good/._файл.txt'], 'служебный файл macOS')
  assert.ok(!existsSync(join(dir, 'evil.txt')) && !existsSync(join(tmp, 'evil2.txt')))
  assert.match(ar.extractSummary(out, r), /Пропущено \(5\)/, 'папки без файлов в отчёт не идут')
  assert.ok(!existsSync(join(out, '__MACOSX')))
})

test('existing files stay unless overwrite, the hook sees each overwritten file first', async () => {
  const dir = fresh('overwrite')
  const zip = new JSZip()
  zip.file('a.txt', 'новое')
  zip.file('b.txt', 'новое')
  const zipPath = join(dir, 'x.zip')
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))
  const out = join(dir, 'out')
  mkdirSync(out)
  writeFileSync(join(out, 'a.txt'), 'старое')
  const kept = await ar.extractArchive(zipPath, 'zip', out)
  assert.deepEqual(kept.existed, ['a.txt'])
  assert.deepEqual(kept.written, ['b.txt'])
  assert.equal(readFileSync(join(out, 'a.txt'), 'utf8'), 'старое')
  assert.match(ar.extractSummary(out, kept), /overwrite: true/)
  const seen = []
  const replaced = await ar.extractArchive(zipPath, 'zip', out, { overwrite: true, beforeOverwrite: async (p) => seen.push(readFileSync(p, 'utf8')) })
  assert.deepEqual(replaced.written.sort(), ['a.txt', 'b.txt'])
  assert.deepEqual(seen.sort(), ['новое', 'старое'], 'хук видит старое содержимое до записи')
  assert.equal(readFileSync(join(out, 'a.txt'), 'utf8'), 'новое')
})

test('only: a single file or a folder; limits stop a too large archive', async () => {
  const zip = new JSZip()
  zip.file('docs/a.md', 'a')
  zip.file('docs/sub/b.md', 'b')
  zip.file('src/c.js', 'c')
  const dir = fresh('only')
  const zipPath = join(dir, 'x.zip')
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))
  const r1 = await ar.extractArchive(zipPath, 'zip', join(dir, 'o1'), { only: ['docs/'] })
  assert.deepEqual(r1.written.sort(), ['docs/a.md', 'docs/sub/b.md'])
  const r2 = await ar.extractArchive(zipPath, 'zip', join(dir, 'o2'), { only: ['src/c.js'] })
  assert.deepEqual(r2.written, ['src/c.js'])
  await assert.rejects(ar.extractArchive(zipPath, 'zip', join(dir, 'o3'), { limits: { entries: 2, bytes: 1e9 } }), /больше 2 записей/)
  await assert.rejects(ar.extractArchive(zipPath, 'zip', join(dir, 'o4'), { limits: { entries: 100, bytes: 2 } }), /объём больше/)
  const ctl = new AbortController()
  ctl.abort()
  await assert.rejects(ar.extractArchive(zipPath, 'zip', join(dir, 'o5'), { signal: ctl.signal }), /остановлена/)
})

test('a zip bomb entry is marked and not unpacked', async () => {
  // 70 МБ нулей сжимаются примерно в 70 КБ: больше 64 МБ и сжатие больше 1000 раз
  const zip = new JSZip()
  zip.file('bomb.bin', Buffer.alloc(70 * 1024 * 1024))
  zip.file('ok.txt', 'ok')
  const dir = fresh('bomb')
  const zipPath = join(dir, 'bomb.zip')
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } }))
  const list = await ar.listArchive(zipPath, 'zip')
  assert.equal(list.find((e) => e.name === 'bomb.bin').skip, 'подозрительно сильное сжатие')
  const r = await ar.extractArchive(zipPath, 'zip', join(dir, 'out'))
  assert.deepEqual(r.written, ['ok.txt'])
  assert.ok(!existsSync(join(dir, 'out', 'bomb.bin')))
})

test('a damaged zip is an error with a message, not a crash', async () => {
  const dir = fresh('bad')
  const p = join(dir, 'bad.zip')
  writeFileSync(p, Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(100, 7)]))
  assert.equal(await ar.archiveKind(p), 'zip')
  await assert.rejects(ar.listArchive(p, 'zip'), (err) => err instanceof Error && err.message.length > 0)
  writeFileSync(join(dir, 'plain.txt'), 'не архив')
  assert.equal(await ar.archiveKind(join(dir, 'plain.txt')), null)
})

/* ---------------- tar и tar.gz ---------------- */

test('tar and tar.gz: files, folders, long names, links skipped, «..» refused', async () => {
  const longName = `${'очень-длинная-папка/'.repeat(6)}файл.txt`
  const raw = tarOf([
    { name: 'proj/', type: '5' },
    { name: 'proj/readme.md', body: '# Заголовок' },
    { name: longName, body: 'длинное имя' },
    { name: 'proj/link', type: '2' },
    { name: '../evil.txt', body: 'злое' },
    { name: 'proj/empty.txt', body: '' }
  ])
  const dir = fresh('tar')
  const tarPath = join(dir, 'x.tar')
  const tgzPath = join(dir, 'x.tar.gz')
  writeFileSync(tarPath, raw)
  writeFileSync(tgzPath, gzipSync(raw))
  assert.equal(await ar.archiveKind(tarPath), 'tar')
  assert.equal(await ar.archiveKind(tgzPath), 'tgz')
  for (const [path, kind] of [[tarPath, 'tar'], [tgzPath, 'tgz']]) {
    const list = await ar.listArchive(path, kind)
    assert.ok(list.some((e) => e.name === longName), `${kind}: длинное имя`)
    assert.equal(list.find((e) => e.name === 'proj/link').skip, 'ссылка')
    const out = join(dir, `out-${kind}`)
    const r = await ar.extractArchive(path, kind, out)
    assert.deepEqual(r.written.sort(), [longName, 'proj/empty.txt', 'proj/readme.md'].sort(), kind)
    assert.equal(readFileSync(join(out, ...longName.split('/')), 'utf8'), 'длинное имя')
    assert.equal(readFileSync(join(out, 'proj', 'empty.txt'), 'utf8'), '')
    assert.ok(r.skipped.some((s) => s.name === '../evil.txt' && s.why === 'опасный путь'))
    assert.equal(statSync(join(out, 'proj', 'readme.md')).mtimeMs, 1700000000 * 1000)
    assert.equal((await ar.readArchiveEntry(path, kind, 'proj/readme.md', 100)).toString(), '# Заголовок')
  }
})

test('a cut tar is an error', async () => {
  const raw = tarOf([{ name: 'a.txt', body: 'x'.repeat(5000) }])
  const dir = fresh('cut')
  const p = join(dir, 'cut.tar')
  writeFileSync(p, raw.subarray(0, 1500))
  await assert.rejects(ar.extractArchive(p, 'tar', join(dir, 'out')), /оборвался/)
})

test('listing text for the model counts files and sizes', () => {
  const text = ar.entriesText([
    { name: 'a/', size: 0, packed: 0, dir: true },
    { name: 'a/b.txt', size: 2048, packed: 100, dir: false },
    { name: 'c.bin', size: 3 * 1024 * 1024, packed: 1, dir: false, skip: 'зашифрован паролем' }
  ], 1)
  assert.match(text, /^2 файлов, 3,0 МБ/)
  assert.match(text, /a\/b\.txt · 2 КБ/)
  assert.match(text, /… и ещё 1/)
})

/* ---------------- Excel и таблицы ---------------- */

test('xlsx written by Deepe reads back: numbers, booleans, text with XML signs, several sheets', async () => {
  const rows = [['Имя', 'Сумма', 'Оплачено'], ['Аня & <Ко>', 1234.5, true], ['Боб "Б"', -7, false], [null, 0, '']]
  const buf = await doc.writeXlsx([{ name: 'Продажи', rows }, { name: 'Продажи', rows: [['x']] }, { name: 'a/b?c*d', rows: [] }])
  const sheets = await doc.readXlsx(buf)
  assert.deepEqual(sheets.map((s) => s.name), ['Продажи', 'Продажи (2)', 'a_b_c_d'])
  assert.deepEqual(sheets[0].rows[1], ['Аня & <Ко>', 1234.5, true])
  assert.deepEqual(sheets[0].rows[2], ['Боб "Б"', -7, false])
  assert.equal(sheets[0].rows[3][1], 0)
  const zip = await JSZip.loadAsync(buf)
  assert.match(await zip.file('xl/worksheets/sheet1.xml').async('string'), /state="frozen"/)
  assert.match(doc.sheetsText(sheets), /\[лист «Продажи», 4 строк\]\nИмя;Сумма;Оплачено/)
})

test('xlsx from Excel: shared strings, dates by style, formulas with cached values, gaps between cells', async () => {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types/>')
  zip.file('xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Лист1" sheetId="1" r:id="rId1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Дата</t></si><si><r><t>Ито</t></r><r><t>го</t></r></si><si><t xml:space="preserve"> с пробелом </t></si></sst>')
  zip.file('xl/styles.xml', '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>')
  zip.file('xl/worksheets/sheet1.xml',
    '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" s="1"><v>45292</v></c><c r="B2" t="str"><f>A1</f><v>Дата</v></c><c r="C2"><f>SUM(1,2)</f><v>3</v></c></row>' +
    '<row r="4"><c r="A4" t="s"><v>2</v></c><c r="B4" t="e"><v>#DIV/0!</v></c></row>' +
    '</sheetData></worksheet>')
  const sheets = await doc.readXlsx(await zip.generateAsync({ type: 'nodebuffer' }))
  assert.equal(sheets[0].name, 'Лист1')
  assert.deepEqual(sheets[0].rows[0], ['Дата', null, 'Итого'])
  assert.deepEqual(sheets[0].rows[1], ['2024-01-01', 'Дата', 3])
  assert.deepEqual(sheets[0].rows[2], [])
  assert.deepEqual(sheets[0].rows[3], [' с пробелом ', '#DIV/0!'])
})

test('csv: delimiter guess, quotes, line breaks in a field, BOM, numbers in Russian format', () => {
  assert.equal(doc.csvDelimiter('a;b;c\n1;2;3'), ';')
  assert.equal(doc.csvDelimiter('a\tb\n1\t2'), '\t')
  assert.equal(doc.csvDelimiter('a,b\n1,2'), ',')
  assert.equal(doc.csvDelimiter('одна колонка'), ',')
  const rows = doc.parseCsv('\uFEFFимя;заметка\r\n"Аня";"строка 1\nстрока 2"\r\nБоб;"с ""кавычками"""\r\n')
  assert.deepEqual(rows, [['имя', 'заметка'], ['Аня', 'строка 1\nстрока 2'], ['Боб', 'с "кавычками"']])
  assert.deepEqual(doc.parseCsv('a,,c\n,,'), [['a', '', 'c'], ['', '', '']])
  assert.equal(doc.csvValue('1 234,5'), 1234.5)
  assert.equal(doc.csvValue('42'), 42)
  assert.equal(doc.csvValue('007'), '007', 'ведущий ноль: код, а не число')
  assert.equal(doc.csvValue('12345678901234567'), '12345678901234567', 'длинные номера не теряют цифры')
  assert.equal(doc.csvValue(''), null)
  assert.equal(doc.toCsv([['a;b', 'c"d', ' e', 'f\ng', 1, null]], ';'), '"a;b";"c""d";" e";"f\ng";1;')
  assert.deepEqual(doc.parseCsv(doc.toCsv([['a;b', 'c"d', 'f\ng']], ';'), ';'), [['a;b', 'c"d', 'f\ng']])
})

test('tables to Markdown and JSON and back', () => {
  const rows = [['имя', 'текст'], ['a|b', 'строка\nвторая'], ['c']]
  assert.equal(doc.toMarkdownTable(rows), '| имя | текст |\n| --- | --- |\n| a\\|b | строка вторая |\n| c |  |')
  assert.deepEqual(doc.rowsToObjects([['a', '', 'c'], [1, 2]]), [{ a: 1, col2: 2, c: null }])
  assert.deepEqual(doc.jsonToRows([{ a: 1, b: { x: 1 } }, { c: true }]), [['a', 'b', 'c'], [1, '{"x":1}', null], [null, null, true]])
  assert.deepEqual(doc.jsonToRows({ items: [{ a: 1 }] }), [['a'], [1]])
  assert.deepEqual(doc.jsonToRows([[1, 2], [3]]), [[1, 2], [3]])
  assert.deepEqual(doc.jsonToRows([1, 'x']), [[1], ['x']])
})

/* ---------------- pptx, OpenDocument, epub, rtf, html ---------------- */

test('pptx: slides in number order with paragraphs', async () => {
  const zip = new JSZip()
  const slide = (text) => `<p:sld><p:cSld><p:spTree><a:p><a:r><a:t>${text}</a:t></a:r></a:p><a:p><a:r><a:t>второй &amp; абзац</a:t></a:r></a:p></p:spTree></p:cSld></p:sld>`
  zip.file('ppt/slides/slide10.xml', slide('Десятый'))
  zip.file('ppt/slides/slide2.xml', slide('Второй'))
  zip.file('ppt/slides/slide1.xml', slide('Первый'))
  const text = await doc.readPptx(await zip.generateAsync({ type: 'nodebuffer' }))
  assert.match(text, /^\[слайд 1\]\nПервый\nвторой & абзац/)
  assert.ok(text.indexOf('Второй') < text.indexOf('Десятый'))
  await assert.rejects(doc.readPptx(await new JSZip().generateAsync({ type: 'nodebuffer' })), /не презентация/)
})

test('OpenDocument and epub: paragraphs, table cells, chapters in spine order', async () => {
  const odt = new JSZip()
  odt.file('content.xml', '<office:document-content><office:body><office:text><text:h>Заголовок</text:h><text:p>Абзац<text:s/>один</text:p>' +
    '<table:table><table:table-row><table:table-cell><text:p>A1</text:p></table:table-cell><table:table-cell><text:p>B1</text:p><text:p>ещё</text:p></table:table-cell></table:table-row>' +
    '<table:table-row><table:table-cell><text:p>A2</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>')
  const odtText = await doc.readOdf(await odt.generateAsync({ type: 'nodebuffer' }))
  assert.match(odtText, /Заголовок\nАбзац один/)
  assert.match(odtText, /A1\tB1 ещё\nA2$/)

  const epub = new JSZip()
  epub.file('mimetype', 'application/epub+zip')
  epub.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
  epub.file('OEBPS/content.opf', '<package><metadata><dc:title>Книга</dc:title></metadata><manifest>' +
    '<item id="c2" href="text/ch%202.xhtml"/><item id="c1" href="text/ch1.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>')
  epub.file('OEBPS/text/ch1.xhtml', '<html><body><h1>Глава 1</h1><p>Начало.</p></body></html>')
  epub.file('OEBPS/text/ch 2.xhtml', '<html><body><h1>Глава 2</h1><script>alert(1)</script><p>Конец.</p></body></html>')
  const book = await doc.readEpub(await epub.generateAsync({ type: 'nodebuffer' }))
  assert.match(book, /^Книга\n\nГлава 1\nНачало\.\n\nГлава 2\nКонец\./)
  assert.ok(!book.includes('alert'))
})

test('rtf: code page 1251, \\u escapes, paragraphs, skipped font and picture groups', () => {
  const rtf = '{\\rtf1\\ansi\\ansicpg1251\\deff0{\\fonttbl{\\f0 Arial;}}{\\*\\generator Word;}' +
    "\\pard\\'cf\\'f0\\'e8\\'e2\\'e5\\'f2\\par " +
    '\\u1052?\\u1080?\\u1088?\\par ' +
    '{\\pict\\pngblip 89504e47}\\tab table\\line end}'
  assert.equal(doc.rtfText(rtf), 'Привет\nМир\n\ttable\nend')
})

test('html to text: blocks on lines, scripts and styles dropped, entities decoded', () => {
  const html = '<html><head><title>T</title><style>p{}</style></head><body><h1>Заголовок</h1><p>Раз&nbsp;&amp;&#x20;два&#33;</p><ul><li>a</li><li>b</li></ul><script>x()</script></body></html>'
  const text = doc.htmlToText(html)
  assert.match(text, /Заголовок\nРаз & два!/)
  assert.match(text, /• a\n• b/)
  assert.ok(!text.includes('x()') && !text.includes('p{}'))
})

/* ---------------- рабочая папка ---------------- */

test('free names, folder copy without service folders and links, folder limits, tree text', async () => {
  const dir = fresh('ws')
  writeFileSync(join(dir, 'отчёт.pdf'), 'x')
  writeFileSync(join(dir, 'отчёт (2).pdf'), 'x')
  assert.equal(await ws.freePath(dir, 'отчёт.pdf'), join(dir, 'отчёт (3).pdf'))
  assert.equal(await ws.freePath(dir, 'новый.txt'), join(dir, 'новый.txt'))

  const src = join(dir, 'проект')
  mkdirSync(join(src, 'src'), { recursive: true })
  mkdirSync(join(src, '.git', 'objects'), { recursive: true })
  mkdirSync(join(src, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(src, 'src', 'main.ts'), 'export {}')
  writeFileSync(join(src, '.git', 'HEAD'), 'ref')
  writeFileSync(join(src, 'node_modules', 'x', 'i.js'), '1')
  writeFileSync(join(src, 'README.md'), '# hi')
  try {
    symlinkSync(join(src, 'README.md'), join(src, 'link.md'))
  } catch {
    /* Windows без прав на ссылки */
  }
  const measured = await ws.measureFolder(src)
  assert.equal(measured.files, 2)
  assert.equal(measured.tooBig, undefined)
  assert.match((await ws.measureFolder(src, { files: 1, bytes: 1e9 })).tooBig, /больше 1 файлов/)
  const dest = join(dir, 'копия')
  const copied = await ws.copyFolder(src, dest)
  assert.equal(copied.files, 2)
  assert.deepEqual(copied.skipped.sort(), ['.git/', 'node_modules/'])
  assert.ok(!existsSync(join(dest, 'link.md')))
  const tree = await ws.treeText(dest)
  assert.match(tree, /src\//)
  assert.match(tree, /src\/main\.ts/)
  assert.match(tree, /README\.md/)
})
