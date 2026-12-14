// Run after building, with: pnpm exec electron scripts/check-select-menu.cjs
// Открытые списки <select> в стиле окна (src/renderer/shared/select-menu.ts) в настоящем Electron:
// - выбор усилия у поля ввода в маленьком окне: мышь открывает своё меню, а не системный список, пункты с
//   подсказками и отметкой выбранного, стрелки и Enter выбирают, Esc закрывает только меню, клик по пункту выбирает;
// - значение, поставленное программой (настройка из другого окна), видно в следующем открытом меню;
// - поле в настройках большого окна: выбор пишет настройку, меню закрывается при прокрутке страницы;
// - пробел и F4 открывают меню с клавиатуры, Tab закрывает, отключённое поле не открывается.
// DEEPE_SHOTS=<папка>: снимки меню в тёмной и светлой теме.
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-select-'))
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'ui.clickOpens': 'popup'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)
const values = (win) => js(win, 'window.deepe.getSettings().then((b) => b.values)')

async function waitFor(fn, message, ms = 10000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(40)
  }
}

async function shot(win, name) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await wait(250)
  writeFileSync(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
}

/** Нажатие левой кнопкой по середине элемента, как пользователь. */
async function click(win, selector) {
  const r = await js(win, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
  win.focus()
  win.webContents.focus()
  win.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  win.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await wait(80)
}

async function key(win, keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
  if (keyCode.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers })
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  await wait(80)
}

const menu = (win) => js(win, `(() => {
  const m = document.querySelector('.selmenu')
  if (!m) return null
  const items = [...m.querySelectorAll('.selmenu-item')]
  return {
    labels: items.map((i) => i.querySelector('.selmenu-label').textContent),
    hints: items.map((i) => i.querySelector('.selmenu-hint')?.textContent ?? ''),
    chosen: items.filter((i) => i.classList.contains('chosen')).map((i) => i.querySelector('.selmenu-label').textContent),
    active: m.querySelector('.selmenu-item.active .selmenu-label')?.textContent ?? '',
    box: (() => { const r = m.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom] })(),
    view: [document.documentElement.clientWidth, document.documentElement.clientHeight],
    bg: getComputedStyle(m).backgroundColor
  }
})()`)

async function checkComposer(pet) {
  const popup = await waitFor(() => byPage('popup'), 'нет маленького окна')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => popup.isVisible(), 'маленькое окно не открылось')
  await wait(500)
  const chip = '.effort-chip select'
  await click(popup, chip)
  const m = await waitFor(() => menu(popup), 'по нажатию мыши своё меню не открылось')
  assert.deepEqual(m.labels, ['Без размышления', 'Низкое', 'Обычное', 'Максимум', 'Авто'])
  assert.deepEqual(m.chosen, ['Обычное'], 'в меню не отмечено «Обычное»')
  assert.equal(m.active, 'Обычное', 'выделен не выбранный пункт')
  assert.ok(m.hints.every((h) => h.length > 0), 'у пунктов нет подсказок')
  const [l, t, r, b] = m.box
  assert.ok(l >= 0 && t >= 0 && r <= m.view[0] && b <= m.view[1], `меню за краем окна: ${m.box} при ${m.view}`)
  await shot(popup, 'select-composer-dark')
  // стрелки и Enter: «Максимум»
  await key(popup, 'Down')
  assert.equal((await menu(popup)).active, 'Максимум')
  await key(popup, 'Down')
  assert.equal((await menu(popup)).active, 'Авто')
  await key(popup, 'Down')
  assert.equal((await menu(popup)).active, 'Авто', 'стрелка вниз ушла за последний пункт')
  await key(popup, 'Up')
  assert.equal((await menu(popup)).active, 'Максимум')
  await key(popup, 'Return')
  await waitFor(async () => !(await menu(popup)), 'Enter не закрыл меню')
  await waitFor(async () => (await values(popup))['model.reasoningEffort'] === 'max', 'Enter не выбрал «Максимум»')
  assert.equal(await js(popup, `document.querySelector(${JSON.stringify(chip)}).value`), 'max')
  // Esc закрывает меню, окно остаётся
  await click(popup, chip)
  await waitFor(() => menu(popup), 'меню не открылось второй раз')
  await key(popup, 'Escape')
  await waitFor(async () => !(await menu(popup)), 'Esc не закрыл меню')
  await wait(200)
  assert.ok(popup.isVisible(), 'Esc в меню закрыл и маленькое окно')
  assert.equal(await js(popup, `document.activeElement === document.querySelector(${JSON.stringify(chip)})`), true, 'после Esc фокус не на поле')
  // пробел открывает, клик по пункту выбирает
  await key(popup, ' ')
  await waitFor(() => menu(popup), 'пробел не открыл меню')
  await click(popup, '.selmenu-item:first-child')
  await waitFor(async () => (await values(popup))['model.thinking'] === false, 'клик по «Без размышления» не выключил размышление')
  assert.equal(await menu(popup), null, 'меню не закрылось после выбора')
  // значение от программы: настройка из другого окна, меню показывает новое
  await js(pet, `window.deepe.setSetting('model.thinking', true).then(() => window.deepe.setSetting('model.reasoningEffort', 'low'))`)
  await waitFor(() => js(popup, `document.querySelector(${JSON.stringify(chip)}).value === 'low'`), 'поле не получило новое значение')
  await key(popup, 'F4')
  const fresh = await waitFor(() => menu(popup), 'F4 не открыл меню')
  assert.deepEqual(fresh.chosen, ['Низкое'], 'меню не показало значение, поставленное программой')
  await key(popup, 'Tab')
  await waitFor(async () => !(await menu(popup)), 'Tab не закрыл меню')
  // светлая тема
  await js(pet, `window.deepe.setSetting('ui.theme', 'light')`)
  await waitFor(() => js(popup, `document.documentElement.dataset.theme === 'light'`), 'светлая тема не применилась')
  await click(popup, chip)
  const light = await waitFor(() => menu(popup), 'меню в светлой теме не открылось')
  assert.notEqual(light.bg, m.bg, 'фон меню в светлой теме тот же, что в тёмной')
  await shot(popup, 'select-composer-light')
  await key(popup, 'Escape')
  await js(pet, `window.deepe.setSetting('ui.theme', 'dark')`)
  // отключённое поле не открывается
  await js(popup, `document.querySelector(${JSON.stringify(chip)}).disabled = true`)
  await click(popup, chip)
  await wait(150)
  assert.equal(await menu(popup), null, 'отключённое поле открыло меню')
  await js(popup, `document.querySelector(${JSON.stringify(chip)}).disabled = false`)
  console.log('ok: усилие у поля ввода: своё меню мышью, пробелом и F4, стрелки, Enter, Esc, клик, значение от программы, светлая тема')
  return popup
}

async function checkSettings(popup) {
  await js(popup, `window.deepe.openSettings('model')`)
  const panel = await waitFor(() => {
    const p = byPage('panel')
    return p && p.isVisible() ? p : null
  }, 'большое окно не открылось')
  const field = '[data-key="model.chatModel"]'
  await waitFor(() => js(panel, `!!document.querySelector('${field}')`), 'нет поля «Модель для текста»')
  await js(panel, `document.querySelector('${field}').scrollIntoView({ block: 'center' })`)
  await wait(150)
  await click(panel, field)
  const m = await waitFor(() => menu(panel), 'поле в настройках не открыло своё меню')
  assert.equal(m.labels.length, 2)
  assert.deepEqual(m.chosen, ['deepseek-flash (быстрая, видит картинки)'])
  const [l, t, r, b] = m.box
  assert.ok(l >= 0 && t >= 0 && r <= m.view[0] && b <= m.view[1], `меню за краем окна: ${m.box} при ${m.view}`)
  await shot(panel, 'select-settings-dark')
  await click(panel, '.selmenu-item:nth-child(2)')
  await waitFor(async () => (await values(panel))['model.chatModel'] === 'deepseek-v4-pro', 'выбор в меню не записал настройку')
  // прокрутка страницы закрывает меню
  await click(panel, field)
  await waitFor(() => menu(panel), 'меню не открылось снова')
  const at = await js(panel, `(() => { const r = document.querySelector('${field}').getBoundingClientRect(); return { x: Math.round(r.left + 4), y: Math.round(r.top - 30) } })()`)
  panel.webContents.sendInputEvent({ type: 'mouseWheel', x: at.x, y: Math.max(5, at.y), deltaX: 0, deltaY: -120 })
  await waitFor(async () => !(await menu(panel)), 'прокрутка страницы не закрыла меню')
  // клик мимо закрывает
  await click(panel, field)
  await waitFor(() => menu(panel), 'меню не открылось в третий раз')
  await click(panel, '.tab[data-view="settings"]')
  await waitFor(async () => !(await menu(panel)), 'клик мимо не закрыл меню')
  console.log('ok: поле в настройках: своё меню, выбор пишет настройку, прокрутка и клик мимо закрывают')
}

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await waitFor(() => pet.isVisible(), 'Дипи не на экране')
  await wait(1000)
  const popup = await checkComposer(pet)
  await checkSettings(popup)
  console.log('PASS: списки <select> в стиле окна')
  app.exit(0)
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
