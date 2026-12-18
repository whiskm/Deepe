// Реальный путь sendMessage → запрос к модели. Вместо Electron временный профиль,
// вместо API заглушка на границе streamCompletion. Без внешних запросов и ключей.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync, rmSync, mkdtempSync } = require('node:fs')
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
  let store
  t.after(async () => {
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
  llm.streamCompletion = async ({ messages, tools }) => {
    requests.push({ messages, tools })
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
  const { experience } = require('../src/main/experience.ts')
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

  const item = await experience.add({ sources: () => [] }, {
    title: 'Границы слайдов', situation: 'Презентация', error: 'Заголовок обрезан', tags: ['pptx'],
    cause: 'DETAIL_ONLY_438', fix: 'HINT_ONLY_437'
  })
  chat.createSession()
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

  chat.createSession()
  chat.setChatExtension({
    override: () => undefined, context: () => ({ fullStart: 0, system: '', short: [], chronicle: '', state: 'PLAN_ONLY' }),
    tools: () => [], forgetPoint: () => null, internal: async () => null, review: async () => ({ verdict: 'skip' })
  })
  await ask('Сделай презентацию')
  assert.match(requests[0].messages.at(-1).content, /HINT_ONLY_437.*PLAN_ONLY.*Сделай презентацию/s)
  chat.setChatExtension(null)

  chat.createSession()
  settings.setValue('memory.learn', false)
  await ask('Сделай презентацию')
  assert.doesNotMatch(JSON.stringify(requests), /HINT_ONLY|experience_get/)
  settings.setValue('memory.learn', true)

  chat.createSession()
  chat.setTurnDelegate({ prepare: immersionDelegate, stopIdle: () => false })
  await immersionStore.setImmersionEnabled(true)
  await ask('Сделай презентацию')
  assert.ok(requests.length > 1)
  assert.doesNotMatch(JSON.stringify(requests.slice(0, -1)), /HINT_ONLY|experience_get/)
  assert.match(JSON.stringify(requests.at(-1)), /HINT_ONLY_437/)
  assert.ok(requests.at(-1).tools.some(t => t.function.name === 'experience_get'))
})
