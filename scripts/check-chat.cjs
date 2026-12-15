// Unit tests for the chat history window (src/main/history.ts), chat markdown links (src/renderer/shared/ui.ts),
// charts in replies (src/renderer/shared/chart.ts), the quick bar answer text (src/renderer/mini/plain.ts)
// and the saved chat file (src/main/chatMarkdown.ts).
// Run: node --test scripts/check-chat.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const history = require('../src/main/history.ts')
const ui = require('../src/renderer/shared/ui.ts')
const md = require('../src/main/chatMarkdown.ts')
const chart = require('../src/renderer/shared/chart.ts')
const plain = require('../src/renderer/mini/plain.ts')
const effort = require('../src/shared/effort.ts')
const lessons = require('../src/shared/lessons.ts')
const llm = require('../src/main/llm.ts')
const facts = require('../src/shared/facts.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

let ts0 = 0
const user = (content) => ({ role: 'user', content, ts: ++ts0 })
const say = (content, extra = {}) => ({ role: 'assistant', content, out: null, ts: ++ts0, ...extra })
const call = (id, name = 'get_time', args = '{}') => say('', { tool_calls: [{ id, type: 'function', function: { name, arguments: args } }], reasoning: 'думаю' })
const result = (id, content, name = 'get_time') => ({ role: 'tool', content, tool_call_id: id, name, ts: ++ts0 })

/** Ход с n вызовами инструментов и итоговым ответом. */
function toolTurn(text, n, output = 'x') {
  const out = [user(text)]
  for (let i = 0; i < n; i++) out.push(call(`${text}-${i}`), result(`${text}-${i}`, output))
  out.push(say(`итог: ${text}`, { reasoning: 'итоговое рассуждение' }))
  return out
}

const opts = (over = {}) => ({ replies: 30, pastTools: 'brief', pastToolChars: 800, ...over })

test('long tool task does not push the conversation out of the window', () => {
  const all = [user('Меня зовут Аня'), say('Привет, Аня'), ...toolTurn('задача', 40), user('Как меня зовут?')]
  const seen = history.historyFor(all, opts(), 'last-user')
  assert.ok(seen.some((m) => m.content === 'Меня зовут Аня'), 'the first message is still visible')
  assert.equal(seen[seen.length - 1].content, 'Как меня зовут?')
})

test('the window counts replies and starts at a user message', () => {
  const all = []
  for (let i = 0; i < 40; i++) all.push(user(`вопрос ${i}`), say(`ответ ${i}`))
  const seen = history.historyFor(all, opts({ replies: 10 }), 'last-user')
  assert.equal(seen[0].role, 'user')
  const replies = seen.filter((m) => m.role === 'user' || m.content).length
  assert.ok(replies >= 10, `at least 10 replies, got ${replies}`)
  assert.ok(replies <= 10 + 2 * history.windowStep(10), `the step adds at most one step of turns, got ${replies}`)
})

test('the window start stays put for several turns (DeepSeek prompt cache)', () => {
  const all = []
  const starts = []
  for (let i = 0; i < 60; i++) {
    all.push(user(`вопрос ${i}`), say(`ответ ${i}`))
    starts.push(history.windowStart(all, 30))
  }
  const moves = starts.filter((s, i) => i > 0 && s !== starts[i - 1]).length
  assert.ok(moves > 0 && moves <= 60 / history.windowStep(30) + 1, `start moved ${moves} times in 60 turns`)
})

test('notices are never sent and the preamble is kept while the chat is short', () => {
  const all = [say('Привет! Я Дипи'), { ...say('Плагин включён'), notice: true }, user('привет')]
  const seen = history.historyFor(all, opts(), 'last-user')
  assert.deepEqual(seen.map((m) => m.content), ['Привет! Я Дипи', 'привет'])
})

test('past turns lose reasoning; the current turn keeps it', () => {
  const all = [...toolTurn('старая', 2), user('новая'), call('n-0'), result('n-0', 'y')]
  const seen = history.historyFor(all, opts(), 'last-user')
  const lastUser = seen.findIndex((m) => m.content === 'новая')
  assert.ok(seen.slice(0, lastUser).every((m) => m.reasoning === undefined))
  assert.equal(seen[lastUser + 1].reasoning, 'думаю')
})

test('brief clips past tool output and arguments to valid JSON', () => {
  const long = 'a'.repeat(5000)
  const all = [user('прочитай'), say('', { tool_calls: [{ id: 'w', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ text: long }) } }] }), result('w', long, 'write_file'), say('готово'), user('дальше')]
  const seen = history.historyFor(all, opts({ pastToolChars: 300 }), 'last-user')
  const tool = seen.find((m) => m.role === 'tool')
  assert.ok(tool.content.length < 400 && tool.content.includes('сокращено'))
  const args = seen.find((m) => m.tool_calls).tool_calls[0].function.arguments
  assert.doesNotThrow(() => JSON.parse(args))
  assert.ok(args.length < 400)
})

test('full keeps past tool output', () => {
  const long = 'b'.repeat(3000)
  const all = [...toolTurn('t', 1, long), user('дальше')]
  const seen = history.historyFor(all, opts({ pastTools: 'full' }), 'last-user')
  assert.equal(seen.find((m) => m.role === 'tool').content, long)
})

test('none drops tool steps, merges the replies and names the tools', () => {
  const all = [user('сделай'), say('Смотрю', { tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }), result('a', 'данные', 'read_file'), call('b', 'web_search'), result('b', 'поиск', 'web_search'), say('Готово'), user('дальше')]
  const seen = history.historyFor(all, opts({ pastTools: 'none' }), 'last-user')
  assert.ok(seen.every((m) => m.role !== 'tool' && !m.tool_calls))
  assert.deepEqual(seen.map((m) => m.role), ['user', 'assistant', 'user'])
  assert.match(seen[1].content, /Смотрю\n\nГотово\n\(в этом ответе использованы инструменты: read_file, web_search\)/)
})

test('current none treats the whole history as past (immersion participants)', () => {
  const all = [...toolTurn('a', 1), ...toolTurn('b', 1)]
  const seen = history.historyFor(all, opts(), 'none')
  assert.ok(seen.every((m) => m.reasoning === undefined))
})

const hrefs = (md) => [...ui.mdToHtml(md).matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))

test('links: markdown, bare, angle brackets, bold, code, www, parentheses', () => {
  assert.deepEqual(hrefs('[DeepSeek](https://www.deepseek.com/)'), ['https://www.deepseek.com/'])
  assert.deepEqual(hrefs('см. https://example.com/a?b=1&c=2.'), ['https://example.com/a?b=1&c=2'])
  assert.deepEqual(hrefs('<https://angle.example.com/x>'), ['https://angle.example.com/x'])
  assert.deepEqual(hrefs('**https://bold.example.com**'), ['https://bold.example.com'])
  assert.deepEqual(hrefs('`https://code.example.com/a`'), ['https://code.example.com/a'])
  assert.deepEqual(hrefs('сайт www.example.org, там'), ['https://www.example.org'])
  assert.deepEqual(hrefs('https://ru.wikipedia.org/wiki/Python_(язык)'), ['https://ru.wikipedia.org/wiki/Python_(язык)'])
  assert.deepEqual(hrefs('(см. https://example.com/x)'), ['https://example.com/x'])
  assert.deepEqual(hrefs('[вики](https://ru.wikipedia.org/wiki/Python_(язык) "Python")'), ['https://ru.wikipedia.org/wiki/Python_(язык)'])
  assert.deepEqual(hrefs('ссылка:https://colon.example.com'), ['https://colon.example.com'])
  assert.deepEqual(hrefs('[почта](mailto:a@b.ru)'), ['mailto:a@b.ru'])
})

test('links: no script URLs, quotes escaped', () => {
  assert.deepEqual(hrefs('[x](javascript:alert(1))'), [])
  const html = ui.mdToHtml('https://e.com/"onmouseover="x')
  assert.ok(!html.includes('"onmouseover="'))
  assert.deepEqual(hrefs('https://e.com/"onmouseover="x'), ['https://e.com/'])
})

test('saved chat: replies, grouped tool names, files, spend; no tool output or reasoning', () => {
  const key = 'sk-' + 'a1b2c3d4e5f6a7b8c9d0e1f2'
  const messages = [
    user('Привет'),
    say('Здравствуй!', { spent: { tokensIn: 100, tokensOut: 10, cacheHit: 0, costUsd: 0.0002, calls: 1 } }),
    { ...user('Посмотри файл'), files: [{ name: 'отчёт.pdf' }], image: true },
    say('Сейчас посмотрю', { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
    result('c1', 'СЕКРЕТНЫЙ ВЫВОД ИНСТРУМЕНТА', 'read_file'),
    call('c2'), result('c2', 'x'), call('c3'), result('c3', 'x'),
    say(`Готово, ключ ${key} не нужен`, { out: [{ id: 'o1', name: 'итог.txt', size: 3, kind: 'text' }], reasoning: 'СКРЫТОЕ РАССУЖДЕНИЕ', spent: { tokensIn: 900, tokensOut: 90, cacheHit: 500, costUsd: 0.0011, calls: 4 } }),
    { role: 'assistant', content: 'Задача прервана', notice: true, out: null, ts: ++ts0 }
  ]
  const text = md.chatToMarkdown('Мой: чат', messages, 'Дипи', ts0)
  assert.match(text, /^# Мой: чат\n/)
  assert.match(text, /Расход: \$0\.00130, 5 запросов к модели\./)
  assert.match(text, /\*\*Вы\*\* · /)
  assert.match(text, /\*\*Дипи\*\* · /)
  assert.match(text, /📎 снимок экрана, отчёт\.pdf/)
  assert.match(text, /Сейчас посмотрю\n\n_Действия: read_file, get_time ×2_\n\nГотово/)
  assert.match(text, /📄 Файлы: итог\.txt/)
  assert.match(text, /> Задача прервана/)
  assert.ok(!text.includes('СЕКРЕТНЫЙ') && !text.includes('СКРЫТОЕ'), 'tool output and reasoning stay out')
  assert.ok(!text.includes(key) && text.includes('sk-…e1f2'), 'API key masked')
  // ответ Дипи из нескольких сообщений идёт под одной подписью
  assert.equal(text.match(/\*\*Дипи\*\*/g).length, 2)
})

test('saved chat: file name without Windows-forbidden characters', () => {
  const day = new Date(2026, 11, 7).getTime()
  assert.equal(md.exportFileName('Отчёт: план/итоги?', day), 'Отчёт план итоги 2026-12-07.md')
  assert.equal(md.exportFileName('  ...  ', day), 'Чат 2026-12-07.md')
  assert.equal(md.exportFileName('x'.repeat(200), day).length, 80 + ' 2026-12-07.md'.length)
})

const fence = (obj) => '```chart\n' + (typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n```'

test('charts: strict and loose formats are read', () => {
  const strict = chart.parseChart(JSON.stringify({ type: 'bar', title: 'Расход', unit: '₽', labels: ['Пн', 'Вт'], series: [{ name: 'A', values: [1, 2] }] }))
  assert.deepEqual(strict, { type: 'bar', title: 'Расход', unit: '₽', labels: ['Пн', 'Вт'], series: [{ name: 'A', values: [1, 2] }] })
  const obj = chart.parseChart(JSON.stringify({ type: 'column', data: { Янв: '1 200,5', Фев: 300 } }))
  assert.deepEqual([obj.type, obj.labels, obj.series[0].values], ['bar', ['Янв', 'Фев'], [1200.5, 300]])
  const bare = chart.parseChart(JSON.stringify({ type: 'area', values: [3, 'x', 5] }))
  assert.deepEqual([bare.type, bare.labels, bare.series[0].values], ['line', ['1', '2', '3'], [3, null, 5]])
  assert.equal(chart.parseChart(JSON.stringify({ type: 'pie', labels: ['a', 'b'], values: [1, 1] })).type, 'parts')
  assert.equal(chart.parseChart('{не json'), null)
  assert.equal(chart.parseChart(JSON.stringify({ type: 'bar', values: ['x', null] })), null)
  assert.equal(chart.parseChart('[1,2,3]'), null)
})

test('charts: caps on series and parts, negative shares dropped', () => {
  const many = chart.parseChart(JSON.stringify({ type: 'line', labels: ['a', 'b'], series: Array.from({ length: 11 }, (_v, i) => ({ name: `s${i}`, values: [i, i + 1] })) }))
  assert.equal(many.series.length, 8)
  const parts = chart.parseChart(JSON.stringify({ type: 'donut', labels: 'abcdefghij'.split(''), values: [10, 9, 8, 7, 6, 5, 4, 3, 2, -1] }))
  assert.equal(parts.labels.length, 8)
  assert.equal(parts.labels[7], 'Другое')
  assert.equal(parts.series[0].values[7], 3 + 2)
  assert.ok(!parts.labels.includes('j'), 'отрицательная доля не рисуется')
})

test('charts: markdown renders a figure, a placeholder while streaming, code for broken data', () => {
  const html = ui.mdToHtml('До\n\n' + fence({ type: 'bar', title: 'T', labels: ['a', 'b', 'c'], values: [1, 2, 3] }) + '\n\nПосле')
  assert.match(html, /<p>До<\/p><figure class="viz viz-is-bar"/)
  assert.match(html, /<\/figure><p>После<\/p>$/)
  assert.match(html, /<details class="viz-table">/)
  assert.match(ui.mdToHtml('Сейчас:\n```chart\n{"type":"bar","val'), /viz-pending/)
  const broken = ui.mdToHtml(fence('{"type":"bar"'))
  assert.match(broken, /<pre>/)
  assert.match(broken, /viz-error/)
  // обычный код рядом с графиком остаётся кодом
  assert.match(ui.mdToHtml('```js\nconst a = 1\n```'), /<pre>.*const a = 1/)
})

test('charts: labels and titles are escaped, tooltips carry text', () => {
  const evil = '"><img src=x onerror=alert(1)>'
  const html = ui.mdToHtml(fence({ type: 'bar', title: evil, unit: evil, labels: [evil, 'b', 'c'], series: [{ name: evil, values: [1, 2, 3] }, { name: 'b', values: [3, 2, 1] }] }))
  assert.ok(!html.includes('<img'), 'подпись попала в HTML как разметка')
  const line = ui.mdToHtml(fence({ type: 'line', title: evil, labels: [evil, 'b'], series: [{ name: evil, values: [1, 2] }] }))
  assert.ok(!line.includes('<img'))
  const parts = ui.mdToHtml(fence({ type: 'parts', labels: [evil, 'b'], values: [1, 2] }))
  assert.ok(!parts.includes('<img'))
})

test('chat title: word boundary and ellipsis', () => {
  assert.equal(md.chatTitleFrom('  Короткий   вопрос \n'), 'Короткий вопрос')
  assert.equal(md.chatTitleFrom('Сколько стоит час работы ноутбука на 65 Вт при тарифе 6 ₽ за кВт·ч?'), 'Сколько стоит час работы ноутбука на 65 Вт при…')
  assert.equal(md.chatTitleFrom('a'.repeat(60)), 'a'.repeat(48) + '…')
})

test('charts: forms follow the data', () => {
  const rows = chart.chartHtml(chart.parseChart(JSON.stringify({ type: 'bar', labels: ['очень длинная подпись', 'b'], values: [1, 2] })))
  assert.match(rows, /viz-is-rows/)
  const cols = chart.chartHtml(chart.parseChart(JSON.stringify({ type: 'bar', title: 'Расход', unit: '₽', labels: ['Пн', 'Вт', 'Ср'], values: [120, 340, -90] })))
  assert.match(cols, /viz-is-bar/)
  assert.match(cols, /class="viz-col s1 neg"/)
  // единица в заголовке: у столбца только число, в таблице с единицей
  assert.match(cols, /<em class="viz-val"[^>]*>340<\/em>/)
  assert.match(cols, /<td class="num">340 ₽<\/td>/)
  // единица после заголовка один раз: дописана к «Расход», а в «Выручка, тыс. ₽» уже есть
  assert.match(cols, /Расход<span class="viz-unit">, ₽<\/span>/)
  const titled = chart.chartHtml(chart.parseChart(JSON.stringify({ type: 'bar', title: 'Выручка, тыс. ₽', unit: 'тыс. ₽', labels: ['I', 'II'], values: [120, 145] })))
  assert.ok(!titled.includes('viz-unit'), 'единица повторена после заголовка')
  const line = chart.chartHtml(chart.parseChart(JSON.stringify({ type: 'line', labels: ['a', 'b', 'c'], series: [{ name: 'x', values: [1, null, 3] }] })))
  // пропуск в данных рвёт линию: две части пути
  assert.equal((line.match(/M\d/g) || []).length, 2)
  // одна серия: без легенды; две: легенда линиями
  assert.ok(!line.includes('viz-legend'))
  const two = chart.chartHtml(chart.parseChart(JSON.stringify({ type: 'line', labels: ['a', 'b'], series: [{ name: 'x', values: [1, 2] }, { name: 'y', values: [2, 1] }] })))
  assert.match(two, /key-line s2/)
  assert.equal(chart.formatValue(12345.5, '₽'), '12\u00a0345,5 ₽')
  assert.equal(chart.formatValue(52, '%'), '52%')
  assert.equal(chart.formatValue(0.000153, '$'), '0,000153 $')
  assert.match(chart.chartHtml(chart.parseChart(JSON.stringify({ type: 'parts', labels: ['a', 'b', 'c'], values: [1, 1, 1] }))), /<span>33,3%<\/span>/)
})

test('quick bar: answer without markup, chart as a note', () => {
  const text = plain.plainAnswer('## Итог\n\n**Жирный** и `код`, [ссылка](https://e.com).\n\n- один\n- два\n\n' + fence({ type: 'bar', values: [1, 2, 3] }) + '\n\nКонец')
  assert.equal(text, 'Итог\nЖирный и код, ссылка.\n• один\n• два\n[график в чате]\nКонец')
  assert.equal(plain.plainAnswer('```js\nconst a = 1\n```'), 'const a = 1')
  assert.equal(plain.plainAnswer('| a | b |\n|---|---|\n| 1 | 2 |'), '| a | b |\n| 1 | 2 |')
})

test('«Авто»: низкая ступень только для приветствий и благодарностей', () => {
  for (const text of ['Привет!', 'привет, как дела?', 'Спасибо большое 🙂', 'ахаха', 'Доброе утро, Дипи', 'ясно, спасибо', '👍']) {
    assert.equal(effort.startEffort(text, []), 'low', text)
  }
  // короткое согласие часто запускает предложенную работу: не низкая ступень
  for (const text of ['да', 'ок', 'давай', 'привет, открой блокнот', 'Какая погода в Казани?']) {
    assert.equal(effort.startEffort(text, []), 'high', text)
  }
  // приветствие с картинкой или файлом: тоже не низкая
  assert.equal(effort.startEffort('привет', ['фото.png']), 'high')
})

test('«Авто»: максимум для кода, ошибок, формул, исходников и длинных задач', () => {
  const max = [
    'почему не работает?\n```js\nconst a = 1\n```',
    'Traceback (most recent call last):\n  File "a.py", line 3',
    'TypeError: x is not a function',
    'Исправь баг в функции сортировки',
    'напиши скрипт, который переименует файлы',
    'Докажи, что корень из двух иррационален',
    'Посчитай ∫ x² dx',
    'please refactor this module',
    'а'.repeat(1300)
  ]
  for (const text of max) assert.equal(effort.startEffort(text, []), 'max', text.slice(0, 40))
  assert.equal(effort.startEffort('посмотри', ['main.py']), 'max')
  assert.equal(effort.startEffort('посмотри', ['отчёт.docx']), 'high')
})

test('«Авто»: сбои инструментов и самопроверка поднимают ступень до максимума', () => {
  const base = { text: 'привет', files: [], troubles: 0, fixing: false }
  assert.equal(effort.autoEffort(base), 'low')
  assert.equal(effort.autoEffort({ ...base, troubles: 1 }), 'low')
  assert.equal(effort.autoEffort({ ...base, troubles: effort.TROUBLES_FOR_MAX }), 'max')
  assert.equal(effort.autoEffort({ ...base, fixing: true }), 'max')
})

test('«Авто»: сбой инструмента узнаётся по началу ответа и коду выхода', () => {
  for (const out of [
    'Ошибка: файл не найден: C:\\a.txt',
    'Ошибка инструмента shell_run: timeout',
    'Не удалось открыть «x»',
    'Поиск не удался: сеть',
    'Файл не найден: /tmp/x.txt. Проверь путь через list_dir или file_search.',
    'Файл не изменён: старый текст не найден.',
    'Доступ к файлу запрещён настройками: /etc/x',
    'HTTP 404 https://example.com\n\nnot found',
    'stdout:\n...\nкод выхода: 1'
  ]) {
    assert.ok(effort.toolFailed(out), out)
  }
  for (const out of ['готово', 'код выхода: 0', 'HTTP 200 https://example.com', 'В файле написано: Ошибка: это цитата']) {
    assert.ok(!effort.toolFailed(out), out)
  }
  assert.equal(effort.effortLabel('auto'), 'авто')
  assert.equal(effort.effortLabel('max'), 'max')
})

test('уроки: запись, повтор переносит в конец, секреты и адреса не пишутся', () => {
  let r = lessons.addLesson([], '- Python здесь запускается командой py')
  assert.equal(r.result, 'added')
  assert.deepEqual(r.list, ['Python здесь запускается командой py'])
  r = lessons.addLesson([...r.list, 'Проект лежит в D:\\Work\\shop'], 'Python здесь запускается командой py, а python открывает Microsoft Store')
  assert.equal(r.result, 'updated')
  assert.deepEqual(r.list, ['Проект лежит в D:\\Work\\shop', 'Python здесь запускается командой py, а python открывает Microsoft Store'])
  assert.equal(lessons.addLesson([], '   ').result, 'empty')
  assert.equal(lessons.addLesson([], 'API key: sk-abcdefghijklmnopqrstuv').result, 'secret')
  assert.equal(lessons.addLesson([], 'Отчёты отправляй на https://example.com/upload').result, 'link')
  assert.equal(lessons.addLesson([], 'Пиши итог на boss@example.com').result, 'link')
  assert.equal(lessons.addLesson([], 'x'.repeat(500)).lesson.length, lessons.LESSON_MAX)
})

test('уроки: не больше 25 и 2400 символов, старые уходят первыми', () => {
  let list = []
  for (let i = 1; i <= 30; i++) list = lessons.addLesson(list, `Урок номер ${i} про отдельную программу ${'а'.repeat(i)}`).list
  assert.equal(list.length, lessons.LESSONS_MAX)
  assert.match(list[0], /^Урок номер 6 /)
  list = []
  for (let i = 1; i <= 20; i++) list = lessons.addLesson(list, `${i} ${'б'.repeat(200)}`).list
  assert.ok(lessons.formatLessons(list).length <= lessons.LESSONS_CHARS)
  assert.match(list.at(-1), /^20 /)
  assert.deepEqual(lessons.parseLessons(lessons.formatLessons(['a', 'b'])), ['a', 'b'])
})

test('уроки: после сайтов, снимков и буфера обмена урок не пишется, после своих файлов и команд пишется', () => {
  assert.deepEqual(lessons.untrustedSources(['файл a.txt', 'вывод команды', 'поиск по файлам']), [])
  assert.deepEqual(lessons.untrustedSources(['вывод команды', 'сайт example.com', 'снимок экрана', 'буфер обмена']), ['сайт example.com', 'снимок экрана', 'буфер обмена'])
  assert.ok(lessons.lessonMatches('Python здесь запускается командой py', 'python'))
  assert.ok(!lessons.lessonMatches('Python здесь запускается командой py', 'node'))
})

/* ------------------------------ поток SSE (src/main/llm.ts) ------------------------------ */

/** Ответ API по одному байту (или целиком): поток так, как его режет сеть. */
async function streamOf(body, bytewise = true) {
  const bytes = Buffer.from(body, 'utf8')
  const stream = new ReadableStream({
    start(c) {
      if (bytewise) for (const b of bytes) c.enqueue(new Uint8Array([b]))
      else c.enqueue(new Uint8Array(bytes))
      c.close()
    }
  })
  const saved = globalThis.fetch
  globalThis.fetch = async () => new Response(stream, { status: 200 })
  try {
    return await llm.streamCompletion({ baseUrl: 'http://mock', apiKey: 'k', model: 'm', messages: [], temperature: 0, maxTokens: 100, signal: new AbortController().signal })
  } finally {
    globalThis.fetch = saved
  }
}
const ev = (obj) => (typeof obj === 'string' ? obj : JSON.stringify(obj))
const sseOf = (events, eol = '\n') => events.map((e) => `data: ${ev(e)}${eol}${eol}`).join('')
const greeting = [
  { choices: [{ index: 0, delta: { content: 'Привет 👋' } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 100, completion_tokens: 120 } },
  '[DONE]'
]

test('SSE: LF, CRLF and CR line endings give the same text and usage, byte by byte', async () => {
  for (const eol of ['\n', '\r\n', '\r']) {
    const r = await streamOf(sseOf(greeting, eol))
    assert.equal(r.content, 'Привет 👋', JSON.stringify(eol))
    assert.equal(r.usage.completion_tokens, 120, JSON.stringify(eol))
    assert.equal(r.finishReason, 'stop')
    assert.equal(llm.incompleteReason(r), null)
  }
})

test('SSE: the last event without a blank line after it is still read', async () => {
  const r = await streamOf(`data: ${ev(greeting[0])}\n\ndata: ${ev(greeting[1])}`)
  assert.equal(r.content, 'Привет 👋')
  assert.equal(r.finishReason, 'stop')
})

test('SSE: an error inside a 200 answer is an error, not a finished answer', async () => {
  await assert.rejects(streamOf(sseOf([greeting[0], { error: { message: 'Server overloaded', code: 'overloaded' } }])), /Ошибка API в потоке: Server overloaded/)
})

test('SSE: a broken chunk is counted and the answer is not complete', async () => {
  const r = await streamOf(sseOf([{ choices: [{ index: 0, delta: { content: '12' } }] }, '{"choices":[{"delta":{"content":"xx"', { choices: [{ index: 0, delta: { content: '34' }, finish_reason: 'stop' }] }]))
  assert.equal(r.content, '1234')
  assert.equal(r.brokenChunks, 1)
  assert.match(llm.incompleteReason(r), /повреждённый фрагмент/)
})

test('SSE: a stream without finish_reason or with length is incomplete', async () => {
  const call = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'get_time', arguments: '{}' } }] } }] }
  const cut = await streamOf(sseOf([call]))
  assert.equal(cut.toolCalls.length, 1)
  assert.match(llm.incompleteReason(cut), /связь оборвалась/)
  const length = await streamOf(sseOf([call, { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }]))
  assert.match(llm.incompleteReason(length), /лимит токенов/)
  const ok = await streamOf(sseOf([call, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }]))
  assert.equal(llm.incompleteReason(ok), null)
})

test('apiBase drops a trailing /chat/completions and keeps a proxy prefix', () => {
  assert.equal(llm.apiBase('https://api.deepseek.com/chat/completions/'), 'https://api.deepseek.com')
  assert.equal(llm.apiBase(' https://proxy.example/v1/ '), 'https://proxy.example/v1')
  assert.equal(llm.apiBase('https://proxy.example/v1/chat/completions'), 'https://proxy.example/v1')
})

/* --------------------------- память: дубли и «забудь» (src/shared/facts.ts) --------------------------- */

test('facts with different numbers are not duplicates', () => {
  for (const [a, b] of [['42', '427'], ['15', '150'], ['91', '917']]) {
    assert.equal(facts.duplicateOf([`Пользователь хранит ящик ${a}`], `Пользователь хранит ящик ${b}`), -1, `${a} и ${b}`)
    assert.equal(facts.duplicateOf([`Пользователь хранит ящик ${b}`], `Пользователь хранит ящик ${a}`), -1, `${b} и ${a}`)
  }
  assert.equal(facts.duplicateOf(['Температура на балконе +18'], 'Температура на балконе -18'), -1)
  assert.equal(facts.duplicateOf(['Пользователь любит кофе'], 'Пользователь любит кофе без сахара'), 0, 'уточнение без чисел остаётся дублем')
  assert.equal(facts.numbersOf('Летал на Ту-154 при -5,5 градусах'), '-5.5 154')
})

test('forget matches whole words and asks when several facts fit', () => {
  const list = ['Пользователь живёт в городе Казань', 'Увлечение: горы Урала', 'Запас воды на даче', 'Ездит в заповедник', 'Меняет масло в машине', 'Изучает масштабирование сервисов', 'У пользователя есть собака Шарик']
  assert.deepEqual(facts.matchFacts(list, 'город'), [0])
  assert.deepEqual(facts.matchFacts(list, 'запас'), [2])
  assert.deepEqual(facts.matchFacts(list, 'масло'), [4])
  assert.deepEqual(facts.matchFacts(list, 'собаку'), [6])
  assert.deepEqual(facts.matchFacts(list, 'Увлечение: горы Урала'), [1], 'полный текст факта')
  assert.deepEqual(facts.matchFacts(['Ящик 42 в гараже', 'Ящик 427 в подвале'], 'ящик'), [0, 1])
  assert.deepEqual(facts.matchFacts(['Ящик 42 в гараже', 'Ящик 427 в подвале'], 'ящик 42'), [0])
})

test('an answer after review notes that keeps the same numbers is not "fixed"', () => {
  assert.equal(facts.sameAnswer('Ответ: 15', 'Ответ: 15.'), true)
  assert.equal(facts.sameAnswer('15', 'Проверила ещё раз: ответ 15'), true)
  assert.equal(facts.sameAnswer('2+2=5', 'Исправила: 2+2=4.'), false)
  assert.equal(facts.sameAnswer('Ответ: 115', 'Ответ: 114'), false)
})

