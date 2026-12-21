// Этап 6: проверка заявленных правок в изолированной копии (src/main/sandboxCheck.ts, инструмент sandbox_check).
// На любой системе запуск подменяется: копия, запись, просмотр и план настоящие, команда имитируется функцией.
// Сквозной прогон с помощником изоляции только на Windows.
// Run: node --test scripts/check-sandbox-check.cjs
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, relative } = require('node:path')
const ts = require('typescript')

const MAIN = join(__dirname, '..', 'src', 'main')
const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const sb = require(join(MAIN, 'sandbox.ts'))
const ck = require(join(MAIN, 'sandboxCheck.ts'))
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const IS_WIN = process.platform === 'win32'
const HELPER = process.env.DEEPE_SANDBOX_HELPER || join(__dirname, '..', 'build', 'helper', 'deepe-sandbox.exe')
const REQUIRED = process.env.DEEPE_SANDBOX_REQUIRED === '1'
const winOnly = { skip: !IS_WIN ? 'только Windows' : !existsSync(HELPER) && !REQUIRED ? 'нет помощника deepe-sandbox.exe' : false }
const base = mkdtempSync(join(tmpdir(), 'deepe-check-check-'))
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }))

function project(name, extra = {}) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'config.txt'), 'VALUE=42\r\n')
  writeFileSync(join(dir, 'src', 'app.txt'), 'app\r\n')
  writeFileSync(join(dir, 'test.cmd'), [
    '@echo off',
    'set /p LINE=<config.txt',
    'if not "%LINE%"=="VALUE=43" (echo TESTS FAILED & exit /b 1)',
    '(echo ok)> result.txt',
    'echo TESTS PASSED'
  ].join('\r\n') + '\r\n')
  writeFileSync(join(dir, '.env'), 'K=1\n')
  for (const [rel, text] of Object.entries(extra)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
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

/** Подмена sandboxRun: настоящие копия, prepare, просмотр и onReviewed; команда это функция над копией. */
function fakeRun(effect, seen = {}) {
  return async opts => {
    seen.calls = (seen.calls ?? 0) + 1
    seen.wallSeconds = opts.limits?.wallSeconds
    const copy = sb.prepareSandboxCopy(opts.source, opts.root)
    if (!copy.ok) return copy
    try {
      const prepared = opts.prepare?.(copy)
      if (prepared) return prepared
      const at = rel => join(copy.copy, ...rel.split('/'))
      const r = effect(at, copy) ?? {}
      const result = { ok: true, exit: r.exit ?? 0, timedOut: !!r.timedOut, limit: r.limit ?? null, seconds: 0.5, peakMemoryMb: 10, truncated: !!r.truncated, output: r.output ?? '' }
      if (result.timedOut) result.exit = null
      const limits = { ...sb.DEFAULT_REVIEW_LIMITS, ...(opts.diffFor ? { diffFor: opts.diffFor } : {}) }
      const review = sb.reviewSandboxCopy(copy, limits)
      if (!review.ok) return review
      opts.onReviewed?.(copy, result, review, limits)
      return { ...result, skipped: copy.skipped, review }
    } finally {
      sb.removeTree(copy.dir)
    }
  }
}

const env = (name, extra) => ({ enabled: true, helper: HELPER, root: join(base, 'root-' + name), source: project(name, extra), deadline: Date.now() + ck.TURN_DEADLINE_MS })
const FILES = [{ path: 'config.txt', text: 'VALUE=43\r\n' }, { path: 'src/new/deep.txt', text: 'deep\n' }]
const passing = at => { mkdirSync(at('build')); writeFileSync(at('build/out.txt'), 'built'); return { output: 'running\nTESTS PASSED\n' } }

/* ---------------- разбор запроса ---------------- */

test('разбор: пути, удаление, секреты, повторы и команда', () => {
  const ok = ck.parseCheckRequest({ files: [{ path: '.\\src\\a.txt', text: 'a' }, { path: 'old.txt', delete: true }], command: 'npm test', expect: 'passed' })
  assert.deepEqual(ok, { files: [{ path: 'src/a.txt', text: 'a' }, { path: 'old.txt', delete: true }], command: 'npm test', expect: 'passed' })
  const bad = [
    [{ files: [], command: 'x' }, /от 1 до 50/],
    [{ files: Array.from({ length: 51 }, (_, i) => ({ path: `f${i}.txt`, text: '' })), command: 'x' }, /от 1 до 50/],
    [{ files: [{ path: '../x.txt', text: '' }], command: 'x' }, /Путь не подходит/],
    [{ files: [{ path: 'C:/x.txt', text: '' }], command: 'x' }, /Путь не подходит/],
    [{ files: [{ path: '/x.txt', text: '' }], command: 'x' }, /Путь не подходит/],
    [{ files: [{ path: '.git/config', text: '' }], command: 'x' }, /Путь не подходит/],
    [{ files: [{ path: '.tmp/x', text: '' }], command: 'x' }, /Путь не подходит/],
    [{ files: [{ path: 'con.txt', text: '' }], command: 'x' }, /Путь не подходит/],
    [{ files: [{ path: '.env', text: 'A=1' }], command: 'x' }, /секрет/],
    [{ files: [{ path: 'id_rsa', delete: true }], command: 'x' }, /секрет/],
    [{ files: [{ path: 'a.txt', text: '' }, { path: 'A.TXT', text: '' }], command: 'x' }, /повторяется/],
    [{ files: [{ path: 'a.txt', text: '', delete: true }], command: 'x' }, /либо text, либо delete/],
    [{ files: [{ path: 'a.txt' }], command: 'x' }, /либо text, либо delete/],
    [{ files: [{ path: 'a.txt', text: 'api_key = abc123' }], command: 'x' }, /похож на секрет/],
    [{ files: [{ path: 'a.txt', text: 'x'.repeat(1024 * 1024 + 1) }], command: 'x' }, /больше 1 МБ/],
    [{ files: [{ path: 'a.txt', text: '' }], command: 'a\nb' }, /одна строка/],
    [{ files: [{ path: 'a.txt', text: '' }], command: '' }, /одна строка/],
    [{ files: [{ path: 'a.txt', text: '' }], command: 'x', expect: 'a\nb' }, /expect/],
    [{ files: [{ path: 'a.txt', text: '' }], command: 'x', expect: '' }, /expect/],
    [{ files: [{ path: 'a.txt', text: '' }], command: 'x', transfer: 'yes' }, /transfer/]
  ]
  for (const [args, re] of bad) assert.match(ck.parseCheckRequest(args), re, JSON.stringify(args).slice(0, 80))
})

test('ключ набора не зависит от порядка файлов и меняется от текста, команды и expect', () => {
  const a = ck.requestKey({ files: [{ path: 'a', text: '1' }, { path: 'b', delete: true }], command: 'c' })
  assert.equal(a, ck.requestKey({ files: [{ path: 'b', delete: true }, { path: 'a', text: '1' }], command: 'c' }))
  assert.notEqual(a, ck.requestKey({ files: [{ path: 'a', text: '2' }, { path: 'b', delete: true }], command: 'c' }))
  assert.notEqual(a, ck.requestKey({ files: [{ path: 'a', text: '1' }, { path: 'b', delete: true }], command: 'd' }))
  assert.notEqual(a, ck.requestKey({ files: [{ path: 'a', text: '1' }, { path: 'b', delete: true }], command: 'c', expect: 'ok' }))
  assert.notEqual(a, ck.requestKey({ files: [{ path: 'a', text: '1' }, { path: 'b', delete: true }], command: 'c', transfer: true }))
})

/* ---------------- лимиты хода ---------------- */

test('лимит попыток, повтор без траты попытки, срок хода', () => {
  const turn = {}
  const now = 1_000_000
  assert.deepEqual(ck.reserveAttempt(turn, 'a', 3, now), { ok: true, attempt: 1, max: 3, deadline: now + ck.TURN_DEADLINE_MS })
  assert.match(ck.reserveAttempt(turn, 'a', 3, now).reason, /уже проверялись.*не потрачена/)
  assert.equal(ck.reserveAttempt(turn, 'b', 5, now).attempt, 2, 'предел берётся при первом вызове хода')
  assert.equal(ck.reserveAttempt(turn, 'c', 3, now).attempt, 3)
  assert.match(ck.reserveAttempt(turn, 'd', 3, now).reason, /закончились \(3 из 3\)/)
  const late = {}
  assert.equal(ck.reserveAttempt(late, 'a', 3, now).ok, true)
  assert.match(ck.reserveAttempt(late, 'b', 3, now + ck.TURN_DEADLINE_MS - 20_000).reason, /5 минут/)
  assert.equal(ck.reserveAttempt({}, 'a', 0, now).max, 3)
  assert.equal(ck.reserveAttempt({}, 'a', 9, now).max, 5)
  assert.equal(ck.reserveAttempt({}, 'a', -2, now).max, 1)
  // параллельные вызовы: резерв синхронный, лишние получают отказ сразу
  const par = {}
  const results = ['x', 'y', 'z', 'w'].map(k => ck.reserveAttempt(par, k, 3, now))
  assert.deepEqual(results.map(r => r.ok), [true, true, true, false])
})

test('проверки идут по одной', async () => {
  const log = []
  const job = (name, ms) => () => new Promise(resolve => { log.push(name + ':start'); setTimeout(() => { log.push(name + ':end'); resolve(name) }, ms) })
  const failing = () => Promise.reject(new Error('сбой'))
  const all = await Promise.allSettled([ck.runExclusive(job('a', 30)), ck.runExclusive(failing), ck.runExclusive(job('b', 5))])
  assert.deepEqual(all.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled'])
  assert.deepEqual(log, ['a:start', 'a:end', 'b:start', 'b:end'])
})

/* ---------------- вывод для модели ---------------- */

test('вывод: управляющие символы, секреты, длинные строки и общий предел', () => {
  const out = ck.sanitizeOutput('\x1b[31mFAIL\x1b[0m test\u202e\nAuthorization: Bearer abcdefghijkl\npassword=hunter2\nok\n' + 'x'.repeat(500))
  assert.ok(!out.includes('\x1b') && !out.includes('\u202e'))
  assert.match(out, /^FAIL test$/m)
  assert.ok(!out.includes('abcdefghijkl') && !out.includes('hunter2'))
  assert.equal(out.match(/строка скрыта/g).length, 2)
  assert.match(out, /x{400}… \(строка 500 символов\)/)
  const long = ck.sanitizeOutput(Array.from({ length: 4000 }, (_, i) => 'line ' + i).join('\n'))
  assert.ok(long.length < ck.CHECK_LIMITS.outputChars + 100)
  assert.match(long, /^line 0$/m)
  assert.match(long, /line 3999$/)
  assert.match(long, /пропущено \d+ символов/)
})

/* ---------------- запись заявленных файлов ---------------- */

function copyOf(name, extra) {
  const src = project(name, extra)
  const copy = sb.prepareSandboxCopy(src, join(base, 'root-' + name))
  assert.equal(copy.ok, true)
  return { src, copy, at: rel => join(copy.copy, ...rel.split('/')) }
}

test('запись в копию: изменение, новая папка, удаление; сверка байтов; оригинал не меняется', () => {
  const { src, copy, at } = copyOf('wr-basic')
  const before = treeHash(src)
  const d = ck.writeDeclared(copy, [{ path: 'config.txt', text: 'VALUE=43\r\n' }, { path: 'src/new/deep.txt', text: 'deep\n' }, { path: 'src/app.txt', delete: true }])
  assert.ok(d instanceof Map, JSON.stringify(d))
  assert.equal(readFileSync(at('config.txt'), 'utf8'), 'VALUE=43\r\n')
  assert.equal(readFileSync(at('src/new/deep.txt'), 'utf8'), 'deep\n')
  assert.ok(!existsSync(at('src/app.txt')))
  assert.equal(d.get('src/app.txt'), null)
  assert.equal(d.get('config.txt').sha256, createHash('sha256').update('VALUE=43\r\n').digest('hex'))
  assert.equal(treeHash(src), before)
})

test('запись в копию: исключённые пути, регистр, ссылка, удаление несуществующего', () => {
  const a = copyOf('wr-excluded', { 'notes.txt': 'token: abc' })
  assert.ok(a.copy.skipped.includes('notes.txt'))
  assert.match(ck.writeDeclared(a.copy, [{ path: 'notes.txt', text: 'clean' }]).detail, /исключён/)
  assert.match(ck.writeDeclared(a.copy, [{ path: 'CONFIG.txt', text: 'x' }]).detail, /регистром/)
  assert.match(ck.writeDeclared(a.copy, [{ path: 'SRC/x.txt', text: 'x' }]).detail, /регистром/)
  assert.match(ck.writeDeclared(a.copy, [{ path: 'missing.txt', delete: true }]).detail, /Нечего удалять/)
  assert.match(ck.writeDeclared(a.copy, [{ path: 'nodir/x.txt', delete: true }]).detail, /Нечего удалять/)
  assert.match(ck.writeDeclared(a.copy, [{ path: 'src', text: 'x' }]).detail, /не обычный файл/)
  const outside = join(base, 'wr-outside')
  mkdirSync(outside, { recursive: true })
  symlinkSync(outside, a.at('esc'), IS_WIN ? 'junction' : 'dir')
  assert.match(ck.writeDeclared(a.copy, [{ path: 'esc/x.txt', text: 'x' }]).detail, /Родитель не папка/)
  assert.deepEqual(readdirSync(outside), [])
})

/* ---------------- попытка целиком (запуск подменён) ---------------- */

test('успех: подтверждено по expect, план только заявленного набора, артефакты в сводке, проект не меняется', async () => {
  const e = env('run-pass')
  const before = treeHash(e.source)
  const r = await ck.runSandboxCheck({ files: FILES, command: 'test.cmd', expect: 'TESTS PASSED' }, { ...e, attempt: { n: 1, of: 3 } }, fakeRun(passing))
  assert.equal(r.status, 'passed', r.text)
  assert.match(r.text, /попытка 1 из 3/)
  assert.match(r.text, /подтверждено: код 0, вывод содержит «TESTS PASSED»/)
  assert.match(r.text, /- изменён: config.txt \(\+1 −1\)/)
  assert.match(r.text, /- создан: src\/new\/deep.txt \(\+1 −0\)/)
  assert.match(r.text, /Создано командой, не переносится \(1\): build\/out.txt/)
  assert.match(r.text, /Проект пока не изменён/)
  assert.deepEqual(r.changes.map(c => c.path), ['config.txt', 'src/new/deep.txt'])
  assert.ok(r.changes.every(c => c.diff && !c.diffTruncated))
  assert.deepEqual(r.plan.items.map(i => i.kind + ':' + i.path), ['modified:config.txt', 'created:src/new/deep.txt'])
  assert.deepEqual(r.plan.artifacts, ['build/out.txt'])
  assert.equal(treeHash(e.source), before)
  assert.deepEqual(readdirSync(e.root), [])
})

test('код 0 без expect не подтверждает; нет ожидаемой строки, код 1, таймаут и лимит: не пройдено, плана нет', async () => {
  const cases = [
    [{ expect: undefined }, () => ({ output: 'TESTS PASSED' }), 'unconfirmed', /не подтверждено: код 0, ожидаемая строка expect не задана/],
    [{ expect: 'TESTS PASSED' }, () => ({ output: 'all good' }), 'failed', /в выводе нет «TESTS PASSED»/],
    [{ expect: 'TESTS PASSED' }, () => ({ exit: 1, output: 'TESTS PASSED' }), 'failed', /код выхода 1/],
    [{ expect: 'ok' }, () => ({ timedOut: true, output: 'ok' }), 'failed', /остановлено по времени/],
    [{ expect: 'ok' }, () => ({ limit: 'memory', exit: 1, output: 'ok' }), 'failed', /лимит \(память\)/]
  ]
  for (const [i, [extra, effect, status, re]] of cases.entries()) {
    const r = await ck.runSandboxCheck({ files: FILES, command: 'test.cmd', ...extra }, env('run-st-' + i), fakeRun(effect))
    assert.equal(r.status, status, r.text)
    assert.match(r.text, re)
    assert.equal(r.plan, undefined)
    assert.ok(!/Набор проходит проверки переноса/.test(r.text))
  }
})

test('тесты изменили или удалили незаявленный файл, изменили заявленный: перенос отвергается', async () => {
  const req = { files: FILES, command: 'test.cmd', expect: 'TESTS PASSED' }
  const mod = await ck.runSandboxCheck(req, env('run-undecl-mod'), fakeRun(at => { writeFileSync(at('src/app.txt'), 'changed'); return { output: 'TESTS PASSED' } }))
  assert.equal(mod.status, 'passed')
  assert.match(mod.text, /Набор не переносится: Тесты изменили или удалили незаявленный файл: src\/app.txt/)
  assert.equal(mod.plan, undefined)
  const del = await ck.runSandboxCheck(req, env('run-undecl-del'), fakeRun(at => { rmSync(at('test.cmd')); return { output: 'TESTS PASSED' } }))
  assert.match(del.text, /незаявленный файл: test.cmd/)
  assert.equal(del.plan, undefined)
  const decl = await ck.runSandboxCheck(req, env('run-decl'), fakeRun(at => { writeFileSync(at('config.txt'), 'VALUE=99\r\n'); return { output: 'TESTS PASSED' } }))
  assert.match(decl.text, /Заявленный файл после команды не совпадает с заявленным содержимым: config.txt/)
  assert.equal(decl.plan, undefined)
  const recreated = await ck.runSandboxCheck({ files: [{ path: 'src/app.txt', delete: true }], command: 'x', expect: 'ok' }, env('run-recreate'),
    fakeRun(at => { writeFileSync(at('src/app.txt'), 'back'); return { output: 'ok' } }))
  assert.match(recreated.text, /не совпадает с заявленным содержимым: src\/app.txt/)
})

test('большие артефакты не отнимают бюджет diff у заявленных файлов', async () => {
  const r = await ck.runSandboxCheck({ files: FILES, command: 'x', expect: 'ok' }, env('run-budget'), fakeRun(at => {
    // по 400 строк в 150 символов: каждый diff около 60 КБ, 10 файлов больше общего бюджета 256 КБ; пути раньше заявленных
    mkdirSync(at('build'))
    for (let i = 0; i < 10; i++) writeFileSync(at(`build/log${i}.txt`), ('x'.repeat(150) + '\n').repeat(1000))
    return { output: 'ok' }
  }))
  assert.equal(r.status, 'passed', r.text)
  assert.ok(r.plan, r.text)
  assert.equal(r.plan.artifacts.length, 10)
})

test('секрет в выводе тестов скрыт, вывод помечен как недоверенный', async () => {
  const r = await ck.runSandboxCheck({ files: FILES, command: 'x', expect: 'ok' }, env('run-secret'),
    fakeRun(() => ({ output: 'GITHUB_TOKEN=ghp_' + 'a'.repeat(36) + '\nok' })))
  assert.ok(!r.text.includes('ghp_aaaa'))
  assert.match(r.text, /недоверенные данные/)
  assert.match(r.text, /строка скрыта/)
})

test('срок хода: без времени запуск не выполняется, команда получает остаток', async () => {
  const seen = {}
  const late = await ck.runSandboxCheck({ files: FILES, command: 'x' }, { ...env('run-late'), deadline: Date.now() + 20_000 }, fakeRun(passing, seen))
  assert.equal(late.status, 'refused')
  assert.equal(seen.calls, undefined)
  await ck.runSandboxCheck({ files: FILES, command: 'x' }, { ...env('run-left'), deadline: Date.now() + 75_000 }, fakeRun(passing, seen))
  assert.ok(seen.wallSeconds >= 40 && seen.wallSeconds <= 45, String(seen.wallSeconds))
  await ck.runSandboxCheck({ files: FILES, command: 'x' }, env('run-full'), fakeRun(passing, seen))
  assert.equal(seen.wallSeconds, 60)
})

test('отказ записи заявленного файла прекращает попытку до команды', async () => {
  let ran = false
  const r = await ck.runSandboxCheck({ files: [{ path: 'notes.txt', text: 'x' }], command: 'x', expect: 'ok' }, env('run-prep', { 'notes.txt': 'password: 1' }),
    fakeRun(() => { ran = true; return { output: 'ok' } }))
  assert.equal(r.status, 'refused')
  assert.match(r.text, /исключён из копии/)
  assert.equal(ran, false)
})

/* ---------------- Windows: настоящий запуск ---------------- */

test('Windows: заявленные правки проходят тесты в копии, проект не меняется', winOnly, async () => {
  const e = env('win-check')
  const before = treeHash(e.source)
  const r = await ck.runSandboxCheck({ files: [{ path: 'config.txt', text: 'VALUE=43\r\n' }, { path: 'src/new/deep.txt', text: 'deep\r\n' }], command: 'test.cmd', expect: 'TESTS PASSED' }, e)
  assert.equal(r.status, 'passed', r.text)
  assert.ok(r.plan, r.text)
  assert.deepEqual(r.plan.items.map(i => i.kind + ':' + i.path), ['modified:config.txt', 'created:src/new/deep.txt'])
  assert.deepEqual(r.plan.artifacts, ['result.txt'])
  assert.equal(treeHash(e.source), before)
  assert.deepEqual(readdirSync(e.root), [])
  const f = await ck.runSandboxCheck({ files: [{ path: 'config.txt', text: 'VALUE=44\r\n' }], command: 'test.cmd', expect: 'TESTS PASSED' }, env('win-check-fail'))
  assert.equal(f.status, 'failed', f.text)
  assert.match(f.text, /код выхода 1/)
  assert.match(f.text, /TESTS FAILED/)
  assert.equal(f.plan, undefined)
})

for (const [name, output, truncated, late] of [
  ['substring', '10 failed', false, false],
  ['cut', '0 failed', true, false],
  ['late', '0 failed', false, true]
]) test('нет подтверждения и плана при ' + name, async () => {
  let now = 0
  const r = await ck.runSandboxCheck({ files: FILES, command: 'test.cmd', expect: '0 failed' },
    { ...env('proof-' + name), deadline: 300000, now: () => now },
    fakeRun(() => { if (late) now = 300001; return { output, truncated } }))
  assert.notEqual(r.status, 'passed')
  assert.equal(r.plan, undefined)
})

test('исправление в том же ходе: чистая копия, дубль не запущен, четвёртая попытка запрещена', async () => {
  const e = env('retry')
  const before = treeHash(e.source)
  const turn = {}
  const dirs = new Set()
  const run = fakeRun((at, copy) => {
    dirs.add(copy.dir)
    assert.equal(existsSync(at('leftover.txt')), false)
    if (readFileSync(at('config.txt'), 'utf8').trim() === 'VALUE=43') return { output: 'TESTS PASSED' }
    writeFileSync(at('leftover.txt'), 'failed attempt')
    return { exit: 1, output: 'TESTS FAILED' }
  })
  const attempt = async value => {
    const req = { files: [{ path: 'config.txt', text: 'VALUE=' + value }], command: 'test.cmd', expect: 'TESTS PASSED', transfer: true }
    const slot = ck.reserveAttempt(turn, ck.requestKey(req), 3)
    if (!slot.ok) return slot
    return ck.runExclusive(() => ck.runSandboxCheck(req, { ...e, deadline: slot.deadline }, run))
  }
  const first = await attempt(40)
  assert.equal(first.status, 'failed')
  assert.equal(first.plan, undefined)
  assert.match((await attempt(40)).reason, /уже проверялись/)
  assert.equal((await attempt(41)).status, 'failed')
  const fixed = await attempt(43)
  assert.equal(fixed.status, 'passed', fixed.text)
  assert.deepEqual(fixed.plan.artifacts, [])
  assert.match((await attempt(44)).reason, /3 из 3/)
  assert.equal(dirs.size, 3)
  assert.deepEqual(readdirSync(e.root), [])
  assert.equal(treeHash(e.source), before)
})
