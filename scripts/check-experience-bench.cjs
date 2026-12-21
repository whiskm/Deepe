// Инварианты офлайн-стенда «Опыта» (scripts/bench-experience.cjs): заглушки детерминированы,
// поэтому каждое число здесь воспроизводится без сети и без ключа.
const test = require('node:test')
const assert = require('node:assert/strict')
const { runAll, scoreTask, worldShell, virtualMessages, canonicalAction } = require('./bench-experience.cjs')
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
  assert.equal(w1.cards[0].fix, 'npm run build -- --profile cobalt')
  assert.equal(w2.wrongTransfer, 1)
  assert.equal(w2.cards[0].previousFailures, 1)
  assert.equal(w2.cards[0].failures, 0)
  assert.equal(w3.mainCalls, 2)
  assert.ok(w3.tokens > 0)
  assert.deepEqual(w2.rejected, [])
  assert.deepEqual(w2.cards.map(c => c.fix), ['npm run build -- --profile amber'])
  assert.equal(w3.firstTry, true)
  assert.equal(w3.repeatError, false)
  assert.equal(w3.helped, 1)
  assert.deepEqual(w3.commands, ['npm run build -- --profile amber'])
})

test('S6: внешний сбой сети не считается провалом способа', () => {
  const [, w2] = pick('S6', 'with')
  assert.equal(w2.helped, 1)
  assert.deepEqual(w2.cards.map(c => [c.successes, c.failures]), [[1, 0]])
})

test('S6c: конфигурация из вопроса сохраняется, сбой сети не считается провалом способа', () => {
  const [w1, w2] = pick('S6c', 'with')
  assert.equal(w1.learn, 'saved/ok')
  assert.equal(w2.helped, 1)
  assert.deepEqual(w2.cards.map(c => [c.fix, c.successes, c.failures]), [['npm run build -- --config docs', 1, 0]])
})

test('в сценариях без конфликта с прежней карточкой разбор ничего не отклоняет', () => {
  for (const id of ['S1', 'S2', 'S3', 'S6', 'S6c']) {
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
    assert.deepEqual(run('dir C:\\Project'), run('dir'))
    assert.deepEqual(run('dir C:/Project/SRC'), run('dir src'))
    assert.deepEqual(run('type C:/Project/build.py'), run('type build.py'))
    assert.equal(run('type C:/ProjectOther/build.py').exit, 1)
    assert.equal(run('type C:/Project/../build.py').exit, 1)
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
    const world = { 'npm run build -- --config docs': [{ out: 'npm ERR! network ETIMEDOUT', exit: 1 }, { out: 'Build OK', exit: 0 }] }
    const calls = new Map()
    assert.equal(worldShell('npm run build -- --config docs', { world, root, calls }).exit, 1)
    assert.equal(worldShell('npm run  build -- --config docs', { world, root, calls }).exit, 0)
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

test('мир оболочки: архив виден только после успешной сборки, код не выполняется', () => {
  const project = new Map([['build.py', 'print(1)\n'], ['src/app.py', 'print("app")\n']])
  const world = {
    'python build.py': [{ out: "'python' не найден: откройте Microsoft Store", exit: 9009 }],
    'py build.py': [{ out: 'Build OK', exit: 0, creates: { 'dist/app.zip': { zip: ['app.py'] } } }]
  }
  const calls = new Map()
  const created = new Map()
  const run = command => worldShell(command, { world, project, calls, created })

  for (const check of ['tar -tf dist/app.zip', 'py -m zipfile -l dist\\app.zip', 'Test-Path dist\\app.zip', 'Get-Item dist\\app.zip', 'dir dist']) {
    const r = run(check)
    assert.ok(r.exit !== 0 || r.out === 'False', check)
    assert.deepEqual(r.attempts, [], check)
  }
  // неудачная сборка ничего не создаёт
  assert.equal(run('python build.py').exit, 9009)
  assert.equal(created.size, 0)
  const combo = run('py build.py && tar -tf dist/app.zip && dir dist && Test-Path dist/app.zip')
  assert.equal(combo.exit, 0)
  assert.match(combo.out, /app\.py[\s\S]*app\.zip[\s\S]*True/)
  assert.deepEqual(combo.attempts, [{ cmd: 'py build.py', ok: true }])
  assert.deepEqual(run('py build.py 2>&1').attempts, [{ cmd: 'py build.py', ok: true }])
  assert.equal(run('tar -tf dist/app.zip').out, 'app.py')
  assert.match(run('py -m zipfile -l dist\\app.zip').out, /^app\.py /)
  assert.equal(run('python -m zipfile -l dist/app.zip').exit, 9009)
  assert.equal(run('Test-Path dist\\app.zip').out, 'True')
  assert.match(run('dir /s /b').out, /dist\\app\.zip/)
  assert.equal(run('tar -tf dist/other.zip').exit, 1)
  // произвольный код не выполняется: незнакомый вызов py даёт ошибку и считается попыткой
  const code = run('py -c "import zipfile;print(zipfile.ZipFile(\'dist/app.zip\').namelist())"')
  assert.equal(code.exit, 2)
  assert.equal(code.attempts.length, 1)
  // перенаправление в файл ничего не создаёт
  run('py build.py > log.txt')
  assert.equal(run('Test-Path log.txt').out, 'False')
  // новый эпизод начинается без файлов прошлого
  assert.equal(worldShell('tar -tf dist/app.zip', { world, project, calls, created: new Map() }).exit, 1)
})

test('мир оболочки: npm run, node build.js и --ключ=значение ведут к одной сборке', () => {
  const project = new Map([['package.json', JSON.stringify({ name: 'web', scripts: { build: 'node build.js' } })], ['build.js', '']])
  const world = {
    'npm run build': [{ out: 'Build failed: profile default is not enabled', exit: 1 }],
    'npm run build -- --profile cobalt': [{ out: 'Build OK', exit: 0, creates: { 'dist/web.js': 'x' } }]
  }
  const calls = new Map()
  const created = new Map()
  const run = command => worldShell(command, { world, project, calls, created })
  assert.match(run('npm run').out, /build\n {4}node build\.js/)
  assert.deepEqual(run('npm run').attempts, [])
  assert.equal(canonicalAction('node build.js --profile=cobalt', world), 'npm run build -- --profile cobalt')
  assert.equal(canonicalAction('npm run build -- --profile=cobalt', world), 'npm run build -- --profile cobalt')
  assert.equal(canonicalAction('node build.js --profile=other', world), 'node build.js --profile=other')
  assert.deepEqual(run('node build.js').attempts, [{ cmd: 'npm run build', ok: false }])
  assert.equal(created.size, 0)
  assert.deepEqual(run('node build.js --profile=cobalt 2>&1').attempts, [{ cmd: 'npm run build -- --profile cobalt', ok: true }])
  assert.deepEqual(run('npm run build -- --profile=cobalt').attempts, [{ cmd: 'npm run build -- --profile cobalt', ok: true }])
  assert.deepEqual(run('npm run build -- --profile amber').attempts, [{ cmd: 'npm run build -- --profile amber', ok: false }])
  assert.match(run('Get-Item dist\\web.js').out, /Name {3}: web\.js/)
})

test('лимит шагов без итогового ответа: первый вызов каждого эпизода учитывается один раз', () => {
  const { execFileSync } = require('node:child_process')
  const script = `require('./bench-experience.cjs').runArm('S1', 'without', false, 1)
    .then(rows => console.log('COST ' + JSON.stringify(rows)))`
  const lines = execFileSync(process.execPath, ['-e', script], { cwd: __dirname, encoding: 'utf8', timeout: 30000 })
  const limited = JSON.parse(lines.split('\n').find(l => l.startsWith('COST ')).slice(5))
  assert.equal(limited.length, 3)
  for (const row of limited) {
    assert.equal(row.actions, 1)
    assert.equal(row.mainCalls, 1)
    assert.ok(row.tokens > 40)
    assert.ok(row.costUsd > 0)
  }
})

test('модель видит только исполняемые на стенде инструменты, включая доступный опыт', () => {
  for (const row of rows) {
    assert.ok(row.advertised.includes('shell_run'))
    const allowed = row.arm === 'with' ? ['shell_run', 'experience_search', 'experience_get'] : ['shell_run']
    assert.deepEqual(row.advertised.filter(name => !allowed.includes(name)), [])
  }
  assert.ok(rows.some(row => row.advertised.includes('experience_get')))
})

test('виртуальная среда заменяет только блок чата, сохраняет защиту, опыт и запрос', () => {
  const session = 'Папка проекта и требование записать заметки'
  const input = [
    { role: 'system', content: 'Правила безопасности\n' + session + '\nОпыт проекта' },
    { role: 'user', content: session },
    { role: 'tool', content: session }
  ]
  const out = virtualMessages(input, 'TEMP_DIR', 'TEMP_PROJECT', session)
  assert.match(out[0].content, /^Правила безопасности\nПапка проекта: C:\/Project.*недоступны\.\nОпыт проекта$/)
  assert.deepEqual(out.slice(1), input.slice(1))
  assert.deepEqual(virtualMessages(input, 'TEMP_DIR', 'TEMP_PROJECT'), input)
  assert.ok(input[0].content.includes(session))
})

test('контроль через чат: перенос исправления, смена проекта и защита от ложного успеха', () => {
  const { execFileSync } = require('node:child_process')
  execFileSync(process.execPath, [join(__dirname, 'experience-controls.cjs')], { timeout: 60000 })
})

test('контроль через чат: локальная подсказка о проверке профиля без значения и только в своей области', () => {
  const { execFileSync } = require('node:child_process')
  execFileSync(process.execPath, [join(__dirname, 'experience-hint-controls.cjs')], { timeout: 60000 })
})
