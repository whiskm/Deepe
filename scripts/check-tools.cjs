// Unit tests for the agent tools helpers: loop protection (src/main/loops.ts), the coordinate grid
// (src/main/shotGrid.ts), key names (src/shared/keyNames.ts), confirmation rules (src/shared/risk.ts)
// the text recognition helpers of screen_text (src/main/ocr.ts), parallel reads (src/main/toolBatch.ts)
// and the DeepSeek Search, Fetch and deep search parsers (src/shared/webSearch.ts).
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
const ocr = require('../src/main/ocr.ts')
const batch = require('../src/main/toolBatch.ts')
const abilities = require('../src/shared/abilities.ts')
const schema = require('../src/shared/schema.ts')
const web = require('../src/shared/webSearch.ts')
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

/* ---------------- screen_text: OCR answer, coordinates, labels, search ---------------- */

const OCR_OUT = JSON.stringify({
  lang: 'ru-RU',
  lines: [
    [['Файл', 40, 20, 80, 30], ['Правка', 200, 20, 110, 30]],
    [['Сохранить', 800, 500, 180, 30], ['изменения?', 1000, 500, 200, 30]],
    [['Ёлка', 100, 900, 90, 30]],
    [['   ', 0, 0, 1, 1], ['bad']]
  ]
})

test('the OCR answer is parsed into lines of words, broken words are dropped', () => {
  const res = ocr.parseOcrOutput(`\uFEFF${OCR_OUT}\r\n`)
  assert.equal(res.ok, true)
  assert.equal(res.page.language, 'ru-RU')
  assert.equal(res.page.lines.length, 3)
  assert.deepEqual(res.page.lines[0][1], { text: 'Правка', x: 200, y: 20, width: 110, height: 30 })
})

test('OCR errors keep their code, the installed languages and the size limit', () => {
  let res = ocr.parseOcrOutput('{"error":"nolang","available":[]}')
  assert.equal(res.ok, false)
  assert.equal(res.code, 'nolang')
  res = ocr.parseOcrOutput('{"error":"badlang","available":["ru-RU","en-US"]}')
  assert.deepEqual([res.code, res.available], ['badlang', ['ru-RU', 'en-US']])
  res = ocr.parseOcrOutput('{"error":"toolarge","max":10000}')
  assert.deepEqual([res.code, res.max], ['toolarge', 10000])
  res = ocr.parseOcrOutput('{"error":"exception","message":"Class not registered"}')
  assert.deepEqual([res.code, res.message], ['exception', 'Class not registered'])
  res = ocr.parseOcrOutput('Add-Type : Cannot add type')
  assert.deepEqual([res.ok, res.code], [false, 'output'])
})

test('OCR boxes map from the picture back to screenshot pixels', () => {
  // the window region (100, 50, 400×300) of the screenshot was captured as an 800×600 picture
  const { page } = ocr.parseOcrOutput(JSON.stringify({ lang: 'en-US', lines: [[['OK', 400, 300, 40, 20]]] }))
  const shot = ocr.toShot(page, { x: 100, y: 50, width: 400, height: 300 }, { width: 800, height: 600 })
  assert.deepEqual(shot.lines[0][0], { text: 'OK', x: 300, y: 200, width: 20, height: 10 })
  assert.equal(ocr.formatLine(shot.lines[0]), '(310, 205) 20×10 OK')
})

test('a big gap splits a line into labels, a normal space does not', () => {
  const { page } = ocr.parseOcrOutput(OCR_OUT)
  // 80 px between «Файл» and «Правка» is more than the line height (30): two menu items
  assert.equal(ocr.formatLine(page.lines[0]), '(80, 35) 80×30 Файл | (255, 35) 110×30 Правка')
  // 20 px between the words of a sentence: one label
  assert.equal(ocr.formatLine(page.lines[1]), '(1000, 515) 400×30 Сохранить изменения?')
})

test('search ignores case and ё, matches parts of words and across words', () => {
  const { page } = ocr.parseOcrOutput(OCR_OUT)
  assert.deepEqual(ocr.findText(page, 'елка'), [{ x: 145, y: 915, width: 90, height: 30, text: 'Ёлка', line: 'Ёлка' }])
  const [hit] = ocr.findText(page, 'СОХРАНИТЬ  изм')
  assert.deepEqual([hit.x, hit.y, hit.text, hit.line], [1000, 515, 'Сохранить изменения?', 'Сохранить изменения?'])
  assert.deepEqual(ocr.findText(page, 'правк').map((h) => [h.x, h.y]), [[255, 35]])
  assert.deepEqual(ocr.findText(page, 'Отмена'), [])
  assert.deepEqual(ocr.findText(page, '  '), [])
})

test('words inside Dipi windows are left out of the text', () => {
  const { page } = ocr.parseOcrOutput(OCR_OUT)
  const res = ocr.withoutAreas(page, [{ x: 700, y: 400, width: 600, height: 200 }])
  assert.equal(res.dropped, 2)
  assert.equal(res.page.lines.length, 2)
  assert.equal(ocr.withoutAreas(page, []).dropped, 0)
})

test('OCR language codes from the model are checked before they reach PowerShell', () => {
  for (const ok of ['ru', 'en', 'en-US', 'zh-Hans-CN']) assert.ok(ocr.OCR_LANG.test(ok), ok)
  for (const bad of ['', 'english', 'ru;calc', "en'+(calc)", 'en-*', 'r']) assert.ok(!ocr.OCR_LANG.test(bad), bad)
})

const read = (name, args = {}) => ({ function: { name, arguments: JSON.stringify(args) } })
const never = () => false

test('reads in a row form one batch, any other tool ends it', () => {
  const calls = [read('read_file', { path: 'C:/a.txt' }), read('web_fetch', { url: 'https://a.example' }), read('file_search', { path: 'C:/', text: 'x' }), read('ui_click', { x: 1, y: 2 }), read('list_dir', { path: 'C:/' })]
  assert.equal(batch.readBatchSize(calls, 0, never), 3)
  assert.equal(batch.readBatchSize(calls, 3, never), 0, 'a click is not a read')
  assert.equal(batch.readBatchSize(calls, 4, never), 1, 'one read alone runs the usual way')
  assert.equal(batch.readBatchSize([read('get_time'), read('read_file', { path: 'C:/a' })], 0, never), 0, 'get_time stays in order')
  assert.equal(batch.readBatchSize([read('screen_text'), read('window_list')], 0, never), 0, 'screen reads wait for actions')
})

test('a read that asks permission or repeats the same call leaves the batch', () => {
  const calls = [read('web_fetch', { url: 'https://a.example' }), read('read_file', { path: 'C:/secret.txt' }), read('web_fetch', { url: 'https://b.example' })]
  assert.equal(batch.readBatchSize(calls, 0, (c) => c.function.name === 'read_file'), 1, 'a permission card goes one by one')
  const twice = [read('web_fetch', { url: 'https://a.example' }), read('web_search', { query: 'x' }), read('web_fetch', { url: 'https://a.example' })]
  assert.equal(batch.readBatchSize(twice, 0, never), 2, 'the repeat waits for the first answer')
  // порядок ключей не делает вызов другим
  const keys = [{ function: { name: 'read_file', arguments: '{"path":"C:/a","limit":5}' } }, { function: { name: 'read_file', arguments: '{"limit":5,"path":"C:/a"}' } }]
  assert.equal(batch.readBatchSize(keys, 0, never), 1)
})

test('mapLimit keeps the order of items and runs at most the limit at once', async () => {
  let active = 0
  let peak = 0
  const delays = [60, 10, 40, 5, 30, 20, 50]
  const started = Date.now()
  const out = await batch.mapLimit(delays, batch.PARALLEL_LIMIT, async (ms, i) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((done) => setTimeout(done, ms))
    active -= 1
    return `#${i}:${ms}`
  })
  assert.deepEqual(out, delays.map((ms, i) => `#${i}:${ms}`))
  assert.equal(peak, batch.PARALLEL_LIMIT)
  assert.ok(Date.now() - started < delays.reduce((a, b) => a + b, 0), 'items ran one by one')
  assert.deepEqual(await batch.mapLimit([], 4, async () => 1), [])
})

/* ---------------- set_setting ---------------- */

test('set_setting: общий множитель букв понимает «120%» как 1.2, ползунок части остаётся в процентах', () => {
  const scale = schema.fieldByKey('ui.fontScale')
  assert.equal(abilities.settingValue(scale, '120%', 1).value, 1.2)
  assert.equal(abilities.settingValue(scale, '1.1', 1).value, 1.1)
  assert.equal(abilities.settingValue(scale, '+10%', 1).value, 1.1)
  assert.equal(abilities.settingValue(scale, '300', 1).value, 2)
  assert.equal(abilities.settingValue(schema.fieldByKey('ui.fontChat'), '120%', 100).value, 120)
})

/* ---------------- DeepSeek Search, Fetch, deep search ---------------- */

test('web search provider: auto only for api.deepseek.com, deepseek for any base, free and no key never', () => {
  assert.equal(web.deepseekOrigin('auto', 'https://api.deepseek.com', true), 'https://api.deepseek.com')
  assert.equal(web.deepseekOrigin('auto', 'https://api.deepseek.com/v1', true), 'https://api.deepseek.com')
  assert.equal(web.deepseekOrigin(undefined, 'https://api.deepseek.com', true), 'https://api.deepseek.com')
  assert.equal(web.deepseekOrigin('auto', 'https://openrouter.ai/api/v1', true), null)
  assert.equal(web.deepseekOrigin('auto', 'http://127.0.0.1:8787', true), null)
  assert.equal(web.deepseekOrigin('deepseek', 'http://127.0.0.1:8787/v1', true), 'http://127.0.0.1:8787')
  assert.equal(web.deepseekOrigin('free', 'https://api.deepseek.com', true), null)
  assert.equal(web.deepseekOrigin('auto', 'https://api.deepseek.com', false), null)
  assert.equal(web.deepseekOrigin('deepseek', 'не адрес', true), null)
  assert.equal(web.deepseekOrigin('deepseek', 'file:///C:/x', true), null)
})

test('local and home network addresses are read directly', () => {
  for (const url of ['http://localhost:3000', 'http://127.0.0.1/x', 'http://192.168.1.5', 'http://10.0.0.2', 'http://172.20.1.1', 'http://[::1]:8080/', 'http://nas.local/', 'http://intranet/wiki', 'http://169.254.1.1']) {
    assert.equal(web.isLocalUrl(url), true, url)
  }
  for (const url of ['https://example.com', 'https://8.8.8.8/', 'https://172.32.0.1', 'https://ru.wikipedia.org/wiki/X', 'не адрес']) {
    assert.equal(web.isLocalUrl(url), false, url)
  }
})

test('raw files, code and APIs are read directly, ordinary pages go to the Fetch API', () => {
  for (const url of ['https://raw.githubusercontent.com/a/b/main/x.ts', 'https://api.github.com/repos/a/b', 'https://example.com/data.json', 'https://example.com/src/main.PY', 'http://localhost/x']) {
    assert.equal(web.readsDirect(url), true, url)
  }
  for (const url of ['https://ru.wikipedia.org/wiki/Токио', 'https://example.com/docs/', 'https://example.com/page.html', 'https://github.com/a/b/blob/main/x.ts']) {
    assert.equal(web.readsDirect(url), false, url)
  }
})

test('Search API results: summary for the model, date, site, authority mark; broken items are skipped', () => {
  const hits = web.parseSearchResults({
    results: [
      { title: 'A', url: 'https://a.example', snippet: 'коротко', summary: 'длинная\n  выжимка', site_name: 'Сайт', date: '2026-06-01T00:00:00+00:00', authority: 4 },
      { title: '', url: 'https://b.example', snippet: 'только сниппет', summary: '', site_name: null, date: null, authority: -1 },
      { title: 'без адреса', url: 'javascript:alert(1)' },
      'мусор'
    ]
  })
  assert.equal(hits.length, 2)
  assert.deepEqual(hits[0], { title: 'A', url: 'https://a.example', text: 'длинная выжимка', site: 'Сайт', date: '2026-06-01', authority: 4 })
  assert.equal(hits[1].title, 'https://b.example')
  assert.equal(hits[1].text, 'только сниппет')
  const text = web.formatSearchHits(hits)
  assert.match(text, /^1\. A\nhttps:\/\/a\.example\n2026-06-01 · Сайт · авторитетный источник\nдлинная выжимка/)
  assert.match(text, /2\. https:\/\/b\.example\nhttps:\/\/b\.example\nтолько сниппет$/)
  assert.equal(web.parseSearchResults({ error: { message: 'x' } }), null)
  assert.equal(web.parseSearchResults(null), null)
  assert.deepEqual(web.parseSearchResults({ results: [] }), [])
})

test('Fetch API page: empty content is no page', () => {
  assert.deepEqual(web.parseFetchPage({ title: 'T', content: '# T\n\nтекст' }), { title: 'T', content: '# T\n\nтекст' })
  assert.equal(web.parseFetchPage({ title: 'T', content: '   ' }), null)
  assert.equal(web.parseFetchPage('строка'), null)
})

test('a long page comes in slices with the next offset, the hint survives the tool limit', () => {
  const page = 'x'.repeat(25000)
  const first = web.pageSlice(page, 0, 10000)
  assert.ok(first.length <= 10000, String(first.length))
  assert.match(first, /дальше: web_fetch с тем же url и offset 9700, всего 25000 символов$/)
  const second = web.pageSlice(page, 9700, 10000)
  assert.match(second, /^… символы с 9700 по 19400 из 25000/)
  const last = web.pageSlice(page, 19400, 10000)
  assert.doesNotMatch(last, /дальше/)
  assert.equal(web.pageSlice('коротко', 0, 10000), 'коротко')
  assert.match(web.pageSlice('коротко', 50, 10000), /Страница короче: всего 7 символов/)
})

test('deep search: citations without repeats, steps counted, answer with sources', () => {
  const citations = web.parseCitations([
    { type: 'url_citation', url_citation: { url: 'https://a.example', title: 'A', start_index: 0, end_index: 3 } },
    { type: 'url_citation', url_citation: { url: 'https://a.example', title: 'A', start_index: 4, end_index: 6 } },
    { type: 'url_citation', url_citation: { url: 'https://c.example', title: 'https://c.example' } },
    { type: 'other', url: 'https://d.example' }
  ])
  assert.deepEqual(citations, [{ url: 'https://a.example', title: 'A' }, { url: 'https://c.example', title: '' }])
  const stats = web.countServerCalls([
    { calls: [{ action: { type: 'search', queries: ['a'] }, status: 'completed' }] },
    { calls: [{ action: { type: 'open_page', url: 'x' }, status: 'completed' }, { action: { type: 'find_in_page', url: 'x', pattern: '1' }, status: 'failed' }] }
  ])
  assert.deepEqual(stats, { searches: 1, pages: 2, failed: 1 })
  assert.deepEqual(web.countServerCalls(undefined), { searches: 0, pages: 0, failed: 0 })
  const text = web.formatResearch(' Вывод. ', citations, stats)
  assert.equal(text, 'Вывод.\n\nИсточники:\n1. A: https://a.example\n2. https://c.example\n\n(поисков 1, страниц 2, не удалось 1)')
  assert.match(web.formatResearch('', [], { searches: 0, pages: 0, failed: 0 }), /^Глубокий поиск не дал ответа\.\n\n\(поисков 0, страниц 0\)$/)
})

test('the web search provider setting exists with auto by default', () => {
  const field = schema.SCHEMA.flatMap((s) => s.fields).find((f) => f.key === 'agent.webSearch')
  assert.ok(field)
  assert.equal(field.default, 'auto')
  assert.deepEqual(field.options.map((o) => o.value), ['auto', 'deepseek', 'free'])
})
