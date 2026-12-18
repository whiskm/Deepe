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
  const { experience, experienceForQuestion } = require('../src/main/experience.ts')
  const { loadSettings, setValue, get } = require('../src/main/settings.ts')
  if (loader) require.extensions['.ts'] = loader
  else delete require.extensions['.ts']

  loadSettings()
  const db = join(dir, 'experience', 'store.sqlite')
  const ctx = { sources: () => [] }
  const draft = { kind: 'success', title: 'Проверка Windows', situation: 'Первый запуск', fix: 'Открыть профиль' }
  setValue('memory.lessons', '- Сохранённый урок')
  for (const key of ['memory.enabled', 'memory.learn']) {
    setValue(key, false)
    await assert.rejects(experience.add(ctx, draft), { code: 'disabled' })
    setValue(key, true)
  }
  assert.ok(!existsSync(db))
  const a = await experience.add(ctx, draft)
  await experience.close()
  assert.ok(!readFileSync(db).includes(Buffer.from(draft.title)))
  const messages = [{ role: 'user', content: 'Проверка Windows' }]
  const turn = await experienceForQuestion(messages[0].content)
  assert.ok(turn.apply(messages, 1)[0].content.includes(a.id))
  assert.deepEqual(await experience.get(a.id), a)
  setValue('memory.learn', false)
  assert.equal(turn.apply(messages, 1), messages)
  assert.equal(get('memory.lessons'), '- Сохранённый урок')
  await experience.close()
  console.log('check-experience-live: OK')
  app.exit(0)
}).catch(err => { console.error(err); app.exit(1) })
