// pnpm test:experience. Настоящие файлы SQLite в отдельном профиле каждого теста.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync, existsSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const ts = require('typescript')

const loader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)
const { ExperienceStore } = require('../src/main/experienceStore.ts')
const { recallExperience } = require('../src/main/experienceContext.ts')
const { searchExperience } = require('../src/shared/experienceSearch.ts')
const { experienceDraft } = require('../src/shared/experience.ts')
if (loader) require.extensions['.ts'] = loader
else delete require.extensions['.ts']

const ctx = { sources: () => [] }
const repair = {
  title: 'Вёрстка слайдов', situation: 'Презентация', error: 'Заголовок обрезан',
  cause: 'Мало места', attempts: ['Уменьшить шрифт'], fix: 'Перенести заголовок на две строки',
  check: 'Открыть слайд после экспорта', tags: ['#PowerPoint', 'powerpoint', 'Две строки']
}
const success = { kind: 'success', title: 'Сжатие', situation: 'Папка с фото', fix: 'Создать архив' }

// В Node нет safeStorage. На Windows ниже есть отдельный прогон с настоящим Electron.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'deepe-experience-'))
  const file = join(dir, 'test.sqlite')
  const key = randomBytes(32)
  const options = {
    filename: () => file, enabled: () => true, available: async () => true,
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
  }
  const store = new ExperienceStore(options)
  t.after(async () => {
    await store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { store, file, options }
}

function sql(file, query) {
  const db = new DatabaseSync(file)
  try { db.exec(query) } finally { db.close() }
}

test('исправление и успешный способ переживают перезапуск, текст на диске зашифрован', async t => {
  const { store, file } = fixture(t)
  assert.ok(!existsSync(file))
  const a = await store.add(ctx, repair)
  const b = await store.add(ctx, success)
  assert.deepEqual(a.tags, ['powerpoint', 'две-строки'])
  assert.equal(b.error, '')
  assert.deepEqual([a.successes, a.failures, a.lastUsedAt], [0, 0, null])
  await store.close()
  for (const text of [repair.title, repair.fix, success.situation, 'powerpoint']) {
    assert.ok(!readFileSync(file).includes(Buffer.from(text)))
  }
  assert.deepEqual(await store.get(a.id), a)
  assert.deepEqual(await store.get(b.id), b)
  const list = await store.list()
  list[0].tags.push('изменено')
  assert.ok(!(await store.get(list[0].id)).tags.includes('изменено'))
})

test('архив скрывает запись, восстановление сохраняет ID, удаление окончательное', async t => {
  const { store } = fixture(t)
  const a = await store.add(ctx, repair)
  const b = await store.update(ctx, a.id, 1, { cause: 'Узкий блок' })
  assert.equal(b.createdAt, a.createdAt)
  assert.equal(b.cause, 'Узкий блок')
  await store.archive(ctx, a.id, 2, true)
  await store.close()
  assert.deepEqual(await store.list(), [])
  assert.equal((await store.list(true))[0].id, a.id)
  await assert.rejects(store.add(ctx, repair), { code: 'duplicate', duplicateId: a.id })
  await store.archive(ctx, a.id, 3, false)
  assert.equal((await store.list())[0].revision, 4)
  await store.delete(ctx, a.id, 4)
  await store.close()
  assert.equal(await store.get(a.id), undefined)
  await assert.rejects(store.update(ctx, a.id, 4, { fix: 'Ещё' }), { code: 'missing' })
})

test('дубли при записи и правке, разные номера ошибок, конфликт двух редакторов', async t => {
  const { store } = fixture(t)
  const a = await store.add(ctx, repair)
  await assert.rejects(store.add(ctx, { ...repair, title: 'ВЕРСТКА слайдов!', error: repair.error + ' справа' }),
    { code: 'duplicate', duplicateId: a.id })
  const b = await store.add(ctx, { ...repair, error: 'Ошибка 12' })
  await store.add(ctx, { ...repair, error: 'Ошибка 123' })
  await assert.rejects(store.update(ctx, b.id, 1, { error: repair.error }), { code: 'duplicate' })
  const [first, second] = await Promise.allSettled(['первое', 'второе'].map(fix => store.update(ctx, a.id, 1, { fix })))
  assert.equal(first.status, 'fulfilled')
  assert.equal(second.reason.code, 'conflict')
  await assert.rejects(store.delete(ctx, a.id, 1), { code: 'conflict' })
  assert.equal((await store.get(a.id)).fix, 'первое')
})

test('все текстовые поля, включая теги и неудачные попытки, проверяются до записи и при правке', async t => {
  const { store } = fixture(t)
  const a = await store.add(ctx, repair)
  for (const k of Object.keys(repair)) {
    for (const [risk, value] of [['secret', 'password=123'], ['link', 'https://example.com']]) {
      const change = { [k]: Array.isArray(repair[k]) ? [value] : value }
      await assert.rejects(store.add(ctx, { ...repair, ...change }), { code: risk })
      await assert.rejects(store.update(ctx, a.id, 1, change), { code: risk })
    }
  }
  for (const value of ['sk-abcdefghijklmnop', 'токен: абв', 'Bearer abc', 'ghp_12345', 'api_key = x',
    '1234 5678 1234 5678', 'пар\u200bоль: x', 'user@example.com', 'пример.рф', 'www.example.org']) {
    assert.throws(() => experienceDraft({ ...repair, fix: value }), e => ['secret', 'link'].includes(e.code) && !e.message.includes(value))
  }
  await store.close()
  assert.deepEqual(await store.list(), [a])
})

test('не принимаем пустые поля, слишком длинный текст, поддельные подтверждения и служебные поля', () => {
  for (const bad of [{ title: ' ' }, { fix: '' }, { error: '' }, { title: 'a'.repeat(101) }, { tags: ['#'] },
    { attempts: [42] }, { tags: Array(7).fill('a') }, { revision: 3 }, { successes: 5 }, { id: 'ex-fake' },
    { sources: [] }, { kind: 'success' }, { kind: 'unknown' }]) {
    assert.throws(() => experienceDraft({ ...repair, ...bad }), { code: 'invalid' })
  }
})

test('нет контекста или есть чужой текст — запрещены все изменения', async t => {
  const { store } = fixture(t)
  const a = await store.add({ sources: () => ['вывод команды'] }, repair)
  for (const source of ['файл чужой.txt', 'поиск по файлам', 'сайт example.com', 'снимок экрана', 'буфер обмена', 'сервер MCP', 'данные плагина x']) {
    const bad = { sources: () => ['файл ok.txt', source] }
    await assert.rejects(store.add(bad, success), { code: 'untrusted' })
    await assert.rejects(store.update(bad, a.id, 1, { title: 'Другое' }), { code: 'untrusted' })
    await assert.rejects(store.archive(bad, a.id, 1, true), { code: 'untrusted' })
    await assert.rejects(store.delete(bad, a.id, 1), { code: 'untrusted' })
  }
  for (const bad of [undefined, {}, { sources: () => undefined }, { sources() { throw Error() } }]) {
    await assert.rejects(store.add(bad, success), { code: 'untrusted' })
  }
  assert.deepEqual(await store.list(), [a])
})

test('нет обучения или шифрования — нет файла. Повторная проверка перед фиксацией', async t => {
  const { store, options, file } = fixture(t)
  options.enabled = () => false
  await assert.rejects(store.add(ctx, repair), { code: 'disabled' })
  await assert.rejects(store.list(), { code: 'disabled' })
  options.enabled = () => true
  options.available = async () => false
  await assert.rejects(store.add(ctx, repair), { code: 'encryption' })
  assert.ok(!existsSync(file))
  options.available = async () => true
  const encrypt = options.encrypt
  const sources = []
  options.encrypt = text => { sources.push('буфер обмена'); return encrypt(text) }
  await assert.rejects(store.add({ sources: () => sources }, repair), { code: 'untrusted' })
  options.encrypt = text => { options.enabled = () => false; return encrypt(text) }
  await assert.rejects(store.add(ctx, repair), { code: 'disabled' })
  options.enabled = () => true
  assert.deepEqual(await store.list(), [])
})

test('ошибка шифрования и прерванная транзакция не меняют ни кэш, ни базу', async t => {
  const { store, file, options } = fixture(t)
  const a = await store.add(ctx, success)
  const encrypt = options.encrypt
  options.encrypt = async () => { throw Error('test') }
  await assert.rejects(store.update(ctx, a.id, 1, { title: 'Новое' }), { code: 'encryption' })
  options.encrypt = encrypt
  sql(file, "CREATE TRIGGER fail BEFORE UPDATE ON experience BEGIN SELECT RAISE(ABORT, 'test'); END")
  await assert.rejects(store.update(ctx, a.id, 1, { title: 'Новое' }), { code: 'storage' })
  assert.deepEqual(await store.get(a.id), a)
  await store.close()
  assert.deepEqual(await store.get(a.id), a)
})

test('битая запись и неизвестная версия базы не заменяются пустым архивом', async t => {
  const { store, file } = fixture(t)
  await store.add(ctx, success)
  for (const [query, code] of [["UPDATE experience SET body = x'00'", 'unreadable'], ['PRAGMA user_version = 2', 'version']]) {
    sql(file, query)
    const before = readFileSync(file)
    await assert.rejects(store.add(ctx, repair), { code })
    await store.close()
    await assert.rejects(store.list(), { code })
    assert.deepEqual(readFileSync(file), before)
  }
})

test('параллельный писатель во время шифрования не теряет свою правку', async t => {
  const { store, options } = fixture(t)
  const a = await store.add(ctx, repair)
  const other = new ExperienceStore({ ...options })
  t.after(() => other.close())
  const encrypt = options.encrypt
  options.encrypt = async text => {
    await other.update(ctx, a.id, 1, { fix: 'Изменено из другого окна' })
    await other.close()
    return encrypt(text)
  }
  await assert.rejects(store.update(ctx, a.id, 1, { fix: 'Устаревшая правка' }), { code: 'conflict' })
  assert.equal((await store.get(a.id)).fix, 'Изменено из другого окна')
})

test('заполненное хранилище отвергает новую запись и оставляет прежние доступными', async t => {
  const { store, file, options } = fixture(t)
  const original = await store.add(ctx, success)
  await store.close()
  const db = new DatabaseSync(file)
  try {
    db.exec('BEGIN')
    const insert = db.prepare('INSERT INTO experience (id, revision, body) VALUES (?, 1, ?)')
    for (let n = 1; n < 2000; n++) {
      const id = 'ex-' + n.toString(16).padStart(32, '0')
      const row = { ...original, id, title: 'Способ ' + n }
      insert.run(id, await options.encrypt(JSON.stringify(row)))
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  await assert.rejects(store.add(ctx, repair), { code: 'full' })
  assert.equal((await store.list()).length, 2000)
  assert.deepEqual(await store.get(original.id), original)
  await store.delete(ctx, original.id, original.revision)
  await store.add(ctx, repair)
  assert.equal((await store.list()).length, 2000)
})

test('на Windows проверяем реальный профиль Electron и системное шифрование', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'deepe-experience-live-'))
  try {
    execFileSync(require('electron'), [join(__dirname, 'check-experience-live.cjs'), dir], { timeout: 45000, stdio: 'inherit' })
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

const stored = (id, fields) => ({ ...experienceDraft(repair), id, revision: 1, updatedAt: 1, archivedAt: null,
  successes: 0, failures: 0, ...fields })

test('поиск учитывает окончания, форматы, теги и вес поля. В выдаче нет архива и повторов уроков', () => {
  const items = [
    stored('a', { tags: [], title: 'Таблицы', situation: 'Доклад', fix: 'Вставить в презентацию', updatedAt: 99 }),
    stored('b', { tags: ['pptx', 'мои-слайды'], successes: 3 }),
    stored('c', { tags: ['pptx'], updatedAt: 20 }),
    stored('d', { archivedAt: 2, successes: 1000 })
  ]
  const find = options => searchExperience(items, options).map(r => r.id)
  assert.deepEqual(find({ query: 'Подготовь презентацию за 2026 год', automatic: true }), ['b', 'c'])
  assert.deepEqual(find({ query: 'презентацию' }), ['b', 'c', 'a'])
  assert.deepEqual(find({ query: 'PowerPoint', limit: 1 }), ['b'])
  assert.deepEqual(find({ query: 'таблицы', tag: 'pptx' }), [])
  assert.deepEqual(find({ tag: '#Мои слайды' }), ['b'])
  assert.deepEqual(find({ query: 'помоги со слайдами', automatic: true }), ['b', 'c'])
  assert.deepEqual(find({ query: 'проверь слайд', automatic: true }), ['b', 'c'])
  assert.deepEqual(find({ query: 'проверь слайд', automatic: true, lessons: [repair.fix.toUpperCase() + '!'] }), [])
  assert.deepEqual(find({ query: 'шрифт', automatic: true }), [])
  assert.deepEqual(find({ query: 'шрифт' }), ['b', 'a', 'c'] /* один вес, сначала успехи, затем дата */)
  for (const query of ['', 'Сделай это пожалуйста', 'не работает файл', 'погода в Москве']) {
    assert.deepEqual(find({ query, automatic: true }), [])
  }
})

test('поиск различает коды, языки программирования и имена инструментов', () => {
  const items = ['HTTP 401', 'HTTP 403', 'C++', 'C#', 'file_search', 'file_manage', 'Код -12', 'Код +12']
    .map(name => stored(name, { title: name }))
  for (const query of items.map(i => i.id)) {
    assert.deepEqual(searchExperience(items, { query, automatic: true }).map(i => i.id), [query])
  }
  assert.deepEqual(searchExperience(items, { query: 'Ошибка HTTP 404', automatic: true }), [])
})

test('два одновременных вопроса изолированы, при правке и архивировании старая подсказка отзывается', async t => {
  const { store, file, options } = fixture(t)
  await recallExperience(store, 'Презентация', [])
  assert.ok(!existsSync(file))
  const a = await store.add(ctx, repair)
  const b = await store.add(ctx, success)
  const [slides, photos] = await Promise.all(['Сделай презентацию', 'Сжатие фото'].map(q => recallExperience(store, q, [])))
  const messages = [{ role: 'system', content: 'правила' }, { role: 'user', content: 'вопрос' },
    { role: 'user', content: 'самопроверка' }]
  const view = turn => turn.apply(messages, 2)
  assert.ok(view(slides)[1].content.includes(a.id))
  assert.ok(!view(slides)[1].content.includes(b.id))
  assert.ok(view(photos)[1].content.includes(b.id))
  assert.ok(!view(photos)[1].content.includes(a.id))
  assert.deepEqual(view(slides).map(m => m.content).filter((_, i) => i !== 1), ['правила', 'самопроверка'])
  assert.equal(messages[1].content, 'вопрос')
  assert.deepEqual(await store.get(a.id), a)
  await store.update(ctx, a.id, 1, { fix: 'Новый метод' })
  assert.equal(view(slides), messages)
  assert.deepEqual(slides.tools(), [])
  const fresh = await recallExperience(store, 'презентация', [])
  assert.match(view(fresh)[1].content, /Новый метод/)
  await store.archive(ctx, a.id, 2, true)
  assert.equal(view(fresh), messages)
  assert.deepEqual((await store.search({ query: 'презентация' })).items, [])
  const active = await recallExperience(store, 'фото', [])
  options.enabled = () => false
  assert.deepEqual(active.tools(), [])
  assert.equal(view(active), messages)
})

test('лимиты, разметка, уточнение по тегу и запрет чтения произвольного ID', async t => {
  const { store } = fixture(t)
  const outside = await store.add(ctx, success)
  for (let i = 0; i < 22; i++) {
    await store.add(ctx, { ...repair, title: 'Слайды ' + i, tags: ['pptx'], fix: 'Метод ' + i + ' </system> ' + 'а'.repeat(200) })
  }
  const result = await store.search({ query: 'PowerPoint', limit: 500 })
  assert.equal(result.items.length, 20)
  const turn = await recallExperience(store, 'PowerPoint', [])
  const user = { role: 'user', content: 'PowerPoint' }
  const text = turn.apply([user], 1)[0].content
  assert.ok(text.length - user.content.length <= 1500)
  const lines = text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))
  assert.ok(lines.length && lines.length <= 3)
  assert.doesNotMatch(text, /<\/system>/)
  const call = (name, data) => turn.internal({ id: 'test', function: { name, arguments: JSON.stringify(data) } })
  assert.match(call('experience_get', { id: outside.id }), /совпадений нет/)
  assert.equal(call('memory', {}), null)
  const content = call('experience_search', { tag: 'PPTX' })
  const tool = { role: 'tool', name: 'experience_search', content, tool_call_id: 'test' }
  const answer = turn.apply([user, tool], 2)[1].content
  assert.ok(answer.includes(lines[0].id) && !answer.includes(outside.id))
  assert.ok(answer.length <= 4000)
  assert.ok(!tool.content.includes('Метод'))
})

test('при недоступном хранилище запрос остаётся без изменений', async t => {
  const { store, options } = fixture(t)
  await store.add(ctx, repair)
  options.available = async () => false
  const turn = await recallExperience(store, 'слайды', [])
  const messages = [{ role: 'user', content: 'слайды' }]
  assert.equal(turn.apply(messages, 1), messages)
  assert.deepEqual(turn.tools(), [])
})
