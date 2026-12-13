// Unit tests for the agent tools helpers: loop protection (src/main/loops.ts), the coordinate grid
// (src/main/shotGrid.ts), key names (src/shared/keyNames.ts) and confirmation rules (src/shared/risk.ts).
// Run: node --test scripts/check-tools.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const loops = require('../src/main/loops.ts')
const grid = require('../src/main/shotGrid.ts')
const keys = require('../src/shared/keyNames.ts')
const risk = require('../src/shared/risk.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const NO_EFFECT = 'Клик (100, 200): ввод доставлен в Windows (sendinput, событий 2/2). Видимой реакции нет: не повторяй действие.'
const EFFECT = 'Клик (100, 200): ввод доставлен в Windows (sendinput, событий 2/2). Видимая реакция в точке есть.'

/* ---------------- confirmations ---------------- */

test('«Не спрашивать» never shows a card for plugin tools, even dangerous ones', () => {
  for (const controls of [true, false]) {
    for (const inPilot of [true, false]) {
      assert.equal(risk.pluginToolAsk({ policy: 'never', inPilot, controls, dangerous: true }), null)
    }
  }
})

test('a plugin tool that takes the mouse asks once, when control starts', () => {
  assert.equal(risk.pluginToolAsk({ policy: 'dangerous', inPilot: false, controls: true, dangerous: true }), risk.TAKE_CONTROL)
  assert.equal(risk.pluginToolAsk({ policy: 'dangerous', inPilot: true, controls: true, dangerous: true }), null)
  assert.equal(risk.pluginToolAsk({ policy: 'always', inPilot: true, controls: true, dangerous: true }), null)
})

test('other plugin tools follow the policy and their dangerous flag', () => {
  assert.equal(risk.pluginToolAsk({ policy: 'dangerous', inPilot: false, controls: false, dangerous: false }), null)
  assert.match(risk.pluginToolAsk({ policy: 'dangerous', inPilot: false, controls: false, dangerous: true }), /плагин/)
  assert.equal(risk.pluginToolAsk({ policy: 'always', inPilot: false, controls: false, dangerous: false }), '')
})

test('open: sites and documents open freely, programs ask', () => {
  assert.equal(risk.toolRisk('open', { target: 'https://youtube.com' }).risky, false)
  assert.equal(risk.toolRisk('open', { target: 'ms-settings:display' }).risky, false)
  assert.equal(risk.toolRisk('open', { target: 'C:\\Users\\Имя\\отчёт.docx' }).risky, false)
  assert.equal(risk.toolRisk('open', { target: 'D:\\Фото' }).risky, false)
  assert.equal(risk.toolRisk('open', { target: 'C:\\Temp\\setup.exe' }).risky, true)
  assert.equal(risk.toolRisk('open', { target: 'notepad' }).risky, true)
  assert.equal(risk.toolRisk('open', { target: 'mailto:a@b.c' }).risky, true)
})

test('ui_key by name is checked like ui_key by code', () => {
  assert.equal(risk.toolRisk('ui_key', { key: 'alt+f4' }).risky, true)
  assert.equal(risk.toolRisk('ui_key', { key: 'win+r' }).risky, true)
  assert.equal(risk.toolRisk('ui_key', { key: 'ctrl+c' }).risky, false)
  assert.equal(risk.toolRisk('ui_key', { vk: 115, modifiers: ['alt'] }).risky, true)
})

/* ---------------- key names ---------------- */

test('key names: single keys, letters, digits, function keys', () => {
  assert.deepEqual(keys.parseKey('Enter'), { vk: 13, modifiers: [] })
  assert.deepEqual(keys.parseKey('esc'), { vk: 27, modifiers: [] })
  assert.deepEqual(keys.parseKey('a'), { vk: 65, modifiers: [] })
  assert.deepEqual(keys.parseKey('7'), { vk: 55, modifiers: [] })
  assert.deepEqual(keys.parseKey('F5'), { vk: 116, modifiers: [] })
  assert.deepEqual(keys.parseKey('page down'), { vk: 34, modifiers: [] })
  assert.deepEqual(keys.parseKey('win'), { vk: 91, modifiers: [] })
})

test('key names: combinations and aliases', () => {
  assert.deepEqual(keys.parseKey('ctrl+c'), { vk: 67, modifiers: ['ctrl'] })
  assert.deepEqual(keys.parseKey('Ctrl + Shift + T'), { vk: 84, modifiers: ['ctrl', 'shift'] })
  assert.deepEqual(keys.parseKey('control+alt+delete'), { vk: 46, modifiers: ['ctrl', 'alt'] })
  assert.deepEqual(keys.parseKey('shift+tab'), { vk: 9, modifiers: ['shift'] })
  assert.deepEqual(keys.parseKey('ctrl++'), { vk: 187, modifiers: ['ctrl'] })
  assert.deepEqual(keys.parseKey('ctrl+minus'), { vk: 189, modifiers: ['ctrl'] })
})

test('key names: mistakes come back as readable errors', () => {
  assert.match(keys.parseKey('ctrl+бла'), /Не знаю клавишу «бла»/)
  assert.match(keys.parseKey('foo+c'), /не модификатор/)
  assert.match(keys.parseKey('  '), /Пустое/)
})

/* ---------------- loop protection ---------------- */

test('the same click without effect: hint on the 3rd, blocked on the 5th', () => {
  const w = new loops.LoopWatch()
  const args = JSON.stringify({ x: 100, y: 200 })
  for (let i = 1; i <= 4; i++) {
    assert.equal(w.before('ui_click', args).block, undefined, `call ${i} runs`)
    const hint = w.after('ui_click', args, NO_EFFECT, true)
    if (i >= 3) assert.match(hint, /уже \d раза/)
    else assert.doesNotMatch(hint, /уже \d раза/)
  }
  assert.match(w.before('ui_click', args).block, /5-й одинаковый вызов/)
  assert.equal(w.blocked, 1)
})

test('clicks a few pixels apart count as the same click', () => {
  const sig = (args) => loops.callSignature('ui_click', args)
  assert.ok(loops.sameCall(sig('{"x":100,"y":200}'), sig('{"y":203,"x":104,"force":true}')))
  assert.ok(loops.sameCall(sig('{"x":95,"y":200}'), sig('{"x":107,"y":200}')), 'no bucket border between neighbours')
  assert.ok(!loops.sameCall(sig('{"x":100,"y":200}'), sig('{"x":160,"y":200}')))
  assert.ok(!loops.sameCall(sig('{"x":100,"y":200}'), sig('{"x":100,"y":200,"button":"right"}')))
})

test('a click with a visible reaction is not a loop (the «Next» button in a wizard)', () => {
  const w = new loops.LoopWatch()
  const args = JSON.stringify({ x: 500, y: 600 })
  for (let i = 0; i < 8; i++) {
    assert.equal(w.before('ui_click', args).block, undefined)
    assert.equal(w.after('ui_click', args, EFFECT, true), '')
  }
})

test('repeated reads of the same file are a loop even with output', () => {
  const w = new loops.LoopWatch()
  const args = JSON.stringify({ path: 'C:\\a.txt' })
  for (let i = 0; i < 4; i++) {
    assert.equal(w.before('read_file', args).block, undefined)
    w.after('read_file', args, 'текст файла', false)
  }
  assert.ok(w.before('read_file', args).block)
})

test('scrolling and arrow keys may repeat longer', () => {
  const w = new loops.LoopWatch()
  const args = JSON.stringify({ clicks: -3 })
  for (let i = 0; i < 9; i++) {
    assert.equal(w.before('ui_scroll', args).block, undefined, `scroll ${i + 1}`)
    w.after('ui_scroll', args, NO_EFFECT, true)
  }
  assert.ok(w.before('ui_scroll', args).block)
})

test('screenshots in a row: hint on the 3rd, blocked on the 6th, reset by an action', () => {
  const w = new loops.LoopWatch()
  for (let i = 1; i <= 5; i++) {
    assert.equal(w.before('screen_capture', '{}').block, undefined)
    const hint = w.after('screen_capture', '{}', 'Снимок экрана готов', false)
    if (i === 3) assert.match(hint, /просмотр подряд/)
  }
  assert.match(w.before('screen_capture', '{}').block, /6-й просмотр подряд/)
  w.after('ui_key', '{"key":"enter"}', EFFECT, true)
  assert.equal(w.before('screen_capture', '{}').block, undefined)
})

test('A B A B A B is reported as a cycle', () => {
  const w = new loops.LoopWatch()
  const a = '{"x":10,"y":10}'
  const b = '{"x":900,"y":700}'
  let hint = ''
  for (let i = 0; i < 3; i++) {
    w.after('ui_click', a, EFFECT, true)
    hint = w.after('ui_click', b, EFFECT, true)
  }
  assert.match(hint, /по кругу/)
})

test('three actions without a visible reaction in a row get advice', () => {
  const w = new loops.LoopWatch()
  w.after('ui_click', '{"x":1,"y":1}', NO_EFFECT, true)
  w.after('ui_click', '{"x":300,"y":1}', NO_EFFECT, true)
  assert.match(w.after('ui_click', '{"x":600,"y":1}', NO_EFFECT, true), /3 действия подряд без видимой реакции/)
  assert.doesNotMatch(w.after('ui_click', '{"x":900,"y":1}', EFFECT, true), /без видимой реакции/)
})

test('browser: a click on the page with a reaction is not a loop, without a reaction it is', () => {
  const w = new loops.LoopWatch()
  const next = JSON.stringify({ action: 'click', index: 7 })
  for (let i = 0; i < 8; i++) {
    assert.equal(w.before('browser', next).block, undefined, `«Далее» ${i + 1}`)
    w.after('browser', next, 'Клик по №7 кнопка «Далее».\n\nСтраница «Шаг»', true)
  }
  const dead = JSON.stringify({ action: 'click', index: 3 })
  for (let i = 0; i < 4; i++) {
    w.before('browser', dead)
    const hint = w.after('browser', dead, 'Клик по №3 кнопка «Нет».\nВидимой реакции нет: адрес, текст и поля страницы не изменились.', true)
    if (i === 2) assert.match(hint, /browser read/)
  }
  assert.match(w.before('browser', dead).block, /5-й одинаковый вызов browser/)
})

test('browser: reading the page counts as a look, scrolling may repeat longer', () => {
  const w = new loops.LoopWatch()
  for (let i = 1; i <= 5; i++) {
    assert.equal(w.before('browser', '{"action":"read"}').block, undefined)
    w.after('browser', '{"action":"read"}', 'Страница «Главная»', true)
  }
  assert.match(w.before('browser', '{"action":"text"}').block, /6-й просмотр подряд/)
  const scroll = '{"action":"scroll","direction":"down"}'
  for (let i = 0; i < 9; i++) {
    assert.equal(w.before('browser', scroll).block, undefined, `scroll ${i + 1}`)
    w.after('browser', scroll, 'Страница не прокрутилась вниз', false)
  }
  assert.ok(w.before('browser', scroll).block)
  assert.equal(loops.looksOnly('browser', '{"action":"click","index":1}'), false)
  assert.equal(loops.looksOnly('browser', 'не json'), false)
})

/* ---------------- coordinate grid ---------------- */

test('grid lines every 100 px on a full screenshot', () => {
  const lines = grid.gridLines(0, 1920, 1920)
  assert.equal(lines[0].value, 100)
  assert.equal(lines[0].at, 100)
  assert.equal(lines.length, 19)
})

test('a zoomed region keeps the coordinates of the full screenshot', () => {
  // 320 px of the full screenshot drawn on 1024 px (×3.2): lines every 50 source px, 160 px apart
  const lines = grid.gridLines(400, 320, 1024)
  assert.equal(lines[0].value, 450)
  assert.equal(lines[0].at, 160)
  assert.ok(lines.every((l) => l.value % 50 === 0))
  assert.ok(lines.every((l, i) => i === 0 || l.at - lines[i - 1].at === 160))
  // a small region gets a finer step: 100 px on 1024 px (×10.24) gives lines every 10 source px
  assert.ok(grid.gridLines(500, 100, 1024).every((l) => l.value % 10 === 0))
})

test('drawGrid paints lines and labels inside the image', () => {
  const width = 400
  const height = 300
  const img = { data: Buffer.alloc(width * height * 4, 255), width, height }
  grid.drawGrid(img, { vertical: grid.gridLines(0, width, width), horizontal: grid.gridLines(0, height, height) })
  const px = (x, y) => [...img.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
  // the vertical line at x = 100 is tinted magenta: green drops, red and blue stay equal
  const line = px(100, 150)
  assert.ok(line[1] < 200 && line[0] === line[2], JSON.stringify(line))
  // a label background at the top edge is dark
  const label = px(100, 2)
  assert.ok(label[0] < 120 && label[1] < 120, JSON.stringify(label))
  // a pixel far from lines and labels stays white
  assert.deepEqual(px(150, 150), [255, 255, 255, 255])
})
