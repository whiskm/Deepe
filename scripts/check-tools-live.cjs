// Run after building, with: DEEPE_FAKE_HELPER=scripts/fake-input-helper.js pnpm exec electron scripts/check-tools-live.cjs
// Инструменты Дипи в настоящем Electron: модель (scripts/mock-deepseek.js) вызывает инструменты, поддельный helper
// ввода отвечает за Windows. Проверяется: «Не спрашивать» без карточек и для Пилот+, снимок с сеткой и увеличение,
// проверка координат кликов, снимок окна по заголовку, флаг «UIA бесполезен», filter, offset и скрытые контейнеры у window_elements,
// клик по номеру с повторным поиском элемента и отказ при двойниках, перетаскивание ui_drag, текст экрана распознаванием (screen_text,
// поддельный движок scripts/fake-ocr.js) с точками для ui_click,
// клавиши по именам, ввод с Enter, прокрутка в точке, буфер обмена, wait, open, read_file по строкам, edit_file,
// file_search в отдельном потоке (с зависшим выражением), фоновая команда shell_run и shell_job,
// одновременные чтения одним ответом, защита от циклов и остаток шагов. DEEPE_SHOTS=<папка>: сохранить снимки, которые видела модель.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const http = require('node:http')
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow, clipboard } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-tools-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8798
const helperLog = join(profile, 'helper.log')
process.env.FAKE_HELPER_LOG = helperLog
if (!process.env.DEEPE_FAKE_HELPER) process.env.DEEPE_FAKE_HELPER = join(root, 'scripts', 'fake-input-helper.js')
const ocrLog = join(profile, 'ocr.log')
process.env.DEEPE_FAKE_OCR = join(root, 'scripts', 'fake-ocr.js')
process.env.FAKE_OCR_LOG = ocrLog
// весь экран вдвое крупнее 1000 px: движок отвечает «слишком большая картинка», screen_text распознаёт мельче
process.env.FAKE_OCR_MAX = '1000'
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.confirmations': 'never', 'agent.shellMode': 'full', 'agent.maxSteps': 20, 'agent.allowedDirs': join(profile, 'work'),
    'vision.keepScreenshots': 20, 'character.reactToMessages': false
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

// пробный плагин с разрешением remote: через него проверка шлёт сообщения и читает чат, как телефон
const driverId = 'test.driver'
const driverDir = join(profile, 'plugins', driverId)
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: driverId, name: 'Проба', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')

// Пилот+ из каталога, как после установки
const pilotDir = join(profile, 'plugins', 'pilot.plus')
mkdirSync(pilotDir, { recursive: true })
const pilotZip = readdirSync(join(root, 'plugins', 'packages')).find((f) => f.startsWith('pilot.plus-'))
execFileSync('unzip', ['-o', '-q', join(root, 'plugins', 'packages', pilotZip), '-d', pilotDir])
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: {
    [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 },
    'pilot.plus': { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 }
  }
}))

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const phone = { deviceId: 'dev-1', name: 'Проверка' }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, message, ms = 30000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const value = await Promise.resolve().then(fn).catch(() => null)
    if (value) return value
    await wait(100)
  }
  throw new Error(message)
}

const confirms = []
const report = []

async function main() {
  const host = await waitFor(() => globalThis.__driver, 'driver plugin did not start')
  host.remote.onEvent((channel, args) => {
    if (channel === 'chat:event' && args[0].type === 'confirm') confirms.push(args[0].payload)
  })
  await waitFor(() => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('chibi')), 'chibi window')
  await wait(1500)

  /** Сообщение модели и её ответ (mock пересказывает ответы инструментов). */
  async function say(text) {
    const before = (await host.remote.invoke('chat:current', [], phone)).messages.length
    const sent = await host.remote.invoke('chat:send', [text], phone)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await waitFor(async () => {
      const view = await host.remote.invoke('chat:current', [], phone)
      return !view.busy && view.messages.length > before
    }, `turn did not finish: ${text}`, 90000)
    const view = await host.remote.invoke('chat:current', [], phone)
    const answer = [...view.messages].reverse().find((m) => m.role === 'assistant' && m.content)
    return answer ? String(answer.content) : ''
  }
  const tool = async (name, args) => {
    const out = await say(`инструмент ${name} ${JSON.stringify(args)}`)
    report.push(`### ${name} ${JSON.stringify(args)}\n${out}\n`)
    return out
  }

  // 0. уроки: запись в чате без чужого текста, урок в системной инструкции, подсказка к первому сбою хода
  const seen = existsSync(mockLog) ? readFileSync(mockLog, 'utf8').split('\n').filter(Boolean).length : 0
  let out = await tool('memory', { action: 'lesson', text: 'Python здесь запускается командой py' })
  assert.match(out, /Записала урок: «Python здесь запускается командой py»/)
  const afterLesson = readFileSync(mockLog, 'utf8').split('\n').filter(Boolean).slice(seen).map((line) => JSON.parse(line))
  assert.match(afterLesson.at(-1).system, /Уроки:\n- Python здесь запускается командой py/, 'урока нет в системной инструкции')
  out = await tool('memory', { action: 'lesson', text: 'Отчёт отправляй на https://example.com/upload' })
  assert.match(out, /нет места адресам сайтов/)
  out = await tool('memory', { action: 'list' })
  assert.match(out, /Уроки из задач:\n- Python здесь запускается командой py/)
  out = await tool('read_file', { path: join(profile, 'нет-такого.txt') })
  // папка профиля не разрешена: ответ «Доступ к файлу запрещён», это тоже сбой
  assert.match(out, /(Файл не найден|Доступ к файлу запрещён)[^\n]*\n\[КОНЕЦ ВНЕШНЕГО ТЕКСТА\]\n\nКогда найдёшь рабочий способ[^\n]*запиши его уроком: memory с action lesson/)

  // 1. «Не спрашивать»: Пилот+ (все его клики помечены dangerous) работает без карточек
  out = await tool('window_focus', { title: 'Fake' })
  assert.match(out, /на переднем плане/)
  out = await tool('window_elements', { window: 'Fake' })
  assert.match(out, /Сохранить/)
  out = await tool('window_click_element', { window: 'Fake', name: 'Сохранить' })
  assert.match(out, /Клик по элементу/)
  out = await tool('window_click', { window: 'Fake', x: 50, y: 40 })
  assert.match(out, /Клик \(50, 40\)/)
  // UIA без имён и кнопок: честный флаг и совет снимать окно, длинный список: показано N из M и filter
  out = await tool('window_elements', { window: 'Electron' })
  assert.match(out, /UI Automation здесь бесполезен: в окне «Fake window» 12 элементов \(Window, Group, Pane\)/)
  assert.match(out, /screen_capture с title «Electron»/)
  out = await tool('window_elements', { window: 'Many' })
  assert.match(out, /показано 100 из 151/)
  assert.match(out, /Дальше: window_elements с offset 100, или сузь список параметром filter/)
  out = await tool('window_elements', { window: 'Many', offset: 100 })
  assert.match(out, /показано 51 из 151, с 101-го/)
  assert.match(out, /\n101\. Button «Кнопка 101»/)
  assert.doesNotMatch(out, /Дальше/)
  out = await tool('window_elements', { window: 'Many', offset: 400 })
  assert.match(out, /offset 400 за его концом/)
  // безымянные Pane, Group, Custom и пустой Text скрыты, именованные кнопки и поля первыми
  out = await tool('window_elements', { window: 'Mixed' })
  assert.match(out, /\(5, координаты/)
  assert.match(out, /Скрыто безымянных контейнеров \(Pane, Group и похожих\): 4/)
  assert.match(out, /\n1\. Button «ОК».*\n2\. CheckBox «Запомнить».*\n3\. Window «Mixed dialog».*\n4\. Text «Подпись».*\n5\. Edit \(/s)
  out = await tool('window_elements', { window: 'Mixed', filter: 'pane' })
  assert.match(out, /\(2, filter «pane»/)
  // клик по номеру: элемент ищется заново, двойники по имени и типу не нажимаются наугад
  out = await tool('window_click_element', { window: 'Dupes', name: 'Сохранить' })
  assert.match(out, /под имя «Сохранить» подходят 2 элемента, helper нажал бы первый попавшийся\. Клик не выполнен/)
  assert.match(out, /\n1\. Button «Сохранить» \(10, 20, 80×24\)\n2\. MenuItem «Сохранить» \(10, 160, 120×24\)/)
  out = await tool('window_click_element', { index: 2 })
  assert.match(out, /^№2 MenuItem «Сохранить»: Клик \(70, 172\) в окне/m)
  out = await tool('window_click_element', { window: 'Dupes', type: 'Button' })
  assert.match(out, /под тип «Button» подходят 2 элемента/)
  out = await tool('window_elements', { window: 'Dupes' })
  assert.match(out, /\n3\. Button «Отмена» \(100, 60, 80×24\)/)
  out = await tool('window_click_element', { index: 3 })
  assert.match(out, /№3 Button «Отмена»: Клик по элементу «Отмена»/)
  assert.doesNotMatch(out, /Внимание/)
  out = await tool('window_click_element', { index: 5 })
  assert.match(out, /№5 Edit: Клик \(110, 122\) в окне/)
  out = await tool('window_click_element', { index: 9 })
  assert.match(out, /В последнем списке 5 элементов, номера 9 в нём нет/)
  // перетаскивание: номера ищутся в окне заново, координаты от угла клиентской области, helper получает точки экрана
  out = await tool('window_drag', { from_index: 3, to_index: 5 })
  assert.match(out, /^№3 Button «Отмена» в №5 Edit: Перетаскивание \(140, 72\) в \(110, 122\) в окне «Fake window»: ввод доставлен/m)
  assert.match(out, /Начальная точка не изменилась, конечная не изменилась/)
  out = await tool('window_drag', { from_index: 3, to_index: 9 })
  assert.match(out, /номера 9 в нём нет/)
  out = await tool('window_drag', { window: 'Fake', from_x: 20, from_y: 20, to_x: 200, to_y: 100, button: 'right' })
  assert.match(out, /^Перетаскивание \(20, 20\) в \(200, 100\) в окне «Fake window»: ввод доставлен/m)
  out = await tool('window_drag', { window: 'Fake', from_x: 20, from_y: 20, to_x: 21, to_y: 20 })
  assert.match(out, /точки совпадают/)
  out = await tool('window_drag', { window: 'Fake', from_x: 20, to_x: 200, to_y: 100 })
  assert.match(out, /Нужна точка from/)
  assert.match(readFileSync(helperLog, 'utf8'), /drag 150 112 120 162 left\n[^]*drag 30 60 210 140 right\n/)
  out = await tool('window_elements', { window: 'Shifty' })
  assert.match(out, /\n2\. Button «Исчезающая»/)
  out = await tool('window_click_element', { index: 2 })
  assert.match(out, /Элемента №2 Button «Исчезающая» больше нет в окне/)
  await tool('window_elements', { window: 'Shifty' })
  out = await tool('window_click_element', { index: 1 })
  assert.match(out, /Элемент №1 Button «Плывущая» сместился на 30 px с момента списка/)
  out = await tool('window_elements', { window: 'Many', filter: 'кнопка 14' })
  assert.match(out, /\(11, filter «кнопка 14»/)
  assert.match(out, /«Кнопка 149»/)
  out = await tool('window_elements', { window: 'Many', filter: 'Слайдер' })
  assert.match(out, /нет элементов, где имя или тип содержит «слайдер» \(всего элементов 151\)/)
  assert.equal(confirms.length, 0, `cards with «Не спрашивать»: ${JSON.stringify(confirms)}`)

  // 2. клик без снимка не уходит вслепую
  out = await tool('ui_click', { x: 200, y: 200 })
  assert.match(out, /Сначала сделай screen_capture/)

  // 2a. текст экрана распознаванием: точки надписей в пикселях снимка, ui_click принимает их без screen_capture
  out = await tool('screen_text', {})
  const textSize = /Текст экрана (\d+)×(\d+), распознано 3 строки, язык ru-RU/.exec(out)
  assert.ok(textSize, out)
  assert.match(out, /ВНЕШНИЙ ТЕКСТ · текст экрана/)
  // у каждой надписи точка и размер в пикселях снимка: поле ввода широкое, подписи узкие
  assert.match(out, /\(\d+, \d+\) \d+×\d+ Файл \| \(\d+, \d+\) \d+×\d+ Правка\n/)
  const [TW, TH] = [Number(textSize[1]), Number(textSize[2])]
  let sizes = readFileSync(ocrLog, 'utf8').trim().split('\n')
  assert.equal(sizes.length, 2, sizes.join('; '))
  assert.ok(Math.max(...sizes[1].split(' ')[0].split('x').map(Number)) <= 1000, sizes.join('; '))
  out = await tool('screen_text', { find: 'сохранить' })
  // точка: центр найденного слова, а не всей строки
  const hit = /1\. \((\d+), (\d+)\) \d+×\d+ «Сохранить» в строке «Сохранить изменения\?»/.exec(out)
  assert.ok(hit, out)
  assert.ok(Math.abs(Number(hit[1]) - TW * 0.445) <= 2 && Math.abs(Number(hit[2]) - TH * 0.495) <= 2, out)
  out = await tool('ui_click', { x: Number(hit[1]), y: Number(hit[2]) })
  assert.match(out, /ввод доставлен/)
  out = await tool('screen_text', { find: 'елка' })
  assert.match(out, /«Ёлка» в строке «Ёлка»/)
  out = await tool('screen_text', { find: 'Отмена' })
  assert.match(out, /«Отмена» в тексте экрана \d+×\d+ не нашлось/)
  assert.match(out, /Сохранить изменения\?/)
  // одно окно: область окна «Fake window» (10, 10)…(410, 310), координаты всё равно в пикселях всего экрана
  out = await tool('screen_text', { title: 'Fake', find: 'правка' })
  assert.match(out, /в тексте окна «Fake window» \(область экрана от \(10, 10\) до \(410, 310\)\)/)
  assert.match(out, /1\. \(70, 18\) \d+×\d+ «Правка» в строке «Файл Правка»/)
  assert.match(out, /ВНЕШНИЙ ТЕКСТ · текст окна «Fake»/)
  sizes = readFileSync(ocrLog, 'utf8').trim().split('\n')
  assert.equal(sizes[sizes.length - 1], '800x600 -')
  out = await tool('screen_text', { lang: 'en' })
  assert.match(out, /язык en-US/)
  out = await tool('screen_text', { lang: 'de' })
  assert.match(out, /Для этого языка распознавания в Windows нет\. Установлены: ru-RU, en-US/)
  out = await tool('screen_text', { lang: 'ru;calc' })
  assert.match(out, /не подходит/)

  // 3. снимок с сеткой, проверка координат, увеличение
  out = await tool('screen_capture', {})
  assert.match(out, /сетка/)
  const size = /готов \((\d+)×(\d+)\)/.exec(out)
  assert.ok(size, out)
  const [W, H] = [Number(size[1]), Number(size[2])]
  out = await tool('ui_click', { x: W + 50, y: 10 })
  assert.match(out, /вне снимка/)
  out = await tool('ui_click', { x: Math.round(W / 2), y: Math.round(H / 2) })
  assert.match(out, /ввод доставлен/)
  out = await tool('screen_capture', { zoom_x: 300, zoom_y: 200 })
  assert.match(out, /Увеличенный фрагмент/)
  assert.match(out, /координаты полного снимка/)
  // под xvfb чужих окон нет: снимок окна честно сообщает, что снят весь экран, и по нему можно кликать
  const windowShot = await tool('screen_capture', { target: 'window' })
  out = await tool('ui_click', { x: 10, y: 10 })
  if (/Снимок активного окна/.test(windowShot)) assert.match(out, /Последний снимок был только окна/)
  else {
    assert.match(windowShot, /Активное окно снять не вышло/)
    assert.match(out, /ввод доставлен/)
  }
  await tool('screen_capture', { grid: false })
  // снимок одного окна по заголовку: фрагмент экрана, сетка в координатах экрана, по нему можно кликать
  out = await tool('screen_capture', { title: 'Fake' })
  assert.match(out, /Снимок окна «Fake window» готов: область экрана от \(10, 10\) до \(410, 310\)/)
  assert.match(out, /координаты всего экрана/)
  out = await tool('ui_click', { x: 200, y: 150 })
  assert.match(out, /ввод доставлен/)
  // перетаскивание по точкам того же снимка: helper получает обе точки, ответ про начальную и конечную точку
  out = await tool('ui_drag', { from_x: 60, from_y: 60, to_x: 300, to_y: 200 })
  assert.match(out, /Перетаскивание \(60, 60\) в \(300, 200\): ввод доставлен/)
  assert.match(out, /Начальная точка не изменилась, конечная не изменилась/)
  assert.match(out, /Видимой реакции нет/)
  out = await tool('ui_drag', { from_x: 60, from_y: 60, to_x: 61, to_y: 60 })
  assert.match(out, /совпадают/)
  out = await tool('ui_drag', { from_x: 60, from_y: 60, to_x: 100000, to_y: 60 })
  assert.match(out, /вне снимка/)
  assert.match(readFileSync(helperLog, 'utf8'), /drag 60 60 300 200 left\n/)

  // 4. клавиши по именам, повтор, ввод с Enter, прокрутка в точке
  out = await tool('ui_key', { key: 'ctrl+c' })
  assert.match(out, /Клавиша ctrl\+c: ввод доставлен/)
  out = await tool('ui_key', { key: 'down', repeat: 3 })
  assert.match(out, /×3/)
  out = await tool('ui_key', { key: 'ctrl+бла' })
  assert.match(out, /Не знаю клавишу/)
  out = await tool('ui_type', { text: 'привет', enter: true })
  assert.match(out, /Enter после текста/)
  out = await tool('ui_scroll', { clicks: -3, x: 100, y: 100 })
  assert.match(out, /Прокрутка вниз на 3 щелчка/)
  const helperCommands = readFileSync(helperLog, 'utf8')
  assert.match(helperCommands, /key 67 ctrl/)
  assert.match(helperCommands, /scroll -360/)

  // 5. буфер обмена, ожидание, открытие
  out = await tool('clipboard', { action: 'write', text: 'проверка буфера' })
  assert.match(out, /15 символов/)
  assert.equal(await clipboard.readText(), 'проверка буфера')
  out = await tool('clipboard', { action: 'read' })
  assert.match(out, /проверка буфера/)
  const waited = Date.now()
  out = await tool('wait', { seconds: 1 })
  assert.match(out, /Подождала 1 с/)
  assert.ok(Date.now() - waited >= 1000)
  out = await tool('open', { target: '/нет/такого/файла.txt' })
  assert.match(out, /Нет такого файла/)
  out = await tool('open', { target: 'notepad & calc' })
  assert.match(out, /без кавычек и знаков/)

  // 6. защита от циклов: пятый одинаковый клик без реакции не выполняется
  out = await say(`повтори 5 раз ui_click ${JSON.stringify({ x: 400, y: 300, force: true })}`)
  report.push(`### повтор 5 раз ui_click\n${out}\n`)
  assert.match(out, /Ты уже 3 раза вызвала ui_click/)
  assert.match(out, /5-й одинаковый вызов ui_click/)
  const clicks = readFileSync(helperLog, 'utf8').split('\n').filter((l) => / click /.test(` ${l} `)).length
  assert.ok(clicks >= 4, `clicks reached the helper: ${clicks}`)

  // 7. снимки подряд без действий
  out = await say('повтори 6 раз screen_capture {"if_changed":true}')
  report.push(`### повтор 6 раз screen_capture\n${out}\n`)
  assert.match(out, /3-й просмотр подряд/)
  assert.match(out, /6-й просмотр подряд/)

  // 8. остаток шагов: за ответ до лимита модель просят отчитаться, и у неё остаётся этот ответ
  out = await say('повтори 30 раз clipboard {"action":"read"}')
  report.push(`### повтор 30 раз clipboard read (лимит 20 шагов)\n${out.slice(-900)}\n`)
  assert.match(out, /5-й одинаковый вызов clipboard/)
  assert.match(out, /До лимита шагов осталось 2 ответа/)
  assert.match(out, /Остался один ответ до лимита шагов/)

  // 9. файлы по строкам, точная правка, поиск в потоке, фоновая команда
  const work = join(profile, 'work')
  mkdirSync(work, { recursive: true })
  const notes = join(work, 'notes.txt')
  writeFileSync(notes, Array.from({ length: 50 }, (_, i) => `строка ${i + 1}`).join('\r\n') + '\r\n')
  out = await tool('read_file', { path: notes, offset: 10, limit: 3 })
  assert.match(out, /строки 10-12 из 50/)
  assert.match(out, /10\tстрока 10\n11\tстрока 11\n12\tстрока 12/)
  out = await tool('edit_file', { path: notes, old_text: 'строка 11', new_text: 'строка одиннадцать' })
  assert.match(out, /1 замена \(строка 11\), UTF-8, переводы строк CRLF/)
  assert.match(readFileSync(notes, 'utf8'), /\r\nстрока одиннадцать\r\nстрока 12\r\n/)
  out = await tool('edit_file', { path: notes, old_text: 'строка 1', new_text: 'x' })
  assert.match(out, /Файл не изменён\. Фрагмент встречается/)
  out = await tool('file_search', { path: work, text: 'одиннадцать' })
  assert.match(out, /notes\.txt\n {2}11:строка одиннадцать/)
  // тяжёлое регулярное выражение зависает в потоке поиска: поток завершается, Дипи отвечает дальше
  writeFileSync(join(work, 'slow.txt'), `${'a'.repeat(40)}!\n`)
  out = await tool('file_search', { path: work, text: '(a+)+$', regex: true, name: 'slow.txt' })
  assert.match(out, /Поиск не уложился в 20 с/)
  out = await tool('shell_run', { command: `node -e "console.log('dev ready');setTimeout(()=>{},60000)"`, background: true })
  assert.match(out, /Запущено в фоне\. №1 /)
  assert.match(out, /dev ready/)
  out = await tool('shell_job', { action: 'list' })
  assert.match(out, /№1 .*работает/)
  out = await tool('shell_job', { action: 'stop', id: 1 })
  assert.match(out, /№1 .*остановлена/)

  // 10. чтения одним ответом идут одновременно, ответы в порядке вызовов; повтор того же вызова ждёт первый
  // сервер отвечает тем дольше, чем раньше страница в ответе модели: готовность идёт в обратном порядке
  const slow = { '/a': 1500, '/b': 1000, '/c': 500 }
  const arrivals = []
  const pages = http.createServer((req, res) => {
    arrivals.push({ url: req.url, at: Date.now() })
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`страница ${req.url}`)
    }, slow[req.url] ?? 0)
  })
  await new Promise((done) => pages.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${pages.address().port}`
  const reads = [
    { $tool: 'web_fetch', url: `${base}/a` },
    { $tool: 'web_fetch', url: `${base}/b` },
    { $tool: 'read_file', path: notes, offset: 1, limit: 1 },
    { $tool: 'web_fetch', url: `${base}/c` }
  ]
  out = await say(`набор ${JSON.stringify(reads)}`)
  // по очереди запросы пришли бы с разрывом 1,5 и 1 с; одновременно приходят почти вместе
  const spread = Math.max(...arrivals.map((a) => a.at)) - Math.min(...arrivals.map((a) => a.at))
  report.push(`### набор: 3 страницы и файл одним ответом (запросы за ${spread} мс)\n${out}\n`)
  assert.deepEqual(arrivals.map((a) => a.url).sort(), ['/a', '/b', '/c'])
  assert.ok(spread < 500, `reads in one answer ran one by one: requests ${spread} ms apart`)
  const order = ['страница /a', 'страница /b', '1\tстрока 1', 'страница /c'].map((text) => out.indexOf(text))
  assert.ok(order.every((at) => at >= 0), `a read answer is missing: ${order}`)
  assert.deepEqual([...order].sort((x, y) => x - y), order, 'answers are not in the order of the calls')
  // одинаковые вызовы в одном ответе: второй ждёт первый (защита от циклов видит оба)
  arrivals.length = 0
  out = await say(`набор ${JSON.stringify([{ $tool: 'web_fetch', url: `${base}/b` }, { $tool: 'web_fetch', url: `${base}/b` }])}`)
  const gap = arrivals.length === 2 ? arrivals[1].at - arrivals[0].at : -1
  report.push(`### набор: одна страница дважды (второй запрос через ${gap} мс)\n${out}\n`)
  assert.ok(gap >= 1000, `the same call twice ran at once: ${gap} ms`)
  pages.close()

  // снимки, которые видела модель
  const shotsDir = join(profile, 'screenshots')
  const target = process.env.DEEPE_SHOTS
  if (target && existsSync(shotsDir)) {
    mkdirSync(target, { recursive: true })
    for (const f of readdirSync(shotsDir)) copyFileSync(join(shotsDir, f), join(target, f))
    writeFileSync(join(target, 'report.md'), report.join('\n'))
  }
  assert.equal(confirms.length, 0, `cards with «Не спрашивать»: ${JSON.stringify(confirms)}`)
  // урок после буфера обмена и снимков этого чата не пишется: его мог подсказать чужой текст
  out = await tool('memory', { action: 'lesson', text: 'Окна здесь лучше закрывать по Alt+F4' })
  assert.match(out, /Урок не записан: в этом чате есть чужой текст \(данные плагина window_focus/)
  assert.doesNotMatch(await tool('memory', { action: 'list' }), /Alt\+F4/)
  // «Поиск в интернете: Авто» с Base URL заглушки: бесплатный поиск, глубокого поиска DeepSeek в инструментах нет
  const requests = readFileSync(mockLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const withTools = requests.filter((e) => e.role === 'chat' && e.tools.length > 0)
  assert.ok(withTools.length > 0 && withTools.every((e) => !e.tools.includes('deep_research')), 'deep_research offered without DeepSeek')
  assert.equal(requests.filter((e) => e.role === 'web-search' || e.role === 'web-fetch').length, 0, 'Search or Fetch API used without DeepSeek')
  console.log('check-tools-live: ok')
}

app.whenReady().then(() => main()).then(() => app.exit(0), (err) => {
  console.error(err)
  const target = process.env.DEEPE_SHOTS
  if (target) {
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'report.md'), report.join('\n'))
  }
  app.exit(1)
})
