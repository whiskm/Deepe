// Unit tests for «Экономия» (src/main/economy.ts, src/shared/schema.ts, src/shared/extended.ts).
// Run: node --test scripts/check-economy.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) =>
  mod._compile(
    ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText,
    file
  )
const eco = require('../src/main/economy.ts')
const schemaMod = require('../src/shared/schema.ts')
const ext = require('../src/shared/extended.ts')
const history = require('../src/main/history.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const { SCHEMA, allFields, fieldByKey, fieldVisible, defaultsFromSchema } = schemaMod

let ts0 = 0
const user = (content, extra = {}) => ({ role: 'user', content, ts: ++ts0, ...extra })
const say = (content, extra = {}) => ({ role: 'assistant', content, out: null, ts: ++ts0, ...extra })
const call = (id, name = 'get_time', args = '{}') => say('', { tool_calls: [{ id, type: 'function', function: { name, arguments: args } }], reasoning: 'думаю' })
const result = (id, content, name = 'get_time') => ({ role: 'tool', content, tool_call_id: id, name, ts: ++ts0 })

/* ---------------------------------- схема ---------------------------------- */

test('раздел «Экономия» есть в схеме и по умолчанию выключен', () => {
  const section = SCHEMA.find((s) => s.id === 'economy')
  assert.ok(section, 'раздел economy в SCHEMA')
  assert.equal(section.title, 'Экономия')
  const toggle = fieldByKey('economy.enabled')
  assert.ok(toggle)
  assert.equal(toggle.type, 'boolean')
  assert.equal(toggle.default, false)
  // пока тумблер выключен, все остальные поля раздела скрыты
  const defaults = defaultsFromSchema()
  const allOn = { ...defaults, 'economy.enabled': true, 'economy.routing': true, 'economy.dedupe': true, 'economy.compressSteps': true, 'economy.smartTruncate': true, 'economy.lazyPluginRules': true }
  for (const f of section.fields) {
    if (f.key === 'economy.enabled') continue
    assert.equal(fieldVisible(f, defaults), false, `${f.key} скрыто при выключенном тумблере`)
    assert.equal(fieldVisible(f, allOn), true, `${f.key} видно при включённом тумблере и своих переключателях`)
  }
})

test('умолчания схемы совпадают с ECONOMY_DEFAULTS', () => {
  for (const [name, value] of Object.entries(eco.ECONOMY_DEFAULTS)) {
    const f = fieldByKey(`economy.${name}`)
    assert.ok(f, `поле economy.${name} есть в схеме`)
    assert.deepEqual(f.default, value, `умолчание economy.${name}`)
  }
  const cfg = eco.economyConfig((k) => defaultOf(k))
  const d = eco.ECONOMY_DEFAULTS
  assert.deepEqual(cfg, d)
})

function defaultOf(key) {
  const f = fieldByKey(key)
  return f ? f.default : undefined
}

test('пресеты «Мягкая» и «Сильная»: все ключи есть в схеме, значения допустимы', () => {
  const section = SCHEMA.find((s) => s.id === 'economy')
  assert.deepEqual(section.presets.map((p) => p.id), ['soft', 'strong'])
  for (const p of section.presets) {
    assert.equal(p.values['economy.enabled'], true, `${p.id}: включает экономию`)
    for (const [key, value] of Object.entries(p.values)) {
      const f = fieldByKey(key)
      assert.ok(f, `${p.id}: ${key} есть в схеме`)
      if (f.type === 'number') {
        assert.equal(typeof value, 'number', `${p.id}: ${key} число`)
        assert.ok(value >= f.min && value <= f.max, `${p.id}: ${key}=${value} в пределах ${f.min}…${f.max}`)
      } else if (f.type === 'boolean') {
        assert.equal(typeof value, 'boolean', `${p.id}: ${key} флаг`)
      } else if (f.type === 'select') {
        assert.ok((f.options ?? []).some((o) => o.value === value), `${p.id}: ${key}=${value} среди вариантов`)
      }
    }
    const cfg = eco.economyConfig((k) => (k in p.values ? p.values[k] : defaultOf(k)))
    assert.equal(cfg.enabled, true)
  }
  const strong = eco.economyConfig((k) => (k in section.presets[1].values ? section.presets[1].values[k] : defaultOf(k)))
  assert.equal(strong.historyMessages, 12)
  assert.equal(strong.pastTools, 'brief')
  assert.equal(strong.toolResultChars, 8000)
  assert.equal(strong.keepSteps, 3)
  assert.equal(strong.routing, true)
  assert.equal(strong.cheapModel, 'deepseek-flash')
})

test('economyConfig отбрасывает мусор и уважает пределы', () => {
  const cfg = eco.economyConfig((k) => ({ 'economy.enabled': 'да', 'economy.pastTools': 'что-то', 'economy.historyMessages': 1000, 'economy.keepSteps': 0 })[k])
  assert.equal(cfg.enabled, false)
  assert.equal(cfg.pastTools, 'brief')
  assert.equal(cfg.historyMessages, 200)
  assert.equal(cfg.keepSteps, 1)
})

/* ------------------------- настройка「Экономии」для чата ------------------------- */

test('настройка чата economy.enabled: inherit/on/off в CHAT_SETTINGS', () => {
  const def = ext.chatSettingDef('economy.enabled')
  assert.ok(def, 'ключ economy.enabled в CHAT_SETTINGS')
  assert.equal(def.type, 'select')
  assert.equal(def.group, 'economy')
  assert.deepEqual(def.options.map((o) => o.value), ['inherit', 'on', 'off'])
  assert.ok(ext.CHAT_SETTING_GROUPS.some((g) => g.id === 'economy'), 'группа economy в списке групп')
  assert.equal(ext.cleanChatSetting('economy.enabled', 'off'), 'off')
  assert.equal(ext.cleanChatSetting('economy.enabled', 'on'), 'on')
  assert.equal(ext.cleanChatSetting('economy.enabled', 'inherit'), 'inherit')
  assert.equal(ext.cleanChatSetting('economy.enabled', 'может быть'), null)
  const d = ext.normalizeChatData({ overrides: { 'economy.enabled': 'off' } })
  assert.equal(d.overrides['economy.enabled'], 'off')
})

test('приоритет: настройка чата → «Экономия» → общая настройка', () => {
  assert.equal(eco.resolveEco('own', 12, 30), 'own')
  assert.equal(eco.resolveEco(undefined, 12, 30), 12)
  assert.equal(eco.resolveEco(undefined, undefined, 30), 30)
  assert.equal(eco.resolveEco(undefined, 8000, 20000), 8000)
  assert.equal(eco.resolveEco(false, undefined, true), false)
})

/* ------------------------------ дедупликация ------------------------------ */

test('дедупликация: одинаковый ответ инструмента остаётся только последним', () => {
  const big = 'x'.repeat(500)
  const msgs = [
    user('проверь'),
    call('a1', 'read_file', '{"path":"a.txt"}'),
    result('a1', big, 'read_file'),
    say('ещё раз'),
    call('a2', 'read_file', '{"path":"a.txt"}'),
    result('a2', big, 'read_file'),
    say('готово')
  ]
  const r = eco.dedupePast(msgs, { minChars: 300, keepShots: 1 })
  assert.ok(r.saved > 0)
  assert.match(r.messages[2].content, /Тот же результат, что в шаге 2/)
  assert.equal(r.messages[5].content, big, 'последний ответ не тронут')
})

test('дедупликация: другой вызов или короткий ответ не трогаются', () => {
  const big = 'y'.repeat(500)
  const msgs = [
    user('a'),
    call('a1', 'read_file', '{"path":"a.txt"}'),
    result('a1', big, 'read_file'),
    call('a2', 'read_file', '{"path":"b.txt"}'),
    result('a2', big, 'read_file'),
    call('a3', 'get_time', '{}'),
    result('a3', 'ок', 'get_time'),
    call('a4', 'get_time', '{}'),
    result('a4', 'ок', 'get_time')
  ]
  const r = eco.dedupePast(msgs, { minChars: 300, keepShots: 1 })
  assert.equal(r.saved, 0)
  assert.equal(r.messages[2].content, big)
  assert.equal(r.messages[8].content, 'ок')
})

test('дедупликация: картинки прошлых сообщений — только последняя keepShots', () => {
  const msgs = [user('1', { image: {} }), user('2', { image: {} }), user('3', { image: {} })]
  const r = eco.dedupePast(msgs, { minChars: 300, keepShots: 1 })
  assert.equal(r.messages[0].image, undefined)
  assert.equal(r.messages[1].image, undefined)
  assert.ok(r.messages[2].image, 'последняя картинка на месте')
  assert.match(r.messages[0].content, /картинка/)
})

test('выключенная «Экономия»: historyFor побайтно как раньше (без дедупликации)', () => {
  const big = 'z'.repeat(500)
  const all = [
    user('раз'),
    call('a1', 'read_file', '{"path":"a.txt"}'),
    result('a1', big, 'read_file'),
    say('ок'),
    user('два'),
    call('a2', 'read_file', '{"path":"a.txt"}'),
    result('a2', big, 'read_file'),
    say('ок'),
    user('три')
  ]
  const o = { replies: 30, pastTools: 'brief', pastToolChars: 800 }
  const a = history.historyFor(all, o, 'last-user')
  const b = history.historyFor(all, { ...o, dedupe: undefined }, 'last-user')
  assert.deepEqual(a, b)
  assert.ok(a.filter((m) => m.role === 'tool').every((m) => m.content === big || m.content.length > 0))
  // а с включённой — старый ответ заменён пометкой
  const info = {}
  const c = history.historyFor(all, { ...o, dedupe: true, dedupeMinChars: 300, dedupeKeepShots: 1 }, 'last-user', undefined, info)
  const tools = c.filter((m) => m.role === 'tool')
  assert.match(tools[0].content, /Тот же результат/)
  assert.ok(info.dedupe > 0)
})

/* -------------------------------- картинки -------------------------------- */

test('лишние снимки хода заменяются пометкой, последние keep остаются', () => {
  const img = (text) => ({ role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: 'data:x' } }] })
  const extra = [img('a'), img('b'), img('c')]
  const r = eco.trimShots(extra, 1)
  assert.equal(r.removed, 2)
  assert.equal(typeof r.messages[0].content, 'string')
  assert.equal(typeof r.messages[1].content, 'string')
  assert.ok(Array.isArray(r.messages[2].content), 'последний снимок остался картинкой')
})

/* ------------------------------ шаги задачи ------------------------------ */

test('компрессия шагов: короткий ход не трогается, длинный сворачивается по порогу every', () => {
  const msgs = [user('задача')]
  for (let i = 0; i < 5; i++) msgs.push(call(`c${i}`, 'read_file', `{"path":"f${i}.txt"}`), result(`c${i}`, `ответ ${i} ` + 'w'.repeat(400), 'read_file'))
  const short = eco.compressTurn(msgs, { keepSteps: 2, every: 10 })
  assert.equal(short.saved, 0)
  assert.equal(short.messages[2].content.startsWith('ответ 0'), true)
  const long = eco.compressTurn(msgs, { keepSteps: 2, every: 3 })
  assert.ok(long.saved > 0)
  assert.equal(long.compressed, 3)
  assert.match(long.messages[2].content, /^read_file\(/)
  assert.match(long.messages[2].content, /ответ 0/)
  // последние keepSteps не тронуты
  assert.ok(long.messages[msgs.length - 1].content.startsWith('ответ 4'))
  // прошлые ходы (до последнего сообщения пользователя) не трогаются
  const two = [user('старое'), call('o1', 'get_time', '{}'), result('o1', 'old ' + 'q'.repeat(400)), user('задача')]
  for (let i = 0; i < 4; i++) two.push(call(`t${i}`, 'get_time', '{}'), result(`t${i}`, `нов ${i} ` + 'e'.repeat(400)))
  const r2 = eco.compressTurn(two, { keepSteps: 1, every: 3 })
  assert.ok(r2.messages[2].content.startsWith('old '), 'прошлый ход не тронут')
})

/* ------------------------------- обрезание ------------------------------- */

test('умное обрезание: команда — хвост, список — первые строки, read_file — offset, прочее — предел', () => {
  const cfg = { codeChars: 1000, listLines: 10, toolResultChars: 2000 }
  const cmd = 'start ' + 'a'.repeat(5000) + ' ОШИБКА В КОНЦЕ'
  const r1 = eco.smartTruncate('shell_run', cmd, {}, cfg, 4000)
  assert.ok(r1.saved > 0)
  assert.match(r1.text, /ОШИБКА В КОНЦЕ$/)
  assert.match(r1.text, /первые 1000 символов|скрыты/)

  const list = Array.from({ length: 50 }, (_, i) => `file${i}.txt`).join('\n')
  const r2 = eco.smartTruncate('list_dir', list, {}, cfg, 4000)
  assert.match(r2.text, /file9\.txt/)
  assert.ok(!r2.text.includes('file10.txt'))
  assert.match(r2.text, /и ещё 40/)

  const file = Array.from({ length: 300 }, (_, i) => `строка ${i + 1}`).join('\n')
  const r3 = eco.smartTruncate('read_file', file, { offset: 1 }, cfg, 2000)
  assert.match(r3.text, /read_file с offset=\d+/)

  const other = 'o'.repeat(5000)
  const r4 = eco.smartTruncate('web_fetch', other, {}, cfg, 2000)
  assert.ok(r4.saved > 0)
  assert.match(r4.text, /обрезано, всего 5000/)

  assert.equal(eco.smartTruncate('shell_run', 'коротко', {}, cfg, 4000).saved, 0)
})

/* ----------------------------- маршрутизация ----------------------------- */

test('простая реплика: привет и короткая болтовня — да, задачи, вопросы и файлы — нет', () => {
  const o = { maxChars: 200 }
  assert.equal(eco.isSimpleReply('Привет!', o), true)
  assert.equal(eco.isSimpleReply('Спасибо, ты супер', o), true)
  assert.equal(eco.isSimpleReply('Как дела?', o), true)
  assert.equal(eco.isSimpleReply('Который час?', o), true)
  assert.equal(eco.isSimpleReply('Открой файл настроек', o), false)
  assert.equal(eco.isSimpleReply('Почему небо синее?', o), false)
  assert.equal(eco.isSimpleReply('Посчитай 2+2', o), false)
  assert.equal(eco.isSimpleReply('Привет', { maxChars: 200, hasFiles: true }), false)
  assert.equal(eco.isSimpleReply('Привет', { maxChars: 200, hasTools: true }), false)
  assert.equal(eco.isSimpleReply('Привет', { maxChars: 200, special: true }), false)
  assert.equal(eco.isSimpleReply('Привет', { maxChars: 3 }), false)
  assert.equal(eco.isSimpleReply('a'.repeat(300), o), false)
  assert.equal(eco.isSimpleReply('```js\n1\n```', o), false)
  assert.equal(eco.isSimpleReply('https://example.com привет', o), false)
})

/* --------------------------- ленивые правила плагинов --------------------------- */

test('ленивые правила плагинов: подключаются только упомянутые или с вызванным инструментом', () => {
  const entries = [
    { id: 'plugin:alpha', plugin: 'alpha', text: 'правила альфы', aliases: ['alpha', 'Альфа-плагин', 'alpha_tool'] },
    { id: 'plugin:beta', plugin: 'beta', text: 'правила беты', aliases: ['beta', 'Бета-плагин', 'beta_tool'] }
  ]
  const none = eco.lazyExtensions(entries, { text: 'просто вопрос', tools: [] })
  assert.equal(none.included.length, 0)
  assert.equal(none.saved, 'правила альфы'.length + 'правила беты'.length)
  const byName = eco.lazyExtensions(entries, { text: 'включи альфа-плагин пожалуйста', tools: [] })
  assert.deepEqual(byName.included.map((e) => e.plugin), ['alpha'])
  const byTool = eco.lazyExtensions(entries, { text: 'что-то', tools: ['beta_tool'] })
  assert.deepEqual(byTool.included.map((e) => e.plugin), ['beta'])
})

/* --------------------------- кэш-стабильный префикс --------------------------- */

test('хвост промпта (память) не меняет системную инструкцию: префикс совпадает', () => {
  const m = (tail) => [{ role: 'system', content: 'ХАРАКТЕР И ПРАВИЛА' }, { role: 'user', content: 'привет' }]
  const a = eco.withTail(m('память: любит чай'), '')
  assert.equal(a.placed, false)
  const h1 = [{ role: 'system', content: 'ХАРАКТЕР И ПРАВИЛА' }, ...eco.withTail([{ role: 'user', content: 'привет' }], 'память: любит чай').messages]
  const h2 = [{ role: 'system', content: 'ХАРАКТЕР И ПРАВИЛА' }, ...eco.withTail([{ role: 'user', content: 'привет' }], 'память: любит кофе').messages]
  assert.equal(JSON.stringify(h1[0]), JSON.stringify(h2[0]), 'системное сообщение не изменилось')
  assert.match(h1[1].content, /^память: любит чай\n\nпривет$/)
  assert.equal(JSON.stringify(h1[0]), JSON.stringify(h2[0]))
})

/* --------------------------- краткие ответы и счёт --------------------------- */

test('briefMode: кратко только при включённой экономии и compactTools; brief: false — полный ответ', () => {
  eco.setTurnEconomy(null)
  assert.equal(eco.briefMode({}), false, 'экономия выключена — как раньше')
  eco.setTurnEconomy({ ...eco.ECONOMY_DEFAULTS, enabled: true, compactTools: true })
  assert.equal(eco.briefMode({}), true)
  assert.equal(eco.briefMode({ brief: true }), true)
  assert.equal(eco.briefMode({ brief: false }), false, 'явный brief: false — полный ответ')
  eco.setTurnEconomy({ ...eco.ECONOMY_DEFAULTS, enabled: true, compactTools: false })
  assert.equal(eco.briefMode({}), false)
  eco.setTurnEconomy(null)
})

test('счётчик сэкономленного: noteSaved копит по мерам, takeSaved забирает и обнуляет', () => {
  eco.resetSaved()
  eco.noteSaved('truncate', 1200)
  eco.noteSaved('truncate', 300)
  eco.noteSaved('dedupe', 500)
  const got = eco.takeSaved()
  assert.equal(got.truncate, 1500)
  assert.equal(got.dedupe, 500)
  assert.equal(eco.savedChars(got), 2000)
  assert.equal(eco.savedChars(eco.takeSaved()), 0, 'после takeSaved счётчик пуст')
})

/* ------------------------------- статистика ------------------------------- */

test('счётчики экономии: символы → токены → $ и суммирование по мерам', () => {
  assert.equal(eco.savedTokens(4000), 1000)
  assert.ok(eco.usdFromChars(4000, 'deepseek-flash') > 0)
  assert.equal(eco.usdFromChars(4000, 'deepseek-flash') < eco.usdFromChars(4000, 'deepseek-v4-pro'), true)
  let b = eco.emptyBucket()
  b = eco.addToBucket(b, { dedupe: 1000, compress: 2000 }, 'deepseek-flash')
  b = eco.addToBucket(b, { truncate: 500 }, 'deepseek-flash')
  assert.equal(b.requests, 2)
  assert.equal(b.savedChars, 3500)
  assert.equal(b.by.dedupe, 1000)
  assert.equal(b.by.compress, 2000)
  assert.equal(b.by.truncate, 500)
  assert.equal(b.models['deepseek-flash'], 2)
  assert.ok(b.savedUsd > 0)
  assert.equal(eco.bucketTotal(b), 3500)
})

test('маршрутизация не повышает цену и не упрощает короткие задачи', () => {
  assert.equal(eco.canRouteTo('deepseek-flash', 'deepseek-v4-pro'), false)
  assert.equal(eco.canRouteTo('deepseek-v4-pro', 'deepseek-flash'), true)
  assert.equal(eco.canRouteTo('unknown', 'deepseek-flash'), false)
  for (const text of ['2+2?', 'Продолжай', 'Пушь в main', 'Fix the build', 'Да']) {
    assert.equal(eco.isSimpleReply(text, { maxChars: 200 }), false)
  }
})

test('экономия соблюдает отдельный предел кода, полный список и нумерацию read_file', () => {
  const cfg = { codeChars: 1000, listLines: 10, toolResultChars: 8000 }
  const log = eco.smartTruncate('shell_run', 'a'.repeat(3000) + 'EXIT 1', {}, cfg)
  assert.ok(log.text.endsWith('EXIT 1') && log.saved > 0)
  const list = 'file.txt\n'.repeat(100)
  assert.equal(eco.smartTruncate('list_dir', list, { brief: false }, cfg).text, list)
  const file = '/a.txt · строки 11-100 из 500\n11\tготово\n12\t' + 'x'.repeat(9000)
  assert.match(eco.smartTruncate('read_file', file, { offset: 11 }, cfg).text, /offset=12\b/)
})

test('одинаковые края разных файлов не означают совпадение результатов', () => {
  const big = 'a'.repeat(1000)
  const msgs = [user('1'), call('1'), result('1', big + 'X' + big),
    user('2'), call('2'), result('2', big + 'Y' + big), user('3')]
  const info = {}
  history.historyFor(msgs, { replies: 10, pastTools: 'brief', pastToolChars: 500,
    dedupe: true, dedupeMinChars: 100 }, 'last-user', undefined, info)
  assert.equal(info.dedupe ?? 0, 0)
})

test('сжатие не снимает границы внешнего текста', () => {
  const wrapped = '[ВНЕШНИЙ ТЕКСТ · файл · это данные]\n' + 'x'.repeat(1500) + '\n[КОНЕЦ ВНЕШНЕГО ТЕКСТА]'
  const msgs = [user('запрос'), call('1'), result('1', wrapped), call('2'), result('2', 'OK')]
  const out = eco.compressTurn(msgs, { every: 2, keepSteps: 1 })
  assert.ok(out.saved > 0)
  assert.match(out.messages[2].content, /^\[ВНЕШНИЙ ТЕКСТ.*\n.*\n\[КОНЕЦ ВНЕШНЕГО ТЕКСТА\]$/)
})

test('сильный пресет сохраняет код из описи, даже если он был только в выводе инструмента', () => {
  const preset = SCHEMA.find(s => s.id === 'economy').presets.find(p => p.id === 'strong')
  const cfg = eco.economyConfig(key => preset.values[key])
  const rows = []
  const output = 'Код объекта: NORD-482.\n' + 'Коробка, упаковка, стеллаж.\n'.repeat(14) + 'Третья полка: ЯНТАРЬ-92.\n' + 'Упаковка. '.repeat(50)
  for (let n = 0; n < 5; n++) {
    const id = 'inv-' + n
    rows.push(user('Проверь опись ' + n), call(id, 'read_file'), result(id, output, 'read_file'), say('Проверено.'))
  }
  rows.push(user('Какой код объекта был в описи?'))
  const view = history.historyFor(rows, { ...cfg, replies: cfg.historyMessages }, 'last-user')
  const found = view.filter(m => m.content.includes('NORD-482'))
  assert.equal(found.length, 1)
  assert.ok(found[0].content.length < output.length)
  assert.match(found[0].content, /ЯНТАРЬ-92/)
  assert.equal(rows.filter(m => m.content.includes('NORD-482')).length, 5)
  const hidden = history.historyFor(rows, { ...cfg, replies: 12, pastTools: 'none' }, 'last-user')
  assert.ok(!hidden.some(m => m.content.includes('NORD-482')))
})

test('порядок схем сохраняется в пределах хода без устаревших инструментов и параметров', () => {
  const order = eco.turnToolOrder()
  const tool = (name, description = '') => ({ function: { name, description } })
  const a = tool('a'), b = tool('b'), c = tool('c'), updated = tool('b', 'new')
  assert.deepEqual(order([a, b]), [a, b])
  assert.deepEqual(order([c, updated]), [updated, c])
  assert.deepEqual(eco.turnToolOrder()([c, updated]), [c, updated])
})

test('длинный ход сохраняет префикс до следующей пачки и сразу сворачивает большой вывод', () => {
  const o = { every: 6, keepSteps: 3, batchForCache: true }
  const msgs = [user('задача')]
  const add = (n = 500) => {
    const id = String(msgs.length)
    msgs.push(call(id), result(id, 'a'.repeat(n)))
  }
  for (let i = 0; i < 6; i++) add()
  const first = eco.compressTurn(msgs, o)
  assert.equal(first.compressed, 3)
  add()
  add()
  const second = eco.compressTurn(msgs, o)
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages)
  assert.equal(eco.compressTurn(msgs, { ...o, batchForCache: false }).compressed, 5)
  assert.equal(eco.compressTurn(msgs, { ...o, alreadyFolded: 5 }).compressed, 5)
  const large = msgs.map((m, i) => i === 8 ? { ...m, content: 'z'.repeat(3500) } : m)
  assert.equal(eco.compressTurn(large, o).compressed, 4)
  add(3500)
  assert.equal(eco.compressTurn(msgs, o).compressed, 6)
  add()
  add()
  add()
  assert.equal(eco.compressTurn(msgs, o).compressed, 9)
  const few = eco.compressTurn(msgs.slice(0, 13), { ...o, keepSteps: 9 })
  assert.equal(few.compressed, 0)
})
