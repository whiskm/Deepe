// Этап 6: подтверждение переноса из изолированной копии (src/main/sandboxTransferGate.ts), путь
// «проверка → карточка → перенос → откат» и хранение журналов (pruneTransfers).
// Окна подменяются: карточка и ответы идут через те же функции, что использует main.
// Сквозной прогон с помощником изоляции только на Windows.
// Run: node --test scripts/check-sandbox-gate.cjs
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, relative } = require('node:path')
const ts = require('typescript')

const MAIN = join(__dirname, '..', 'src', 'main')
const LOADER = `
const ts = require('typescript'), fs0 = require('node:fs')
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs0.readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
`
const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const sb = require(join(MAIN, 'sandbox.ts'))
const ck = require(join(MAIN, 'sandboxCheck.ts'))
const tr = require(join(MAIN, 'sandboxTransfer.ts'))
const gate = require(join(MAIN, 'sandboxTransferGate.ts'))
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const IS_WIN = process.platform === 'win32'
const HELPER = process.env.DEEPE_SANDBOX_HELPER || join(__dirname, '..', 'build', 'helper', 'deepe-sandbox.exe')
const REQUIRED = process.env.DEEPE_SANDBOX_REQUIRED === '1'
const winOnly = { skip: !IS_WIN ? 'только Windows' : !existsSync(HELPER) && !REQUIRED ? 'нет помощника deepe-sandbox.exe' : false }
const base = mkdtempSync(join(tmpdir(), 'deepe-check-gate-'))
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }))

function project(name) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'config.txt'), 'VALUE=42\r\n')
  writeFileSync(join(dir, 'src', 'app.txt'), 'app\r\n')
  writeFileSync(join(dir, 'old.txt'), 'old\r\n')
  writeFileSync(join(dir, 'test.cmd'), [
    '@echo off',
    'set /p LINE=<config.txt',
    'if not "%LINE%"=="VALUE=43" (echo TESTS FAILED & exit /b 1)',
    '(echo ok)> result.txt',
    'echo TESTS PASSED'
  ].join('\r\n') + '\r\n')
  writeFileSync(join(dir, '.env'), 'K=1\n')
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

const read = (dir, rel) => readFileSync(join(dir, ...rel.split('/')), 'utf8')

/** Подмена sandboxRun, как в check-sandbox-check.cjs: настоящие копия, запись, просмотр и план. */
function fakeRun(effect) {
  return async opts => {
    const copy = sb.prepareSandboxCopy(opts.source, opts.root)
    if (!copy.ok) return copy
    try {
      const prepared = opts.prepare?.(copy)
      if (prepared) return prepared
      const r = effect(rel => join(copy.copy, ...rel.split('/'))) ?? {}
      const result = { ok: true, exit: r.exit ?? 0, timedOut: false, limit: null, seconds: 0.5, peakMemoryMb: 10, truncated: false, output: r.output ?? '' }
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

const FILES = [{ path: 'config.txt', text: 'VALUE=43\r\n' }, { path: 'src/new/deep.txt', text: 'deep\n' }, { path: 'old.txt', delete: true }]
const passing = at => { mkdirSync(at('build')); writeFileSync(at('build/out.txt'), 'built'); return { output: 'TESTS PASSED\n' } }

async function checked(name, files = FILES, effect = passing) {
  const source = project(name)
  const before = treeHash(source)
  const report = await ck.runSandboxCheck({ files, command: 'test.cmd', expect: 'TESTS PASSED', transfer: true },
    { enabled: true, helper: HELPER, root: join(base, 'root-' + name), source, deadline: Date.now() + ck.TURN_DEADLINE_MS }, fakeRun(effect))
  return { source, before, report, journal: join(base, 'journal-' + name) }
}

/** Окна для проверок: журнал отправок, закрытие окна, папки проектов чатов. */
function windows(opts = {}) {
  const sent = []
  const closers = new Map()
  const projects = new Map(Object.entries(opts.projects ?? {}))
  const deps = {
    send: (id, channel, payload) => {
      if (opts.gone?.has(id)) return false
      sent.push({ id, channel, payload })
      opts.onSend?.(id, channel, payload)
      return true
    },
    onWindowClosed: (id, fn) => {
      closers.set(id, fn)
      return () => { if (closers.get(id) === fn) closers.delete(id) }
    },
    projectDir: sid => projects.get(sid) ?? null,
    timeoutMs: opts.timeoutMs ?? 60_000
  }
  gate.setGateDeps(deps)
  return { sent, closers, projects, cards: () => sent.filter(s => s.channel === 'sandbox:transfer').map(s => s.payload) }
}

const card = (planId, extra = {}) => ({ planId, digest: 'd'.repeat(64), sessionId: 's1', command: 'c', verdict: 'v', files: [], artifacts: [], ...extra })
const binding = (windowId = 7, source = '/p') => ({ windowId, sessionId: 's1', source })
const tick = () => new Promise(r => setImmediate(r))

beforeEach(() => gate.setGateDeps(null))

/* ---------------- подтверждение ---------------- */

test('карточка уходит одному окну; чужое окно, телефон и неизвестный план не подтверждают; решение одно', async () => {
  const w = windows({ projects: { s1: '/p' } })
  const p = gate.requestTransfer(card('a'), binding(7), new AbortController().signal)
  assert.deepEqual(w.sent.map(s => [s.id, s.channel]), [[7, 'sandbox:transfer']])
  assert.deepEqual(gate.pendingCards(7).map(c => c.planId), ['a'])
  assert.deepEqual(gate.pendingCards(8), [])
  const D = 'd'.repeat(64)
  assert.equal(gate.answerTransfer({ windowId: 8, phone: false }, 'a', D, true), false, 'чужое окно')
  assert.equal(gate.answerTransfer({ windowId: 7, phone: true }, 'a', D, true), false, 'телефон')
  assert.equal(gate.answerTransfer({ windowId: null, phone: false }, 'a', D, true), false, 'без окна')
  assert.equal(gate.answerTransfer({ windowId: 7, phone: false }, 'b', D, true), false, 'неизвестный план')
  assert.equal(gate.answerTransfer({ windowId: 7, phone: false }, 'a', D, 'true'), true, 'не true значит отказ')
  assert.equal(await p, 'declined')
  assert.equal(gate.answerTransfer({ windowId: 7, phone: false }, 'a', D, true), false, 'план одноразовый')
  assert.deepEqual(w.sent.at(-1), { id: 7, channel: 'sandbox:transferResolved', payload: { planId: 'a', sessionId: 's1', outcome: 'declined' } })
  assert.equal(w.closers.size, 0, 'подписка на закрытие окна снята')

  const ok = gate.requestTransfer(card('c'), binding(7), new AbortController().signal)
  assert.equal(gate.answerTransfer({ windowId: 7, phone: false }, 'c', D, true), true)
  assert.equal(await ok, 'approved')
})

test('неполный или чужой digest, смена папки проекта, аннулирование чата', async () => {
  const w = windows({ projects: { s1: '/p' } })
  const D = 'd'.repeat(64)
  const short = gate.requestTransfer(card('a'), binding(), new AbortController().signal)
  gate.answerTransfer({ windowId: 7, phone: false }, 'a', D.slice(0, 8), true)
  assert.equal(await short, 'mismatch')
  const none = gate.requestTransfer(card('b'), binding(), new AbortController().signal)
  gate.answerTransfer({ windowId: 7, phone: false }, 'b', undefined, true)
  assert.equal(await none, 'mismatch')
  const moved = gate.requestTransfer(card('c'), binding(), new AbortController().signal)
  w.projects.set('s1', '/other')
  gate.answerTransfer({ windowId: 7, phone: false }, 'c', D, true)
  assert.equal(await moved, 'project_changed')
  w.projects.set('s1', '/p')
  const annulled = gate.requestTransfer(card('d'), binding(), new AbortController().signal)
  const other = gate.requestTransfer(card('e', { sessionId: 's2' }), { ...binding(), sessionId: 's2' }, new AbortController().signal)
  gate.annulSession('s1')
  assert.equal(await annulled, 'project_changed')
  assert.deepEqual(gate.pendingCards().map(c => c.planId), ['e'], 'другой чат не затронут')
  gate.annulSession('s2', 'aborted')
  assert.equal(await other, 'aborted')
})

test('таймаут, отмена хода, закрытое окно и окно без доставки аннулируют план', async () => {
  windows({ timeoutMs: 20, projects: { s1: '/p' } })
  assert.equal(await gate.requestTransfer(card('t'), binding(), new AbortController().signal), 'timeout')

  const w = windows({ projects: { s1: '/p' }, gone: new Set([9]) })
  const ac = new AbortController()
  const aborted = gate.requestTransfer(card('a'), binding(), ac.signal)
  ac.abort()
  assert.equal(await aborted, 'aborted')
  const pre = new AbortController()
  pre.abort()
  assert.equal(await gate.requestTransfer(card('b'), binding(), pre.signal), 'aborted')
  const closed = gate.requestTransfer(card('c'), binding(), new AbortController().signal)
  w.closers.get(7)()
  assert.equal(await closed, 'closed')
  assert.equal(await gate.requestTransfer(card('d'), binding(9), new AbortController().signal), 'closed', 'окна уже нет')
  assert.equal(await gate.requestTransfer(card('e'), binding(null), new AbortController().signal), 'unavailable', 'телефон, мини-окно, расписание')
  assert.deepEqual(gate.pendingCards(), [])
  gate.answerTransfer({ windowId: 7, phone: false }, 'c', 'd'.repeat(64), true)
  gate.setGateDeps(null)
  assert.equal(await gate.requestTransfer(card('f'), binding(), new AbortController().signal), 'unavailable', 'до запуска main')
})

test('окно отправителя забирает один ход; переносы хода копируются', () => {
  gate.noteSendingWindow(5)
  assert.equal(gate.takeSendingWindow(), 5)
  assert.equal(gate.takeSendingWindow(), null)
  const turn = {}
  assert.equal(gate.appliedInTurn(turn), undefined)
  gate.noteApplied(turn, 'a'.repeat(16), 2)
  const list = gate.appliedInTurn(turn)
  list[0].files = 99
  assert.deepEqual(gate.appliedInTurn(turn), [{ id: 'a'.repeat(16), files: 2 }])
})

/* ---------------- проверка → карточка → перенос → откат ---------------- */

/** Окно, которое отвечает на карточку сразу после показа. */
function answering(source, answer) {
  const w = windows({
    projects: { s1: source },
    onSend: (id, channel, payload) => {
      if (channel !== 'sandbox:transfer') return
      queueMicrotask(() => answer(payload, id))
    }
  })
  return w
}

test('подтверждённый перенос пишет заявленные файлы с журналом; откат сохраняет ручную правку', async () => {
  const { source, before, report, journal } = await checked('flow')
  assert.equal(report.status, 'passed', report.text)
  const w = answering(source, (c, id) => gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest, true))
  const turn = {}
  const text = await gate.offerTransfer(report, 'test.cmd', { windowId: 7, sessionId: 's1', source }, new AbortController().signal, { journalRoot: journal, turn })
  assert.match(text, /Перенесено в проект: 3 файлов/)
  const [shown] = w.cards()
  assert.equal(shown.digest, report.plan.digest, 'карточка несёт полный digest плана')
  assert.deepEqual(shown.files.map(f => f.kind + ':' + f.path), ['deleted:old.txt', 'modified:config.txt', 'created:src/new/deep.txt'])
  assert.match(shown.files[1].diff, /-VALUE=42/)
  assert.match(shown.files[1].diff, /\+VALUE=43/)
  assert.deepEqual(shown.artifacts, ['build/out.txt'])
  assert.equal(read(source, 'config.txt'), 'VALUE=43\r\n')
  assert.equal(read(source, 'src/new/deep.txt'), 'deep\n')
  assert.equal(existsSync(join(source, 'old.txt')), false)
  assert.equal(existsSync(join(source, 'build')), false, 'артефакты не переносятся')
  const [applied] = gate.appliedInTurn(turn)
  assert.equal(applied.files, 3)
  assert.deepEqual(tr.transferState(journal, applied.id), { state: 'committed', kept: [] })

  writeFileSync(join(source, 'src', 'new', 'deep.txt'), 'ручная правка\n')
  const rb = tr.rollbackTransfer(journal, applied.id)
  assert.deepEqual([rb.ok, rb.kept], [true, ['src/new/deep.txt']])
  assert.equal(read(source, 'config.txt'), 'VALUE=42\r\n')
  assert.equal(read(source, 'old.txt'), 'old\r\n')
  assert.equal(read(source, 'src/new/deep.txt'), 'ручная правка\n', 'ручная правка цела')
  assert.deepEqual(tr.transferState(journal, applied.id), { state: 'rolled_back_partial', kept: ['src/new/deep.txt'] })
  const again = tr.rollbackTransfer(journal, applied.id)
  assert.deepEqual([again.ok, again.restored, again.kept], [true, 0, ['src/new/deep.txt']], 'повторный откат ничего не меняет')
  rmSync(join(source, 'src', 'new'), { recursive: true })
  assert.equal(treeHash(source), before)
})

test('отказ, отмена после подтверждения и неверный digest: проект и журнал не меняются', async () => {
  for (const [name, answer, expected] of [
    ['no', (c, id) => gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest, false), /отказался/],
    ['bad', (c, id) => gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest.slice(0, 8), true), /не совпало/],
    ['phone', (c) => gate.answerTransfer({ windowId: null, phone: true }, c.planId, c.digest, true), /не ответил/]
  ]) {
    const { source, before, report, journal } = await checked('deny-' + name)
    windows({ timeoutMs: 50, projects: { s1: source }, onSend: (id, ch, c) => { if (ch === 'sandbox:transfer') queueMicrotask(() => answer(c, id)) } })
    const turn = {}
    const text = await gate.offerTransfer(report, 'test.cmd', { windowId: 7, sessionId: 's1', source }, new AbortController().signal, { journalRoot: journal, turn })
    assert.match(text, expected, name)
    assert.match(text, /[Пп]роект не изменён/)
    assert.equal(treeHash(source), before, name)
    assert.equal(existsSync(journal), false, name)
    assert.equal(gate.appliedInTurn(turn), undefined)
  }
  const { source, before, report, journal } = await checked('abort-after')
  const ac = new AbortController()
  windows({ projects: { s1: source }, onSend: (id, ch, c) => {
    if (ch !== 'sandbox:transfer') return
    queueMicrotask(() => { gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest, true); ac.abort() })
  } })
  const text = await gate.offerTransfer(report, 'test.cmd', { windowId: 7, sessionId: 's1', source }, ac.signal, { journalRoot: journal, turn: {} })
  assert.match(text, /Ход остановлен/)
  assert.equal(treeHash(source), before)
})

test('карточка не показывается: другая папка, неполный diff, нет плана', async () => {
  const { source, before, report } = await checked('mismatch-src')
  const w = windows({ projects: { s1: source } })
  const text = await gate.offerTransfer(report, 'c', { windowId: 7, sessionId: 's1', source: '/other' }, new AbortController().signal, { journalRoot: join(base, 'j-x'), turn: {} })
  assert.match(text, /Папка проекта сменилась/)
  // 300 КБ текста больше общего бюджета diff: карточка не может показать правку полностью
  const big = 'line of text\n'.repeat(24_000)
  const b = await checked('big-diff', [{ path: 'config.txt', text: 'VALUE=43\r\n' }, { path: 'src/big.txt', text: big }])
  assert.equal(b.report.status, 'passed', b.report.text)
  assert.equal(b.report.plan, undefined, 'план с неполным diff не строится')
  assert.match(b.report.text, /Набор не переносится/)
  // вторая защита: карточка сама отказывает, если diff изменения неполный
  const { report: r2, source: s2 } = await checked('cut-diff')
  const cut = { ...r2, changes: r2.changes.map(c => c.path === 'config.txt' ? { ...c, diffTruncated: true } : c) }
  const t2 = await gate.offerTransfer(cut, 'c', { windowId: 7, sessionId: 's1', source: s2 }, new AbortController().signal, { journalRoot: join(base, 'j-y'), turn: {} })
  assert.match(t2, /слишком большой для карточки/)
  assert.match(await gate.offerTransfer({}, 'c', binding(), new AbortController().signal, { journalRoot: join(base, 'j-z'), turn: {} }), /не подтвердила/)
  assert.equal(w.cards().length, 0)
  assert.equal(treeHash(source), before)
})

test('ручная правка оригинала во время ожидания карточки отменяет перенос до первой записи', async () => {
  const { source, report, journal } = await checked('edit-while-wait')
  windows({ projects: { s1: source }, onSend: (id, ch, c) => {
    if (ch !== 'sandbox:transfer') return
    writeFileSync(join(source, 'config.txt'), 'VALUE=99\r\n')
    queueMicrotask(() => gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest, true))
  } })
  const text = await gate.offerTransfer(report, 'c', { windowId: 7, sessionId: 's1', source }, new AbortController().signal, { journalRoot: journal, turn: {} })
  assert.match(text, /Перенос не выполнен/)
  assert.equal(read(source, 'config.txt'), 'VALUE=99\r\n')
  assert.equal(read(source, 'old.txt'), 'old\r\n')
  assert.equal(existsSync(join(source, 'src', 'new')), false)
})

/* ---------------- повторный старт и хранение журналов ---------------- */

const CHILD = `${LOADER}
const path = require('node:path'), fs = require('node:fs')
const [main, src, root, journal, at] = process.argv.slice(1)
const sb = require(path.join(main, 'sandbox.ts')), tr = require(path.join(main, 'sandboxTransfer.ts'))
const copy = sb.prepareSandboxCopy(src, root)
const p = rel => path.join(copy.copy, ...rel.split('/'))
fs.writeFileSync(p('config.txt'), 'VALUE=43\\r\\n'); fs.writeFileSync(p('src/app.txt'), 'app2\\r\\n'); fs.unlinkSync(p('old.txt'))
const plan = tr.planTransfer(copy, sb.reviewSandboxCopy(copy), { ok: true, exit: 0, timedOut: false, limit: null, seconds: 1, peakMemoryMb: 1, truncated: false, output: '' })
fs.writeSync(1, plan.id + '\\n')
tr.applyTransfer(plan, { digest: plan.digest }, { journalRoot: journal, afterItem: n => { if (n === Number(at)) process.exit(70) } })
process.exit(0)
`

function crashed(name, at) {
  const src = project(name)
  const before = treeHash(src)
  const journal = join(base, 'journal-' + name)
  const r = spawnSync(process.execPath, ['-e', CHILD, MAIN, src, join(base, 'root-' + name), journal, String(at)], { cwd: join(__dirname, '..'), encoding: 'utf8' })
  assert.equal(r.status, 70, r.stderr)
  return { src, before, journal, id: r.stdout.trim() }
}

const age = (journal, id, days) => {
  const t = (Date.now() - days * 86_400_000) / 1000
  utimesSync(join(journal, id, 'journal.json'), t, t)
}

test('повторный старт: прерванный перенос откатывается, ручная правка остаётся, журнал не удаляется по сроку', () => {
  const { src, journal, id } = crashed('restart-edit', 2)
  assert.equal(tr.transferState(journal, id).state, 'applying')
  assert.equal(read(src, 'config.txt'), 'VALUE=43\r\n', 'шаги 0..2 записаны')
  writeFileSync(join(src, 'config.txt'), 'VALUE=77\r\n')
  age(journal, id, 30)
  assert.equal(tr.pruneTransfers(journal, Date.now(), { keep: 0 }), 0, 'незавершённый журнал не удаляется')
  // старт: восстановление, затем хранение
  const r = tr.recoverTransfers(journal)
  assert.deepEqual(r, { recovered: [], failed: [id] })
  assert.deepEqual(tr.transferState(journal, id), { state: 'rolled_back_partial', kept: ['config.txt'] })
  assert.equal(read(src, 'config.txt'), 'VALUE=77\r\n', 'ручная правка цела')
  assert.equal(read(src, 'old.txt'), 'old\r\n')
  assert.equal(read(src, 'src/app.txt'), 'app\r\n')
  age(journal, id, 30)
  assert.equal(tr.pruneTransfers(journal, Date.now(), { keep: 0 }), 0, 'частичный откат не удаляется по сроку')
  assert.ok(existsSync(join(journal, id, 'journal.json')))
  assert.deepEqual(tr.recoverTransfers(journal), { recovered: [], failed: [] }, 'второй старт ничего не трогает')
})

test('повторный старт без ручных правок возвращает исходное дерево; старый завершённый журнал удаляется', () => {
  const { src, before, journal, id } = crashed('restart-clean', 1)
  age(journal, id, 30)
  assert.deepEqual(tr.recoverTransfers(journal), { recovered: [id], failed: [] })
  assert.equal(treeHash(src), before)
  age(journal, id, 30)
  assert.equal(tr.pruneTransfers(journal, Date.now(), { keep: 0 }), 1)
  assert.equal(existsSync(join(journal, id)), false)
})

test('хранение: завершённые старше 7 дней сверх 40 новых удаляются; свежие, новые и повреждённые остаются', async () => {
  const journal = join(base, 'journal-prune')
  const ids = []
  for (let i = 0; i < 4; i++) {
    const { report } = await checked('prune-' + i)
    const r = tr.applyTransfer(report.plan, { digest: report.plan.digest }, { journalRoot: journal })
    assert.ok(r.ok, r.detail)
    ids.push(r.id)
  }
  tr.rollbackTransfer(journal, ids[3])
  age(journal, ids[0], 30)
  age(journal, ids[1], 20)
  age(journal, ids[2], 3)
  age(journal, ids[3], 40)
  mkdirSync(join(journal, 'f'.repeat(16)))
  writeFileSync(join(journal, 'f'.repeat(16), 'journal.json'), '{bad')
  age(journal, 'f'.repeat(16), 90)
  assert.equal(tr.pruneTransfers(journal, Date.now(), { keep: 2 }), 2, '20 дней остаётся среди 2 новых, 30 и 40 дней удаляются')
  assert.deepEqual(readdirSync(journal).sort(), [ids[1], ids[2], 'f'.repeat(16)].sort())
  assert.equal(tr.pruneTransfers(journal), 0, 'по умолчанию 40 новых остаются')
  assert.equal(tr.pruneTransfers(journal, Date.now(), { keep: 0 }), 1, 'без запаса новых: удаляется только старше 7 дней')
  assert.deepEqual(readdirSync(journal).sort(), [ids[2], 'f'.repeat(16)].sort())
  assert.equal(tr.pruneTransfers(join(base, 'нет')), 0)
})

/* ---------------- Windows: сквозной путь ---------------- */

test('Windows: проверка помощником, карточка, перенос и откат', winOnly, async () => {
  const source = project('win-gate')
  const before = treeHash(source)
  const journal = join(base, 'journal-win-gate')
  const report = await ck.runSandboxCheck({ files: [{ path: 'config.txt', text: 'VALUE=43\r\n' }], command: 'test.cmd', expect: 'TESTS PASSED', transfer: true },
    { enabled: true, helper: HELPER, root: join(base, 'root-win-gate'), source, deadline: Date.now() + ck.TURN_DEADLINE_MS })
  assert.equal(report.status, 'passed', report.text)
  assert.deepEqual(report.plan.artifacts, ['result.txt'])
  answering(source, (c, id) => gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest, true))
  const turn = {}
  const text = await gate.offerTransfer(report, 'test.cmd', { windowId: 7, sessionId: 's1', source }, new AbortController().signal, { journalRoot: journal, turn })
  assert.match(text, /Перенесено в проект: 1 файлов/)
  assert.equal(read(source, 'config.txt'), 'VALUE=43\r\n')
  assert.equal(existsSync(join(source, 'result.txt')), false)
  const [{ id }] = gate.appliedInTurn(turn)
  const rb = tr.rollbackTransfer(journal, id)
  assert.deepEqual([rb.ok, rb.kept], [true, []])
  assert.equal(treeHash(source), before)
})

test('смена проекта сразу после клика отменяет запись', async () => {
  const { source, before, report, journal } = await checked('switch-after')
  const w = answering(source, (c, id) => {
    gate.answerTransfer({ windowId: id, phone: false }, c.planId, c.digest, true)
    w.projects.delete('s1')
  })
  const text = await gate.offerTransfer(report, 'test.cmd', { windowId: 7, sessionId: 's1', source },
    new AbortController().signal, { journalRoot: journal, turn: {} })
  assert.equal(treeHash(source), before)
  assert.equal(text, gate.OUTCOME_TEXT.project_changed)
})
