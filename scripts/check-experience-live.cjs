// Запускается из check-experience.cjs с отдельным пустым профилем Windows.
const { app } = require('electron')
const assert = require('node:assert/strict')
const { readFileSync, existsSync, readdirSync } = require('node:fs')
const { join, basename } = require('node:path')
const ts = require('typescript')

const dir = process.argv[2]
assert.ok(basename(dir).startsWith('deepe-experience-live-') && !readdirSync(dir).length)
app.setPath('userData', dir)

app.whenReady().then(async () => {
  const loader = require.extensions['.ts']
  require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
  const { ExperienceLearner } = require('../src/main/experienceLearner.ts')
  const { experience, scopedExperienceForQuestion, migrateLegacyLessons } = require('../src/main/experience.ts')
  const { resolveExperienceScope } = require('../src/main/experienceScope.ts')
  const { loadSettings, setValue, rawStored, importValues } = require('../src/main/settings.ts')
  if (loader) require.extensions['.ts'] = loader
  else delete require.extensions['.ts']

  loadSettings()
  const db = join(dir, 'experience', 'store.sqlite')
  const ctx = { sources: () => [] }
  const draft = { kind: 'success', title: 'Проверка Windows', situation: 'Первый запуск', fix: 'Открыть профиль' }
  for (const key of ['memory.enabled', 'memory.learn']) {
    setValue(key, false)
    await assert.rejects(experience.add(ctx, draft), { code: 'disabled' })
    setValue(key, true)
  }
  assert.ok(!existsSync(db))
  const sessionId = 'test-windows'
  const scope = await resolveExperienceScope(sessionId, null)
  const a = await experience.add(ctx, draft, scope)
  await experience.close()
  assert.ok(!readFileSync(db).includes(Buffer.from(draft.title)))
  const messages = [{ role: 'user', content: 'Проверка Windows' }]
  const { turn } = await scopedExperienceForQuestion(messages[0].content, sessionId)
  assert.ok(turn.apply(messages, 1)[0].content.includes(a.id))
  assert.deepEqual(await experience.get(a.id), a)
  setValue('memory.learn', false)
  assert.equal(turn.apply(messages, 1), messages)
  importValues({ values: { 'memory.lessons': '- Запускать Python через py' } })
  assert.ok(rawStored('memory.lessons'))

  // Реальное системное шифрование Windows для результата фонового разбора.
  setValue('memory.learn', true)
  await migrateLegacyLessons()
  await experience.close()
  assert.equal(rawStored('memory.lessons'), undefined)
  assert.ok(!readFileSync(db).includes(Buffer.from('Запускать Python через py')))
  assert.equal((await experience.list()).filter(c => c.fromLessons).length, 1)
  const title = 'Фоновая проверка шифрования'
  const learner = new ExperienceLearner({
    store: experience, enabled: () => true,
    apiConfig: () => ({ apiKey: 'mock', baseUrl: 'http://127.0.0.1:1' }),
    checkMainBudget: () => ({ allowed: true }), dailyBudgetUsd: () => 0.05,
    spentTodayUsd: () => 0, recordSpend: () => {},
    complete: async () => ({
      content: JSON.stringify({ decision: 'save', entries: [
        { ...draft, title, verified: true, evidence: 'шаг 2: код выхода 0' }
      ] }), toolCalls: [], usage: {}, finishReason: 'stop'
    })
  })
  const result = await learner.schedule({
    sessionId: 'test', mode: 'chat', question: 'Проверь сборку', answer: 'Готово',
    sources: ['вывод команды'], finishedAt: Date.now(),
    tools: [
      { name: 'shell_run', failed: true, output: 'Ошибка компиляции' },
      { name: 'shell_run', exit: 0, failed: false, output: 'Проверка пройдена' }
    ]
  })
  assert.equal(result.status, 'saved')
  await learner.shutdown()
  await experience.close()
  assert.ok(!readFileSync(db).includes(Buffer.from(title)))
  assert.equal((await experience.get(result.savedIds[0])).title, title)
  assert.equal(await experience.clear(), 3)
  assert.deepEqual(await experience.list(), [])
  await experience.close()
  console.log('check-experience-live: OK')
  app.exit(0)
}).catch(err => { console.error(err); app.exit(1) })
