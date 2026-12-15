// Unit tests for the convert tool without Electron: formats and routes (src/main/formats.ts),
// Markdown, HTML and Word (src/main/markup.ts).
// Run: node --test scripts/check-convert.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const JSZip = require('jszip')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const f = require('../src/main/formats.ts')
const mk = require('../src/main/markup.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

/** png нужного размера: только сигнатура и IHDR, этого хватает для imageInfo. */
function pngHead(w, h) {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}

test('formatOf: расширение, синонимы, имя формата', () => {
  assert.equal(f.formatOf('C:\\Фото\\IMG_1.JPEG'), 'jpg')
  assert.equal(f.formatOf('/a/b/page.htm'), 'html')
  assert.equal(f.formatOf('notes.markdown'), 'md')
  assert.equal(f.formatOf('.docx'), 'docx')
  assert.equal(f.formatOf('XLSM'), 'xlsx')
  assert.equal(f.formatOf('C:\\no-ext'), '')
})

test('routeOf: пути и отказы с подсказкой', () => {
  assert.deepEqual(f.routeOf('png', 'jpg'), { route: 'image' })
  assert.deepEqual(f.routeOf('tiff', 'png'), { route: 'image' })
  assert.deepEqual(f.routeOf('md', 'docx'), { route: 'doc' })
  assert.deepEqual(f.routeOf('docx', 'pdf'), { route: 'doc' })
  assert.deepEqual(f.routeOf('md', 'csv'), { route: 'table' })
  assert.deepEqual(f.routeOf('csv', 'pdf'), { route: 'table' })
  assert.deepEqual(f.routeOf('xlsx', 'json'), { route: 'table' })
  assert.deepEqual(f.routeOf('mp4', 'mp3'), { route: 'media' })
  assert.deepEqual(f.routeOf('gif', 'mp4'), { route: 'media' })
  assert.deepEqual(f.routeOf('gif', 'png'), { route: 'image' })
  assert.match(f.routeOf('png', 'png').error, /уже в формате png/)
  assert.match(f.routeOf('exe', 'png').error, /Формат exe не поддерживается/)
  assert.match(f.routeOf('', 'png').error, /нет расширения/)
  const bad = f.routeOf('mp3', 'pdf').error
  assert.match(bad, /mp3 → pdf не умею/)
  assert.match(bad, /wav/)
  assert.ok(!f.targetsOf('pdf').includes('pdf'))
  assert.ok(f.targetsOf('pdf').includes('docx'))
})

test('csvSheet: разделитель, числа, хвостовая пустая строка', () => {
  const s = f.csvSheet('a;b\n1;2,5\n"x;y";\n\n', 'list')
  assert.deepEqual(s.rows, [['a', 'b'], [1, 2.5], ['x;y', null]])
  assert.deepEqual(f.csvSheet('a\tb\n1\t2\n', 't', true).rows, [['a', 'b'], [1, 2]])
})

test('таблицы из Markdown и обратно', () => {
  const sheets = f.tablesFromMarkdown('# T\n\n| Имя | Сумма |\n|---|---:|\n| Аня | 10 |\n| Боря | 2,5 |\n\ntext\n\n| a |\n|--|\n| b |\n')
  assert.equal(sheets.length, 2)
  assert.deepEqual(sheets[0], { name: 'Таблица 1', rows: [['Имя', 'Сумма'], ['Аня', 10], ['Боря', 2.5]] })
  assert.equal(f.sheetsToText(sheets, 'csv'), '\ufeffИмя;Сумма\r\nАня;10\r\nБоря;2.5\r\n')
  assert.equal(f.sheetsToText(sheets, 'csv', '2'), '\ufeffa\r\nb\r\n')
  assert.throws(() => f.sheetsToText(sheets, 'csv', 'нет'), /Нет листа «нет»/)
  assert.deepEqual(JSON.parse(f.sheetsToText(sheets, 'json')), { 'Таблица 1': [{ 'Имя': 'Аня', 'Сумма': 10 }, { 'Имя': 'Боря', 'Сумма': 2.5 }], 'Таблица 2': [{ a: 'b' }] })
  assert.deepEqual(JSON.parse(f.sheetsToText(sheets, 'json', 'Таблица 2')), [{ a: 'b' }])
  assert.match(f.sheetsToText(sheets, 'md'), /^## Таблица 1\n\n\| Имя \| Сумма \|/)
  assert.equal(f.sheetsToText([sheets[1]], 'txt'), 'a\nb\n')
  const blocks = f.sheetsToBlocks(sheets)
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'table', 'heading', 'table'])
  assert.deepEqual(blocks[1].rows[1].map((c) => c[0].text), ['Боря', '2.5'])
})

test('ico: заголовок, размеры, 256 нулём', () => {
  const a = Buffer.from('aaaa')
  const b = Buffer.from('bbbbbb')
  const ico = f.icoFromPngs([{ size: 16, data: a }, { size: 256, data: b }])
  assert.equal(ico.readUInt16LE(2), 1)
  assert.equal(ico.readUInt16LE(4), 2)
  assert.equal(ico[6], 16)
  assert.equal(ico[6 + 16], 0, '256 записывается нулём')
  assert.equal(ico.readUInt32LE(6 + 8), 4)
  assert.equal(ico.readUInt32LE(6 + 12), 38)
  assert.equal(ico.readUInt32LE(6 + 16 + 12), 42)
  assert.equal(ico.subarray(42).toString(), 'bbbbbb')
  assert.deepEqual(f.icoSizes(64, 40), [16, 24, 32, 48, 64])
  assert.deepEqual(f.icoSizes(10, 10), [16])
  assert.deepEqual(f.icoSizes(1000, 300), [16, 24, 32, 48, 64, 128, 256])
})

test('svgSize: единицы, viewBox, без размера', () => {
  assert.deepEqual(f.svgSize('<svg width="200" height="100">'), { width: 200, height: 100 })
  assert.deepEqual(f.svgSize('<svg width="2in" height="1in">'), { width: 192, height: 96 })
  assert.deepEqual(f.svgSize('<svg width="300" viewBox="0 0 30 10">'), { width: 300, height: 100 })
  assert.deepEqual(f.svgSize("<svg viewBox='0,0,10,20'>"), { width: 512, height: 1024 })
  assert.deepEqual(f.svgSize('<svg width="100%" height="100%" viewBox="0 0 200 100">'), { width: 1024, height: 512 })
  assert.equal(f.svgSize('<svg>'), null)
  assert.equal(f.svgSize('<html>'), null)
})

test('fitSize: одна сторона, вписать, без изменений', () => {
  assert.deepEqual(f.fitSize(64, 40, 32), { width: 32, height: 20 })
  assert.deepEqual(f.fitSize(64, 40, undefined, 10), { width: 16, height: 10 })
  assert.deepEqual(f.fitSize(1000, 500, 300, 300), { width: 300, height: 150 })
  assert.deepEqual(f.fitSize(10, 10), { width: 10, height: 10 })
})

test('parseTime и аргументы ffmpeg', () => {
  assert.equal(f.parseTime('90'), 90)
  assert.equal(f.parseTime('1:30'), 90)
  assert.equal(f.parseTime('00:01:30,5'), 90.5)
  assert.equal(f.parseTime(12), 12)
  assert.equal(f.parseTime('abc'), null)
  assert.equal(f.parseTime('1:2:3:4'), null)
  const mp3 = f.ffmpegArgs('in.mp4', 'out.mp3', 'mp3', { start: 10, end: 25, overwrite: true })
  assert.deepEqual(mp3, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', '10', '-i', 'in.mp4', '-t', '15', '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', 'out.mp3'])
  assert.ok(f.ffmpegArgs('a', 'b.mp3', 'mp3', { quality: 100 }).join(' ').includes('-q:a 0'))
  const gif = f.ffmpegArgs('in.mp4', 'out.gif', 'gif', { width: 320 }).join(' ')
  assert.match(gif, /palettegen/)
  assert.match(gif, /scale=320:-2/)
  const mp4 = f.ffmpegArgs('in.mov', 'out.mp4', 'mp4', { height: 720 }).join(' ')
  assert.match(mp4, /-n -i in\.mov -vf scale=-2:720 -c:v libx264 -crf 23/)
  assert.match(mp4, /\+faststart/)
  assert.match(f.ffmpegArgs('a', 'b.webm', 'webm').join(' '), /libvpx-vp9 -crf 32/)
})

test('Markdown: вложенные списки своего вида, картинки, таблица', () => {
  const blocks = mk.parseMarkdown('3. три\n4. четыре\n   - точка\n     1. номер\n- новый список\n\n![Кот](pics/cat.png "title") и [сайт](https://a.b)')
  assert.equal(blocks.length, 3)
  assert.deepEqual(blocks[0].items.map((i) => [i.depth, i.ordered]), [[0, true], [0, true], [1, false], [2, true]])
  assert.equal(blocks[0].start, 3)
  assert.equal(blocks[1].ordered, false)
  const html = mk.blocksHtml([blocks[0]])
  assert.equal(html, '<ol start="3"><li>три</li><li>четыре<ul><li>точка<ol><li>номер</li></ol></li></ul></li></ol>')
  const spans = blocks[2].spans
  assert.deepEqual(spans[0], { text: 'Кот', image: 'pics/cat.png' })
  assert.equal(mk.spansHtml(spans), '<img src="pics/cat.png" alt="Кот"> и <a href="https://a.b">сайт</a>')
  const text = mk.markdownToText('3. три\n4. четыре\n   - точка\n     1. номер\n')
  assert.equal(text, '3. три\n4. четыре\n  \u2013 точка\n    1. номер\n')
})

test('imageSrc: пути Windows и Unix, опасные схемы', () => {
  assert.equal(mk.imageSrc('C:\\Фото\\кот #1.png'), 'file:///C:/%D0%A4%D0%BE%D1%82%D0%BE/%D0%BA%D0%BE%D1%82%20%231.png')
  // путь от корня: на Windows он получает букву текущего диска
  assert.match(mk.imageSrc('/tmp/a b.png'), process.platform === 'win32' ? /^file:\/\/\/[A-Za-z]:\/tmp\/a%20b\.png$/ : /^file:\/\/\/tmp\/a%20b\.png$/)
  assert.equal(mk.imageSrc('https://x/y.png'), 'https://x/y.png')
  assert.equal(mk.imageSrc('data:image/png;base64,AA'), 'data:image/png;base64,AA')
  assert.equal(mk.imageSrc('javascript:alert(1)'), null)
  assert.equal(mk.spansHtml([{ text: 'x', image: 'javascript:alert(1)' }]), '[x]')
  assert.equal(mk.imageSrc('img\\a.png'), 'img/a.png')
})

test('imageInfo: png, gif, jpeg и чужой формат', () => {
  assert.deepEqual(mk.imageInfo(pngHead(640, 480)), { type: 'png', width: 640, height: 480 })
  const gif = Buffer.alloc(13)
  gif.write('GIF89a', 0, 'latin1')
  gif.writeUInt16LE(30, 6)
  gif.writeUInt16LE(20, 8)
  assert.deepEqual(mk.imageInfo(gif), { type: 'gif', width: 30, height: 20 })
  // jpeg: SOI, APP0 длиной 16, SOF0 с высотой 100 и шириной 200
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14)])
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03])
  assert.deepEqual(mk.imageInfo(Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(20)])), { type: 'jpeg', width: 200, height: 100 })
  assert.equal(mk.imageInfo(Buffer.from('RIFF0000WEBPVP8 ')), null)
})

test('HTML → Markdown: картинки ссылкой, встроенные подписью', () => {
  const md = mk.htmlToMarkdown('<h2>Заголовок</h2><p>Текст <img src="a b.png" alt="схема"> и <img src="data:image/png;base64,AAAA" alt="встроенная"></p><ul><li>раз<ol><li>под</li></ol></li></ul>')
  assert.equal(md, '## Заголовок\n\nТекст ![схема](a%20b.png) и [картинка: встроенная]\n\n- раз\n  1. под\n')
})

test('Word из блоков: картинка, нумерация, подпись вместо недоступной картинки', async () => {
  const blocks = mk.parseMarkdown('# Отчёт\n\n1. раз\n   - точка\n\n![граф](g.png)\n\n![нет](missing.png)\n')
  const png = pngHead(1600, 800)
  const seen = []
  const buf = await mk.blocksDocx(blocks, 'Отчёт', async (src) => {
    seen.push(src)
    return src === 'g.png' ? { data: png, ...mk.imageInfo(png) } : null
  })
  assert.deepEqual(seen, ['g.png', 'missing.png'])
  const zip = await JSZip.loadAsync(buf)
  assert.ok(zip.file('word/media/image1.png'))
  const doc = await zip.file('word/document.xml').async('string')
  const rels = await zip.file('word/_rels/document.xml.rels').async('string')
  const types = await zip.file('[Content_Types].xml').async('string')
  assert.match(rels, /Id="rIdImg1"[^>]*Target="media\/image1\.png"/)
  assert.match(types, /Extension="png" ContentType="image\/png"/)
  // 1600 px шире страницы: ширина ужата до 6120000 EMU, высота по пропорции
  assert.match(doc, /<wp:extent cx="6120000" cy="3060000"\/>/)
  assert.match(doc, /descr="граф"/)
  assert.match(doc, /\[картинка: нет\]/)
  assert.match(doc, /<w:pStyle w:val="Heading1"\/>/)
  // нумерованный пункт со своей нумерацией, вложенная точка с общей маркированной
  assert.match(doc, /<w:ilvl w:val="0"\/><w:numId w:val="2"\/>/)
  assert.match(doc, /<w:ilvl w:val="1"\/><w:numId w:val="1"\/>/)
  const numbering = await zip.file('word/numbering.xml').async('string')
  assert.match(numbering, /<w:num w:numId="2"><w:abstractNumId w:val="1"\/>/)
  const plain = await mk.blocksDocx(mk.parseMarkdown('![x](y.png)'))
  const plainDoc = await (await JSZip.loadAsync(plain)).file('word/document.xml').async('string')
  assert.match(plainDoc, /\[картинка: x\]/)
})
