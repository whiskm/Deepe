// Run after building: pnpm exec electron scripts/check-mini.cjs (под Linux через xvfb-run).
// Строка быстрого вопроса в настоящем Electron с заглушкой модели (scripts/mock-deepseek.js):
// клик по Дипи открывает строку над ней, ответ виден в карточке без разметки, вопрос о разрешении
// отвечается прямо в строке, «Продолжить в чате» переводит в маленькое окно, у верхнего края строка под Дипи
// и идёт за ней. Настройка «Клик по Дипи открывает» переключает строку, маленькое и большое окно.
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow, screen } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-mini-'))
const MOCK_PORT = 8803
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'ui.theme': process.env.THEME === 'light' ? 'light' : 'dark'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))
process.env.PORT = String(MOCK_PORT)
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)
const set = (win, key, value) => js(win, `window.deepe.setSetting(${JSON.stringify(key)}, ${JSON.stringify(value)}).then((b) => b.values[${JSON.stringify(key)}])`)

async function waitFor(fn, message, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(60)
  }
}

async function shot(win, name) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await wait(350)
  writeFileSync(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
}

/** Вопрос в строку: поле и Enter, как руками. */
async function ask(mini, text) {
  await js(mini, `(() => {
    const input = document.getElementById('input')
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })()`)
}

const busy = (win) => js(win, 'window.deepe.chatCurrent().then((c) => c.busy)')
const answer = (mini) => js(mini, `document.getElementById('answer').textContent`)

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await wait(1200)

  // клик: строка над Дипи, маленькое окно закрыто
  await js(pet, 'window.deepe.chibiClick()')
  const mini = await waitFor(() => byPage('mini'), 'нет строки быстрого вопроса')
  await waitFor(() => mini.isVisible(), 'строка не открылась по клику')
  const popupNow = byPage('popup')
  assert.ok(!popupNow || !popupNow.isVisible(), 'по клику открылось маленькое окно вместо строки')
  let mb = mini.getBounds()
  let cb = byPage('chibi').getBounds()
  assert.equal(await js(mini, `document.getElementById('mini').dataset.side`), 'above')
  assert.ok(mb.y + mb.height <= cb.y + cb.height / 2, `строка не над Дипи: ${JSON.stringify(mb)} при ${JSON.stringify(cb)}`)
  assert.ok(Math.abs(mb.x + mb.width / 2 - (cb.x + cb.width / 2)) < 60 || mb.x <= 16 || mb.x + mb.width >= screen.getPrimaryDisplay().workArea.width - 16, 'строка не по центру Дипи')
  assert.ok(mb.height < 90, `пустая строка высокая: ${mb.height}`)
  assert.equal(await js(mini, `document.getElementById('card').hidden`), true, 'карточка видна до вопроса')
  await shot(mini, 'mini-empty')

  // ответ: карточка над строкой, разметка снята, окно подросло вверх, низ остался у Дипи
  const bottom = mb.y + mb.height
  await ask(mini, 'покажи код')
  await waitFor(async () => (await answer(mini)).includes('Вот пример'), 'ответа нет в карточке')
  await waitFor(async () => !(await busy(mini)), 'задача не закончилась')
  const text = await answer(mini)
  assert.ok(!text.includes('```') && !text.includes('**') && text.includes('• пункт один') && text.includes('жирный и код'), `разметка не снята: ${text}`)
  await waitFor(() => mini.getBounds().height > 110, `окно не подросло под ответ: ${mini.getBounds().height}`)
  mb = mini.getBounds()
  assert.ok(Math.abs(mb.y + mb.height - bottom) <= 2, `низ строки уехал от Дипи: ${mb.y + mb.height} против ${bottom}`)
  assert.equal(await js(mini, `getComputedStyle(document.getElementById('answer')).webkitLineClamp`), '4')
  assert.equal(await js(mini, `document.getElementById('openChatText').textContent`), 'Продолжить в чате')
  assert.equal(await js(mini, `document.getElementById('input').placeholder`), 'Ещё вопрос…')
  await shot(mini, 'mini-answer')

  // вопрос о разрешении в строке: «Отклонить», задача доходит до конца
  await ask(mini, 'скачай установщик')
  await waitFor(() => js(mini, `!document.getElementById('ask').hidden && document.getElementById('ask').textContent.includes('Отклонить')`), 'нет вопроса о разрешении в строке')
  assert.equal(await js(mini, `document.getElementById('stopBtn').hidden`), false, 'нет «Остановить» во время задачи')
  assert.equal(await js(mini, `document.getElementById('input').disabled`), true)
  await shot(mini, 'mini-ask')
  await js(mini, `[...document.querySelectorAll('#ask button')].find((b) => b.textContent === 'Отклонить').click()`)
  await waitFor(() => js(mini, `document.getElementById('ask').hidden`), 'вопрос не закрылся')
  await waitFor(async () => !(await busy(mini)), 'задача после отказа не закончилась')
  await waitFor(() => js(mini, `document.getElementById('sendBtn').hidden === false`), 'кнопка отправки не вернулась')

  // Esc закрывает, повторный клик открывает с тем же ответом; «Продолжить в чате» открывает маленькое окно
  await js(mini, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await waitFor(() => !mini.isVisible(), 'Esc не закрыл строку')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => mini.isVisible(), 'строка не открылась снова')
  assert.equal(await js(mini, `document.getElementById('card').hidden`), false, 'недавний ответ пропал при повторном открытии')
  await js(mini, `document.getElementById('openChat').click()`)
  const popup = await waitFor(() => {
    const p = byPage('popup')
    return p && p.isVisible() ? p : null
  }, '«Продолжить в чате» не открыл маленькое окно')
  await waitFor(() => !mini.isVisible(), 'строка не ушла после «Продолжить в чате»')
  await waitFor(() => js(popup, `document.querySelectorAll('.bubble-assistant').length >= 1`), 'в маленьком окне нет ответа из строки')
  popup.hide()

  // у верхнего края: строка под Дипи и идёт за ней
  const area = screen.getDisplayMatching(cb).workArea
  pet.setPosition(cb.x, area.y)
  await wait(200)
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => mini.isVisible(), 'строка не открылась у края')
  await waitFor(() => js(mini, `document.getElementById('mini').dataset.side === 'below'`), 'у верхнего края строка не под Дипи')
  cb = pet.getBounds()
  mb = mini.getBounds()
  assert.ok(mb.y >= cb.y + cb.height / 2, `строка не под Дипи: ${JSON.stringify(mb)} при ${JSON.stringify(cb)}`)
  assert.ok(mb.y + mb.height <= area.y + area.height, 'строка ниже экрана')
  await shot(mini, 'mini-below')
  pet.setPosition(cb.x - 200, area.y + Math.round(area.height / 2))
  await waitFor(() => js(mini, `document.getElementById('mini').dataset.side === 'above'`), 'строка не пошла за Дипи')
  await waitFor(() => Math.abs(mini.getBounds().x + mini.getBounds().width / 2 - (pet.getBounds().x + pet.getBounds().width / 2)) < 60, 'строка не сдвинулась за Дипи')
  await js(mini, `document.getElementById('closeBtn').click()`)
  await waitFor(() => !mini.isVisible(), 'крестик не закрыл строку')

  // «Клик по Дипи открывает»: маленькое окно, большое окно, снова строка
  assert.equal(await set(pet, 'ui.clickOpens', 'popup'), 'popup')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => popup.isVisible(), 'настройка «маленькое окно» не сработала')
  assert.ok(!mini.isVisible(), 'строка открылась вместе с маленьким окном')
  popup.hide()
  assert.equal(await set(pet, 'ui.clickOpens', 'panel'), 'panel')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => {
    const p = byPage('panel')
    return p && p.isVisible()
  }, 'настройка «большое окно» не сработала')
  byPage('panel').hide()
  await set(pet, 'ui.clickOpens', 'mini')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => mini.isVisible(), 'строка не вернулась')

  console.log('ok: строка быстрого вопроса: над Дипи, ответ без разметки, разрешение в строке, «Продолжить в чате», под Дипи у края, настройка клика')
}

main().then(() => {
  console.log('PASS check-mini')
  app.exit(0)
}, (err) => {
  console.error(err)
  app.exit(1)
})
