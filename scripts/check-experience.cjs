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
