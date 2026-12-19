// Проверка путей обновления компактных метаданных индикатора опыта в истории чата
// (этап 5): сохранение без перезагрузки ленты, смена статуса и пользовательской оценки,
// отсутствие потери соседних сообщений. Без реального Electron и API.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { appendFileSync, mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

test('chat: метаданные индикатора опыта обновляются и не теряют сообщения', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'deepe-stage5-chat-'))
  const originalLoad = Module._load
  const loader = require.extensions['.ts']
  const electron = {
    app: { isPackaged: false, getPath: () => profile, getAppPath: () => join(__dirname, '..'), getVersion: () => 'test' },
    BrowserWindow: { getAllWindows: () => [] },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptStringAsync: async value => Buffer.from(value),
      decryptStringAsync: async bytes => ({ result: bytes.toString() }),
      isEncryptionAvailable: () => false
    }
  }
  try {
    Module._load = function (id, ...args) {
      if (id === './fileSearchWorker?nodeWorker') return () => { throw new Error('unexpected file search') }
      return id === 'electron' ? electron : originalLoad.call(this, id, ...args)
    }
    require.extensions['.ts'] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText, path)

    require('../src/main/settings.ts').loadSettings()
    const chat = require('../src/main/chat.ts')
    const exp = require('../src/main/experience.ts')
    try {
      const records = Array.from({ length: 30 }, (_, i) => ({
        draft: { kind: 'success', title: 'Способ ' + i, situation: 'Задача ' + i, fix: 'Решение ' + i,
          error: '', cause: '', attempts: [], tags: ['test'], check: 'Сверить результат' }
      }))
      await exp.experience.importBatch({ sources: () => [] }, records, 'skip')
      const last = await exp.listExperiencePage({ page: 2 })
      const target = last.items[4]
      const opened = await exp.listExperiencePage({ focusId: target.id, page: 1 })
      assert.equal(opened.page, 2)
      assert.ok(opened.items.some(item => item.id === target.id))
      const titles = await exp.getExperienceSummariesByIds([target.id])
      assert.deepEqual(titles[target.id], { title: target.title })
    } finally {
      await exp.experience.close()
    }
    const sessionId = 'stage5-chat'
    const cardId = 'ex-' + 'a'.repeat(32)
    const meta = {
      turnId: '0:111',
      status: 'pending',
      cards: [{ id: cardId, revision: 2, state: 'suggested', exposure: 'hint' }]
    }
    chat.appendMessage(sessionId, { role: 'assistant', content: 'Ответ', ts: 111, experience: meta })
    chat.appendMessage(sessionId, { role: 'user', content: 'Следующий вопрос', ts: 112 })

    assert.equal(chat.updateMessageExperience(sessionId, '0:111', (prev) => ({
      ...prev,
      status: 'ready',
      cards: prev.cards.map(c => ({ ...c, state: 'helped' }))
    })), true)
    let messages = chat.readSession(sessionId)
    assert.equal(messages.length, 2)
    assert.equal(messages[0].experience.status, 'ready')
    assert.equal(messages[0].experience.cards[0].state, 'helped')
    assert.equal(messages[0].experience.cards[0].revision, 2)

    assert.equal(chat.updateMessageExperienceRating(sessionId, '0:111', cardId, 'helped'), true)
    messages = chat.readSession(sessionId)
    assert.equal(messages[0].experience.cards[0].userRating, 'helped')
    assert.equal(chat.updateMessageExperienceRating(sessionId, '0:111', cardId, null), true)
    messages = chat.readSession(sessionId)
    assert.equal(messages[0].experience.cards[0].userRating, null)
    assert.equal(messages[1].content, 'Следующий вопрос')

    const path = join(profile, 'chat', `${sessionId}.jsonl`)
    appendFileSync(path, '{"incomplete":')
    assert.equal(chat.updateMessageExperienceRating(sessionId, '0:111', cardId, 'helped'), true)
    assert.ok(readFileSync(path, 'utf8').endsWith('{"incomplete":'))
    assert.equal(chat.updateMessageExperienceRating(sessionId, '0:111', 'unknown', 'helped'), false)

    // Несуществующий ход не переписывает файл и возвращает false.
    assert.equal(chat.updateMessageExperience(sessionId, '0:999', prev => prev), false)
    const before = readFileSync(join(profile, 'chat', `${sessionId}.jsonl`), 'utf8')
    assert.equal(chat.updateMessageExperienceRating(sessionId, '0:999', cardId, 'helped'), false)
    assert.equal(readFileSync(join(profile, 'chat', `${sessionId}.jsonl`), 'utf8'), before)
  } finally {
    Module._load = originalLoad
    if (loader) require.extensions['.ts'] = loader
    else delete require.extensions['.ts']
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})
