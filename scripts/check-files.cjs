// Unit tests for the file and command tools: text files and exact edits (src/main/fileEdit.ts),
// file search by name and text (src/main/fileSearch.ts), background commands (src/main/jobs.ts)
// and the edit_file confirmation rule (src/shared/risk.ts).
// Run: node --test scripts/check-files.cjs
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const fe = require('../src/main/fileEdit.ts')
const fsearch = require('../src/main/fileSearch.ts')
const jobs = require('../src/main/jobs.ts')
const risk = require('../src/shared/risk.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const IS_WIN = process.platform === 'win32'
const tmp = mkdtempSync(join(tmpdir(), 'deepe-files-'))
after(async () => {
  jobs.stopAllJobs()
  // Windows завершает дерево процессов асинхронно: папка занята, пока они не вышли.
  for (let i = 0; i < 50 && jobs.runningJobs(); i++) await new Promise(r => setTimeout(r, 100))
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/* ---------------- encodings ---------------- */

test('UTF-8, BOM, UTF-16 and windows-1251 are read and written back byte for byte', () => {
  const samples = [
    Buffer.from('Привет\nмир\n', 'utf8'),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Привет\r\nмир\r\n', 'utf8')]),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Привет\r\nмир', 'utf16le')]),
    Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a]) // «Привет» в windows-1251
  ]
  const kinds = ['utf8', 'utf8-bom', 'utf16le', 'windows-1251']
  samples.forEach((bytes, i) => {
    assert.equal(fe.looksBinary(bytes), false, kinds[i])
    const d = fe.decodeText(bytes)
    assert.equal(d.encoding, kinds[i])
    assert.ok(d.text.startsWith('Привет'), kinds[i])
    assert.ok(!d.text.includes('\r'), `${kinds[i]}: CRLF сведён к \\n для правки`)
    assert.deepEqual(fe.encodeText(d, d.text), bytes, kinds[i])
  })
})

test('mixed line endings stay as they are, NUL without BOM is binary', () => {
  const d = fe.decodeText(Buffer.from('a\r\nb\nc'))
  assert.equal(d.eol, 'lf')
  assert.equal(d.text, 'a\r\nb\nc')
  assert.equal(fe.looksBinary(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])), true)
})

test('a character missing in windows-1251 is an error, not a broken file', () => {
  const d = fe.decodeText(Buffer.from([0xcf, 0xf0, 0xe8]))
  const out = fe.encodeText(d, 'При 😀')
  assert.ok(!Buffer.isBuffer(out))
  assert.match(out.error, /windows-1251/)
})

/* ---------------- line ranges ---------------- */

test('lineRange numbers lines and stops at whole lines within maxChars', () => {
  const text = Array.from({ length: 30 }, (_, i) => `строка ${i + 1}`).join('\n') + '\n'
  const r = fe.lineRange(text, 9, 3, 10000)
  assert.equal(r.from, 9)
  assert.equal(r.to, 11)
  assert.equal(r.total, 30)
  assert.equal(r.text, ' 9\tстрока 9\n10\tстрока 10\n11\tстрока 11')
  const cut = fe.lineRange(text, 1, 30, 40)
  assert.ok(cut.to < 30 && cut.to >= 2)
  assert.ok(cut.text.length <= 40)
  assert.equal(fe.lineRange(text, 50, 10, 1000).text, '')
})

/* ---------------- exact edits ---------------- */

const CODE = ['function a() {', '  return 1', '}', '', 'function b() {', '  return 1', '}', ''].join('\n')

test('a unique fragment is replaced, the snippet shows the new lines with numbers', () => {
  const done = fe.applyEdits(CODE, [{ old: 'function b() {\n  return 1', new: 'function b() {\n  return 2' }], 'lf')
  assert.ok(!('error' in done))
  assert.match(done.text, /function b\(\) \{\n {2}return 2/)
  assert.match(done.text, /function a\(\) \{\n {2}return 1/)
  assert.deepEqual(done.spans, [[5, 6]])
  assert.match(fe.editSnippet(done.text, done.spans), /6\t {2}return 2/)
})

test('a fragment found twice is refused with line numbers, replace_all changes both', () => {
  const twice = fe.applyEdits(CODE, [{ old: '  return 1', new: '  return 0' }], 'lf')
  assert.match(twice.error, /встречается 2 раза \(строки 2, 6\)/)
  const all = fe.applyEdits(CODE, [{ old: '  return 1', new: '  return 0', all: true }], 'lf')
  assert.deepEqual(all.counts, [2])
  assert.equal(all.text.match(/return 0/g).length, 2)
  assert.deepEqual(all.spans, [[2, 2], [6, 6]])
})

test('edits apply in order and all or nothing', () => {
  const ok = fe.applyEdits(CODE, [{ old: 'function a', new: 'function first' }, { old: 'function first() {', new: 'function first(x) {' }], 'lf')
  assert.match(ok.text, /function first\(x\)/)
  const bad = fe.applyEdits(CODE, [{ old: 'function a', new: 'function first' }, { old: 'нет такого', new: 'x' }], 'lf')
  assert.match(bad.error, /^Правка 2:/)
})

test('a fragment with other indentation gets the exact lines from the file', () => {
  const miss = fe.applyEdits(CODE, [{ old: 'function b() {\n    return 1\n}', new: 'x' }], 'lf')
  assert.match(miss.error, /В строках 5-7 тот же текст с другими пробелами/)
  assert.match(miss.error, /6\t {2}return 1/)
})

test('line numbers copied from read_file are explained', () => {
  const miss = fe.applyEdits(CODE, [{ old: '5\tfunction b() {\n6\t  return 1', new: 'x' }], 'lf')
  assert.match(miss.error, /номера строк/)
})

test('a matching first line points at the place where the text differs', () => {
  const miss = fe.applyEdits(CODE, [{ old: 'function b() {\n  return 42', new: 'x' }], 'lf')
  assert.match(miss.error, /Первая строка фрагмента есть в строке 5/)
})

test('CRLF files take fragments with \\r\\n and keep CRLF on write', () => {
  const bytes = Buffer.from('один\r\nдва\r\nтри\r\n', 'utf8')
  const d = fe.decodeText(bytes)
  assert.equal(d.eol, 'crlf')
  const done = fe.applyEdits(d.text, [{ old: 'один\r\nдва', new: 'один\r\nполтора\r\nдва' }], d.eol)
  assert.ok(!('error' in done), done.error)
  assert.equal(fe.encodeText(d, done.text).toString('utf8'), 'один\r\nполтора\r\nдва\r\nтри\r\n')
})

test('empty and unchanged fragments are refused', () => {
  assert.match(fe.applyEdits(CODE, [{ old: '', new: 'x' }], 'lf').error, /write_file/)
  assert.match(fe.applyEdits(CODE, [{ old: '}', new: '}', all: true }], 'lf').error, /одинаковые/)
})

test('edit_file always asks in «only dangerous» mode, like overwriting a file', () => {
  assert.equal(risk.toolRisk('edit_file', { path: 'C:\\proj\\a.ts' }).risky, true)
  assert.match(risk.toolRisk('edit_file', { path: 'C:\\proj\\a.ts' }).reason, /a\.ts/)
  assert.match(risk.toolRisk('edit_file', { path: 'C:\\proj\\run.bat' }).reason, /запустить/)
})

/* ---------------- search ---------------- */

const root = join(tmp, 'proj')
function tree() {
  mkdirSync(join(root, 'src', 'main'), { recursive: true })
  mkdirSync(join(root, 'docs'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'lib'), { recursive: true })
  mkdirSync(join(root, '.git'), { recursive: true })
  writeFileSync(join(root, 'src', 'main', 'tools.ts'), 'const a = 1\nexport function readFile() {\n  return a\n}\n')
  writeFileSync(join(root, 'src', 'index.ts'), 'import { readFile } from "./main/tools"\nreadFile()\n')
  writeFileSync(join(root, 'docs', 'Отчёт за май.md'), '# Отчёт\nвыручка выросла\n')
  writeFileSync(join(root, 'docs', 'старый.txt'), Buffer.from([0xe2, 0xfb, 0xf0, 0xf3, 0xf7, 0xea, 0xe0, 0x0a])) // «выручка» в windows-1251
  writeFileSync(join(root, 'node_modules', 'lib', 'x.ts'), 'readFile\n')
  writeFileSync(join(root, '.git', 'HEAD'), 'readFile\n')
  writeFileSync(join(root, 'data.bin'), Buffer.from([0x00, 0x01, 0x72, 0x65, 0x61, 0x64, 0x46, 0x69, 0x6c, 0x65]))
  const old = new Date('2020-01-01T00:00:00Z')
  utimesSync(join(root, 'src', 'index.ts'), old, old)
  const outside = join(tmp, 'outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.ts'), 'readFile\n')
  try {
    symlinkSync(outside, join(root, 'link'), IS_WIN ? 'junction' : 'dir')
  } catch {
    /* без прав на ссылки проверка ссылок пропускается */
  }
}
tree()

test('glob patterns: by extension, by path with **, alternatives and plain parts of a name', () => {
  const g = (p, s) => {
    const { re, byPath } = fsearch.globToRegex(p)
    return re.test(byPath ? s : s.split('/').pop())
  }
  assert.ok(g('*.ts', 'src/main/tools.ts'))
  assert.ok(!g('*.ts', 'src/main/tools.tsx'))
  assert.ok(g('src/**/*.ts', 'src/main/tools.ts'))
  assert.ok(g('src/**/*.ts', 'src/index.ts'))
  assert.ok(!g('src/**/*.ts', 'docs/a.ts'))
  assert.ok(g('*.{md,txt}', 'docs/a.txt'))
  assert.ok(g('отчёт', 'docs/Отчёт за май.md'))
  assert.ok(g('TOOLS', 'src/main/tools.ts'))
})

test('search by name skips .git, node_modules and links, newest first', async () => {
  const r = await fsearch.searchFiles({ root, name: '*.ts' })
  const paths = r.files.map((f) => f.path)
  assert.deepEqual(paths, ['src/main/tools.ts', 'src/index.ts'])
  const dirs = await fsearch.searchFiles({ root, name: 'main' })
  assert.deepEqual(dirs.files.map((f) => [f.path, f.dir]), [['src/main', true]])
})

test('search by text finds lines in UTF-8 and windows-1251, skips binary files', async () => {
  const r = await fsearch.searchFiles({ root, text: 'readfile' })
  assert.deepEqual(r.texts.map((t) => [t.path, t.lines.map((l) => l.line)]), [
    ['src/index.ts', [1, 2]],
    ['src/main/tools.ts', [2]]
  ])
  assert.equal(r.skipped, 1)
  const cyr = await fsearch.searchFiles({ root, text: 'выручка' })
  assert.deepEqual(cyr.texts.map((t) => t.path), ['docs/Отчёт за май.md', 'docs/старый.txt'])
})

test('context lines, regex, case and paging with the next offset', async () => {
  const ctx = await fsearch.searchFiles({ root, text: 'return a', context: 1, name: '*.ts' })
  assert.deepEqual(ctx.texts[0].lines[0].before, [[2, 'export function readFile() {']])
  assert.deepEqual(ctx.texts[0].lines[0].after, [[4, '}']])
  const re = await fsearch.searchFiles({ root, text: '^readFile\\(\\)$', regex: true })
  assert.deepEqual(re.texts.map((t) => t.path), ['src/index.ts'])
  const cs = await fsearch.searchFiles({ root, text: 'readfile', caseSensitive: true })
  assert.equal(cs.total, 0)
  const page1 = await fsearch.searchFiles({ root, text: 'readFile', limit: 2 })
  assert.equal(page1.more, true)
  assert.match(fsearch.formatSearch(page1, { root, text: 'readFile', limit: 2 }), /следующая страница offset 2/)
  const page2 = await fsearch.searchFiles({ root, text: 'readFile', limit: 2, offset: 2 })
  assert.equal(page2.more, undefined)
  assert.deepEqual(page2.texts.map((t) => [t.path, t.lines.map((l) => l.line)]), [['src/main/tools.ts', [2]]])
})

test('a broken regex and a missing folder come back as text', async () => {
  assert.match((await fsearch.searchFiles({ root, text: '(', regex: true })).error, /регулярном выражении/)
  assert.match((await fsearch.searchFiles({ root: join(root, 'нет'), name: '*' })).error, /Папку не открыть/)
})

test('the walk stops at the entry limit and says the result is partial', async () => {
  const r = await fsearch.searchFiles({ root, name: '*', maxEntries: 3 })
  assert.equal(r.stopped, 'entries')
  assert.match(fsearch.formatSearch(r, { root, name: '*' }), /Результат неполный/)
})

test('the answer lists paths from the folder with line numbers', async () => {
  const opts = { root, text: 'выручка' }
  const text = fsearch.formatSearch(await fsearch.searchFiles(opts), opts)
  assert.match(text, /совпадений 2, показаны 1-2 в 2 файлах/)
  assert.match(text, /docs\/старый\.txt\n {2}1:выручка/)
})

/* ---------------- background commands ---------------- */

const node = `"${process.execPath}"`
const kind = 'cmd'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

test('a quick command finishes, its output is read once', async () => {
  const { id, error } = jobs.startJob(`${node} -e "console.log('привет из фона')"`, kind, tmp)
  assert.equal(error, undefined)
  const first = await jobs.jobOutput(id, { wait: 20 })
  assert.match(first, /завершена за .*код выхода 0/)
  assert.match(first, /привет из фона/)
  assert.match(await jobs.jobOutput(id), /Нового вывода нет/)
})

test('until waits for a line, stop ends the command and what it started', async () => {
  const script = "console.log('start');setTimeout(()=>console.log('server ready'),300);setTimeout(()=>{},60000)"
  const { id } = jobs.startJob(`${node} -e "${script}"`, kind, tmp)
  const ready = await jobs.jobOutput(id, { wait: 20, until: 'READY' })
  assert.match(ready, /работает/)
  assert.match(ready, /В выводе появилось «READY»/)
  assert.match(ready, /server ready/)
  const stopped = await jobs.stopJobText(id)
  assert.match(stopped, /остановлена/)
  assert.match(jobs.listJobs(), new RegExp(`№${id} .*остановлена`))
})

test('a wait without the line ends on time and the command keeps running', async () => {
  const { id } = jobs.startJob(`${node} -e "setTimeout(()=>{},60000)"`, kind, tmp)
  const out = await jobs.jobOutput(id, { wait: 1, until: 'никогда' })
  assert.match(out, /«никогда» за 1 с не появилось, команда работает дальше/)
  await jobs.stopJobText(id)
})

test('«Stop» of the task ends its background commands', async () => {
  const controller = new AbortController()
  const { id } = jobs.startJob(`${node} -e "setTimeout(()=>{},60000)"`, kind, tmp, controller.signal)
  await delay(200)
  controller.abort()
  const out = await jobs.jobOutput(id, { wait: 20 })
  assert.match(out, /остановлена пользователем/)
})

test('no more than 5 commands run at once', async () => {
  const ids = []
  for (let i = 0; i < jobs.MAX_RUNNING; i++) ids.push(jobs.startJob(`${node} -e "setTimeout(()=>{},60000)"`, kind, tmp).id)
  const extra = jobs.startJob(`${node} -e "1"`, kind, tmp)
  assert.equal(extra.id, undefined)
  assert.match(extra.error, /больше 5 нельзя/)
  for (const id of ids) await jobs.stopJobText(id)
  assert.equal(jobs.runningJobs(), 0)
})

test('an unknown number lists the known ones', async () => {
  assert.match(await jobs.jobOutput(9999), /Фоновой команды №9999 нет\. Есть: №/)
})
