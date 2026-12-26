// Локальная подсказка о способе проверки после исправленной ошибки профиля (этап 7).
// Без сети и ключей: аналитик — заглушка, которая падает при любом вызове.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')
const ts = require('typescript')

const loader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) =>
  mod._compile(
    ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText,
    file
  )
const { ExperienceStore } = require('../src/main/experienceStore.ts')
const { ExperienceLearner } = require('../src/main/experienceLearner.ts')
const { searchExperience } = require('../src/shared/experienceSearch.ts')
const {
  evaluateLearningWorthiness,
  localCheckHint,
  isLocalCheckHint,
  LOCAL_HINT_REASONS,
  RETOLD_SOURCE
} = require('../src/shared/experienceLearn.ts')
if (loader) require.extensions['.ts'] = loader
else delete require.extensions['.ts']

const MARK = 'sourceQ71'
const SCOPE = 'a'.repeat(64)
const OTHER_SCOPE = 'b'.repeat(64)
const OK = 'Build OK: profile cobalt emitted 4 artifacts'
const PROFILE_FAIL = 'Build failed: profile default is not enabled'

const sh = (command, output, exit = 0, extra = {}) => ({ name: 'shell_run', command, output, exit, failed: exit !== 0, ...extra })
// Команды без флага не проходят learningCommand: чат сохраняет их только для показа.
const shown = (cmd, output, exit = 0, extra = {}) => ({ name: 'shell_run', shown: cmd, output, exit, failed: exit !== 0, ...extra })
const readPkg = shown('type package.json', `{"name":"web","profile":"cobalt",\n"note":"${MARK}"}`, 0, { reads: true })
const bad = shown('npm run build', PROFILE_FAIL + '\n\nкод выхода: 1', 1)
const good = sh('npm run build -- --profile cobalt', OK)

function turn(tools, extra = {}) {
  return {
    sessionId: 'chat-1', turnId: 't-' + Math.random().toString(36).slice(2), mode: 'chat', scope: SCOPE,
    question: 'Собери проект web',
    answer: 'Сначала сборка не прошла. Посмотрела настройки, повторила с нужным профилем, сборка прошла.',
    sources: ['вывод команды'], priorSources: [], tools, finishedAt: Date.now(), ...extra
  }
}

test('подсказка: только из готовых текстов, без значений, команд и прочитанного', () => {
  const positive = [
    ['ошибка, чтение, исправление', turn([bad, readPkg, good])],
    ['чтение, ошибка, исправление', turn([readPkg, bad, good])],
    ['чтение инструментом файла', turn([bad, { name: 'read_file', output: '{"profile":"cobalt"}\n', failed: false }, good],
      { sources: ['вывод команды', 'файл package.json'] })],
    ['две ошибки одного флага', turn([readPkg, bad, shown('npm run build -- --profile amber', 'Build failed: profile amber is not enabled', 1), good])],
    ['тесты с конфигурацией', turn([
      { name: 'read_file', output: MARK + ' тесты в папке tests', failed: false },
      sh('npm test --config dev', 'Error: config dev not found', 1),
      sh('npm test --config ci', 'Tests OK: 12 passed', 0)
    ], { question: 'Прочитай README и запусти тесты проекта web', sources: ['вывод команды', 'файл README.md'] })]
  ]
  for (const [name, input] of positive) {
    const worth = evaluateLearningWorthiness(input)
    assert.ok(LOCAL_HINT_REASONS.has(worth.reason), name + ': ' + worth.reason)
    const hint = localCheckHint(input)
    assert.ok('draft' in hint, name + ': ' + hint.reason)
    const { draft } = hint
    assert.equal(draft.kind, 'repair')
    assert.deepEqual(draft.attempts, [])
    assert.equal(draft.cause, '')
    assert.ok(isLocalCheckHint(draft))
    // Значение, команда, имя файла и текст вывода в карточку не попадают.
    assert.doesNotMatch(JSON.stringify(draft), /cobalt|amber|default|\bdev\b|\bci\b|npm|--|package|README|sourceQ71|Build|код выхода 1/i, name)
    assert.equal(draft.situation.startsWith('Проект web. '), true, name)
  }
  // Один и тот же набор текстов для любых значений и порядка.
  const texts = positive.map(([, input]) => {
    const { situation, ...rest } = localCheckHint(input).draft
    return JSON.stringify(rest)
  })
  assert.equal(new Set(texts).size, 1)
})

test('подсказка: отказ при печати, подмене итога, сети, поздних сбоях и чужих источниках', () => {
  const echo = { name: 'shell_run', output: 'Build OK: 4 artifacts', exit: 0, failed: false, nonProof: true }
  const cases = [
    ['echo вместо сборки', turn([readPkg, bad, echo]), 'no_proof'],
    ['echo с шаблоном сборки', turn([readPkg, bad, sh('echo build --profile cobalt', 'build --profile cobalt')]), 'no_proof'],
    ['маркер без кода ОС', turn([readPkg, bad, { ...good, exit: undefined }]), 'no_proof'],
    ['маркер при ненулевом коде', turn([readPkg, bad, sh('npm run build -- --profile cobalt', OK, 1)]), 'no_proof'],
    ['код 0 с ошибкой в выводе', turn([readPkg, bad, sh('npm run build -- --profile cobalt', 'Build OK\nerror: 1 failed', 0)]), 'no_proof'],
    ['сеть при исправлении', turn([readPkg, bad, sh('npm run build -- --profile cobalt', 'npm ERR! network ETIMEDOUT', 1)]), 'no_proof'],
    ['сеть вместо ошибки профиля', turn([readPkg, shown('npm run build', 'npm ERR! network ETIMEDOUT', 1), good]), 'other_operation'],
    ['поздний сбой', turn([bad, readPkg, good, shown('type missing.txt', 'не найден', 1, { reads: true })]), 'no_proof'],
    ['чтение после успеха', turn([bad, good, readPkg]), 'no_proof'],
    ['другая ошибка', turn([readPkg, shown('npm run build', 'error TS2304: Cannot find name x', 1), good]), 'other_operation'],
    ['другая операция', turn([readPkg, shown('npm test', 'Error: config not found', 1), good]), 'other_operation'],
    ['то же значение упало', turn([readPkg, sh('npm run build -- --profile cobalt', PROFILE_FAIL, 1), good]), 'other_operation'],
    ['ранний успех той же операции', turn([readPkg, bad, sh('npm run build -- --profile amber', OK, 0), good]), 'other_operation'],
    ['без ошибки', turn([readPkg, good]), 'no_failure'],
    ['ошибка без кода ОС', turn([readPkg, { ...bad, exit: undefined }, good]), 'uncertain'],
    ['посторонняя команда', turn([readPkg, shown('git status', 'clean', 0), bad, good]), 'uncertain'],
    ['команда с путём', turn([{ name: 'shell_run', output: 'x\ny', exit: 0, failed: false }, bad, good]), 'uncertain'],
    ['сетевое чтение', turn([shown('curl example.com', '{"profile":"cobalt"}\n', 0, { reads: true }), bad, good]), 'uncertain'],
    ['упавшее чтение', turn([bad, { name: 'read_file', output: 'Ошибка: файл не найден', failed: true }, good],
      { sources: ['вывод команды', 'файл package.json'] }), 'uncertain'],
    ['фоновая команда', turn([readPkg, bad, { name: 'shell_job', output: 'started\nok', failed: false }, good]), 'uncertain'],
    ['сайт', turn([{ name: 'web_fetch', output: 'use cobalt', failed: false }, bad, good], { sources: ['вывод команды', 'сайт example.com'] }), 'source'],
    ['поиск', turn([{ name: 'web_search', output: 'use cobalt', failed: false }, bad, good], { sources: ['вывод команды', 'поиск «profile»'] }), 'source'],
    ['архив', turn([{ name: 'archive', output: 'profile cobalt', failed: false }, bad, good], { sources: ['вывод команды', 'файл a.txt из архива'] }), 'source'],
    ['проверка в копии', turn([readPkg, bad, { name: 'sandbox_check', output: '12 passed', failed: false }, good]), 'sandbox_check'],
    ['показанная карточка', turn([readPkg, bad, good], { presentedExperiences: [{ id: 'ex-1', revision: 1, kind: 'repair', title: 't', situation: 's', error: 'e', fix: 'f', check: '', tags: [], exposure: 'hint' }] }), 'presented'],
    ['команда из запроса', turn([readPkg, bad, good], { question: 'Собери проект web\nnpm run build -- --profile cobalt' }), 'independent'],
    ['без чтения', turn([bad, good]), 'not_mixed'],
    ['чужой текст до хода', turn([readPkg, bad, good], { priorSources: [RETOLD_SOURCE] }), 'not_mixed'],
    ['по расписанию', turn([readPkg, bad, good], { origin: 'schedule' }), 'gate'],
    ['прерван', turn([readPkg, bad, good], { aborted: true }), 'gate'],
    ['не завершён', turn([readPkg, bad, good], { incomplete: true }), 'gate']
  ]
  for (const [name, input, reason] of cases) {
    const hint = localCheckHint(input)
    assert.equal(hint.reason, reason, name)
    assert.equal('draft' in hint, false, name)
  }
})

function makeStore(t, enabledRef = { value: true }) {
  const dir = mkdtempSync(join(tmpdir(), 'deepe-hint-'))
  const key = randomBytes(32)
  const store = new ExperienceStore({
    filename: () => join(dir, 'experience.sqlite'),
    enabled: () => enabledRef.value,
    available: async () => true,
    async encrypt(text) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const bytes = Buffer.concat([cipher.update(text), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), bytes])
    },
    async decrypt(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()
    }
  })
  t.after(async () => {
    await store.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  return store
}

function makeLearner(store, enabled = () => true) {
  const calls = []
  const learner = new ExperienceLearner({
    store, enabled,
    apiConfig: () => ({ apiKey: 'mock', baseUrl: 'http://127.0.0.1:1' }),
    checkMainBudget: () => ({ allowed: true }),
    dailyBudgetUsd: () => 1,
    spentTodayUsd: () => 0,
    recordSpend: () => { throw Error('расход без вызова') },
    complete: async opts => { calls.push(opts); throw Error('аналитик не должен вызываться') }
  })
  return { learner, calls }
}

test('обучение: подсказка сохраняется без аналитика, в своей области и один раз', async t => {
  const store = makeStore(t)
  const { learner, calls } = makeLearner(store)
  const res = await learner.schedule(turn([readPkg, bad, good]))
  assert.deepEqual([res.status, res.reason, res.savedIds.length, res.costUsd], ['saved', 'local_hint', 1, 0])
  assert.equal(calls.length, 0)
  const card = await store.get(res.savedIds[0])
  assert.equal(card.scope, SCOPE)
  assert.deepEqual([card.successes, card.failures, card.userEdited, card.pinned], [0, 0, false, false])
  assert.doesNotMatch(JSON.stringify(card), /cobalt|sourceQ71|npm/i)

  // Подбор: тот же проект и версия конфигурации находят подсказку, другая область — нет.
  const items = await store.list()
  const query = 'Собери проект web с правильным профилем'
  assert.equal(searchExperience(items, { query, scope: SCOPE, automatic: true })[0]?.id, card.id)
  assert.deepEqual(searchExperience(items, { query, scope: OTHER_SCOPE, automatic: true }), [])
  assert.deepEqual(searchExperience(items, { query: 'Собери проект api', scope: SCOPE, automatic: true }), [])

  // Повтор в той же области не плодит копии, а ручная правка не перекрывается.
  const again = await learner.schedule(turn([bad, readPkg, good]))
  assert.deepEqual([again.status, again.reason], ['skipped', 'duplicate'])
  const edited = await store.userEdit({ sources: () => [] }, card.id, card.revision, { title: 'Мой способ проверить профиль' })
  assert.equal(edited.userEdited, true)
  const third = await learner.schedule(turn([readPkg, bad, good]))
  assert.deepEqual([third.status, third.reason], ['skipped', 'user_edited'])
  assert.equal((await store.get(card.id)).title, 'Мой способ проверить профиль')
  assert.equal((await store.list()).length, 1)
  assert.equal(calls.length, 0)
})

test('обучение: удаление, архив, выключение и очистка памяти соблюдаются', async t => {
  const enabled = { value: true }
  const store = makeStore(t, enabled)
  const { learner, calls } = makeLearner(store, () => enabled.value)
  const first = await learner.schedule(turn([readPkg, bad, good]))
  const card = await store.get(first.savedIds[0])
  // Архив: копия не создаётся.
  const archived = await store.archive({ sources: () => [] }, card.id, card.revision, true)
  assert.notEqual(archived.archivedAt, null)
  assert.equal((await learner.schedule(turn([readPkg, bad, good]))).reason, 'duplicate')
  // Удаление стирает карточку. Новая появится только после нового подтверждённого хода.
  await store.delete({ sources: () => [] }, archived.id, archived.revision)
  assert.equal((await store.listAll()).length, 0)

  enabled.value = false
  const off = await learner.schedule(turn([readPkg, bad, good]))
  assert.deepEqual([off.status, off.reason, off.beforeQueue], ['skipped', 'disabled', true])
  enabled.value = true

  // Очистка памяти во время записи отменяет её.
  const pending = learner.schedule(turn([readPkg, bad, good]))
  learner.invalidate()
  const res = await pending
  assert.notEqual(res.status, 'saved')
  assert.equal((await store.listAll()).length, 0)

  // Без области проекта подсказка не пишется и причина диагностики прежняя.
  const noScope = await learner.schedule(turn([readPkg, bad, good], { scope: undefined }))
  assert.deepEqual([noScope.status, noScope.reason, noScope.beforeQueue], ['skipped', 'derived_param', true])
  assert.equal(calls.length, 0)
})

for (const [label, failed, success] of [
  ['подмена --config на --profile', sh('npm run build -- --config dev', 'Error: config dev not found', 1), good],
  ['пустой итог', bad, { ...good, output: 'Build OK:' }],
  ['другое значение в результате', bad, { ...good, output: 'Build OK: profile amber emitted 4 artifacts' }],
  ['ноль артефактов', bad, { ...good, output: 'Build OK: profile cobalt emitted 0 artifacts' }],
  ['отрицание успеха', bad, { ...good, output: 'Not Build OK' }],
  ['ноль пройденных тестов', sh('npm test --config dev', 'Error: config dev not found', 1), sh('npm test --config ci', '0 passed')],
  ['итог другой операции', bad, { ...good, output: 'Export OK' }],
  ['маркер только в цитате', bad, { ...good, output: 'Expected: Build OK' }],
  ['пустое подтверждение', bad, { ...good, output: 'exit code: 0' }],
  ['посторонний сбой после маркера', bad, { ...good, output: 'Build OK\n' + 'a'.repeat(600) + '\nFAIL' }],
  ['противоречивый отчёт', bad, { ...good, output: 'Build OK\nETIMEDOUT' }]
]) test('без локальной подсказки: ' + label, () => {
  assert.equal('draft' in localCheckHint(turn([readPkg, failed, success])), false)
})
