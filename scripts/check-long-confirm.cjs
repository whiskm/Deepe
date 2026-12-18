// Подтверждение перед отправкой длинного сообщения: чистое правило (src/shared/longConfirm.ts)
// и настройки в схеме (src/shared/schema.ts). Запуск: node --test scripts/check-long-confirm.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { LONG_CONFIRM_DEFAULT, longConfirmLimit, longConfirmNeeded } = require('../src/shared/longConfirm.ts')
const { SCHEMA, defaultsFromSchema, fieldByKey } = require('../src/shared/schema.ts')

const v = defaultsFromSchema()
const long = 'а'.repeat(700)
const short = 'а'.repeat(699)

test('настройки: подтверждение включено по умолчанию, порог 700, меняет только пользователь', () => {
  assert.equal(v['ui.longConfirm'], true)
  assert.equal(v['ui.longConfirmChars'], 700)
  assert.equal(LONG_CONFIRM_DEFAULT, 700)
  // поля без agent: Дипи их не меняет, в том числе плагином
  assert.equal(fieldByKey('ui.longConfirm')?.agent, undefined)
  assert.equal(fieldByKey('ui.longConfirmChars')?.agent, undefined)
  // порог виден только при включённом флажке
  const field = fieldByKey('ui.longConfirmChars')
  assert.deepEqual(field?.showIf, [{ key: 'ui.longConfirm', values: [true] }])
  const section = SCHEMA.find(s => s.id === 'interface')
  assert.ok(section?.fields.some(f => f.key === 'ui.longConfirm'))
})

test('правило: короткое не спрашивает, порог включительный, выключенный флажок не спрашивает', () => {
  assert.equal(longConfirmNeeded(short, v), false)
  assert.equal(longConfirmNeeded(long, v), true)
  assert.equal(longConfirmNeeded('  ' + long + '  ', v), true, 'пробелы по краям не считаются')
  assert.equal(longConfirmNeeded(long, { ...v, 'ui.longConfirm': false }), false)
})

test('правило: надиктованное голосом уходит без окна', () => {
  assert.equal(longConfirmNeeded(long, v, true), false)
  assert.equal(longConfirmNeeded('коротко', v, true), false)
})

test('правило: порог из настроек, мусор в настройке — 700', () => {
  assert.equal(longConfirmNeeded('а'.repeat(300), { ...v, 'ui.longConfirmChars': 300 }), true)
  assert.equal(longConfirmNeeded('а'.repeat(299), { ...v, 'ui.longConfirmChars': 300 }), false)
  assert.equal(longConfirmLimit({ 'ui.longConfirmChars': 0 }), 700)
  assert.equal(longConfirmLimit({ 'ui.longConfirmChars': 'abc' }), 700)
  assert.equal(longConfirmLimit({ 'ui.longConfirmChars': 1200 }), 1200)
})
