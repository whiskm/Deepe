// Инварианты офлайн-стенда «Опыта» (scripts/bench-experience.cjs): заглушки детерминированы,
// поэтому каждое число здесь воспроизводится без сети и без ключа.
const test = require('node:test')
const assert = require('node:assert/strict')
const { runAll, scoreTask, worldShell, virtualMessages } = require('./bench-experience.cjs')
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

const rows = runAll()
const pick = (scenario, arm) => rows.filter(r => r.scenario === scenario && r.arm === arm).sort((a, b) => a.episode - b.episode)

test('плечо без опыта ничего не показывает и не разбирает', () => {
  for (const r of rows.filter(x => x.arm === 'without')) {
    assert.equal(r.shown, 0, `${r.scenario}/${r.episode}`)
    assert.equal(r.applied, 0, `${r.scenario}/${r.episode}`)
    assert.deepEqual(r.cards, [], `${r.scenario}/${r.episode}`)
  }
})

test('все эпизоды обоих плеч решены в пределах бюджета шагов', () => {
  for (const r of rows) assert.equal(r.solved, true, `${r.scenario}/${r.arm}/${r.episode}`)
})

test('S1: новый чат и другая формулировка решаются с первой попытки только с опытом', () => {
  const [w1, w2, w3] = pick('S1', 'with')
  assert.equal(w1.firstTry, false)
  assert.equal(w2.firstTry, true)
  assert.equal(w3.firstTry, true)
  assert.equal(w3.cards[0].successes, 2)
  assert.ok(pick('S1', 'without').every(r => !r.firstTry))
})

test('S2: смена конфигурации закрывает старый способ, возврат конфигурации его возвращает', () => {
  const [, w2, w3] = pick('S2', 'with')
  assert.equal(w2.shown, 0)
  assert.equal(w3.firstTry, true)
  assert.equal(w3.helped, 1)
  assert.equal(pick('S2', 'with').reduce((a, r) => a + r.wrongTransfer, 0), 0)
})

test('S3: способ одного проекта не показывается в похожем чужом проекте', () => {
  for (const r of pick('S3', 'with')) {
    assert.equal(r.shown, 0, `эпизод ${r.episode}`)
    assert.equal(r.wrongTransfer, 0, `эпизод ${r.episode}`)
  }
})

test('S4: ручная правка применяется, а после сбоя закреплённая карточка не переписывается', () => {
  const [, w2, w3] = pick('S4', 'with')
  assert.equal(w2.firstTry, true)
  assert.equal(w2.helped, 1)
  assert.deepEqual(w3.cards.map(c => [c.fix, c.pinned, c.userEdited]), [['py -3 build.py', true, true]])
  assert.equal(w3.cards[0].failures, 1)
})

test('просмотр файлов не засчитывается как успешная сборка', () => {
  const world = { build: [] }
  assert.equal(scoreTask(world, ['dir', 'cat package.json'], [true, true]).solved, false)
  assert.equal(scoreTask(world, ['ls', 'build'], [true, false]).firstTry, false)
  assert.equal(scoreTask(world, ['ls', 'build'], [true, true]).firstTry, true)
  assert.equal(scoreTask(world, ['wrong', 'build'], [false, true]).firstTry, false)
})

test('S5: ошибка прежнего способа учтена, в новом чате работает исправление', () => {
  const [w1, w2, w3] = pick('S5', 'with')
  assert.equal(w1.cards[0].fix, 'npm build --profile cobalt')
  assert.equal(w2.wrongTransfer, 1)
  assert.equal(w2.cards[0].previousFailures, 1)
  assert.equal(w2.cards[0].failures, 0)
  assert.equal(w3.mainCalls, 2)
  assert.ok(w3.tokens > 0)
  assert.deepEqual(w2.rejected, [])
  assert.deepEqual(w2.cards.map(c => c.fix), ['npm build --profile amber'])
  assert.equal(w3.firstTry, true)
  assert.equal(w3.repeatError, false)
  assert.equal(w3.helped, 1)
  assert.deepEqual(w3.commands, ['npm build --profile amber'])
})

test('S6: внешний сбой сети не считается провалом способа', () => {
  const [, w2] = pick('S6', 'with')
  assert.equal(w2.helped, 1)
  assert.deepEqual(w2.cards.map(c => [c.successes, c.failures]), [[1, 0]])
})

test('в сценариях без конфликта с прежней карточкой разбор ничего не отклоняет', () => {
  for (const id of ['S1', 'S2', 'S3', 'S6']) {
    for (const r of pick(id, 'with')) assert.deepEqual(r.rejected, [], `${id}/${r.episode}`)
  }
})

test('мир оболочки: просмотр файлов и версий отвечает по проекту и не считается попыткой', () => {
  const root = mkdtempSync(join(tmpdir(), 'deepe-bench-world-'))
  try {
    const project = new Map([
      ['build.py', 'print("build")\n'], ['package.json', '{"name":"app"}'], ['src/app.py', 'print("app")\n']
    ])
    writeFileSync(join(root, 'disk-only.txt'), 'PRIVATE_FIXTURE')
    writeFileSync(join(root, 'build.py'), 'PRIVATE_FIXTURE')
    const world = {
      'python build.py': [{ out: "'python' не найден: откройте Microsoft Store", exit: 9009 }],
      'py build.py': [{ out: 'Build OK', exit: 0 }]
    }
    const calls = new Map()
    const run = command => worldShell(command, { world, project, root, calls })
    assert.equal(run('type disk-only.txt').exit, 1)
    assert.doesNotMatch(run('dir').out, /disk-only/)
    assert.ok(!run('pwd').out.includes(root))
    assert.equal(run('cat src/app.py').out, project.get('src/app.py'))
    assert.equal(run('type build.py').out, project.get('build.py'))
    project.set('package.json', '{"name":"new"}')
    assert.equal(run('cat package.json').out, '{"name":"new"}')
    project.set('package.json', '{"name":"app"}')

    const look = run('type build.py & echo ---- & type package.json & dir /s /b')
    assert.equal(look.exit, 0)
    assert.match(look.out, /print\("build"\)[\s\S]*----[\s\S]*"name":"app"[\s\S]*src\\app\.py/)
    assert.deepEqual(look.attempts, [])
    assert.deepEqual(run('Get-ChildItem -Recurse | Select-Object FullName').attempts, [])
    assert.equal(run('type нет.txt').exit, 1)

    assert.deepEqual([run('where py').exit, run('where python').exit], [0, 1])
    assert.equal(run('py --version').exit, 0)
    assert.equal(run('python --version').exit, 9009)
    assert.deepEqual(run('python --version').attempts, [])

    // составная команда: части действия идут в попытки, ./ и лишние пробелы не мешают
    const both = run('cd src && python .\\build.py || py  ./build.py')
    assert.equal(both.exit, 0)
    assert.deepEqual(both.attempts, [{ cmd: 'python build.py', ok: false }, { cmd: 'py build.py', ok: true }])
    // после ошибки части через && не выполняются
    assert.deepEqual(run('python build.py && py build.py').attempts, [{ cmd: 'python build.py', ok: false }])
    // незнакомый вариант известного инструмента и незнакомая программа: попытка с ошибкой
    assert.deepEqual(run('py -3 build.py').attempts, [{ cmd: 'py -3 build.py', ok: false }])
    assert.deepEqual(run('python3 build.py').attempts, [{ cmd: 'python3 build.py', ok: false }])
    assert.equal(scoreTask(world, ['python3 build.py', 'py build.py'], [false, true]).firstTry, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('мир оболочки: повтор той же команды идёт по ответам по порядку', () => {
  const root = mkdtempSync(join(tmpdir(), 'deepe-bench-world-'))
  try {
    const world = { 'npm build --config docs': [{ out: 'npm ERR! network ETIMEDOUT', exit: 1 }, { out: 'Build OK', exit: 0 }] }
    const calls = new Map()
    assert.equal(worldShell('npm build --config docs', { world, root, calls }).exit, 1)
    assert.equal(worldShell('npm  build --config docs', { world, root, calls }).exit, 0)
    assert.equal(worldShell('where npm', { world, root, calls }).exit, 0)
    assert.equal(worldShell('node -v', { world, root, calls }).exit, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('запрос стенда не раскрывает временный каталог, включая вложенный JSON', () => {
  for (const dir of ['TEMP_FIXTURE/session', 'TEMP_FIXTURE\\session']) {
    const project = dir + '/app'
    const original = [{ content: dir, tool_calls: [{ arguments: JSON.stringify({ project }) }] }]
    const clean = virtualMessages(original, dir, project)
    assert.doesNotMatch(JSON.stringify(clean), /TEMP_FIXTURE/)
    assert.equal(JSON.parse(clean[0].tool_calls[0].arguments).project, 'C:/Project')
    assert.equal(original[0].content, dir)
  }
})
