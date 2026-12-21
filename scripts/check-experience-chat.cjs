// Реальный путь sendMessage → запрос к модели. Вместо Electron временный профиль,
// вместо API заглушка на границе streamCompletion. Без внешних запросов и ключей.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync, rmSync, mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const Module = require('node:module')
const ts = require('typescript')

test('опыт в обычном чате, с расширенной памятью и в «Погружении»', { timeout: 30000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'deepe-recall-'))
  const originalLoad = Module._load
  const loader = require.extensions['.ts']
  const fetch = global.fetch
  const electron = {
    app: { isPackaged: false, getPath: () => profile, getAppPath: () => join(__dirname, '..'), getVersion: () => 'test' },
    BrowserWindow: { getAllWindows: () => [] },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptStringAsync: async value => Buffer.from(value),
      decryptStringAsync: async bytes => ({ result: bytes.toString() }),
      isEncryptionAvailable: () => false
    }
  }
  let store, shutdownLearning
  t.after(async () => {
    await shutdownLearning?.()
    await store?.close()
    Module._load = originalLoad
    global.fetch = fetch
    if (loader) require.extensions['.ts'] = loader
    else delete require.extensions['.ts']
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  })
  global.fetch = async () => ({ ok: false })
  Module._load = function (id, ...args) {
    if (id === './fileSearchWorker?nodeWorker') return () => { throw Error('unexpected file search') }
    return id === 'electron' ? electron : originalLoad.call(this, id, ...args)
  }
  require.extensions['.ts'] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText, path)

  const llm = require('../src/main/llm.ts')
  const requests = []
  let next
  llm.streamCompletion = async ({ messages, tools, model, thinking }) => {
    requests.push({ messages, tools, model, thinking })
    const call = next
    next = undefined
    return { content: call ? '' : 'Готово', reasoning: '', usage: {}, toolCalls: call ? [call] : [],
      finishReason: call ? 'tool_calls' : 'stop' }
  }
  const settings = require('../src/main/settings.ts')
  settings.loadSettings()
  settings.setValue('model.apiKey', 'mock')
  settings.setValue('model.baseUrl', 'http://127.0.0.1:1')
  const chat = require('../src/main/chat.ts')
  const { experience, shutdownExperienceLearning } = require('../src/main/experience.ts')
  shutdownLearning = shutdownExperienceLearning
  const { setProjectDir } = require('../src/main/project.ts')
  const { resolveExperienceScope } = require('../src/main/experienceScope.ts')
  const projectA = join(profile, 'a')
  const projectB = join(profile, 'b')
  mkdirSync(projectA)
  mkdirSync(projectB)
  writeFileSync(join(projectA, 'package.json'), '{"name":"synthetic-a","scripts":{"build":"old"}}')
  const projectChat = (folder = projectA) => { const c = chat.createSession(); setProjectDir(c.id, folder, true); return c }
  const immersionStore = require('../src/main/immersionStore.ts')
  const { immersionDelegate } = require('../src/main/immersion.ts')
  store = experience
  immersionStore.loadImmersionConfig()
  const errors = []
  chat.initChat((name, payload) => { if (name === 'chat:error') errors.push(payload.message) }, () => {})
  const ask = async text => {
    requests.length = 0
    const { sessionId } = chat.sendMessage(text)
    for (let i = 0; chat.isBusy() && i < 500; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(chat.isBusy(), false)
    assert.deepEqual(errors, [])
    return chat.readSession(sessionId)
  }

  // Проверяем фактический запрос, включая вложения и маршрутизацию.
  const overrides = {
    'economy.enabled': true, 'economy.routing': true, 'economy.cheapModel': 'deepseek-flash',
    'economy.dedupe': true, 'economy.dedupeKeepShots': 0, 'economy.simpleNoThinking': true,
    'model.chatModel': 'deepseek-v4-pro', 'model.thinking': true
  }
  const original = Object.keys(overrides).map(key => [key, settings.get(key)])
  for (const [key, value] of Object.entries(overrides)) settings.setValue(key, value)
  chat.createSession()
  const cacheKeys = ['economy.cacheMoveMemory', 'memory.enabled', 'memory.learn', 'memory.notes', 'agent.allowedDirs']
  const savedCache = cacheKeys.map(k => [k, settings.get(k)])
  settings.setValue('economy.cacheMoveMemory', true)
  settings.setValue('memory.enabled', true)
  settings.setValue('memory.learn', true)
  const build = () => chat.buildContext([{ role: 'user', content: 'Вопрос', ts: 1 }])
  settings.setValue('memory.notes', 'Тестовый факт QX71')
  const steps = [{ role: 'user', content: 'Задача', ts: 1 }]
  for (let i = 0; i < settings.get('economy.compressEvery') + 1; i++) {
    const id = 'test-' + i
    steps.push({ role: 'assistant', content: '', ts: 2, tool_calls: [{ id, type: 'function', function: { name: 'get_time', arguments: '{}' } }] },
      { role: 'tool', content: 'x'.repeat(700), name: 'get_time', tool_call_id: id, ts: 3 })
  }
  const warm = { hits: 1000, folded: 0 }
  const cold = { hits: 0, folded: 0 }
  const context = cache => chat.buildContext(steps, [], undefined, undefined, {}, cache)
  context(warm)
  const immediate = context(cold)
  assert.equal(cold.folded, warm.folded + 1)
  cold.hits = 1000
  assert.deepEqual(context(cold), immediate)
  const before = build()
  settings.setValue('memory.notes', 'Новый факт QX72')
  const after = build()
  assert.equal(before[0].content, after[0].content)
  assert.match(after[0].content, /Память между чатами/)
  assert.doesNotMatch(after[0].content, /QX72/)
  assert.match(after.at(-1).content, /QX72/)
  assert.doesNotMatch(JSON.stringify(after), /QX71/)
  settings.setValue('agent.allowedDirs', 'D:\\CacheTest')
  const changed = build()[0].content
  assert.ok(changed.startsWith(after[0].content.slice(0, Math.floor(after[0].content.length * 0.9))))
  assert.match(changed, /CacheTest/)
  settings.setValue('memory.enabled', false)
  assert.doesNotMatch(JSON.stringify(build()), /QX72|Память между чатами/)
  settings.setValue('memory.enabled', true)
  settings.setValue('economy.cacheMoveMemory', false)
  assert.match(build()[0].content, /QX72/)
  settings.setValue('economy.cacheMoveMemory', true)
  next = { id: 'more-tools', type: 'function', function: { name: 'load_tools', arguments: '{"groups":["files"]}' } }
  await ask('Проверь браузер')
  assert.equal(requests.length, 2)
  const first = requests[0].tools
  assert.ok(first.some(t => t.function.name === 'browser'))
  assert.deepEqual(requests[1].tools.slice(0, first.length), first)
  assert.ok(requests[1].tools.slice(first.length).some(t => t.function.name === 'read_file'))
  for (const [key, value] of savedCache) settings.setValue(key, value)
  chat.createSession()
  await ask('Привет!')
  assert.equal(requests[0].model, 'deepseek-flash')
  assert.equal(requests[0].thinking, false)
  await ask('Продолжай')
  assert.equal(requests[0].model, 'deepseek-v4-pro')
  const photos = ['a', 'b'].map(name => ({ kind: 'image', name: name + '.png', thumb: '',
    shot: { data: Buffer.from(name), width: 1, height: 1, mime: 'image/png' } }))
  chat.addAttachments(photos)
  await ask('Сравни обе фотографии')
  assert.equal(requests[0].model, 'deepseek-flash')
  assert.equal(requests[0].messages.filter(m => Array.isArray(m.content)).length, 2)
  const extra = [chat.imageMessage(photos[0].shot, 'Фото пользователя'),
    chat.imageMessage(photos[1].shot, 'Последний снимок экрана (browser screenshot)')]
  const end = chat.buildContext([{ role: 'user', content: 'Сравни', ts: Date.now() }], extra).slice(-2)
  assert.ok(Array.isArray(end[0].content))
  assert.equal(typeof end[1].content, 'string')
  for (const [key, value] of original) settings.setValue(key, value)

  // Старые уроки сохранены в базе, но без установленной области не уходят в запрос.
  settings.importValues({ values: { 'memory.lessons': '- Сборку проекта Polaris запускать через pnpm' } })
  chat.createSession()
  await ask('Как запустить сборку Polaris?')
  assert.doesNotMatch(requests[0].messages.at(-1).content, /через pnpm/)
  assert.ok((await experience.list()).some(c => c.fromLessons && c.fix.includes('pnpm')))
  assert.doesNotMatch(requests[0].messages[0].content, /Polaris|action lesson/)
  chat.createSession()
  await ask('Что ты помнишь?')
  assert.doesNotMatch(JSON.stringify(requests), /Polaris|action lesson/)
  const mem = requests[0].tools.find(t => t.function.name === 'memory')
  assert.deepEqual(mem.function.parameters.properties.action.enum, ['remember', 'forget', 'list', 'clear'])
  chat.createSession()
  next = { id: 'missing', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(profile, 'absent.txt') }) } }
  await ask('Проверь файл')
  assert.match(requests[1].messages.at(-1).content, /После исправления проверь результат/)
  assert.doesNotMatch(JSON.stringify(requests), /action lesson/)

  const item = await experience.add({ sources: () => [] }, {
    title: 'Границы слайдов', situation: 'Презентация', error: 'Заголовок обрезан', tags: ['pptx'],
    cause: 'DETAIL_ONLY_438', fix: 'HINT_ONLY_437'
  }, await resolveExperienceScope('seed', projectA))
  projectChat()
  next = { id: 'recall1', type: 'function', function: { name: 'experience_get', arguments: JSON.stringify({ id: item.id }) } }
  const history = await ask('Сделай презентацию')
  assert.equal(requests.length, 2)
  assert.ok(requests[0].tools.some(t => t.function.name === 'experience_get'))
  assert.doesNotMatch(requests[0].messages[0].content, /HINT_ONLY/)
  assert.match(requests[0].messages.at(-1).content, /HINT_ONLY_437/)
  assert.doesNotMatch(JSON.stringify(requests[0]), /DETAIL_ONLY/)
  assert.match(requests[1].messages.at(-1).content, /DETAIL_ONLY_438/)
  assert.doesNotMatch(JSON.stringify(history), /HINT_ONLY|DETAIL_ONLY/)

  await ask('Какая погода?')
  assert.equal(requests.length, 1)
  assert.doesNotMatch(JSON.stringify(requests), /HINT_ONLY|DETAIL_ONLY/)
  assert.ok(!requests[0].tools.some(t => t.function.name === 'experience_get'))

  projectChat()
  let chatEconomy = 'inherit'
  chat.setChatExtension({
    override: (_, key) => key === 'economy.enabled' ? chatEconomy : undefined, context: () => ({ fullStart: 0, system: '', short: [], chronicle: '', state: 'PLAN_ONLY' }),
    tools: () => [], forgetPoint: () => null, internal: async () => null, review: async () => ({ verdict: 'skip' })
  })
  await ask('Сделай презентацию')
  const current = chat.ensureSession().id
  const beforeToggle = settings.get('economy.enabled')
  for (const enabled of [false, true]) {
    settings.setValue('economy.enabled', enabled)
    for (chatEconomy of ['off', 'on', 'inherit']) {
      const expected = chatEconomy === 'inherit' ? enabled : chatEconomy === 'on'
      assert.equal(chat.economyOn(current), expected)
      assert.equal(chat.historyOptions(current).dedupe, expected ? true : undefined)
    }
  }
  chatEconomy = 'inherit'
  settings.setValue('economy.enabled', beforeToggle)
  assert.match(requests[0].messages.at(-1).content, /HINT_ONLY_437.*PLAN_ONLY.*Сделай презентацию/s)
  chat.setChatExtension(null)

  projectChat()
  settings.setValue('memory.learn', false)
  await ask('Сделай презентацию')
  assert.doesNotMatch(JSON.stringify(requests), /HINT_ONLY|experience_get/)
  settings.setValue('memory.learn', true)

  projectChat()
  chat.setTurnDelegate({ prepare: immersionDelegate, stopIdle: () => false })
  await immersionStore.setImmersionEnabled(true)
  await ask('Сделай презентацию')
  assert.ok(requests.length > 1)
  assert.doesNotMatch(JSON.stringify(requests.slice(0, -1)), /HINT_ONLY|experience_get/)
  assert.match(JSON.stringify(requests.at(-1)), /HINT_ONLY_437/)
  assert.ok(requests.at(-1).tools.some(t => t.function.name === 'experience_get'))
  await immersionStore.setImmersionEnabled(false)
  chat.setTurnDelegate(null)

  projectChat(projectB)
  await ask('Сделай презентацию')
  assert.doesNotMatch(JSON.stringify(requests), /HINT_ONLY|experience_get/)
  writeFileSync(join(projectA, 'package.json'), '{"name":"synthetic-a","scripts":{"build":"new"}}')
  projectChat(projectA)
  await ask('Сделай презентацию')
  assert.doesNotMatch(JSON.stringify(requests), /HINT_ONLY|experience_get/)

  // После записи возможны остановка, сбой модели или лимит шагов без финального ответа.
  const { noteApplied } = require('../src/main/sandboxTransferGate.ts')
  for (const channel of ['chat:done', 'chat:error']) {
    const turn = { sessionId: projectChat().id, closed: false }
    noteApplied(turn, 'transfer-a', 2)
    noteApplied(turn, 'transfer-b', 1)
    chat.closeTurn(turn, channel, { aborted: true })
    chat.closeTurn(turn, 'chat:done', {})
    const saved = chat.readSession(turn.sessionId)
    assert.equal(saved.length, 1)
    assert.equal(saved[0].notice, true)
    assert.deepEqual(saved[0].transfers, [{ id: 'transfer-a', files: 2 }, { id: 'transfer-b', files: 1 }])
  }
})
