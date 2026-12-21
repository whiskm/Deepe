// Этап 6, прототип: перенос проверенного набора из копии в оригинал (src/main/sandboxTransfer.ts).
// Синтетические проекты, любая система. Сквозной прогон с помощником изоляции только на Windows.
// Run: node --test scripts/check-sandbox-transfer.cjs
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, relative } = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const ts = require('typescript')

const MAIN = join(__dirname, '..', 'src', 'main')
const LOADER = `require.extensions['.ts'] = (mod, file) => mod._compile(require('typescript').transpileModule(require('node:fs').readFileSync(file, 'utf8'),
  { compilerOptions: { module: 1, target: 9, esModuleInterop: true } }).outputText, file)`
const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const sb = require(join(MAIN, 'sandbox.ts'))
const tr = require(join(MAIN, 'sandboxTransfer.ts'))
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const IS_WIN = process.platform === 'win32'
const HELPER = process.env.DEEPE_SANDBOX_HELPER || join(__dirname, '..', 'build', 'helper', 'deepe-sandbox.exe')
const REQUIRED = process.env.DEEPE_SANDBOX_REQUIRED === '1'
const winOnly = { skip: !IS_WIN ? 'только Windows' : !existsSync(HELPER) && !REQUIRED ? 'нет помощника deepe-sandbox.exe' : false }
const base = mkdtempSync(join(tmpdir(), 'deepe-transfer-check-'))
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }))

const PASSED = Object.freeze({ ok: true, exit: 0, timedOut: false, limit: null, seconds: 1, peakMemoryMb: 1, truncated: false, output: 'TESTS PASSED' })

function project(name, extra = {}) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'config.txt'), 'VALUE=42\r\n')
  writeFileSync(join(dir, 'src', 'app.txt'), 'app\r\n')
  writeFileSync(join(dir, 'src', 'keep.txt'), 'keep\n')
  writeFileSync(join(dir, '.env'), 'K=1\n')
  for (const [rel, text] of Object.entries(extra)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}

/** Правки «команды» в копии: изменение, удаление, новый файл в новой папке, новый файл в корне. */
function edit(at, fs = require('node:fs')) {
  fs.writeFileSync(at('config.txt'), 'VALUE=43\r\n')
  fs.rmSync(at('src/app.txt'))
  fs.mkdirSync(at('src/new'), { recursive: true })
  fs.writeFileSync(at('src/new/deep.txt'), 'deep\n')
  fs.writeFileSync(at('notes.txt'), 'n\n')
}

function treeHash(dir) {
  const h = createHash('sha256')
  const walk = d => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name)
      const st = statSync(p)
      h.update(relative(dir, p) + (st.isDirectory() ? '/' : ':' + st.size))
      if (st.isDirectory()) walk(p)
      else h.update(readFileSync(p))
    }
  }
  walk(dir)
  return h.digest('hex')
}

function setup(name, opts = {}) {
  const src = project(name, opts.extra)
  const root = join(base, 'root-' + name)
  const journal = join(base, 'journal-' + name)
  const copy = sb.prepareSandboxCopy(src, root)
  assert.equal(copy.ok, true, JSON.stringify(copy))
  const at = rel => join(copy.copy, ...rel.split('/'))
  const before = treeHash(src)
  ;(opts.edit ?? edit)(at)
  const review = sb.reviewSandboxCopy(copy)
  assert.equal(review.ok, true, JSON.stringify(review))
  return { src, root, journal, copy, at, before, review }
}

function planned(name, opts) {
  const s = setup(name, opts)
  const plan = tr.planTransfer(s.copy, s.review, PASSED)
  assert.equal(plan.ok, true, JSON.stringify(plan))
  return { ...s, plan }
}

const read = (dir, rel) => readFileSync(join(dir, ...rel.split('/')), 'utf8')
const leftovers = dir => {
  const out = []
  const walk = d => { for (const n of readdirSync(d)) { if (n.startsWith('.deepe-transfer-')) out.push(n); if (statSync(join(d, n)).isDirectory()) walk(join(d, n)) } }
  walk(dir)
  return out
}

function assertApplied(src) {
  assert.equal(read(src, 'config.txt'), 'VALUE=43\r\n')
  assert.ok(!existsSync(join(src, 'src', 'app.txt')))
  assert.equal(read(src, 'src/new/deep.txt'), 'deep\n')
  assert.equal(read(src, 'notes.txt'), 'n\n')
  assert.equal(read(src, 'src/keep.txt'), 'keep\n')
  assert.equal(read(src, '.env'), 'K=1\n', 'исключённый файл не меняется и не удаляется')
  assert.deepEqual(leftovers(src), [])
}

/* ---------------- план ---------------- */

test('план: только после успешных тестов', () => {
  const s = setup('pl-tests')
  for (const bad of [{ exit: 1 }, { exit: null, timedOut: true }, { limit: 'memory' }, { truncated: true }, { ok: false }]) {
    const r = tr.planTransfer(s.copy, s.review, { ...PASSED, ...bad })
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.reason, 'transfer_rejected')
    assert.match(r.detail, /успешных тестов/)
  }
})

test('план: состав, порядок записи и digest; план неизменяем', () => {
  const { plan, review, copy } = planned('pl-basic')
  assert.deepEqual(plan.items.map(i => i.kind + ':' + i.path),
    ['deleted:src/app.txt', 'modified:config.txt', 'created:notes.txt', 'created:src/new/deep.txt'])
  assert.match(plan.digest, /^[0-9a-f]{64}$/)
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.items) && plan.items.every(Object.isFrozen))
  assert.equal(plan.items[1].before.sha256, copy.manifest.files.get('config.txt').sha256, 'снимок входит в план')
  assert.equal(plan.items[1].after.sha256, review.changes.find(c => c.path === 'config.txt').after.sha256)
  assert.equal(JSON.stringify(plan).includes('VALUE=43'), false, 'байты новых версий не видны в объекте плана')
  const again = tr.planTransfer(copy, review, PASSED)
  assert.notEqual(again.digest, plan.digest, 'у каждого плана свой id и digest')
})

test('план: отказ при конфликте, секрете, служебной папке, двоичном файле, неполном diff, пустом наборе', () => {
  const conflict = setup('pl-conflict', { edit: at => { writeFileSync(at('config.txt'), 'VALUE=43\r\n') } })
  writeFileSync(join(conflict.src, 'config.txt'), 'VALUE=44\r\n')
  const cr = sb.reviewSandboxCopy(conflict.copy)
  assert.equal(cr.conflicts, 1)
  assert.match(tr.planTransfer(conflict.copy, cr, PASSED).detail, /изменён вручную/)

  const secret = setup('pl-secret', { edit: at => { writeFileSync(at('config.txt'), 'VALUE=43\r\n'); writeFileSync(at('id_rsa'), 'x') } })
  assert.match(tr.planTransfer(secret.copy, secret.review, PASSED).detail, /Секрет или служебные/)

  const git = setup('pl-git', { edit: at => { mkdirSync(at('.git')); writeFileSync(at('.git/config'), 'x') } })
  assert.match(tr.planTransfer(git.copy, git.review, PASSED).detail, /Секрет или служебные/)

  const bin = setup('pl-bin', { edit: at => { writeFileSync(at('data.bin'), Buffer.from([0, 1, 2])) } })
  assert.match(tr.planTransfer(bin.copy, bin.review, PASSED).detail, /Двоичный/)

  const big = setup('pl-trunc', { edit: at => { writeFileSync(at('big.txt'), 'line\n'.repeat(5000)) } })
  assert.equal(big.review.changes[0].diffTruncated, true)
  assert.match(tr.planTransfer(big.copy, big.review, PASSED).detail, /не полностью/)

  const none = setup('pl-none', { edit: () => {} })
  assert.match(tr.planTransfer(none.copy, none.review, PASSED).detail, /Нет изменений/)

  // Замену файла папкой отвергает уже просмотр (родитель в оригинале не папка). План проверяет то же самое отдельно.
  const swapSrc = project('pl-swap')
  const swap = sb.prepareSandboxCopy(swapSrc, join(base, 'root-pl-swap'))
  rmSync(join(swap.copy, 'config.txt'))
  mkdirSync(join(swap.copy, 'config.txt'))
  writeFileSync(join(swap.copy, 'config.txt', 'x.txt'), 'x')
  assert.equal(sb.reviewSandboxCopy(swap).ok, false)
  const forged = { ok: true, conflicts: 0, unchanged: 0, changes: [
    { path: 'config.txt', kind: 'deleted', withheld: false, conflict: false, before: swap.manifest.files.get('config.txt'), binary: false, diff: '-' },
    { path: 'config.txt/x.txt', kind: 'created', withheld: false, conflict: false, after: { size: 1, sha256: '0'.repeat(64) }, binary: false, diff: '+' }] }
  assert.match(tr.planTransfer(swap, forged, PASSED).detail, /Замена файла папкой/)
})

test('план: копия, изменённая после просмотра, отвергается', () => {
  const a = setup('pl-after-review')
  writeFileSync(a.at('config.txt'), 'VALUE=99\r\n')
  assert.match(tr.planTransfer(a.copy, a.review, PASSED).detail, /изменились после просмотра/)
  const b = setup('pl-new-path')
  writeFileSync(b.at('extra.txt'), 'extra\n')
  assert.match(tr.planTransfer(b.copy, b.review, PASSED).detail, /изменились после просмотра/)
  const c = setup('pl-forged')
  const forged = { ...c.review, changes: c.review.changes.filter(x => x.path !== 'notes.txt') }
  assert.match(tr.planTransfer(c.copy, forged, PASSED).detail, /изменились после просмотра/, 'показанный набор должен совпасть с копией')
})

/* ---------------- перенос ---------------- */

test('Windows: родитель, заменённый junction из mklink, отменяет перенос', { skip: IS_WIN ? false : 'только Windows' }, () => {
  const f = planned('ap-mklink')
  const outside = join(base, 'ap-mklink-outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'app.txt'), 'app\r\n')
  renameSync(join(f.src, 'src'), join(f.src, 'src-old'))
  execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', join(f.src, 'src'), outside], { stdio: 'ignore' })
  const r = tr.applyTransfer(f.plan, { digest: f.plan.digest }, { journalRoot: f.journal })
  assert.match(r.detail, /Родительская папка/)
  assert.equal(read(outside, 'app.txt'), 'app\r\n')
  assert.deepEqual(readdirSync(outside), ['app.txt'])
  assert.ok(!existsSync(f.journal))
})

test('перенос: создание, изменение, удаление; журнал и резервные копии', () => {
  const { src, journal, plan, copy } = planned('ap-basic')
  const r = tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.applied, 4)
  assertApplied(src)
  assert.deepEqual(tr.transferState(journal, plan.id), { state: 'committed', kept: [] })
  assert.deepEqual(readdirSync(join(journal, plan.id, 'backup')).sort(), ['0', '1'])
  assert.equal(readFileSync(join(journal, plan.id, 'backup', '1'), 'utf8'), 'VALUE=42\r\n')
  assert.ok(existsSync(copy.copy), 'копия не трогается переносом')
})

test('перенос: подтверждение связано с планом и действует один раз', () => {
  const { src, journal, plan, before } = planned('ap-approval')
  assert.match(tr.applyTransfer(plan, { digest: '0'.repeat(64) }, { journalRoot: journal }).detail, /Подтверждение не совпадает/)
  assert.match(tr.applyTransfer({ ...plan }, { digest: plan.digest }, { journalRoot: journal }).detail, /создан не planTransfer/)
  assert.match(tr.applyTransfer(plan, {}, { journalRoot: journal }).detail, /Подтверждение не совпадает/)
  assert.equal(treeHash(src), before)
  assert.equal(tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal }).ok, true)
  assert.match(tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal }).detail, /уже применялся/)
  const other = planned('ap-approval-2')
  assert.match(tr.applyTransfer(other.plan, { digest: plan.digest }, { journalRoot: other.journal }).detail, /Подтверждение не совпадает/)
  assert.equal(treeHash(other.src), other.before)
})

test('перенос: журнал внутри проекта запрещён', () => {
  const { src, plan, before } = planned('ap-journal-inside')
  assert.match(tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: join(src, 'journal') }).detail, /вне проекта/)
  assert.equal(treeHash(src), before)
})

test('перенос: подмена оригинала после просмотра отменяет перенос до первой записи', () => {
  // правка изменённого файла
  const a = planned('ap-sub-mod')
  writeFileSync(join(a.src, 'config.txt'), 'VALUE=44\r\n')
  const ha = treeHash(a.src)
  assert.match(tr.applyTransfer(a.plan, { digest: a.plan.digest }, { journalRoot: a.journal }).detail, /изменился после просмотра: config\.txt/)
  assert.equal(treeHash(a.src), ha, 'удаление src/app.txt идёт раньше в порядке записи и тоже не выполнено')
  assert.ok(!existsSync(a.journal), 'журнал не создаётся при отказе до записи')
  // ручная правка удаляемого файла
  const b = planned('ap-sub-del')
  writeFileSync(join(b.src, 'src', 'app.txt'), 'edited\r\n')
  assert.match(tr.applyTransfer(b.plan, { digest: b.plan.digest }, { journalRoot: b.journal }).detail, /src\/app\.txt/)
  assert.equal(read(b.src, 'src/app.txt'), 'edited\r\n')
  // файл по новому пути
  const c = planned('ap-sub-new')
  writeFileSync(join(c.src, 'notes.txt'), 'by hand\n')
  assert.match(tr.applyTransfer(c.plan, { digest: c.plan.digest }, { journalRoot: c.journal }).detail, /появился файл по новому пути: notes\.txt/)
  assert.equal(read(c.src, 'notes.txt'), 'by hand\n')
  assert.equal(read(c.src, 'config.txt'), 'VALUE=42\r\n')
  // коллизия регистра с новым путём
  const d = planned('ap-sub-case')
  writeFileSync(join(d.src, 'NOTES.txt'), 'x\n')
  assert.match(tr.applyTransfer(d.plan, { digest: d.plan.digest }, { journalRoot: d.journal }).detail, /новому пути: notes\.txt/)
  assert.equal(read(d.src, 'NOTES.txt'), 'x\n')
  // замена корня оригинала
  const e = planned('ap-sub-root')
  renameSync(e.src, e.src + '-moved')
  project('ap-sub-root')
  const he = treeHash(e.src)
  assert.match(tr.applyTransfer(e.plan, { digest: e.plan.digest }, { journalRoot: e.journal }).detail, /Папка оригинала заменена/)
  assert.equal(treeHash(e.src), he)
  assert.ok(!existsSync(e.journal), 'замена корня отвергается до журнала')
  // родительская папка заменена ссылкой
  const f = planned('ap-sub-parent')
  const outside = join(base, 'ap-outside')
  mkdirSync(join(outside, 'new'), { recursive: true })
  writeFileSync(join(outside, 'app.txt'), 'app\r\n')
  renameSync(join(f.src, 'src'), join(f.src, 'src-old'))
  symlinkSync(outside, join(f.src, 'src'), IS_WIN ? 'junction' : 'dir')
  assert.match(tr.applyTransfer(f.plan, { digest: f.plan.digest }, { journalRoot: f.journal }).detail, /Родительская папка/)
  assert.deepEqual(readdirSync(join(outside, 'new')), [])
  assert.equal(read(outside, 'app.txt'), 'app\r\n', 'файл за ссылкой не удалён')
  assert.equal(read(f.src, 'config.txt'), 'VALUE=42\r\n')
})

test('перенос: повторная проверка при записи сохраняет ручную правку и откатывает уже записанное', () => {
  const { src, journal, plan, before } = planned('ap-race')
  // После удаления src/app.txt (шаг 0) пользователь правит config.txt (шаг 1).
  const r = tr.applyTransfer(plan, { digest: plan.digest }, {
    journalRoot: journal, afterItem: n => { if (n === 0) writeFileSync(join(src, 'config.txt'), 'VALUE=44\r\n') }
  })
  assert.equal(r.ok, false)
  assert.match(r.detail, /изменился во время переноса: config\.txt/)
  assert.equal(read(src, 'config.txt'), 'VALUE=44\r\n', 'ручная правка не перезаписана')
  assert.equal(read(src, 'src/app.txt'), 'app\r\n', 'удалённый файл восстановлен')
  assert.ok(!existsSync(join(src, 'notes.txt')))
  assert.deepEqual(leftovers(src), [])
  assert.equal(r.rollback.ok, true)
  assert.deepEqual(r.rollback.kept, ['config.txt'], 'ручная правка названа в отчёте отката')
  assert.notEqual(treeHash(src), before)
})

test('перенос: сбой посередине откатывается к исходному состоянию', () => {
  for (const at of [0, 1, 2, 3]) {
    const { src, journal, plan, before } = planned('ap-fail-' + at)
    const r = tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal, afterItem: n => { if (n === at) throw new Error('сбой') } })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'transfer_rejected')
    assert.equal(treeHash(src), before, 'сбой после шага ' + at)
    assert.deepEqual(tr.transferState(journal, plan.id), { state: 'rolled_back', kept: [] })
  }
})

/* ---------------- падение процесса и восстановление ---------------- */

const CHILD = `${LOADER}
const fs = require('node:fs'), path = require('node:path')
const [mode, main, src, root, journal, at] = process.argv.slice(1)
const sb = require(path.join(main, 'sandbox.ts')), tr = require(path.join(main, 'sandboxTransfer.ts'))
const copy = sb.prepareSandboxCopy(src, root)
;(${edit.toString()})(rel => path.join(copy.copy, ...rel.split('/')))
const review = sb.reviewSandboxCopy(copy)
const plan = tr.planTransfer(copy, review, { ok: true, exit: 0, timedOut: false, limit: null, seconds: 1, peakMemoryMb: 1, truncated: false, output: '' })
fs.writeSync(1, plan.id + '\\n')
const crash = code => n => { if (n === Number(at)) process.exit(code) }
const r = tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal, afterItem: mode === 'apply' ? crash(70) : undefined })
if (!r.ok) process.exit(1)
if (mode === 'rollback') tr.rollbackTransfer(journal, plan.id, { afterItem: crash(71) })
process.exit(0)
`

function crashChild(name, mode, at) {
  const src = project(name)
  const before = treeHash(src)
  const journal = join(base, 'journal-' + name)
  const r = spawnSync(process.execPath, ['-e', CHILD, mode, MAIN, src, join(base, 'root-' + name), journal, String(at)],
    { cwd: join(__dirname, '..'), encoding: 'utf8' })
  assert.equal(r.status, mode === 'apply' ? 70 : 71, r.stderr)
  return { src, before, journal, id: r.stdout.trim() }
}

test('падение процесса посередине переноса: восстановление при запуске, повторное ничего не меняет', () => {
  const { src, before, journal, id } = crashChild('crash-apply', 'apply', 1)
  assert.match(id, /^[0-9a-f]{16}$/)
  assert.equal(tr.transferState(journal, id).state, 'applying')
  assert.equal(read(src, 'config.txt'), 'VALUE=43\r\n', 'процесс упал после записи шага 1')
  assert.deepEqual(tr.recoverTransfers(journal), { recovered: [id], failed: [] })
  assert.equal(treeHash(src), before)
  assert.deepEqual(tr.transferState(journal, id), { state: 'rolled_back', kept: [] })
  assert.deepEqual(tr.recoverTransfers(journal), { recovered: [], failed: [] }, 'откатанный перенос не трогается')
  const again = tr.rollbackTransfer(journal, id)
  assert.deepEqual([again.ok, again.restored, again.kept], [true, 0, []], 'повторный откат ничего не меняет')
  assert.equal(treeHash(src), before)
})

test('падение процесса во время отката: повторный откат завершает восстановление', () => {
  const { src, before, journal, id } = crashChild('crash-rollback', 'rollback', 2)
  assert.equal(tr.transferState(journal, id).state, 'rolling_back')
  assert.notEqual(treeHash(src), before)
  assert.deepEqual(tr.recoverTransfers(journal), { recovered: [id], failed: [] })
  assert.equal(treeHash(src), before)
})

test('падение между переименованием и записью: отодвинутый файл возвращается', () => {
  const { src, journal, plan, before } = planned('crash-aside')
  const r = tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal, afterItem: n => { if (n === 0) throw new Error('стоп') } })
  assert.equal(r.ok, false)
  assert.equal(treeHash(src), before)
  // Состояние после падения на шаге 1 между rename и link: config.txt отодвинут, новая версия во временном файле.
  const b = planned('crash-aside-2')
  const r2 = tr.applyTransfer(b.plan, { digest: b.plan.digest }, { journalRoot: b.journal, afterItem: n => {
    if (n !== 0) return
    const old = join(b.src, `.deepe-transfer-${b.plan.id}-1.old`)
    renameSync(join(b.src, 'config.txt'), old)
    writeFileSync(join(b.src, `.deepe-transfer-${b.plan.id}-1.new`), 'VALUE=43\r\n')
    throw new Error('стоп')
  } })
  assert.equal(r2.ok, false)
  assert.deepEqual(r2.rollback.kept, [])
  assert.equal(treeHash(b.src), b.before)
})

/* ---------------- откат после переноса ---------------- */

test('откат после переноса не перезаписывает ручные правки', () => {
  const { src, journal, plan } = planned('rb-manual')
  assert.equal(tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal }).ok, true)
  writeFileSync(join(src, 'config.txt'), 'VALUE=45\r\n')
  writeFileSync(join(src, 'notes.txt'), 'edited by hand\n')
  writeFileSync(join(src, 'src', 'app.txt'), 'recreated by hand\r\n')
  writeFileSync(join(src, 'src', 'new', 'mine.txt'), 'mine\n')
  const r = tr.rollbackTransfer(journal, plan.id)
  assert.equal(r.ok, true)
  assert.deepEqual(r.kept.sort(), ['config.txt', 'notes.txt', 'src/app.txt'])
  assert.equal(r.restored, 1, 'возвращён только src/new/deep.txt')
  assert.equal(read(src, 'config.txt'), 'VALUE=45\r\n')
  assert.equal(read(src, 'notes.txt'), 'edited by hand\n')
  assert.equal(read(src, 'src/app.txt'), 'recreated by hand\r\n')
  assert.ok(!existsSync(join(src, 'src', 'new', 'deep.txt')))
  assert.equal(read(src, 'src/new/mine.txt'), 'mine\n', 'папка с чужим файлом остаётся')
  assert.deepEqual(tr.transferState(journal, plan.id).state, 'rolled_back_partial')
  assert.deepEqual(tr.recoverTransfers(journal), { recovered: [], failed: [] }, 'частичный откат завершён, при запуске не повторяется')
})

test('откат после переноса без правок возвращает исходное дерево', () => {
  const { src, journal, plan, before } = planned('rb-clean')
  assert.equal(tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal }).ok, true)
  const r = tr.rollbackTransfer(journal, plan.id)
  assert.deepEqual([r.ok, r.restored, r.kept], [true, 4, []])
  assert.equal(treeHash(src), before)
})

test('откат: повреждённый журнал, подменённый корень и испорченная резервная копия', () => {
  const a = planned('rb-bad')
  assert.equal(tr.applyTransfer(a.plan, { digest: a.plan.digest }, { journalRoot: a.journal }).ok, true)
  assert.match(tr.rollbackTransfer(a.journal, 'zz').detail, /не найден/)
  const file = join(a.journal, a.plan.id, 'journal.json')
  const good = readFileSync(file, 'utf8')
  const j = JSON.parse(good)
  writeFileSync(file, JSON.stringify({ ...j, items: [{ ...j.items[0], path: '../outside.txt' }] }))
  assert.match(tr.rollbackTransfer(a.journal, a.plan.id).detail, /повреждён/)
  writeFileSync(file, good)
  writeFileSync(join(a.journal, a.plan.id, 'backup', '1'), 'VALUE=0\r\n')
  const r = tr.rollbackTransfer(a.journal, a.plan.id)
  assert.equal(r.ok, true)
  assert.deepEqual(r.kept, ['config.txt'], 'без верной резервной копии файл не меняется')
  assert.equal(read(a.src, 'config.txt'), 'VALUE=43\r\n')

  const b = planned('rb-root')
  assert.equal(tr.applyTransfer(b.plan, { digest: b.plan.digest }, { journalRoot: b.journal }).ok, true)
  renameSync(b.src, b.src + '-moved')
  project('rb-root')
  const hb = treeHash(b.src)
  assert.match(tr.rollbackTransfer(b.journal, b.plan.id).detail, /Папка оригинала заменена/)
  assert.equal(treeHash(b.src), hb)
})

/* ---------------- Windows: сквозной прогон ---------------- */

test('Windows: команда в копии, план после успешных тестов, перенос и откат', winOnly, async () => {
  const src = project('win-e2e')
  const before = treeHash(src)
  const root = join(base, 'root-win-e2e')
  const journal = join(base, 'journal-win-e2e')
  const edits = '(echo VALUE=43)> config.txt & mkdir src\\new & (echo deep)> src\\new\\deep.txt & powershell -NoProfile -NonInteractive -Command "[IO.File]::Delete(\'src\\app.txt\')"'
  const failed = await tr.sandboxRunForTransfer({ enabled: true, helper: HELPER, root, source: src, command: edits + ' & echo TESTS FAILED & exit /b 1' })
  assert.equal(failed.ok, true, JSON.stringify(failed))
  assert.equal(failed.exit, 1)
  assert.equal(failed.plan.ok, false)
  assert.match(failed.plan.detail, /успешных тестов/)
  assert.equal(treeHash(src), before)
  const r = await tr.sandboxRunForTransfer({ enabled: true, helper: HELPER, root, source: src, command: edits + ' & echo TESTS PASSED' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.exit, 0, r.output)
  assert.equal(r.plan.ok, true, JSON.stringify(r.plan) + ' вывод: ' + JSON.stringify(r.output))
  assert.deepEqual(r.plan.items.map(i => i.kind + ':' + i.path), ['deleted:src/app.txt', 'modified:config.txt', 'created:src/new/deep.txt'])
  assert.deepEqual(readdirSync(root), [], 'копия удалена, план в памяти')
  assert.equal(treeHash(src), before, 'до подтверждения оригинал не меняется')
  const a = tr.applyTransfer(r.plan, { digest: r.plan.digest }, { journalRoot: journal })
  assert.equal(a.ok, true, JSON.stringify(a))
  assert.equal(read(src, 'config.txt'), 'VALUE=43\r\n')
  assert.equal(read(src, 'src/new/deep.txt'), 'deep\r\n')
  assert.ok(!existsSync(join(src, 'src', 'app.txt')))
  assert.deepEqual(leftovers(src), [])
  const rb = tr.rollbackTransfer(journal, r.plan.id)
  assert.deepEqual([rb.ok, rb.kept], [true, []])
  assert.equal(treeHash(src), before)
})

test('повторный откат не удаляет заново созданный пользователем файл с тем же содержимым', () => {
  const { src, journal, plan } = planned('repeat-user')
  assert.ok(tr.applyTransfer(plan, plan, { journalRoot: journal }).ok)
  assert.ok(tr.rollbackTransfer(journal, plan.id).ok)
  writeFileSync(join(src, 'notes.txt'), 'n\n')
  assert.equal(tr.rollbackTransfer(journal, plan.id).restored, 0)
  assert.equal(read(src, 'notes.txt'), 'n\n')
})

test('ошибка восстановления после отодвигания файла не оставляет его удалённым', t => {
  const { src, journal, plan } = planned('rollback-write')
  assert.ok(tr.applyTransfer(plan, plan, { journalRoot: journal }).ok)
  const fs = require('node:fs')
  const open = fs.openSync
  t.mock.method(fs, 'openSync', (path, ...args) => {
    if (String(path).endsWith('-' + plan.items.findIndex(i => i.path === 'config.txt') + '.new')) throw new Error('disk full')
    return open(path, ...args)
  })
  assert.ok(tr.rollbackTransfer(journal, plan.id).kept.includes('config.txt'))
  assert.equal(read(src, 'config.txt'), 'VALUE=43\r\n')
})

test('откат не уничтожает чужое содержимое под служебными именами', () => {
  const { src, journal, plan } = planned('foreign-stage')
  assert.ok(tr.applyTransfer(plan, plan, { journalRoot: journal }).ok)
  const tmp = '.deepe-transfer-' + plan.id + '-' + plan.items.findIndex(i => i.path === 'config.txt') + '.new'
  writeFileSync(join(src, tmp), 'mine')
  const r = tr.rollbackTransfer(journal, plan.id)
  assert.ok(r.kept.includes(tmp))
  assert.equal(read(src, tmp), 'mine')
})
