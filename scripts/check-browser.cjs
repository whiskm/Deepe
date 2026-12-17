// Run after building, with: DEEPE_BROWSER=<путь к chrome> DEEPE_BROWSER_HEADLESS=1 pnpm exec electron scripts/check-browser.cjs
// Браузер Дипи (инструмент browser) в настоящем Electron: модель (scripts/mock-deepseek.js) вызывает browser,
// Chrome без окна открывает страницы локального сервера. Проверяется: открытие и список элементов с номерами,
// отказ для file:, перекрытие баннером и клик по кнопке в нём, флажок под подписью, теневой DOM, фрейм своего сайта,
// ввод с настоящими событиями input, поле contenteditable, пароль без показа, Enter и переход, select,
// окно confirm и ответ на него, перерисованный элемент ищется заново, двойники не нажимаются,
// подгрузка при прокрутке, новая вкладка, tabs, switch, close, back, поиск по тексту, снимок и клик по точке,
// перетаскивание (HTML5 на текст колонки, ползунок мышью, цель за краем окна, неоднозначный текст),
// скачивание, «Видимой реакции нет», внешний текст, без карточек при «Только для опасных», закрытие браузера при выходе.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-browser-'))
const MOCK_PORT = 8807
const SITE_PORT = 8808
const SITE = `http://127.0.0.1:${SITE_PORT}`
const downloads = join(profile, 'downloads')
mkdirSync(downloads, { recursive: true })
if (!process.env.DEEPE_BROWSER) {
  const found = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'].find((p) => existsSync(p))
  if (found) process.env.DEEPE_BROWSER = found
}
if (!process.env.DEEPE_BROWSER_HEADLESS) process.env.DEEPE_BROWSER_HEADLESS = '1'
app.setAppPath(root)
app.setPath('userData', profile)
app.setPath('downloads', downloads)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    // браузер безопасен: при «Только для опасных» карточек нет
    'agent.confirmations': 'dangerous', 'agent.maxSteps': 60, 'character.reactToMessages': false
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

const driverId = 'test.driver'
const driverDir = join(profile, 'plugins', driverId)
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: driverId, name: 'Проба', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: { [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
}))

/* ------------------------------ тестовый сайт ------------------------------ */

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`
const PAGES = {
  '/': page('Главная', `
    <style>
      #cover { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 10 }
      #cover .box { background: #fff; margin: 40px; padding: 10px }
      .fake input { opacity: 0; position: absolute; width: 1px; height: 1px }
    </style>
    <h1>Главная страница</h1>
    <p>Секретное слово: ананас. Второе слово: ананасовый сок.</p>
    <a href="/form">Форма</a>
    <a href="/popup" target="_blank">Новая вкладка</a>
    <a href="/file.txt">Скачать файл</a>
    <a href="/long">Длинная</a>
    <button id="under">Под баннером</button>
    <label class="fake"><input type="checkbox" id="remember"> Запомнить меня</label>
    <div id="host"></div>
    <iframe src="/frame" title="Свой фрейм" width="320" height="60"></iframe>
    <div contenteditable="true" aria-label="Заметка" style="min-height: 20px; border: 1px solid #999"></div>
    <select id="city" aria-label="Город"><option>Москва</option><option>Казань</option><option>Самара</option></select>
    <button id="del">Удалить</button>
    <button id="later">Перерисовать позже</button>
    <button id="twins">Удвоить позже</button>
    <button id="idle">Ничего не делать</button>
    <span id="slot"><button class="target">Цель</button></span>
    <input id="ctl" placeholder="Контролируемое">
    <p id="state">Состояние: пусто</p>
    <p id="log">Лог пуст</p>
    <div id="cover"><div class="box">Мы используем cookies <button id="accept">Принять</button></div></div>
    <script>
      const log = (t) => { document.getElementById('log').textContent = t }
      document.getElementById('under').onclick = () => log('Нажата кнопка под баннером')
      document.getElementById('accept').onclick = () => document.getElementById('cover').remove()
      document.getElementById('remember').onchange = (e) => log('Флажок: ' + e.target.checked)
      const shadow = document.getElementById('host').attachShadow({ mode: 'open' })
      shadow.innerHTML = '<button>Теневая кнопка</button>'
      shadow.querySelector('button').onclick = () => log('Нажата теневая кнопка')
      document.getElementById('city').onchange = (e) => log('Город: ' + e.target.value)
      document.getElementById('del').onclick = () => log(confirm('Удалить запись?') ? 'Удалено' : 'Отменено')
      document.getElementById('idle').onclick = () => {}
      const bind = () => document.querySelectorAll('#slot .target').forEach((b) => { b.onclick = () => log('Цель нажата') })
      bind()
      document.getElementById('later').onclick = () => setTimeout(() => { document.getElementById('slot').innerHTML = '<button class="target">Цель</button>'; bind() }, 1200)
      document.getElementById('twins').onclick = () => setTimeout(() => { document.getElementById('slot').innerHTML = '<button class="target">Цель</button><button class="target">Цель</button>'; bind() }, 1200)
      document.getElementById('ctl').addEventListener('input', (e) => { document.getElementById('state').textContent = 'Состояние: ' + e.target.value })
    </script>`),
  '/frame': page('Фрейм', `<button onclick="parent.document.getElementById('log').textContent = 'Нажата кнопка во фрейме'">Кнопка во фрейме</button>`),
  '/form': page('Форма', `
    <form action="/search" method="get"><input name="q" aria-label="Запрос"><button>Найти</button></form>
    <textarea aria-label="Отзыв"></textarea>
    <input type="password" aria-label="Пароль">`),
  '/popup': page('Всплывающая', '<p>Это новая вкладка</p>'),
  // доска: карточки переносятся HTML5 (draggable, dataTransfer), ползунок двигается событиями мыши
  '/board': page('Доска', `
    <style>
      .col { display: inline-block; vertical-align: top; width: 200px; min-height: 120px; border: 1px solid #999; margin: 4px }
      .card { border: 1px solid #333; margin: 4px; padding: 4px; background: #ffd }
      #track { position: relative; display: inline-block; width: 300px; height: 20px; background: #ddd; margin: 10px }
      #knob { position: absolute; left: 0; top: 0; width: 20px; height: 20px; background: #36c }
    </style>
    <div class="col"><h2>Сделать</h2><div class="card" draggable="true" id="c1">Купить хлеб</div><div class="card" draggable="true" id="c2">Позвонить маме</div></div>
    <div class="col"><h2>Готово</h2></div>
    <div><div id="track"><div id="knob" role="slider" aria-label="Громкость" tabindex="0"></div></div><span>Максимум</span></div>
    <p id="vol">Уровень: 0</p>
    <p id="moved">Перенесено: ничего</p>
    <div style="height: 2500px"></div>
    <div class="col"><h2>Архив</h2></div>
    <script>
      document.querySelectorAll('.card').forEach((c) => c.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', c.id)))
      document.querySelectorAll('.col').forEach((col) => {
        col.addEventListener('dragover', (e) => e.preventDefault())
        col.addEventListener('drop', (e) => {
          e.preventDefault()
          const card = document.getElementById(e.dataTransfer.getData('text/plain'))
          if (!card) return
          col.appendChild(card)
          document.getElementById('moved').textContent = 'Перенесено: ' + card.textContent + ' в ' + col.querySelector('h2').textContent
        })
      })
      const knob = document.getElementById('knob')
      const track = document.getElementById('track')
      let held = false
      knob.addEventListener('mousedown', (e) => { held = true; e.preventDefault() })
      addEventListener('mousemove', (e) => {
        if (!held) return
        const x = Math.max(0, Math.min(280, e.clientX - track.getBoundingClientRect().left - 10))
        knob.style.left = x + 'px'
        document.getElementById('vol').textContent = 'Уровень: ' + Math.round(x / 280 * 100)
      })
      addEventListener('mouseup', () => { held = false })
    </script>`),
  '/long': page('Длинная', `
    <div style="height: 3000px">Верх длинной страницы</div><div id="more"></div>
    <script>
      let added = false
      addEventListener('scroll', () => {
        if (added || scrollY < 400) return
        added = true
        for (let i = 1; i <= 5; i++) { const b = document.createElement('button'); b.textContent = 'Ещё ' + i; document.getElementById('more').appendChild(b) }
      })
    </script>`)
}

const site = createServer((req, res) => {
  const url = new URL(req.url, SITE)
  if (url.pathname === '/file.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="otchet.txt"' })
    res.end('отчёт')
    return
  }
  if (url.pathname === '/search') {
    const q = String(url.searchParams.get('q') ?? '').replace(/[<>&]/g, '')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(page('Поиск', `<p>Результаты для: ${q}</p>`))
    return
  }
  const body = PAGES[url.pathname]
  res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(body ?? page('Нет', 'нет такой страницы'))
})
site.listen(SITE_PORT, '127.0.0.1')

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = join(profile, 'mock.jsonl')
process.env.MOCK_TOOL_SLICE = '8000'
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
const browserDir = join(profile, 'browser')

/** Номер элемента в списке из ответа: «12. кнопка «Принять»». */
function indexOf(out, kindAndLabel) {
  const m = new RegExp(`(?:^|\\n)(\\d+)\\. ${kindAndLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(out)
  assert.ok(m, `no «${kindAndLabel}» in:\n${out}`)
  return Number(m[1])
}

async function main() {
  const host = await waitFor(() => globalThis.__driver, 'driver plugin did not start')
  host.remote.onEvent((channel, args) => {
    if (channel === 'chat:event' && args[0].type === 'confirm') confirms.push(args[0].payload)
  })
  await waitFor(() => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('chibi')), 'chibi window')
  await wait(1000)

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
  const browser = async (args) => {
    const out = await say(`инструмент browser ${JSON.stringify(args)}`)
    report.push(`### browser ${JSON.stringify(args)}\n${out}\n`)
    return out
  }

  // 1. Только первый допустимый адрес запускает браузер со своим профилем.
  let out = await browser({ action: 'open', url: 'file:///etc/passwd' })
  assert.match(out, /Нужен адрес сайта/)
  out = await browser({ action: 'open', url: 'javascript:alert(1)' })
  assert.match(out, /Нужен адрес сайта/)
  assert.equal(existsSync(browserDir), false, 'запрещённые адреса не должны запускать браузер')
  out = await browser({ action: 'open', url: `127.0.0.1:${SITE_PORT}/` })
  assert.match(out, /ВНЕШНИЙ ТЕКСТ · страница 127\.0\.0\.1 ·/)
  assert.match(out, /Страница «Главная»/)
  assert.match(out, /Секретное слово: ананас/)
  assert.match(out, /\d+\. ссылка «Форма» → \/form/)
  assert.match(out, /\d+\. флажок «Запомнить меня» \[ \]/)
  assert.match(out, /\d+\. кнопка «Теневая кнопка»/)
  assert.match(out, /\d+\. кнопка «Кнопка во фрейме»/)
  assert.match(out, /\d+\. поле «Заметка» = «»/)
  assert.match(out, /\d+\. список «Город» = «Москва»/)
  assert.ok(existsSync(join(browserDir, 'DevToolsActivePort')), 'browser profile in userData/browser')

  // 2. баннер cookies закрывает кнопку: клик не выполнен, в ответе кнопка баннера
  const under = indexOf(out, 'кнопка «Под баннером»')
  const accept = indexOf(out, 'кнопка «Принять»')
  out = await browser({ action: 'click', index: under })
  assert.match(out, new RegExp(`№${under} кнопка «Под баннером» закрыт другим элементом: блок «Мы используем cookies Принять»\\. В нём: №${accept} кнопка «Принять»\\. Клик НЕ выполнен`))
  out = await browser({ action: 'click', index: accept })
  assert.match(out, /Клик по №\d+ кнопка «Принять»\./)
  assert.doesNotMatch(out.split('\n').slice(1).join('\n'), /\d+\. кнопка «Принять»/)
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Под баннером»') })
  assert.match(out, /Клик по №\d+ кнопка «Под баннером»\./)
  out = await browser({ action: 'text', find: 'нажата кнопка под' })
  assert.match(out, /найдено: 1 совпадение/)

  // 3. флажок под подписью, теневая кнопка, кнопка во фрейме
  out = await browser({ action: 'read' })
  out = await browser({ action: 'click', index: indexOf(out, 'флажок «Запомнить меня»') })
  assert.match(out, /флажок «Запомнить меня» \[x\]/)
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Теневая кнопка»') })
  out = await browser({ action: 'text', find: 'теневая кнопка' })
  assert.match(out, /Нажата теневая кнопка/)
  out = await browser({ action: 'read', filter: 'фрейм' })
  assert.match(out, /под filter «фрейм» 1 из \d+/)
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Кнопка во фрейме»') })
  out = await browser({ action: 'text', find: 'кнопка во фрейме' })
  assert.match(out, /Нажата кнопка во фрейме/)

  // 4. ввод: настоящие события input, contenteditable, select
  out = await browser({ action: 'read', filter: 'Контролируемое' })
  out = await browser({ action: 'type', index: indexOf(out, 'поле «Контролируемое»'), text: 'котики' })
  assert.match(out, /Ввела в №\d+ поле «Контролируемое»\. Поле показывает «котики»\./)
  assert.match(out, /Состояние: котики|поле «Контролируемое» = «котики»/)
  out = await browser({ action: 'text', find: 'состояние' })
  assert.match(out, /Состояние: котики/)
  out = await browser({ action: 'read', filter: 'Заметка' })
  out = await browser({ action: 'type', index: indexOf(out, 'поле «Заметка»'), text: 'заметка дня' })
  assert.match(out, /Поле показывает «заметка дня»/)
  out = await browser({ action: 'read', filter: 'Город' })
  const city = indexOf(out, 'список «Город»')
  out = await browser({ action: 'select', index: city, option: 'кина' })
  assert.match(out, /Такого варианта нет\. Действие НЕ выполнено\. Варианты \(3\): «Москва», «Казань», «Самара»/)
  out = await browser({ action: 'select', index: city, option: 'казань' })
  assert.match(out, /выбрано «Казань»/)
  assert.match(out, /список «Город» = «Казань»/)

  // 5. confirm: окно ждёт ответа, страница стоит
  out = await browser({ action: 'read', filter: 'Удалить' })
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Удалить»') })
  assert.match(out, /На странице окно \(вопрос ОК\/Отмена\): «Удалить запись\?»/)
  out = await browser({ action: 'read' })
  assert.match(out, /На странице окно/)
  out = await browser({ action: 'dialog', accept: false })
  assert.match(out, /Окно «Удалить запись\?»: Отмена\./)
  out = await browser({ action: 'text', find: 'отменено' })
  assert.match(out, /найдено: 1 совпадение/)

  // 6. сайт перерисовал элемент: находится заново по подписи; двойники не нажимаются
  out = await browser({ action: 'read' })
  const target = indexOf(out, 'кнопка «Цель»')
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Перерисовать позже»') })
  await wait(1500)
  out = await browser({ action: 'click', index: target })
  assert.match(out, /Клик по №\d+ кнопка «Цель»\. Сайт перерисовал элемент, нашла его заново по подписи\./)
  out = await browser({ action: 'text', find: 'цель нажата' })
  assert.match(out, /найдено: 1 совпадение/)
  out = await browser({ action: 'read' })
  const lone = indexOf(out, 'кнопка «Цель»')
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Удвоить позже»') })
  await wait(1500)
  out = await browser({ action: 'click', index: lone })
  assert.match(out, /кнопка «Цель» перерисован: похожих \(кнопка «Цель»\) теперь 2\. Действие НЕ выполнено\. Свежий список:/)

  // 7. клик без реакции честно назван, номер вне списка
  out = await browser({ action: 'click', index: indexOf(out, 'кнопка «Ничего не делать»') })
  assert.match(out, /Видимой реакции нет: адрес, текст и поля страницы не изменились\./)
  out = await browser({ action: 'click', index: 999 })
  assert.match(out, /Номера 999 нет: в последнем списке \d+ элементов\. Действие НЕ выполнено\./)

  // 8. скачивание
  out = await browser({ action: 'read', filter: 'Скачать' })
  out = await browser({ action: 'click', index: indexOf(out, 'ссылка «Скачать файл»') })
  assert.match(out, /Началось скачивание «otchet\.txt»/)
  await waitFor(() => existsSync(join(downloads, 'otchet.txt')), 'download did not land in the downloads folder', 10000)

  // 9. новая вкладка, список вкладок, переход и закрытие
  out = await browser({ action: 'read', filter: 'Новая вкладка' })
  out = await browser({ action: 'click', index: indexOf(out, 'ссылка «Новая вкладка»') })
  assert.match(out, /Открылась новая вкладка, дальше работаю в ней/)
  assert.match(out, /Страница «Всплывающая»/)
  out = await browser({ action: 'tabs' })
  assert.match(out, /Вкладки \(2\):/)
  assert.match(out, /«Всплывающая» .*\/popup \(текущая\)/)
  const mainTab = /(\d+)\. «Главная»/.exec(out)
  assert.ok(mainTab, out)
  out = await browser({ action: 'switch', tab: Number(mainTab[1]) })
  assert.match(out, /Перешла на вкладку \d+\.\n\nСтраница «Главная»/)
  out = await browser({ action: 'tabs' })
  const popupTab = /(\d+)\. «Всплывающая»/.exec(out)
  out = await browser({ action: 'close', tab: Number(popupTab[1]) })
  assert.match(out, /Закрыла вкладку «Всплывающая»\. Осталось вкладок: 1\. Текущая: «Главная»/)

  // 10. форма: ввод, пароль без показа, Enter и переход, назад
  out = await browser({ action: 'open', url: `${SITE}/form` })
  assert.match(out, /Страница «Форма»/)
  out = await browser({ action: 'type', index: indexOf(out, 'поле «Пароль»'), text: 'секрет123' })
  assert.match(out, /Ввела в №\d+ поле «Пароль»: 9 символов \(пароль не показываю\)\./)
  assert.doesNotMatch(out, /секрет123/)
  out = await browser({ action: 'type', index: indexOf(out, 'поле «Отзыв»'), text: 'строка 1\nстрока 2' })
  assert.match(out, /Поле показывает «строка 1\nстрока 2»/)
  out = await browser({ action: 'type', index: indexOf(out, 'поле «Запрос»'), text: 'котики', enter: true })
  assert.match(out, /Нажала Enter\./)
  assert.match(out, /Страница «Поиск»\n.*\/search\?q=котики/)
  assert.match(out, /Результаты для: котики/)
  out = await browser({ action: 'back' })
  assert.match(out, /Назад\.[\s\S]*Страница «Форма»/)
  out = await browser({ action: 'key', key: 'ctrl+a' })
  assert.match(out, /Нажала ctrl\+a\./)
  out = await browser({ action: 'key', key: 'hyper+x' })
  assert.match(out, /не модификатор/)

  // 11. длинная страница: прокрутка подгружает элементы, край страницы
  out = await browser({ action: 'open', url: `${SITE}/long` })
  out = await browser({ action: 'scroll', direction: 'down' })
  assert.match(out, /Прокрутила вниз\. Видна часть \d+-\d+ из \d+ px\./)
  assert.match(out, /Подгрузились новые элементы \(5\):\n\d+\. кнопка «Ещё 1»/)
  out = await browser({ action: 'scroll', direction: 'up' })
  out = await browser({ action: 'scroll', direction: 'up' })
  assert.match(out, /Страница не прокрутилась вверх/)

  // 12. снимок страницы уходит модели картинкой, клик по точке снимка
  out = await browser({ action: 'open', url: `${SITE}/form` })
  out = await browser({ action: 'screenshot' })
  assert.match(out, /Снимок страницы \d+×\d+\. Клик по точке снимка: action click с x и y\./)
  const log = readFileSync(join(profile, 'mock.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.ok(log.some((r) => String(r.system).includes('browser для сайтов')), 'system prompt orders tools: shell, open, browser, mouse last')
  const withShot = log.filter((r) => (r.shots ?? []).some((t) => t.startsWith('Последний снимок экрана (browser screenshot, ')))
  assert.ok(withShot.length > 0, 'the page screenshot reached the model as an image')
  out = await browser({ action: 'click', x: 30, y: 15 })
  assert.match(out, /Клик в точку \(30, 15\) снимка: №\d+ поле «Запрос»\./)
  out = await browser({ action: 'click', x: 5000, y: 15 })
  assert.match(out, /вне окна страницы/)

  // 12a. перетаскивание: HTML5 на текст колонки, ползунок мышью, отказы без действия
  out = await browser({ action: 'open', url: `${SITE}/board` })
  const bread = indexOf(out, 'перетаскиваемый элемент «Купить хлеб»')
  const knob = indexOf(out, 'ползунок «Громкость»')
  out = await browser({ action: 'drag', index: bread, to_text: 'Готово' })
  assert.match(out, /Перетащила №\d+ перетаскиваемый элемент «Купить хлеб» на текст «Готово»\. Сайт принял перенос как drag and drop \(HTML5\)\./)
  assert.doesNotMatch(out, /Видимой реакции нет/)
  out = await browser({ action: 'text', find: 'Перенесено: Купить хлеб в Готово' })
  assert.match(out, /найдено: 1 совпадение/)
  out = await browser({ action: 'drag', index: knob, to_text: 'Максимум' })
  assert.match(out, /Перетащила №\d+ ползунок «Громкость» на текст «Максимум»\.\n/)
  out = await browser({ action: 'text', find: 'Уровень: 100' })
  assert.match(out, /найдено: 1 совпадение/)
  out = await browser({ action: 'read' })
  out = await browser({ action: 'drag', index: indexOf(out, 'перетаскиваемый элемент «Позвонить маме»'), to_text: 'Архив' })
  assert.match(out, /не помещаются в окне вместе\. Перетаскивание НЕ выполнено/)
  out = await browser({ action: 'drag', index: knob, to_text: 'о' })
  assert.match(out, /Текст «о» есть на странице \d+ раза? \(.*Перетаскивание НЕ выполнено/)
  out = await browser({ action: 'drag', index: knob, to_text: 'Корзина' })
  assert.match(out, /Видимого текста «Корзина» на странице нет/)
  out = await browser({ action: 'drag', index: knob })
  assert.match(out, /Укажи, куда тащить/)
  out = await browser({ action: 'text', find: 'Позвонить маме в' })
  assert.match(out, /не найдено|найдено: 0/)

  // 13. пользователь закрыл окно браузера: следующее действие запускает его снова
  const firstPort = readFileSync(join(browserDir, 'DevToolsActivePort'), 'utf8')
  await closeVia(firstPort)
  await waitFor(() => !alive(firstPort), 'browser did not close', 10000)
  out = await browser({ action: 'open', url: `${SITE}/popup` })
  assert.match(out, /Страница «Всплывающая»/)
  assert.ok(alive(readFileSync(join(browserDir, 'DevToolsActivePort'), 'utf8')), 'browser relaunched')

  assert.equal(confirms.length, 0, `cards with «Только для опасных»: ${JSON.stringify(confirms)}`)
  writeFileSync(join(profile, 'report.md'), report.join('\n'))
  console.log('check-browser: ok')
}

const wsUrl = (portFile) => {
  const [port, path] = portFile.split(/\r?\n/)
  return `ws://127.0.0.1:${port.trim()}${path.trim()}`
}

/** Отвечает ли браузер на порту отладки (отдельный процесс: проверка работает и в синхронном will-quit). */
function alive(portFile) {
  const probe = `const ws = new WebSocket(${JSON.stringify(wsUrl(portFile))}); ws.onopen = () => process.exit(0); ws.onerror = () => process.exit(1); setTimeout(() => process.exit(1), 3000)`
  const r = spawnSync(process.execPath, ['-e', probe], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 10000 })
  return r.status === 0
}

/** Закрыть браузер, как пользователь закрывает окно. */
function closeVia(portFile) {
  return new Promise((done) => {
    const ws = new WebSocket(wsUrl(portFile))
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
    ws.onclose = () => done()
    ws.onerror = () => done()
  })
}

app.whenReady().then(() => main()).then(() => {
  // браузер, который запустила Deepe, закрывается вместе с ней
  const portFile = readFileSync(join(browserDir, 'DevToolsActivePort'), 'utf8')
  assert.ok(alive(portFile), 'browser runs before quit')
  app.once('will-quit', () => {
    const still = alive(portFile)
    if (still) console.error('browser still runs after quit')
    else console.log('check-browser: browser closed on quit')
    site.close()
    app.exit(still ? 1 : 0)
  })
  app.quit()
}, (err) => {
  console.error(err)
  writeFileSync(join(profile, 'report.md'), report.join('\n'))
  console.error(`report: ${join(profile, 'report.md')}`)
  app.exit(1)
})
