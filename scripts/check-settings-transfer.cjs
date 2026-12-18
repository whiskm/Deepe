// node --test scripts/check-settings-transfer.cjs
// Экспорт и импорт настроек: все поля схемы проходят круг, секреты не экспортируются и не импортируются,
// старые файлы экспорта мигрируют, лимиты под паролем не меняются.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const repo = join(__dirname, '..')
const loader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) =>
  mod._compile(
    ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    file
  )

const dirs = []
let userData = ''
const fakeElectron = {
  app: { getPath: () => userData, getVersion: () => '0.0.0-test' },
  safeStorage: { isEncryptionAvailable: () => false }
}
const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return fakeElectron
  return originalLoad.call(this, request, parent, isMain)
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  Module._load = originalLoad
  if (loader) require.extensions['.ts'] = loader
  else delete require.extensions['.ts']
})

/** Свежий модуль настроек со своим каталогом userData. */
function freshSettings() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(join(repo, 'src'))) delete require.cache[key]
  }
  userData = mkdtempSync(join(tmpdir(), 'deepe-settings-'))
  dirs.push(userData)
  const settings = require('../src/main/settings.ts')
  settings.loadSettings()
  return settings
}

const schema = require('../src/shared/schema.ts')
const { isLimitKey } = require('../src/shared/limits.ts')

function sampleValue(field) {
  if (field.type === 'boolean') return !field.default
  if (field.type === 'number' || field.type === 'range') return field.default !== field.min ? field.min : field.max
  if (field.type === 'select') {
    if (field.dynamic) return 'plug.skin:cool_skin'
    const alt = field.options.find((o) => o.value !== field.default)
    return alt ? alt.value : field.default
  }
  if (field.type === 'color') return '#123456'
  if (field.type === 'duration') {
    const m = /^(\d+)(?:-(\d+))?$/.exec(String(field.default))
    return `${Number(m[1]) + 5}${m[2] ? `-${Number(m[2]) + 5}` : ''}`
  }
  return `${String(field.default)} тест`
}

test('все поля схемы, кроме парольных, переносятся экспорт → импорт', () => {
  const sourceFields = schema.allFields()
  const passwordKeys = sourceFields.filter((f) => f.type === 'password').map((f) => f.key)
  assert.deepEqual(passwordKeys, ['model.apiKey'])

  const a = freshSettings()
  for (const field of sourceFields) {
    if (field.type === 'password') continue
    a.setValue(field.key, sampleValue(field))
  }
  const exported = a.exportSnapshot()
  assert.equal(exported.app, 'deepe')
  assert.equal(exported.version, a.SETTINGS_VERSION)
  assert.ok(a.SETTINGS_VERSION >= 6, 'версия схемы настроек не должна откатываться к старой')
  for (const key of passwordKeys) assert.ok(!(key in exported.values), `секрет ${key} не должен попадать в экспорт`)
  assert.equal(Object.keys(exported.values).length, sourceFields.length - passwordKeys.length)

  const file = JSON.parse(JSON.stringify({ ...exported, exportedAt: Date.now() }))
  const b = freshSettings()
  const result = b.importValues(file)
  assert.deepEqual(result, { count: sourceFields.length - passwordKeys.length, skipped: 0 })
  assert.deepEqual(b.getValues(), a.getValues())
})

test('старый файл экспорта версии 2 мигрирует', () => {
  const s = freshSettings()
  const result = s.importValues({
    app: 'deepe',
    version: 2,
    values: {
      'presence.sleepTimeoutMin': 9,
      'limits.dailyUsd': 0.5,
      'limits.weeklyUsd': 2,
      'limits.windowKind': 'rolling',
      'limits.mode': 'warn',
      'ui.fontScale': 125,
      'character.role': 'старая роль',
      'character.roleText': 'старый текст',
      'memory.notes': 'старая память'
    }
  })
  assert.ok(result.count > 0)
  const v = s.getValues()
  assert.equal(v['presence.sleepAfter'], '540')
  assert.equal(v['limits.chat.usd'], 0.5)
  assert.equal(v['limits.week.usd'], 2)
  assert.equal(v['limits.chat.window'], 'rolling')
  assert.equal(v['limits.week.window'], 'rolling')
  assert.equal(v['limits.chat.hours'], 24)
  assert.equal(v['limits.week.days'], 7)
  assert.equal(v['limits.chat.mode'], 'warn')
  assert.equal(v['limits.week.mode'], 'warn')
  assert.equal(v['limits.immersion.mode'], 'warn')
  assert.equal(v['ui.fontScale'], 1.25)
  assert.equal(v['memory.notes'], 'старая память')
  assert.ok(!('presence.sleepTimeoutMin' in v))
  assert.ok(!('limits.dailyUsd' in v))
})

test('импорт не трогает лимиты под паролем и говорит, сколько пропущено', () => {
  const a = freshSettings()
  a.setValue('character.name', 'Тест')
  a.setValue('limits.enabled', true)
  a.setValue('limits.chat.usd', 5)
  const exported = a.exportSnapshot()

  const b = freshSettings()
  const limitKeys = schema.allFields().filter((f) => isLimitKey(f.key)).length
  const result = b.importValues(exported, isLimitKey)
  assert.equal(result.skipped, limitKeys)
  assert.equal(result.count, schema.allFields().length - 1 - limitKeys)
  const v = b.getValues()
  assert.equal(v['character.name'], 'Тест')
  assert.equal(v['limits.enabled'], false)
  assert.equal(v['limits.chat.usd'], 0.1)

  const c = freshSettings()
  assert.throws(
    () => c.importValues({ version: c.SETTINGS_VERSION, values: { 'limits.enabled': true, 'limits.chat.usd': 5 } }, isLimitKey),
    /защищённые/
  )
})

test('пустой API-ключ в файле не считается пропущенным, непустой — пропускается', () => {
  const s = freshSettings()
  const r1 = s.importValues({ version: s.SETTINGS_VERSION, values: { 'model.apiKey': '', 'character.name': 'Раз' } })
  assert.deepEqual(r1, { count: 1, skipped: 0 })
  const r2 = s.importValues({ version: s.SETTINGS_VERSION, values: { 'model.apiKey': 'sk-секрет', 'character.name': 'Два' } })
  assert.deepEqual(r2, { count: 1, skipped: 1 })
  assert.equal(s.getValues()['character.name'], 'Два')
})

test('строковые boolean и пустые числа не ломают импорт', () => {
  const s = freshSettings()
  s.importValues({
    version: s.SETTINGS_VERSION,
    values: { 'character.followCursor': 'false', 'system.autostart': '0', 'model.maxTokens': '', 'character.name': 'Х' }
  })
  const v = s.getValues()
  assert.equal(v['character.followCursor'], false)
  assert.equal(v['system.autostart'], false)
  assert.equal(v['model.maxTokens'], 8192)
})

/* ------------------------------ полный файл настроек ------------------------------ */

const backup = require('../src/main/settingsBackup.ts')

function freshUserData() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(join(repo, 'src'))) delete require.cache[key]
  }
  userData = mkdtempSync(join(tmpdir(), 'deepe-full-'))
  dirs.push(userData)
  return userData
}

test('полный файл: все части собираются, проверяются и узнаются', () => {
  const a = freshSettings()
  a.setValue('character.name', 'Полный')
  const now = 1700000000000
  const full = backup.makeFullBackup(
    {
      settings: a.exportSnapshot(),
      immersion: { version: 3, enabled: true, profiles: [{ id: 'standard', name: 'Стандартный' }] },
      schedule: { version: 1, tasks: [] },
      mcp: { version: 1, servers: [{ id: 's1', name: 'сервер', transport: 'stdio', command: 'node' }] },
      plugins: { version: 1, entries: { 'x.plugin': { enabled: true, settings: { a: 1 } } } },
      wallpaper: { ext: '.png', data: Buffer.from('png').toString('base64') }
    },
    { now, appVersion: '1.2.3' }
  )
  assert.equal(full.app, 'deepe')
  assert.equal(full.kind, 'full')
  assert.equal(full.version, a.SETTINGS_VERSION)
  assert.equal(full.exportedAt, now)
  assert.equal(full.appVersion, '1.2.3')
  assert.equal(full.settings.values['character.name'], 'Полный')
  assert.ok(!('model.apiKey' in full.settings.values), 'ключ API не попадает и в полный файл')
  const parsed = backup.parseFullBackup(JSON.parse(JSON.stringify(full)))
  assert.deepEqual(parsed, full)
  assert.equal(backup.isFullBackup(parsed), true)
  assert.equal(backup.isFullBackup(a.exportSnapshot()), false)
  assert.throws(() => backup.parseFullBackup(a.exportSnapshot()), /обычный экспорт/)
  assert.throws(() => backup.parseFullBackup({ app: 'другое' }), /не файл/)
  assert.throws(() => backup.parseFullBackup({ ...full, settings: { version: 6, values: [] } }), /значений/)
  assert.throws(() => backup.parseFullBackup({ ...full, wallpaper: { ext: '.png', data: 1 } }), /обоев/)
})

test('обои: картинка переносится base64, старая заменяется', () => {
  const a = mkdtempSync(join(tmpdir(), 'deepe-wall-a-'))
  const b = mkdtempSync(join(tmpdir(), 'deepe-wall-b-'))
  dirs.push(a, b)
  mkdirSync(join(a, 'wallpaper'), { recursive: true })
  writeFileSync(join(a, 'wallpaper', 'custom.png'), Buffer.from([1, 2, 3, 4]))
  const part = backup.readWallpaperBackup(a)
  assert.deepEqual(part, { ext: '.png', data: Buffer.from([1, 2, 3, 4]).toString('base64') })

  mkdirSync(join(b, 'wallpaper'), { recursive: true })
  writeFileSync(join(b, 'wallpaper', 'custom.jpg'), Buffer.from('old'))
  assert.equal(backup.writeWallpaperBackup(b, part), true)
  assert.deepEqual(readFileSync(join(b, 'wallpaper', 'custom.png')), Buffer.from([1, 2, 3, 4]))
  assert.equal(existsSync(join(b, 'wallpaper', 'custom.jpg')), false)
  assert.deepEqual(backup.readWallpaperBackup(b), part)
  const empty = mkdtempSync(join(tmpdir(), 'deepe-wall-empty-'))
  dirs.push(empty)
  assert.equal(backup.readWallpaperBackup(empty), null)
  assert.throws(() => backup.writeWallpaperBackup(b, { ext: '.exe', data: 'AA==' }), /формат/)
  assert.throws(() => backup.writeWallpaperBackup(b, { ext: '.png', data: '!!!' }), /Повреждён/)
})

test('расписание: блок полного файла проверяется и читается', () => {
  freshUserData()
  const store = require('../src/main/scheduleStore.ts')
  const task = {
    id: 't1',
    title: 'Утро',
    prompt: 'привет',
    rule: { kind: 'daily', time: '09:00' },
    enabled: true,
    catchUp: 'once',
    createdBy: 'user',
    createdAt: 1000,
    history: [],
    checkedAt: 1000
  }
  const parsed = store.parseScheduleData({ version: 1, tasks: [task] })
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].id, 't1')
  assert.equal(parsed[0].title, 'Утро')
  assert.deepEqual(parsed[0].rule, task.rule)
  assert.throws(() => store.parseScheduleData({ version: 1, tasks: [{ ...task, rule: 'плохо' }] }), /Неверная запись задачи/)
  assert.throws(() => store.parseScheduleData({ version: 2, tasks: [] }), /Неверный формат/)
  assert.throws(() => store.parseScheduleData({ version: 1, tasks: [task, { ...task, title: 'Вторая' }] }), /Повторный идентификатор/)
  store.writeSchedule(parsed)
  const loaded = store.loadSchedule()
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].title, 'Утро')
})

test('«Погружение»: профили, роли и тумблер заменяются из полного файла', () => {
  freshUserData()
  const store = require('../src/main/immersionStore.ts')
  const cfg = store.importImmersionConfig({
    version: 3,
    enabled: true,
    initialized: true,
    lastProfileId: 'pf1',
    profiles: [
      { id: 'standard', name: 'Стандартный' },
      { id: 'pf1', name: 'Мой', analysts: [{ model: 'deepseek-flash', effort: 'low' }] }
    ],
    roles: [],
    drafts: []
  })
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.profiles.length, 2)
  assert.equal(cfg.lastProfileId, 'pf1')
  assert.equal(cfg.profiles[1].name, 'Мой')
  const onDisk = JSON.parse(readFileSync(join(userData, 'immersion', 'config.json'), 'utf8'))
  assert.equal(onDisk.enabled, true)
  assert.equal(onDisk.profiles[1].name, 'Мой')
  assert.equal(store.getImmersionConfig().profiles.length, 2)
  assert.throws(() => store.importImmersionConfig('нет'), /нет настроек/)
})

test('MCP: серверы переносятся без секретов и кэша инструментов', async () => {
  freshUserData()
  writeFileSync(
    join(userData, 'mcp.json'),
    JSON.stringify({
      version: 1,
      servers: [
        {
          id: 's1',
          name: 'files',
          transport: 'stdio',
          command: 'node',
          args: ['srv.js'],
          env: ['TOKEN'],
          headers: [],
          enabled: false,
          trusted: true,
          disabledTools: ['t1'],
          tools: [{ name: 't1' }]
        },
        {
          id: 's2',
          name: 'web',
          transport: 'http',
          url: 'https://example.test/mcp',
          env: [],
          headers: ['Authorization'],
          enabled: false,
          trusted: false,
          disabledTools: [],
          tools: []
        }
      ]
    })
  )
  writeFileSync(join(userData, 'mcp-secrets.json'), JSON.stringify({ s1: { env: { TOKEN: 'plain:VE9LRU4=' } } }))
  const mcp = require('../src/main/mcp.ts')
  const exported = mcp.mcpExportSettings()
  assert.equal(exported.servers.length, 2)
  assert.deepEqual(exported.servers[0].env, ['TOKEN'])
  assert.deepEqual(exported.servers[0].disabledTools, ['t1'])
  assert.deepEqual(exported.servers[0].tools, [])
  assert.ok(!JSON.stringify(exported).includes('VE9LRU4='), 'значение секрета MCP не должно попадать в экспорт')

  const result = await mcp.mcpImportSettings({
    version: 1,
    servers: [...exported.servers, { id: 's1', name: 'дубль', transport: 'stdio', command: 'x' }, { name: 'плохо' }]
  })
  assert.deepEqual(result, { ok: true, count: 2, skipped: 2 })
  const onDisk = JSON.parse(readFileSync(join(userData, 'mcp.json'), 'utf8'))
  assert.equal(onDisk.servers.length, 2)
  assert.equal(onDisk.servers[0].name, 'files')
  assert.deepEqual(onDisk.servers[0].env, ['TOKEN'])
  const secretsOnDisk = JSON.parse(readFileSync(join(userData, 'mcp-secrets.json'), 'utf8'))
  assert.equal(secretsOnDisk.s1.env.TOKEN, 'plain:VE9LRU4=')
  assert.equal((await mcp.mcpImportSettings({ servers: [{ name: 'плохо' }] })).ok, false)
  assert.equal((await mcp.mcpImportSettings(null)).ok, false)
})
