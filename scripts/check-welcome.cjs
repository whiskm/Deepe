// Run after building, with: pnpm exec electron scripts/check-welcome.cjs
// (облик меняется на сфере и обратно: под Xvfb добавьте --ignore-gpu-blocklist --enable-unsafe-swiftshader --use-angle=swiftshader)
// «Знакомство» в настоящем Electron с заглушкой DeepSeek (scripts/mock-deepseek.js): мастер при первом запуске,
// проверка ключа, настройки из мастера (облик, размер текста, имя в памяти, характер в инструкции, подтверждения,
// лимит, экран), простое обучение с подсветкой в окнах, полное обучение с заданиями, запуск заново из настроек и из чата.
// DEEPE_SHOTS=<папка>: снимки окна мастера и карточки.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow, shell } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-welcome-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8798
/** Свой характер из мастера: должен встать в начало инструкции модели. */
const CHARACTER = 'Ты Дипи, внимательная помощница из проверки знакомства. Отвечай коротко.'
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
// первый запуск: нет state.json и ключа, поэтому покажется мастер
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`, 'model.chatModel': 'deepseek-flash',
    'character.reactToMessages': false
  }
}))

// папка с файлом-примером и ссылки: в проверке ничего не открываем
const shown = []
shell.showItemInFolder = (path) => shown.push(path)
const opened = []
shell.openExternal = async (url) => {
  opened.push(url)
}

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, message, ms = 15000) {
  const start = Date.now()
  let last
  while (Date.now() - start < ms) {
    last = await Promise.resolve().then(fn).catch((err) => { last = err; return null })
    if (last) return last
    await wait(60)
  }
  throw new Error(message + (last instanceof Error ? `: ${last.message}` : ''))
}

const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)
const state = () => (existsSync(join(profile, 'state.json')) ? JSON.parse(readFileSync(join(profile, 'state.json'), 'utf8')) : {})
const mockLines = () => (existsSync(mockLog) ? readFileSync(mockLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

let shotIndex = 0
async function shot(win, name) {
  if (!shots || !win || win.isDestroyed()) return
  mkdirSync(shots, { recursive: true })
  // кадр после перерисовки: capturePage берёт последний собранный кадр окна
  await wait(400)
  const image = await win.webContents.capturePage()
  writeFileSync(join(shots, `${String(++shotIndex).padStart(2, '0')}-${name}.png`), image.toPNG())
}

/** Нажать кнопку окна по тексту (первую, где текст совпал или начинается с него). */
function click(win, text) {
  return js(win, `(() => {
    const want = ${JSON.stringify(text)}
    const all = [...document.querySelectorAll('button')]
    const title = (x) => (x.querySelector('.title') || x).textContent.trim()
    const b = all.find((x) => title(x) === want) || all.find((x) => title(x).startsWith(want))
    if (!b || b.disabled) return false
    // клик после ответа: кнопка может закрыть окно, и тогда executeJavaScript не вернётся
    setTimeout(() => b.click(), 0)
    return true
  })()`)
}

async function press(win, text) {
  try {
    await waitFor(() => click(win, text), `нет кнопки «${text}»`)
  } catch (err) {
    const buttons = win.isDestroyed() ? 'окно закрыто' : await js(win, `[...document.querySelectorAll('button')].map((b) => b.textContent.trim() + (b.disabled ? ' (disabled)' : '')).join(' | ')`)
    throw new Error(`${err.message}. Кнопки: ${buttons}`)
  }
}

const settings = (win) => js(win, 'window.deepe.getSettings().then((b) => b.values)')

/** Ждём экран мастера с заголовком. */
const heading = (win, text) => waitFor(() => js(win, `(document.querySelector('h1') || {}).textContent === ${JSON.stringify(text)}`), `нет шага «${text}»`)

/* ------------------------------ мастер ------------------------------ */

async function checkSetup(popup) {
  const win = await waitFor(() => byPage('welcome'), 'мастер не открылся при первом запуске')
  await waitFor(() => win.isVisible(), 'окно мастера не показано')
  assert.equal(win.isFocusable(), true, 'мастер без фокуса: в поля не ввести текст')
  const view = await js(win, 'window.deepe.welcomeGet()')
  assert.equal(view.kind, 'setup')
  assert.equal(view.hasKey, false)
  // просьба ключа в чате не дублирует мастер
  await wait(2500)
  const chat = await js(popup, 'window.deepe.chatCurrent()')
  assert.equal(chat.messages.length, 0, 'при мастере Дипи ещё и просит ключ в чате')
  assert.equal(popup.isVisible(), false, 'при мастере открылся мини-чат')
  await heading(win, 'Привет! Я Дипи 👋')
  await shot(win, 'intro')
  await press(win, 'Начать')

  // ключ: неверный не сохраняется, верный сохраняется с балансом
  await heading(win, 'Ключ DeepSeek')
  const typeKey = (key) => js(win, `(() => { const i = document.querySelector('input[type=password]'); i.value = ${JSON.stringify(key)}; i.dispatchEvent(new Event('input')); return true })()`)
  await typeKey('sk-badkey1234567890abcdef')
  await press(win, 'Проверить')
  await waitFor(() => js(win, `(document.querySelector('.note.bad') || {}).textContent?.includes('HTTP 401')`), 'неверный ключ не отклонён')
  assert.equal((await js(win, 'window.deepe.welcomeGet()')).hasKey, false, 'неверный ключ сохранён')
  await typeKey('sk-goodkey1234567890abcdef')
  await press(win, 'Проверить')
  await waitFor(() => js(win, `(document.querySelector('.note.ok') || {}).textContent?.includes('4.20')`), 'верный ключ не принят или нет баланса')
  assert.equal((await js(win, 'window.deepe.welcomeGet()')).hasKey, true, 'ключ не сохранён')
  await js(win, `document.querySelector('.note a').click()`)
  await waitFor(() => opened.includes('https://platform.deepseek.com/api_keys'), 'ссылка на ключи не открылась')
  await press(win, 'Дальше')

  // облик: сфера, цвет; окно персонажа перезагружается в сферу
  await heading(win, 'Облик')
  await press(win, 'Сфера')
  await waitFor(async () => (await settings(win))['character.form'] === 'orb', 'облик не сменился')
  await waitFor(async () => {
    const pet = byPage('chibi')
    return pet && (await js(pet, `document.getElementById('deepe').classList.contains('orb')`).catch(() => false))
  }, 'Дипи на экране не стала сферой', 30000)
  await js(win, `document.querySelector('.swatch[title="#5EEAD4"]').click()`)
  await waitFor(async () => (await settings(win))['character.accentColor'] === '#5EEAD4', 'цвет не сменился')
  await waitFor(() => js(win, `!!document.querySelector('.preview-orb canvas')`), 'в превью нет сферы')
  await wait(1500)
  await shot(win, 'look')
  await press(win, 'Дальше')

  // размер текста: готовый вариант и ползунок; буквы мастера и мини-чата (поле ввода 12.5 px) меняются сразу
  await heading(win, 'Размер текста')
  const scaleVar = (w) => js(w, `getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim()`)
  await press(win, 'Крупнее')
  await waitFor(async () => (await settings(win))['ui.fontScale'] === 115, 'размер текста не сменился')
  await waitFor(async () => (await scaleVar(win)) === '1.15', 'буквы мастера не выросли')
  await waitFor(async () => (await js(popup, `getComputedStyle(document.getElementById('input')).fontSize`)) === '14.375px', 'буквы мини-чата не выросли')
  await js(win, `(() => { const r = document.querySelector('input[type=range]'); r.value = '140'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); return true })()`)
  await waitFor(async () => (await settings(win))['ui.fontScale'] === 140, 'размер текста с ползунка не сохранился')
  await shot(win, 'text')
  await press(win, 'Обычный')
  await waitFor(async () => (await settings(win))['ui.fontScale'] === 100 && (await scaleVar(win)) === '1', 'обычный размер текста не вернулся')
  await press(win, 'Дальше')

  // имя в память, язык
  await heading(win, 'Давай знакомиться')
  await js(win, `(() => { const i = document.querySelector('input.input'); i.value = 'Саша'; i.dispatchEvent(new Event('input')); return true })()`)
  await press(win, 'Дальше')
  await waitFor(async () => String((await settings(win))['memory.notes']).includes('Как обращаться к пользователю: Саша'), 'имя не попало в память')

  // характер: стандартный текст, «Вернуть стандартный», свой текст пишется при уходе с шага
  await heading(win, 'Мой характер')
  const area = (code) => js(win, `(() => { const a = document.querySelector('textarea.character'); ${code} })()`)
  const original = await area('return a.value')
  assert.ok(original.includes('Deepe'), 'в поле не стандартный характер: ' + original)
  await area(`a.value = 'временно'; a.dispatchEvent(new Event('input')); return true`)
  await press(win, 'Вернуть стандартный')
  assert.equal(await area('return a.value'), original, 'стандартный характер не вернулся')
  await area(`a.value = ${JSON.stringify(CHARACTER)}; a.dispatchEvent(new Event('input')); return true`)
  await shot(win, 'character')
  await press(win, 'Дальше')
  await waitFor(async () => (await settings(win))['model.systemPrompt'] === CHARACTER, 'характер не сохранился')

  // самостоятельность
  await heading(win, 'Самостоятельность')
  await press(win, 'Не спрашивать')
  await waitFor(async () => (await settings(win))['agent.confirmations'] === 'never', 'подтверждения не сменились')
  await press(win, 'Дальше')

  // недельный лимит без лимита обычного чата
  await heading(win, 'Расходы')
  await press(win, '$2 в неделю')
  await waitFor(async () => {
    const v = await settings(win)
    return v['limits.enabled'] === true && v['limits.week.enabled'] === true && v['limits.week.usd'] === 2 && v['limits.chat.enabled'] === false
  }, 'недельный лимит не включён')
  await press(win, 'Без лимита')
  await waitFor(async () => (await settings(win))['limits.enabled'] === false, 'лимит не выключен')
  await press(win, '$5 в неделю')
  await waitFor(async () => (await settings(win))['limits.week.usd'] === 5, 'лимит $5 не встал')
  await press(win, 'Дальше')

  // на экране: прогулки, сон, тема
  await heading(win, 'На экране')
  await js(win, `(() => { const box = [...document.querySelectorAll('.toggle-row')].find((r) => r.textContent.includes('Гулять самой')).querySelector('input'); box.click(); return true })()`)
  await waitFor(async () => (await settings(win))['walk.wander'] === false, 'прогулки не выключены')
  await press(win, '15 мин')
  await waitFor(async () => (await settings(win))['presence.sleepAfter'] === '900', 'время сна не сменилось')
  await press(win, 'Светлая')
  await waitFor(() => js(win, `document.documentElement.dataset.theme === 'light'`), 'тема окна мастера не стала светлой')
  await shot(win, 'screen-light')
  await press(win, 'Тёмная')
  await waitFor(async () => (await settings(win))['ui.theme'] === 'dark', 'тема не вернулась')
  await press(win, 'Дальше')

  await heading(win, 'Готово! Покажу, что я умею?')
  await shot(win, 'finish')
  await press(win, 'Простое обучение')
  await press(win, 'Начать обучение')
  await waitFor(() => win.isDestroyed(), 'окно мастера не закрылось')
  assert.equal(state().onboarded, true, 'мастер не отмечен пройденным')
  console.log('ok: мастер: ключ, облик, размер текста, имя, характер, подтверждения, лимит, экран, тема')
}

/* ------------------------------ обучение ------------------------------ */

async function card() {
  const win = await waitFor(() => {
    const w = byPage('welcome')
    return w && w.isVisible() ? w : null
  }, 'нет карточки обучения')
  return win
}

/** Шаг карточки: заголовок совпал. */
async function cardStep(title) {
  const win = await card()
  await waitFor(() => js(win, `(document.querySelector('.card h2') || {}).textContent === ${JSON.stringify(title)}`), `карточка не дошла до шага «${title}»`)
  return win
}

/** Подсветка в окне видна и обводит элемент. */
async function marked(win, selector, what) {
  return waitFor(() => js(win, `(() => {
    const ring = document.querySelector('.tour-ring')
    if (!ring || ring.hidden) return false
    const r = ring.getBoundingClientRect()
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length > 0)
    if (!el) return 'no-target'
    // видимая часть элемента: высокий раздел обводится в пределах окна
    const t = el.getBoundingClientRect()
    const vis = { left: Math.max(0, t.left), top: Math.max(0, t.top), right: Math.min(innerWidth, t.right), bottom: Math.min(innerHeight, t.bottom) }
    if (vis.right - vis.left < 2 || vis.bottom - vis.top < 2) return 'off-screen'
    const cx = (vis.left + vis.right) / 2
    const cy = (vis.top + vis.bottom) / 2
    return r.width > 4 && r.height > 4 && cx >= r.left - 2 && cx <= r.right + 2 && cy >= r.top - 2 && cy <= r.bottom + 2
  })()`).then((v) => v === true), `нет подсветки: ${what}`)
}

/**
 * Рамка идёт за элементом при прокрутке в тот же кадр и без плавного перехода: верх рамки = верх элемента
 * минус запас 5 px, но не выше видимой части списка.
 */
async function followsScroll(win, selector, what) {
  const result = await js(win, `(async () => {
    const ring = document.querySelector('.tour-ring')
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length > 0)
    if (!ring || !el) return 'нет рамки или элемента'
    if (getComputedStyle(ring).transitionDuration.split(',').some((d) => parseFloat(d) > 0)) return 'у рамки плавный переход'
    let box = el.parentElement
    while (box && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 40)) box = box.parentElement
    if (!box) return 'нет прокрутки'
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()))
    const expected = () => Math.max(el.getBoundingClientRect().top - 5, box.getBoundingClientRect().top, 2)
    el.scrollIntoView({ block: 'center' })
    for (let i = 0; i < 3; i++) await frame()
    const seen = []
    for (const dy of [30, -30, 30]) {
      box.scrollTop += dy
      await frame()
      await frame()
      seen.push([Math.round(ring.getBoundingClientRect().top), Math.round(expected())])
    }
    return seen.every(([a, b]) => Math.abs(a - b) <= 1) ? true : JSON.stringify(seen)
  })()`)
  assert.equal(result, true, `рамка не идёт за прокруткой: ${what}: ${result}`)
}

/** Карточка обучения не закрывает открытое меню по правому клику. */
function menuClear(cardWin, what) {
  const menu = byPage('menu')
  if (!menu || !menu.isVisible()) return false
  const a = cardWin.getBounds()
  const b = menu.getBounds()
  const overlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  assert.equal(overlap, 0, `карточка закрывает меню: ${what}: ${JSON.stringify({ card: a, menu: b })}`)
  return true
}

const ringHidden = (win) => js(win, `(() => { const r = document.querySelector('.tour-ring'); return !r || r.hidden })()`)

/** Карточка рядом с окном шага и не закрывает его целиком. */
function besideCheck(cardWin, target, what) {
  const a = cardWin.getBounds()
  const b = target.getBounds()
  const overlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  assert.ok(overlap < b.width * b.height * 0.6, `карточка закрывает ${what}: ${JSON.stringify({ card: a, target: b })}`)
}

async function checkSimpleTour() {
  let win = await cardStep('Это Дипи')
  assert.equal(win.isFocusable(), false, 'карточка забирает фокус у окон чата')
  assert.equal(win.isAlwaysOnTop(), true, 'карточка не поверх окон')
  const pet = byPage('chibi')
  await marked(pet, '#deepe .box', 'рамка Дипи')
  assert.equal(await js(pet, `document.querySelector('.tour-ring').classList.contains('round')`), true, 'у сферы рамка не круглая')
  // круг, а не овал по рамке персонажа: ширина равна высоте
  const ring = await js(pet, `(() => { const r = document.querySelector('.tour-ring').getBoundingClientRect(); return [r.width, r.height] })()`)
  assert.ok(Math.abs(ring[0] - ring[1]) <= 1, `рамка сферы овальная: ${ring}`)
  await shot(win, 'card-deepe')

  await press(win, 'Дальше')
  win = await cardStep('Маленькое окно чата')
  const popup = byPage('popup')
  await waitFor(() => popup.isVisible(), 'мини-чат не открылся на шаге')
  await marked(popup, '#input', 'поле ввода')
  await waitFor(() => ringHidden(pet), 'подсветка Дипи не снялась')
  besideCheck(win, popup, 'мини-чат')
  await shot(popup, 'popup-input')

  for (const [title, selector] of [['Кнопка с глазом', '#eyeBtn'], ['Файлы и фото', '[data-tour="attach"]'], ['Большое окно', '#panelBtn']]) {
    await press(win, 'Дальше')
    win = await cardStep(title)
    await marked(popup, selector, title)
    // мини-чат не прячется, хотя фокус у Дипи и карточки
    assert.equal(popup.isVisible(), true, `мини-чат закрылся на шаге «${title}»`)
  }

  await press(win, 'Дальше')
  win = await cardStep('Вкладки панели')
  const panel = await waitFor(() => {
    const p = byPage('panel')
    return p && p.isVisible() ? p : null
  }, 'панель не открылась на шаге')
  await marked(panel, '.tabs', 'вкладки')
  await waitFor(() => !popup.isVisible(), 'мини-чат не закрылся, когда фокус ушёл в панель')

  for (const [title, selector] of [
    ['Плагины', '[data-tour="plugins-catalog"]'],
    ['Управление плагинами', '[data-tour="plugins-installed"]'],
    ['Плагин из файла', '[data-tour="plugins-file"]'],
    ['Лимиты', '[data-section="limits"]'],
    ['Горячие клавиши', '[data-section="hotkeys"]']
  ]) {
    await press(win, 'Дальше')
    win = await cardStep(title)
    await marked(panel, selector, title)
    if (title === 'Плагины') await shot(panel, 'panel-plugins')
    if (title === 'Управление плагинами') await followsScroll(panel, selector, title)
  }
  besideCheck(win, panel, 'панель')

  // «Назад» возвращает вкладку панели прошлого шага
  await press(win, 'Назад')
  await cardStep('Лимиты')
  await press(win, 'Назад')
  win = await cardStep('Плагин из файла')
  await marked(panel, '[data-tour="plugins-file"]', 'кнопка из файла после «Назад»')
  for (const title of ['Лимиты', 'Горячие клавиши', 'Готово']) {
    await press(win, 'Дальше')
    win = await cardStep(title)
  }
  await waitFor(() => ringHidden(panel), 'подсветка панели не снялась на последнем шаге')
  await press(win, 'Завершить')
  await waitFor(() => !byPage('welcome'), 'карточка не закрылась')
  console.log('ok: простое обучение: 12 шагов, подсветка в окне Дипи, мини-чате и панели, «Назад»')
}

/** Характер и имя из мастера в инструкции модели. */
async function checkPrompt(popup) {
  const before = mockLines().length
  const sent = await js(popup, `window.deepe.chatSend('Привет, кто ты?')`)
  assert.equal(sent.ok, true, JSON.stringify(sent))
  await waitFor(async () => !(await js(popup, 'window.deepe.chatCurrent()')).busy && mockLines().length > before, 'ход не закончился', 60000)
  const main = mockLines().filter((e) => typeof e.system === 'string' && e.system.includes('Дипи')).at(-1)
  assert.ok(main, 'нет запроса Дипи в журнале заглушки')
  assert.ok(main.system.startsWith(CHARACTER), 'характера нет в начале инструкции: ' + main.system.slice(0, 400))
  assert.ok(main.system.includes('Как обращаться к пользователю: Саша'), 'имени нет в инструкции')
  console.log('ok: характер и имя из мастера в инструкции модели')
}

async function checkFullTour(panel) {
  const popup = byPage('popup')
  const pet = byPage('chibi')
  await js(panel, `window.deepe.welcomeOpen('full')`)

  let win = await cardStep('Нажми на Дипи')
  await waitFor(() => !popup.isVisible() && !panel.isVisible(), 'окна чата не закрылись перед заданием')
  await waitFor(() => js(win, `(document.querySelector('.wait') || {}).textContent?.includes('клик по Дипи')`), 'нет подписи ожидания')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => js(win, `!!document.querySelector('.wait.done')`), 'клик по Дипи не засчитан')
  await shot(win, 'card-done')

  win = await cardStep('Задай вопрос')
  const before = mockLines().length
  await press(win, 'Спросить пример')
  await waitFor(() => mockLines().slice(before).some((e) => String(e.last).includes('Расскажи в двух предложениях')), 'вопрос-пример не ушёл модели', 30000)

  win = await cardStep('Позови Дипи')
  await marked(popup, '#input', 'поле ввода для «иди сюда»')
  await js(popup, `window.deepe.chatSend('иди сюда')`)

  win = await cardStep('Спроси про экран')
  await marked(popup, '#eyeBtn', 'кнопка с глазом')
  await js(popup, `document.getElementById('eyeBtn').click()`)
  const screenDone = await waitFor(() => js(win, `!!document.querySelector('.wait.done')`), 'снимок не засчитан', 15000).catch(() => false)
  if (screenDone) console.log('ok: снимок экрана засчитан')
  else {
    // под Xvfb снимок экрана бывает недоступен: шаг пропускается кнопкой
    console.log('note: снимок экрана под Xvfb не вышел, шаг пропущен')
    await press(win, 'Пропустить')
  }

  win = await cardStep('Перетащи файл на Дипи')
  await press(win, 'Показать пример')
  await waitFor(() => shown.some((p) => p.endsWith('Пример для Дипи.txt') && existsSync(p)), 'файл-пример не показан')
  await js(pet, `window.deepe.chibiDropFiles(${JSON.stringify([shown.at(-1)])})`)

  win = await cardStep('Открой большое окно')
  await js(popup, `document.getElementById('panelBtn').click()`)

  win = await cardStep('Найди плагины')
  await marked(panel, '.tab[data-view="plugins"]', 'вкладка плагинов')
  await js(panel, `document.querySelector('.tab[data-view="plugins"]').click()`)

  win = await cardStep('Что такое плагины')
  await marked(panel, '[data-tour="plugins-catalog"], .pl-cat-row[data-plugin="deepe.curiosity"]', 'каталог плагинов')
  await press(win, 'Дальше')
  win = await cardStep('Как управлять плагинами')
  await press(win, 'Дальше')
  win = await cardStep('«Погружение» и «Расширенные»')
  await press(win, 'Дальше')

  win = await cardStep('Правый клик по Дипи')
  await waitFor(() => !panel.isVisible(), 'панель не закрылась перед заданием с меню')
  await js(pet, 'window.deepe.chibiMenu()')
  await waitFor(() => byPage('menu')?.isVisible(), 'меню по правому клику не открылось')
  await wait(300)
  menuClear(win, 'шаг с меню')

  win = await cardStep('Значок у часов')
  menuClear(win, 'шаг со значком у часов')
  await shot(win, 'card-menu')
  await press(win, 'Дальше')
  win = await cardStep('Готово')
  await press(win, 'Завершить')
  await waitFor(() => !byPage('welcome'), 'карточка полного обучения не закрылась')
  await waitFor(async () => (await ringHidden(pet)) && (await ringHidden(popup)), 'подсветка осталась после обучения')
  console.log('ok: полное обучение: клик, вопрос, файл, «иди сюда», большое окно, вкладка и объяснение плагинов, меню')
}

async function checkReopen(panel, popup) {
  // мастер заново из настроек: закрытие окна считается пропуском
  await js(panel, `window.deepe.welcomeOpen('setup')`)
  const win = await waitFor(() => byPage('welcome'), 'мастер не открылся заново')
  await heading(win, 'Привет! Я Дипи 👋')
  win.close()
  await waitFor(() => !byPage('welcome'), 'мастер не закрылся')
  assert.equal(state().onboarded, true)

  // обучение по просьбе в чате, без запроса к модели. Со вложениями (снимок и файл из полного обучения)
  // быстрые команды уходят модели, поэтому сначала убираем их крестиком
  await js(popup, `(() => { for (let i = 0; i < 5; i++) window.deepe.chatRemoveAttachment(0); return true })()`)
  await wait(300)
  const before = mockLines().length
  const sent = await js(popup, `window.deepe.chatSend('обучение')`)
  assert.equal(sent.local, true, 'просьба об обучении ушла модели: ' + JSON.stringify(sent))
  const card = await cardStep('Это Дипи')
  assert.equal(mockLines().length, before, 'быстрая команда обучения спросила модель')
  await js(card, `setTimeout(() => document.querySelector('.card-head .icon-btn').click(), 0)`)
  await waitFor(() => !byPage('welcome'), 'обучение не закрылось крестиком')
  console.log('ok: мастер и обучение заново: из настроек и из чата')
}

async function main() {
  await app.whenReady()
  const popup = await waitFor(() => byPage('popup'), 'нет окна диалога')
  await checkSetup(popup)
  await checkSimpleTour()
  await checkPrompt(popup)
  const panel = await waitFor(() => byPage('panel'), 'нет панели')
  // Настройки → Служебное → Знакомство: страница с мастером и двумя обучениями
  await js(panel, `window.deepe.openPanel && window.deepe.openPanel('settings')`)
  const welcomeRow = `[...document.querySelectorAll('.nav-row')].find((r) => r.querySelector('.nav-title')?.textContent === 'Знакомство')`
  await waitFor(() => js(panel, `!!${welcomeRow}`), 'нет строки «Знакомство» в Настройки → Служебное')
  await js(panel, `${welcomeRow}.click()`)
  await waitFor(
    () => js(panel, `['Быстрая настройка', 'Простое обучение', 'Полное обучение'].every((t) => [...document.querySelectorAll('.nav-title')].some((n) => n.textContent === t))`),
    'нет строк мастера и обучения на странице «Знакомство»'
  )
  await checkFullTour(panel)
  await checkReopen(panel, popup)
}

main().then(() => {
  console.log('PASS: «Знакомство»')
  app.quit()
}, (error) => {
  console.error(error)
  app.exit(1)
})
