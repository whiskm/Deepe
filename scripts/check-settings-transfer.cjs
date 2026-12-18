// node --test scripts/check-settings-transfer.cjs
// Экспорт и импорт настроек: все поля схемы проходят круг, секреты не экспортируются и не импортируются,
// старые файлы экспорта мигрируют, лимиты под паролем не меняются.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync, mkdtempSync, rmSync } = require('node:fs')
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
