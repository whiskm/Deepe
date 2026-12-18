// Живая проверка подтверждения перед отправкой длинного сообщения: окно проверки в маленьком окне чата
// (popup) и в большом окне (panel): показать текст, «Вернуть в поле» с правками, Enter/Shift+Enter/Esc,
// без двойной отправки, короткое и выключенный флажок уходят сразу.
// Запуск после electron-vite build: node_modules\.bin\electron --no-sandbox scripts/check-long-confirm-live.cjs
const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, writeFileSync, mkdirSync, realpathSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const root = process.env.DEEPE_ROOT || resolve(__dirname, '..')
const LOG = join(root, 'long-confirm-live.log')
try { writeFileSync(LOG, '') } catch {}
for (const level of ['log', 'error']) {
  const orig = console[level].bind(console)
  console[level] = (...a) => { orig(...a); try { writeFileSync(LOG, a.map(x => x instanceof Error ? x.stack : String(x)).join(' ') + '\n', { flag: 'a' }) } catch {} }
}
const dir = realpathSync.native(mkdtempSync(join(root, '.tmp-longconfirm-')))
const project = join(dir, 'project')
mkdirSync(project)
const tmp = join(dir, 'tmp')
mkdirSync(tmp)
process.env.TEMP = tmp
process.env.TMP = tmp
app.setAppPath(root)
app.setPath('userData', dir)
const put = (name, value) => writeFileSync(join(dir, name + '.json'), JSON.stringify(value))
const port = 8843
put('state', { keyGreeted: true, onboarded: true })
put('secrets', { apiKey: 'plain:' + Buffer.from('mock-only').toString('base64') })
const LIMIT = 300
put('settings', {
  version: 6,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '', 'voice.hotkey': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false, 'character.reactToClicks': false,
    'model.baseUrl': `http://127.0.0.1:${port}`, 'agent.confirmations': 'never', 'agent.allowedDirs': project,
    'ui.clickOpens': 'popup', 'ui.toasts': false, 'ui.sound': false,
    'ui.longConfirm': true, 'ui.longConfirmChars': LIMIT,
    'limits.chat.enabled': false, 'limits.week.enabled': false
  }
})
process.env.PORT = String(port)
require(join(root, 'scripts', 'mock-deepseek.js'))
process.on('uncaughtException', fail)
require(join(root, 'out/main/index.js'))

function fail(err) { console.error('FAIL', err); app.exit(1) }
const wait = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, what, timeout = 20000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try { const r = await fn(); if (r) return r } catch (e) { last = e }
    await wait(60)
  }
  throw new Error(what + (last ? ' (' + last.message + ')' : ''))
}
const page = id => until(() => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${id}/index.html`) && !w.webContents.isLoading()), `Нет окна ${id}`)
const js = async (win, script) => {
  try { return await win.webContents.executeJavaScript(script) } catch (e) { throw new Error('скрипт «' + script.replace(/\s+/g, ' ').slice(0, 140) + '» упал: ' + e.message) }
}
const pet = () => page('chibi')
const visible = id => until(() => { const w = BrowserWindow.getAllWindows().find(x => !x.isDestroyed() && x.webContents.getURL().endsWith(`/${id}/index.html`)); return w && w.isVisible() ? w : null }, `Окно ${id} не показалось`)

/** Ввод в поле чата и Enter (как нажатие): возвращает число сообщений пользователя в ленте. */
const typeInto = (w, sel, text) => js(w, `(() => {
  const el = document.querySelector(${JSON.stringify(sel)})
  el.focus()
  el.value = ${JSON.stringify(text)}
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
const press = (w, sel, key, shift = false) => js(w, `(() => {
  const el = document.querySelector(${JSON.stringify(sel)})
  if (!el) return 'нет ' + ${JSON.stringify(sel)}
  el.focus()
  const ok = el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, shiftKey: ${shift}, bubbles: true, cancelable: true }))
  return ok
})()`)
const userCount = w => js(w, `document.querySelectorAll('.msg-user').length`)
/** Ответ получен, задача кончилась: поле ввода снова активно, индикатора «думает» нет. */
const idle = w => js(w, `(() => { const i = document.querySelector('#input'); const b = document.querySelector('.chat-view textarea'); const el = i || b; return !!el && !el.disabled && !document.querySelector('.thinking-row') })()`)
const waitIdle = w => until(() => idle(w), 'ответ не закончился')
const dlgState = w => js(w, `(() => {
  const d = document.querySelector('.lc-dlg')
  if (!d) return null
  const area = d.querySelector('.lc-text')
  const buttons = [...d.querySelectorAll('.lc-btn')].map(b => b.textContent)
  return { title: d.querySelector('.lc-title').textContent, count: d.querySelector('.lc-count').textContent, value: area.value, buttons }
})()`)
const inputValue = (w, sel) => js(w, `document.querySelector(${JSON.stringify(sel)}).value`)

async function main() {
  const petWin = await pet()
  await js(petWin, 'window.deepe.chibiClick()')
  const p = await visible('popup')
  const input = '#input'
  const LONG = 'Длинное сообщение для проверки окна подтверждения. '.repeat(7).trim()
  assert.ok(LONG.length >= LIMIT, 'тестовый текст короче порога: ' + LONG.length)

  // 1. Короткое сообщение уходит сразу, окна нет
  const before = await userCount(p)
  await typeInto(p, input, 'коротко')
  await press(p, input, 'Enter')
  await until(async () => (await userCount(p)) === before + 1, 'короткое сообщение не ушло')
  assert.equal(await dlgState(p), null, 'на коротком тексте появилось окно')
  await waitIdle(p)
  console.log('ok: короткое уходит сразу, без окна')

  // 2. Длинное: окно открывается, текст остаётся в поле, счётчик и кнопки на месте
  await typeInto(p, input, LONG)
  await press(p, input, 'Enter')
  const d = await until(() => dlgState(p), 'окно проверки не открылось')
  assert.equal(d.title, 'Отправить длинное сообщение?')
  assert.equal(d.count, `${LONG.length.toLocaleString('ru-RU')} ${pluralSym(LONG.length)}`, 'счётчик символов не тот')
  assert.equal(d.value, LONG, 'в окне не весь текст')
  assert.deepEqual(d.buttons, ['Вернуть в поле', 'Отправить'])
  assert.equal(await inputValue(p, input), LONG, 'поле опустело до подтверждения')
  assert.equal(await userCount(p), before + 1, 'сообщение ушло до подтверждения')
  console.log('ok: окно показывает весь текст, поле не тронуто')

  // 3. Esc — «Вернуть в поле»: окно закрыто, текст на месте, ничего не ушло
  await press(p, '.lc-text', 'Escape')
  await until(async () => (await dlgState(p)) === null, 'Esc не закрыл окно')
  assert.equal(await inputValue(p, input), LONG)
  assert.equal(await userCount(p), before + 1)
  console.log('ok: Esc возвращает текст в поле')

  // 4. Shift+Enter в окне не отправляет (перенос строки), правки сохраняются при «Вернуть в поле»
  await press(p, input, 'Enter')
  await until(() => dlgState(p), 'окно не открылось повторно')
  await js(p, `(() => { const a = document.querySelector('.lc-text'); a.value += '\\nХВОСТ'; a.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await press(p, '.lc-text', 'Enter', true)
  assert.ok(await dlgState(p), 'Shift+Enter закрыл окно')
  const edited = LONG + '\nХВОСТ'
  assert.equal((await dlgState(p)).count, `${edited.length.toLocaleString('ru-RU')} ${pluralSym(edited.length)}`)
  await js(p, `[...document.querySelectorAll('.lc-btn')][0].click()`)
  await until(async () => (await dlgState(p)) === null, 'кнопка «Вернуть в поле» не закрыла окно')
  assert.equal(await inputValue(p, input), edited, 'правки из окна не вернулись в поле')
  assert.equal(await js(p, `document.querySelector(${JSON.stringify(input)}).selectionStart`), edited.length, 'курсор не в конце')
  assert.equal(await userCount(p), before + 1, 'после «Вернуть в поле» сообщение ушло')
  console.log('ok: Shift+Enter не шлёт, правки вернулись в поле')

  // 5. Enter в поле открывает окно; двойной Enter окно не дублирует; Enter в окне отправляет
  await press(p, input, 'Enter')
  await until(() => dlgState(p), 'окно не открылось')
  await press(p, input, 'Enter')
  await press(p, input, 'Enter')
  assert.equal(await js(p, `document.querySelectorAll('.lc-dlg').length`), 1, 'окно открылось дважды')
  await press(p, '.lc-text', 'Enter')
  await until(async () => (await dlgState(p)) === null, 'Enter в окне не закрыл его')
  await until(async () => (await userCount(p)) === before + 2, 'подтверждённое сообщение не ушло')
  assert.equal(await inputValue(p, input), '', 'поле не очистилось после отправки')
  const last = await js(p, `[...document.querySelectorAll('.msg-user')].pop().textContent`)
  assert.ok(last.includes('ХВОСТ'), 'ушёл текст без правки из окна: ' + last.slice(0, 80))
  await waitIdle(p)
  console.log('ok: Enter в окне отправляет текст с правкой, двойной отправки нет')

  // 6. Выключенный флажок — длинное уходит сразу
  await js(p, `window.deepe.setSetting('ui.longConfirm', false)`)
  await typeInto(p, input, LONG)
  await press(p, input, 'Enter')
  await until(async () => (await userCount(p)) === before + 3, 'с выключенным флажком сообщение не ушло')
  assert.equal(await dlgState(p), null, 'с выключенным флажком окно всё равно появилось')
  await waitIdle(p)
  console.log('ok: выключенный флажок — без окна')

  // 7. Большое окно: то же окно проверки и возврат текста в поле
  await js(p, `window.deepe.setSetting('ui.longConfirm', true)`)
  await js(p, `window.deepe.switchChatWindow('panel')`)
  const big = await until(() => { const w = BrowserWindow.getAllWindows().find(x => !x.isDestroyed() && x.webContents.getURL().includes('/panel/index.html')); return w && w.isVisible() ? w : null }, 'Большое окно не показалось')
  const panelInput = '.chat-view textarea'
  await until(() => js(big, `!!document.querySelector(${JSON.stringify(panelInput)})`), 'нет поля ввода в большом окне')
  const bigBefore = await userCount(big)
  await typeInto(big, panelInput, LONG)
  await press(big, panelInput, 'Enter')
  const bigDlg = await until(() => dlgState(big), 'в большом окне окно проверки не открылось')
  assert.equal(bigDlg.value, LONG)
  await js(big, `[...document.querySelectorAll('.lc-btn')][0].click()`)
  await until(async () => (await dlgState(big)) === null, 'в большом окне окно не закрылось')
  assert.equal(await inputValue(big, panelInput), LONG, 'в большом окне текст не вернулся в поле')
  assert.equal(await userCount(big), bigBefore)
  console.log('ok: большое окно — то же окно проверки и возврат в поле')

  console.log('ВСЕ ПРОВЕРКИ ПРОШЛИ')
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) } catch {}
  app.exit(0)
}

/** «символ / символа / символов» — как русский plural в приложении. */
function pluralSym(n) {
  const m10 = Math.abs(n) % 10, m100 = Math.abs(n) % 100
  return m10 === 1 && m100 !== 11 ? 'символ' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'символа' : 'символов'
}

app.whenReady().then(() => setTimeout(() => main().catch(fail), 600))
