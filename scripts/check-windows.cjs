// Run after building, with: pnpm exec electron scripts/check-windows.cjs
// Размеры окон чата и букв в настоящем Electron:
// - «Маленькое окно чата» (ui.popupWidth, ui.popupHeight): при открытии и сразу у открытого окна, не больше экрана;
// - «Большое окно чата» (ui.panelWidth, ui.panelHeight): так же, растянутое мышью окно пишет размер в настройки,
//   поле в открытых настройках показывает новое число, новое окно после закрытия открывается этим размером;
// - «Размер текста» (ui.fontScale): буквы мини-чата, панели и меню, меню меряется заново.
// DEEPE_SHOTS=<папка>: снимки окон при 130%.
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow, screen } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-windows-'))
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)

async function waitFor(fn, message, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(50)
  }
}

async function shot(win, name) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await wait(300)
  writeFileSync(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
}

const set = (win, key, value) => js(win, `window.deepe.setSetting(${JSON.stringify(key)}, ${JSON.stringify(value)}).then((b) => b.values[${JSON.stringify(key)}])`)
const values = (win) => js(win, 'window.deepe.getSettings().then((b) => b.values)')
const size = (win) => {
  const b = win.getBounds()
  return [b.width, b.height]
}
const near = (a, b) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2

/** Окно целиком на рабочей области монитора. */
function onScreen(win, what) {
  const b = win.getBounds()
  const a = screen.getDisplayMatching(b).workArea
  assert.ok(b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height, `${what} за краем экрана: ${JSON.stringify(b)} при ${JSON.stringify(a)}`)
}

async function checkPopup(pet) {
  const popup = await waitFor(() => byPage('popup'), 'нет мини-чата')
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => popup.isVisible(), 'мини-чат не открылся по клику')
  assert.deepEqual(size(popup), [380, 440], 'мини-чат не обычного размера')
  assert.equal(await set(popup, 'ui.popupWidth', 520), 520)
  assert.equal(await set(popup, 'ui.popupHeight', 600), 600)
  await waitFor(() => near(size(popup), [520, 600]), `открытый мини-чат не стал 520 × 600: ${size(popup)}`)
  onScreen(popup, 'мини-чат')
  // выше экрана: окно во всю высоту рабочей области без отступов по 8 px
  const area = screen.getDisplayMatching(popup.getBounds()).workArea
  await set(popup, 'ui.popupHeight', 1200)
  await waitFor(() => size(popup)[1] === Math.min(1200, area.height - 16), `высокий мини-чат не ограничен экраном: ${size(popup)}`)
  onScreen(popup, 'высокий мини-чат')
  await set(popup, 'ui.popupHeight', 600)
  // закрыли и открыли: размер из настроек
  popup.hide()
  await js(pet, 'window.deepe.chibiClick()')
  await waitFor(() => popup.isVisible(), 'мини-чат не открылся снова')
  assert.ok(near(size(popup), [520, 600]), `мини-чат открылся не 520 × 600: ${size(popup)}`)
  console.log(`ok: маленькое окно чата: 380 × 440 → ${size(popup).join(' × ')}, выше экрана ограничено`)
  return popup
}

async function checkPanel(popup) {
  // поля размеров окон на странице раздела «Интерфейс и уведомления»
  await js(popup, `window.deepe.openSettings('interface')`)
  let panel = await waitFor(() => {
    const p = byPage('panel')
    return p && p.isVisible() ? p : null
  }, 'большое окно не открылось')
  assert.deepEqual(size(panel), [430, 660], 'большое окно не обычного размера')
  await waitFor(() => js(panel, `!!document.querySelector('[data-key="ui.panelWidth"]')`), 'нет поля ширины большого окна')
  assert.equal(await set(panel, 'ui.panelWidth', 700), 700)
  await waitFor(() => size(panel)[0] === 700, `открытое большое окно не стало шире: ${size(panel)}`)
  onScreen(panel, 'большое окно')
  // растянули мышью: размер в настройках и в поле открытых настроек
  panel.setSize(820, 720)
  await waitFor(async () => {
    const v = await values(panel)
    return v['ui.panelWidth'] === 820 && v['ui.panelHeight'] === 720
  }, 'растянутое большое окно не запомнило размер')
  await waitFor(() => js(panel, `document.querySelector('[data-key="ui.panelWidth"]').value === '820'`), 'поле ширины в настройках не обновилось')
  // окно закрыли совсем (через 10 минут скрытия оно уничтожается): новое открывается запомненным размером
  panel.destroy()
  await js(popup, `window.deepe.openPanel('chat')`)
  panel = await waitFor(() => {
    const p = byPage('panel')
    return p && p.isVisible() ? p : null
  }, 'большое окно не открылось заново')
  // на экране ниже 736 px (раннер Windows: рабочая область 720 px) окно ограничено рабочей областью без отступов по 8 px
  const area = screen.getDisplayMatching(panel.getBounds()).workArea
  const fit = [Math.min(820, area.width - 16), Math.min(720, area.height - 16)]
  assert.ok(near(size(panel), fit), `новое большое окно не ${fit.join(' × ')}: ${size(panel)}`)
  // обычный размер из настроек: окно уменьшается и не пишет размер обратно
  await set(panel, 'ui.panelWidth', 430)
  await set(panel, 'ui.panelHeight', 660)
  await waitFor(() => near(size(panel), [430, 660]), `большое окно не вернулось к 430 × 660: ${size(panel)}`)
  await wait(800)
  const v = await values(panel)
  assert.deepEqual([v['ui.panelWidth'], v['ui.panelHeight']], [430, 660], 'размер, поставленный настройкой, переписан событием resize')
  console.log(`ok: большое окно чата: 430 × 660 → 700, растянуто до 820 × 720 и запомнено, новое окно ${fit.join(' × ')}`)
  return panel
}

const fontPx = (win, selector) => js(win, `parseFloat(getComputedStyle(document.querySelector(${JSON.stringify(selector)})).fontSize)`)

async function menuSize(pet) {
  await js(pet, 'window.deepe.chibiMenu()')
  const menu = await waitFor(() => {
    const m = byPage('menu')
    return m && m.isVisible() ? m : null
  }, 'меню не открылось')
  await wait(400)
  const s = size(menu)
  await js(menu, 'window.deepe.menuClose()')
  await waitFor(() => !menu.isVisible(), 'меню не закрылось')
  return { menu, s }
}

async function checkFont(pet, popup, panel) {
  const before = { popup: await fontPx(popup, '#input'), panel: await fontPx(panel, '.tab') }
  const menu100 = (await menuSize(pet)).s
  assert.equal(await set(panel, 'ui.fontScale', 130), 130)
  await waitFor(async () => Math.abs((await fontPx(popup, '#input')) - before.popup * 1.3) < 0.2, 'буквы мини-чата не выросли')
  await waitFor(async () => Math.abs((await fontPx(panel, '.tab')) - before.panel * 1.3) < 0.2, 'буквы большого окна не выросли')
  const { menu, s: menu130 } = await menuSize(pet)
  assert.equal(await js(menu, `getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim()`), '1.3', 'меню без «Размера текста»')
  // пункты по 30 px: при 130% растёт ширина, высота растёт, когда буквам тесно
  assert.ok(menu130[0] > menu100[0] && menu130[1] >= menu100[1], `меню не стало больше с буквами: ${menu100} → ${menu130}`)
  // рамки окон от букв не зависят
  assert.ok(near(size(popup), [520, 600]), 'мини-чат поменял размер от букв')
  await shot(popup, 'popup-130')
  await shot(panel, 'panel-130')
  // за пределами настройки: 80 и 150
  assert.equal(await set(panel, 'ui.fontScale', 300), 150)
  assert.equal(await set(panel, 'ui.fontScale', 10), 80)
  await set(panel, 'ui.fontScale', 100)
  console.log(`ok: размер текста: мини-чат ${before.popup} → ${(before.popup * 1.3).toFixed(1)} px, меню ${menu100.join(' × ')} → ${menu130.join(' × ')}`)
}

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await waitFor(() => pet.isVisible(), 'Дипи не на экране')
  await wait(1200)
  const popup = await checkPopup(pet)
  const panel = await checkPanel(popup)
  await checkFont(pet, popup, panel)
  console.log('PASS: размеры окон чата и текста')
  app.exit(0)
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
