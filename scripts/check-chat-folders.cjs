// Папки проектов и переименование чатов (src/main/chat.ts): два уровня папок, перенос чата,
// удаление папки с чатами и без, свёрнутость, пределы имён. Профиль временный, Electron — заглушка.
// Run: node --test scripts/check-chat-folders.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync, rmSync, mkdtempSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const Module = require('node:module')
const ts = require('typescript')

test('папки проектов и переименование чатов', { timeout: 30000 }, (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'deepe-folders-'))
  const originalLoad = Module._load
  const loader = require.extensions['.ts']
  const electron = {
    app: { isPackaged: false, getPath: () => profile, getAppPath: () => join(__dirname, '..'), getVersion: () => 'test' },
    BrowserWindow: { getAllWindows: () => [] },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptStringAsync: async (value) => Buffer.from(value),
      decryptStringAsync: async (bytes) => ({ result: bytes.toString() }),
      isEncryptionAvailable: () => false
    }
  }
  t.after(() => {
    Module._load = originalLoad
    if (loader) require.extensions['.ts'] = loader
    else delete require.extensions['.ts']
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  })
  Module._load = function (id, ...args) {
    if (id === './fileSearchWorker?nodeWorker') return () => { throw Error('unexpected file search') }
    return id === 'electron' ? electron : originalLoad.call(this, id, ...args)
  }
  require.extensions['.ts'] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText, path)

  const chat = require('../src/main/chat.ts')
  chat.initChat(() => {}, () => {})

  // пустой чат в списке один, поэтому у каждого по сообщению
  const a = chat.createSession()
  chat.appendMessage(a.id, { role: 'user', content: 'Первый вопрос', ts: Date.now() })
  const b = chat.createSession()
  chat.appendMessage(b.id, { role: 'user', content: 'Второй вопрос', ts: Date.now() + 1 })
  assert.ok(a.id && b.id && a.id !== b.id)

  // переименование: пробелы и переводы строк сжимаются, пустое имя не принимается
  assert.deepEqual(chat.listFolders(), [])
  const renamed = chat.renameSession(a.id, '  Мой   проект\nна неделю  ')
  assert.equal(renamed.title, 'Мой проект на неделю')
  assert.equal(chat.renameSession(a.id, '   '), null)
  assert.equal(chat.listSessions().find((s) => s.id === a.id).title, 'Мой проект на неделю')
  assert.equal(chat.renameSession('нет-такого', 'Имя'), null)
  assert.ok(chat.renameSession(a.id, 'я'.repeat(200)).title.length <= 80)

  // папка проекта и папка внутри неё; глубже и с тем же именем — нельзя
  const project = chat.createFolder('Учёба')
  assert.equal(project.ok, true)
  assert.equal(project.folder.parentId, null)
  assert.equal(chat.createFolder('  учёба ').ok, false, 'одноимённая папка проекта не создаётся')
  assert.equal(chat.createFolder('   ').ok, false)
  const inside = chat.createFolder('Диплом', project.folder.id)
  assert.equal(inside.ok, true)
  assert.equal(inside.folder.parentId, project.folder.id)
  const deep = chat.createFolder('Ещё глубже', inside.folder.id)
  assert.equal(deep.ok, false)
  assert.match(deep.error, /один уровень/)
  assert.equal(chat.createFolder('Диплом', project.folder.id).ok, false)
  assert.equal(chat.createFolder('X', 'нет-папки').ok, false)
  assert.deepEqual(chat.listFolders().map((f) => f.name), ['Учёба', 'Диплом'])

  // перенос чата в папку и обратно
  assert.equal(chat.moveSession(a.id, inside.folder.id).ok, true)
  assert.equal(chat.listSessions().find((s) => s.id === a.id).folderId, inside.folder.id)
  assert.equal(chat.moveSession(b.id, 'нет-папки').ok, false)
  assert.equal(chat.listSessions().find((s) => s.id === b.id).folderId ?? null, null)

  // свёрнутость помнится
  chat.setFolderCollapsed(project.folder.id, true)
  assert.equal(chat.listFolders().find((f) => f.id === project.folder.id).collapsed, true)
  chat.setFolderCollapsed(project.folder.id, false)
  assert.equal(chat.listFolders().find((f) => f.id === project.folder.id).collapsed, false)

  // удаление папки без чатов: чаты переезжают на уровень выше
  const second = chat.createFolder('Работа', project.folder.id)
  assert.equal(second.ok, true)
  chat.moveSession(b.id, second.folder.id)
  assert.equal(chat.deleteFolder(second.folder.id, false).ok, true)
  assert.equal(chat.listSessions().find((s) => s.id === b.id).folderId, project.folder.id, 'чат поднялся в папку проекта')

  // удаление папки проекта: вложенные папки уходят, чаты — в общий список
  const third = chat.createFolder('Черновики', project.folder.id)
  chat.moveSession(b.id, third.folder.id)
  assert.equal(chat.deleteFolder(project.folder.id, false).ok, true)
  assert.deepEqual(chat.listFolders(), [])
  assert.equal(chat.listSessions().find((s) => s.id === a.id).folderId ?? null, null)
  assert.equal(chat.listSessions().find((s) => s.id === b.id).folderId ?? null, null)
  assert.equal(chat.listSessions().length, 2, 'чаты остались')

  // удаление папки вместе с чатами
  const junk = chat.createFolder('Мусор')
  const sub = chat.createFolder('Старое', junk.folder.id)
  chat.moveSession(a.id, junk.folder.id)
  chat.moveSession(b.id, sub.folder.id)
  assert.equal(chat.deleteFolder(junk.folder.id, true).ok, true)
  assert.deepEqual(chat.listFolders(), [])
  assert.deepEqual(chat.listSessions(), [])

  // новый чат сразу в папке: указанная папка, наследование от открытого чата, общий список, чужая папка
  const fresh = chat.createFolder('Новый чат в папке')
  const inFresh = chat.createSession(fresh.folder.id)
  assert.equal(inFresh.folderId, fresh.folder.id, 'чат создан в указанной папке')
  chat.appendMessage(inFresh.id, { role: 'user', content: 'Вопрос в папке', ts: Date.now() })
  const inherited = chat.createSession()
  assert.equal(inherited.folderId, fresh.folder.id, 'без аргумента чат остаётся в папке открытого чата')
  assert.equal(chat.createSession(fresh.folder.id).folderId, fresh.folder.id)
  // открытый пустой чат в папке: явно просим другую — пустой переезжает, второй пустой не появляется
  const other = chat.createFolder('Другая')
  const moved = chat.createSession(other.folder.id)
  assert.equal(moved.folderId, other.folder.id)
  assert.equal(chat.listSessions().filter((s) => s.folderId === fresh.folder.id).length, 1)
  assert.equal(chat.createSession().folderId, other.folder.id, 'наследуется уже новая папка')
  assert.equal(chat.createSession(null).folderId ?? null, null, 'null — общий список')
  assert.equal(chat.createSession('').folderId ?? null, null, 'пустая строка — общий список')
  assert.equal(chat.createSession('нет-папки').folderId ?? null, null, 'несуществующая папка — общий список, без ошибки')

  // битый и чужой folders.json не роняет список
  chat.createFolder('Живая')
  const { writeFileSync } = require('node:fs')
  writeFileSync(join(profile, 'chat', 'folders.json'), '{не json', 'utf8')
  assert.deepEqual(chat.listFolders(), [])
})
