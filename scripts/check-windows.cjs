// Run after building, with: pnpm exec electron scripts/check-windows.cjs
// Размеры окон чата и букв в настоящем Electron:
// - «Маленькое окно чата» (ui.popupWidth, ui.popupHeight): при открытии и сразу у открытого окна, не больше экрана;
// - «Большое окно чата» (ui.panelWidth, ui.panelHeight): так же, растянутое мышью окно пишет размер в настройки,
//   поле в открытых настройках показывает новое число, новое окно после закрытия открывается этим размером;
// - «Размер текста»: общий множитель ui.fontScale и ползунки частей (чат, маленькое окно, меню и заголовки),
//   буквы мини-чата, панели и меню, меню меряется заново, итог от 0.5 до 2;
// - окно приложения «На весь экран»: та же вкладка, обои и затемнение, Esc его не закрывает, не меньше
//   720 × 520, границы запоминаются, колонка истории от 1100 px, «Вернуть в окно» к окну у Дипи.
// DEEPE_SHOTS=<папка>: снимки окон при множителе 1.3.
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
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
    'walk.wander': false,
    // клик по Дипи открывает маленькое окно (по умолчанию строку быстрого вопроса, её проверяет check-mini)
    'ui.clickOpens': 'popup'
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
  // большое окно на вкладке чата: поле ввода чата берёт ползунок «Чат», вкладки окна «Меню и заголовки окон»
  const chatInput = '.content[data-view="chat"] textarea'
  await waitFor(() => js(panel, `!!document.querySelector(${JSON.stringify(chatInput)})`), 'в большом окне нет поля ввода чата')
  const before = { popup: await fontPx(popup, '#input'), panel: await fontPx(panel, '.tab'), chat: await fontPx(panel, chatInput) }
  const grown = async () => ({
    popup: (await fontPx(popup, '#input')) / before.popup,
    tab: (await fontPx(panel, '.tab')) / before.panel,
    chat: (await fontPx(panel, chatInput)) / before.chat
  })
  // во сколько раз выросли буквы: маленькое окно, вкладки большого окна, поле ввода его чата
  const expect = async (popupK, tabK, chatK, what) => {
    let g = await grown()
    const ok = () => Math.abs(g.popup - popupK) < 0.02 && Math.abs(g.tab - tabK) < 0.02 && Math.abs(g.chat - chatK) < 0.02
    await waitFor(async () => {
      g = await grown()
      return ok()
    }, `${what}: ждали ${popupK} / ${tabK} / ${chatK}`).catch((err) => {
      throw new Error(`${err.message}, вышло ${JSON.stringify(g)}`)
    })
  }
  const menu100 = (await menuSize(pet)).s
  // общий множитель: всё сразу
  assert.equal(await set(panel, 'ui.fontScale', 1.3), 1.3)
  await expect(1.3, 1.3, 1.3, 'общий множитель 1.3')
  const { menu, s: menu130 } = await menuSize(pet)
  assert.equal(await js(menu, `getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim()`), '1.3', 'меню без «Размера текста»')
  // пункты по 30 px: при 1.3 растёт ширина, высота растёт, когда буквам тесно
  assert.ok(menu130[0] > menu100[0] && menu130[1] >= menu100[1], `меню не стало больше с буквами: ${menu100} → ${menu130}`)
  // рамки окон от букв не зависят
  assert.ok(near(size(popup), [520, 600]), 'мини-чат поменял размер от букв')
  await shot(popup, 'popup-130')
  await shot(panel, 'panel-130')
  // ползунки частей умножаются на общий и трогают только свою часть
  assert.equal(await set(panel, 'ui.fontChat', 150), 150)
  await expect(1.3, 1.3, 1.95, 'чат 150%')
  assert.equal(await set(panel, 'ui.fontPopup', 50), 50)
  await expect(0.65, 1.3, 1.95, 'маленькое окно 50%')
  assert.equal(await set(panel, 'ui.fontWindows', 120), 120)
  await expect(0.65, 1.56, 1.95, 'меню и заголовки 120%')
  await shot(panel, 'panel-parts')
  // итог не больше 2 и не меньше 0.5
  assert.equal(await set(panel, 'ui.fontChat', 200), 200)
  await expect(0.65, 1.56, 2, 'потолок 2')
  assert.equal(await set(panel, 'ui.fontScale', 0.05), 0.05)
  await expect(0.5, 0.5, 0.5, 'пол 0.5')
  // за пределами настройки: 0.05…2 и 50…200%
  assert.equal(await set(panel, 'ui.fontScale', 300), 2)
  assert.equal(await set(panel, 'ui.fontScale', 0.001), 0.05)
  assert.equal(await set(panel, 'ui.fontChat', 500), 200)
  assert.equal(await set(panel, 'ui.fontChat', 1), 50)
  for (const key of ['ui.fontChat', 'ui.fontPopup', 'ui.fontWindows']) await set(panel, key, 100)
  await set(panel, 'ui.fontScale', 1)
  await expect(1, 1, 1, 'возврат к обычному')
  console.log(`ok: размер текста: мини-чат ${before.popup} → ${(before.popup * 1.3).toFixed(1)} px, чат 150% и окно 50% отдельно, меню ${menu100.join(' × ')} → ${menu130.join(' × ')}`)
}

const byApp = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/panel/index.html?shell=app'))
const state = () => JSON.parse(readFileSync(join(profile, 'state.json'), 'utf8'))
const shown = (win) => js(win, `(() => { const c = document.querySelector('.history-col'); return Boolean(c && getComputedStyle(c).display !== 'none') })()`)

async function checkApp(popup) {
  // «На весь экран» из настроек окна у Дипи: окно приложения на той же вкладке, окно у Дипи закрывается
  const float = byPage('panel')
  await js(float, `document.querySelector('.tab[data-view="settings"]').click()`)
  await js(float, `document.getElementById('appBtn').click()`)
  const win = await waitFor(() => {
    const w = byApp()
    return w && w.isVisible() ? w : null
  }, 'окно приложения не открылось')
  await waitFor(() => float.isDestroyed(), 'окно у Дипи осталось рядом с окном приложения')
  assert.equal(state().panelShell, 'app', 'выбор оболочки не запомнен')
  assert.deepEqual(win.getMinimumSize(), [720, 520], 'окно приложения меньше 720 × 520')
  assert.ok(win.isResizable(), 'окно приложения нельзя тянуть за край')
  if (process.platform === 'win32') {
    assert.ok(win.isMaximized(), 'окно приложения в первый раз не развёрнуто')
    // родные кнопки Windows справа: шапка оставляет под них место
    const pad = await js(win, `parseFloat(getComputedStyle(document.querySelector('.titlebar')).paddingRight)`)
    assert.ok(pad > 80, `шапка не оставила место кнопкам Windows: ${pad} px`)
  }
  await waitFor(() => js(win, `document.documentElement.dataset.shell === 'app' && document.querySelector('.tab.active')?.dataset.view === 'settings'`), 'окно приложения не на вкладке «Настройки»')
  // обои: встроенные, затемнение из настроек, «Без обоев», своя картинка без файла показывает встроенные
  const wall = `getComputedStyle(document.documentElement).getPropertyValue('--wall-image')`
  await waitFor(() => js(win, `${wall}.includes('wallpaper/sea.webp')`), 'нет встроенных обоев')
  assert.equal(await set(win, 'ui.wallpaperDim', 40), 40)
  await waitFor(() => js(win, `document.documentElement.style.getPropertyValue('--wall-dim') === '0.4'`), 'затемнение обоев не применилось')
  await set(win, 'ui.wallpaper', 'none')
  await waitFor(() => js(win, `document.documentElement.dataset.wall === 'none'`), '«Без обоев» не применилось')
  await set(win, 'ui.wallpaper', 'custom')
  await waitFor(() => js(win, `document.documentElement.dataset.wall === 'image' && ${wall}.includes('wallpaper/sea.webp')`), 'без своей картинки нет встроенных обоев')
  await set(win, 'ui.wallpaper', 'sea')
  // Esc закрывает только меню: окно приложения остаётся
  await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await wait(500)
  assert.ok(win.isVisible(), 'Esc закрыл окно приложения')
  // окно меньше 1100 px: история кнопкой, шире: колонкой слева
  await js(win, `document.querySelector('.tab[data-view="chat"]').click()`)
  await waitFor(() => js(win, `!!document.querySelector('.chat-layout .history-col')`), 'нет колонки истории в окне приложения')
  if (win.isMaximized()) win.unmaximize()
  await wait(300)
  win.setBounds({ x: 60, y: 50, width: 900, height: 600 })
  await waitFor(async () => !(await shown(win)), 'колонка истории видна у окна 900 px')
  win.setBounds({ x: 60, y: 50, width: 1200, height: 700 })
  await waitFor(() => shown(win), 'нет колонки истории у окна 1200 px')
  await waitFor(() => state().appBounds?.width === 1200 && state().appMaximized === false, `границы окна приложения не запомнились: ${JSON.stringify(state())}`)
  const saved = state().appBounds
  win.setSize(500, 400)
  await wait(300)
  assert.ok(size(win)[0] >= 720 && size(win)[1] >= 520, `окно приложения стало меньше 720 × 520: ${size(win)}`)
  win.setBounds(saved)
  await waitFor(() => state().appBounds?.width === 1200, 'границы не вернулись')
  // закрыли совсем: снова окно приложения с теми же границами
  win.destroy()
  await js(popup, `window.deepe.openPanel('chat')`)
  const again = await waitFor(() => {
    const w = byApp()
    return w && w.isVisible() ? w : null
  }, 'окно приложения не открылось заново')
  // на мониторе уже 1200 px (Windows в CI: 1024 × 768) окно открывается по рабочей области
  const area = screen.getDisplayMatching(saved).workArea
  const expected = [Math.min(saved.width, area.width), Math.min(saved.height, area.height)]
  assert.ok(near(size(again), expected), `новое окно приложения не ${expected.join(' × ')}: ${size(again)}`)
  const placed = again.getBounds()
  assert.ok(placed.x >= area.x - 8 && placed.x + placed.width <= area.x + area.width + 8, `окно приложения вышло за монитор: ${JSON.stringify(placed)}`)
  assert.ok(!again.isMaximized(), 'окно приложения развернулось, хотя было обычным')
  // «Вернуть в окно»: окно у Дипи, окно приложения закрывается
  await waitFor(() => js(again, `!!document.getElementById('compactBtn')`), 'нет кнопки «Вернуть в окно»')
  await js(again, `document.getElementById('compactBtn').click()`)
  const back = await waitFor(() => {
    const p = byPage('panel')
    return p && p.isVisible() ? p : null
  }, 'окно у Дипи не вернулось')
  await waitFor(() => again.isDestroyed(), 'окно приложения не закрылось')
  assert.equal(state().panelShell, 'float', 'возврат в окно не запомнен')
  await waitFor(() => js(back, `!document.getElementById('appBtn').hidden && !document.documentElement.dataset.shell`), 'у окна у Дипи нет кнопки «На весь экран»')
  console.log(`ok: окно приложения: та же вкладка, обои, Esc не закрывает, ${saved.width} × ${saved.height} запомнено, колонка истории от 1100 px, назад в окно`)
}

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await waitFor(() => pet.isVisible(), 'Дипи не на экране')
  await wait(1200)
  const popup = await checkPopup(pet)
  const panel = await checkPanel(popup)
  await checkFont(pet, popup, panel)
  await checkApp(popup)
  console.log('PASS: размеры окон чата и текста, окно приложения')
  app.exit(0)
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
