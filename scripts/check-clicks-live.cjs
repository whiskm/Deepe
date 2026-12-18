// Живая проверка «Расширенные возможности» → «Настройка кликов» на собранном приложении.
// Запуск после electron-vite build: node_modules\.bin\electron scripts/check-clicks-live.cjs
const assert = require('node:assert/strict')
const { app, BrowserWindow, globalShortcut } = require('electron')
const { mkdtempSync, writeFileSync, mkdirSync, realpathSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const root = process.env.DEEPE_ROOT || resolve(__dirname, '..')
// журнал на диск: на Windows stdout Electron иногда теряется
const LOG = join(root, 'clicks-live.log')
try { require('node:fs').writeFileSync(LOG, '') } catch {}
for (const level of ['log', 'error']) {
  const orig = console[level].bind(console)
  console[level] = (...a) => { orig(...a); try { require('node:fs').appendFileSync(LOG, a.map(x => x instanceof Error ? x.stack : String(x)).join(' ') + '\n') } catch {} }
}
// профиль на том же диске, что и проект: в AppData на некоторых ПК Electron не может писать
const dir = realpathSync.native(mkdtempSync(join(root, '.tmp-clicks-')))
const project = join(dir, 'project')
mkdirSync(project)
app.setAppPath(root)
app.setPath('userData', dir)
const put = (name, value) => writeFileSync(join(dir, name + '.json'), JSON.stringify(value))
const port = 8841
put('state', { keyGreeted: true, onboarded: true })
put('secrets', { apiKey: 'plain:' + Buffer.from('mock-only').toString('base64') })
put('settings', {
  version: 6,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '', 'voice.hotkey': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false, 'character.reactToClicks': false,
    'model.baseUrl': `http://127.0.0.1:${port}`, 'agent.confirmations': 'never', 'agent.allowedDirs': project,
    'ui.clickOpens': 'popup', 'ui.toasts': false, 'ui.sound': false,
    'limits.chat.enabled': false, 'limits.week.enabled': false
  }
})
process.env.PORT = String(port)
require(join(root, 'scripts', 'mock-deepseek.js'))
process.on('uncaughtException', fail)
require(join(root, 'out/main/index.js'))

function fail(err) { console.error('FAIL', err); app.exit(1) }
const wait = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, what, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await fn()
    if (result) return result
    await wait(50)
  }
  throw new Error(what)
}
const page = id => until(() => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${id}/index.html`) && !w.webContents.isLoading()), `Нет окна ${id}`)
const js = (win, script) => win.webContents.executeJavaScript(script)
const pet = () => page('chibi')
const panel = () => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('/panel/index.html'))
const panelVisible = () => until(() => { const p = panel(); return p && p.isVisible() ? p : null }, 'Большое окно не открылось')
const panelHidden = p => until(() => !p.isVisible(), 'Большое окно не скрылось')
const activeTab = p => js(p, `document.querySelector('.tab.active')?.dataset.view ?? ''`)
const click = async (mods = {}) => js(await pet(), `window.deepe.chibiClick(${JSON.stringify({ ctrl: false, alt: false, shift: false, ...mods })})`)
const counter = async () => js(await pet(), `(() => { const c = document.getElementById('clickCounter'); return { hidden: c.hidden, count: document.getElementById('clickCount').textContent, target: document.getElementById('clickTarget').textContent, mods: document.getElementById('clickMods').hidden ? '' : document.getElementById('clickMods').textContent } })()`)
const winPage = id => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes(`/${id}/index.html`))
const shown = id => { const w = winPage(id); return Boolean(w && w.isVisible()) }
const panelApp = () => { const p = panel(); return Boolean(p && p.isVisible() && p.webContents.getURL().includes('shell=app')) }
const setRules = async list => {
  await js(await pet(), `window.deepe.setSetting('clicks.rules', ${JSON.stringify(JSON.stringify(list))})`)
  await wait(120)
}
/** Правило «1 клик → действие» и один клик; ждём паузу серии и выполнение цепочки. */
const ruleAction = async name => {
  await setRules([{ id: 'wx', enabled: true, trigger: { kind: 'clicks', count: 1, mods: [] }, actions: [{ type: 'ability', name }] }])
  await click()
  await wait(700)
}
const rules = [
  { id: 'r1', enabled: true, trigger: { kind: 'clicks', count: 2, mods: [] }, actions: [{ type: 'ability', name: 'open_stats' }] },
  { id: 'r2', enabled: true, trigger: { kind: 'clicks', count: 1, mods: ['ctrl'] }, actions: [{ type: 'ability', name: 'open_chat' }] },
  { id: 'r3', enabled: true, trigger: { kind: 'clicks', count: 3, mods: ['alt'] }, actions: [{ type: 'ability', name: 'open_stats' }] },
  { id: 'r4', enabled: true, trigger: { kind: 'hotkey', accelerator: 'Control+Alt+Shift+F10' }, actions: [{ type: 'ability', name: 'open_chat' }] },
  { id: 'r5', enabled: true, trigger: { kind: 'clicks', count: 1, mods: ['shift'] }, actions: [{ type: 'animation', name: 'happy' }] }
]

async function main() {
  await app.whenReady()
  const petWin = await pet()

  // 1. Без правил клик работает по-старому: ui.clickOpens = popup
  await js(petWin, 'window.deepe.chibiClick()')
  const popup = await page('popup')
  await until(() => popup.isVisible(), 'Диалог не открылся без правил')
  popup.hide()
  console.log('ok: без правил клик открывает окно по ui.clickOpens')

  // 2. Сохраняем правила и проверяем горячую клавишу
  const saved = await js(petWin, `window.deepe.setSetting('clicks.rules', ${JSON.stringify(JSON.stringify(rules))})`)
  assert.ok(saved && saved.values, 'настройки не вернулись')
  await until(async () => (await js(petWin, 'window.deepe.hotkeyErrors()')).length === 0, 'горячая клавиша правила не зарегистрировалась')
  assert.ok(globalShortcut.isRegistered('Control+Alt+Shift+F10'), 'горячая клавиша Control+Alt+Shift+F10 не зарегистрирована в системе')
  console.log('ok: правило на горячую клавишу зарегистрировано глобально')

  // 3. Один обычный клик: правило на 2 клика ждёт, счётчик «1 / 2», диалог не открывается
  await click()
  await until(async () => !(await counter()).hidden, 'счётчик кликов не появился')
  let c = await counter()
  assert.equal(c.count, '1', `счётчик: ${JSON.stringify(c)}`)
  assert.equal(c.target.trim(), '/ 2', `цель счётчика: ${JSON.stringify(c)}`)
  await wait(650)
  c = await counter()
  assert.equal(c.hidden, true, 'счётчик не погас после паузы')
  assert.ok(!panel()?.isVisible(), 'большое окно открылось на 1 клик без правила')
  console.log('ok: счётчик «1 / 2» и пауза серии 400 мс')

  // 4. Два клика подряд — правило 2 клика открывает статистику
  await click()
  await wait(120)
  await click()
  let p = await panelVisible()
  await until(async () => (await activeTab(p)) === 'stats', 'по 2 кликам открылась не статистика')
  console.log('ok: 2 клика → open_stats')

  // 5. Клик с Ctrl — своё правило (открыть чат)
  await js(p, 'window.deepe.closePanel()')
  await panelHidden(p)
  await click({ ctrl: true })
  p = await panelVisible()
  await until(async () => (await activeTab(p)) === 'chat', 'клик с Ctrl открыл не чат')
  await js(p, 'window.deepe.closePanel()')
  await panelHidden(p)
  console.log('ok: Ctrl + клик → open_chat')

  // 6. Кликов больше, чем правил: 5 с Alt → ближайшее меньшее (3 с Alt) → статистика
  for (let i = 0; i < 5; i++) { await click({ alt: true }); await wait(60) }
  p = await panelVisible()
  await until(async () => (await activeTab(p)) === 'stats', '5 кликов с Alt не дали правило на 3 клика Alt')
  await js(p, 'window.deepe.closePanel()')
  await panelHidden(p)
  console.log('ok: 5 кликов с Alt → ближайшее правило 3 клика')

  // 6b. Медленная серия: пауза между кликами 150 мс меньше паузы серии 400 мс — серия обязана дойти до 5.
  // Раньше серию обрывал таймер первого клика (через 400 мс от начала), и правило на 5 не срабатывало.
  const slowRules = [
    { id: 's2', enabled: true, trigger: { kind: 'clicks', count: 2, mods: [] }, actions: [{ type: 'ability', name: 'open_stats' }] },
    { id: 's5', enabled: true, trigger: { kind: 'clicks', count: 5, mods: [] }, actions: [{ type: 'ability', name: 'open_chat' }] }
  ]
  await js(petWin, `window.deepe.setSetting('clicks.rules', ${JSON.stringify(JSON.stringify(slowRules))})`)
  await wait(200)
  for (let i = 0; i < 5; i++) {
    await click()
    if (i < 4) await wait(150)
  }
  p = await panelVisible()
  const slowTab = await activeTab(p)
  assert.equal(slowTab, 'chat', `5 кликов с паузой 150 мс дошли не до правила на 5 кликов, а до вкладки «${slowTab}»: таймер серии считался от первого клика`)
  await js(p, 'window.deepe.closePanel()')
  await panelHidden(p)
  console.log('ok: медленная серия кликов (пауза 150 мс) доходит до правила на 5 кликов')
  await js(petWin, `window.deepe.setSetting('clicks.rules', ${JSON.stringify(JSON.stringify(rules))})`)
  await wait(200)

  // 7. Клик с Shift: анимация, счётчик скрывается сразу после действия
  await click({ shift: true })
  await wait(550)
  c = await counter()
  assert.equal(c.hidden, true, 'счётчик не скрылся после действия')
  console.log('ok: Shift + клик → анимация, счётчик скрыт после действия')

  // 8. Настройка «Показывать счётчик» выключает счётчик
  await js(petWin, `window.deepe.setSetting('clicks.showCounter', false)`)
  await click()
  await wait(80)
  assert.equal((await counter()).hidden, true, 'счётчик показался при выключенной настройке')
  await wait(550)
  await js(petWin, `window.deepe.setSetting('clicks.showCounter', true)`)
  console.log('ok: настройка «Показывать счётчик» работает')

  // 9. Вкладка «Настройка кликов» в настройках: раздел, правила, добавление правила
  await js(petWin, `window.deepe.openSettings('clicks')`)
  p = await panelVisible()
  await until(async () => js(p, `!!document.querySelector('.clicks-settings')`), 'нет карточки «Расширенные возможности»')
  const ui = await js(p, `(() => ({
    title: document.querySelector('.page-title')?.textContent,
    tab: document.querySelector('.clicks-settings .ck-tab')?.textContent,
    cards: [...document.querySelectorAll('.clicks-settings .ck-card-title')].map(e => e.textContent),
    rules: document.querySelectorAll('.clicks-settings .ck-rule').length,
    count: document.querySelector('.clicks-settings .ck-rules-count')?.textContent,
    clickOpens: document.querySelector('.clicks-settings select[data-key="ui.clickOpens"]')?.value,
    clickOpensFields: document.querySelectorAll('[data-key="ui.clickOpens"]').length,
    genericRules: document.querySelectorAll('[data-key="clicks.rules"], [data-key="clicks.delay"]').length
  }))()`)
  assert.equal(ui.title, 'Расширенные возможности', JSON.stringify(ui))
  assert.equal(ui.tab, 'Настройка кликов', JSON.stringify(ui))
  assert.equal(ui.rules, 5, `правил на карточке: ${ui.rules}`)
  assert.equal(ui.count, '5 правил', JSON.stringify(ui))
  assert.equal(ui.clickOpens, 'popup', JSON.stringify(ui))
  assert.equal(ui.clickOpensFields, 1, 'поле ui.clickOpens должно быть одно, в карточке: ' + JSON.stringify(ui))
  assert.equal(ui.genericRules, 0, 'поля правил не должны дублироваться общей карточкой: ' + JSON.stringify(ui))
  console.log('ok: вкладка «Настройка кликов» показывает правила и основные настройки')

  await js(p, `document.querySelector('.clicks-settings .ck-add.primary').click()`)
  await until(async () => {
    const b = await js(petWin, 'window.deepe.getSettings()')
    const n = JSON.parse(b.values['clicks.rules'] || '[]').length
    return n === 6
  }, 'кнопка «＋ Правило на клики» не добавила правило в настройку')
  console.log('ok: добавление правила с карточки сохраняется в настройку')

  // 10. Четыре окна чата в действиях правил: открыть, закрыть, переключить
  await ruleAction('open_mini')
  await until(() => shown('mini'), 'open_mini не открыла строку быстрого вопроса')
  await ruleAction('open_dialog')
  await until(() => shown('popup'), 'open_dialog не открыла маленькое окно')
  await ruleAction('open_chat')
  await until(() => shown('panel') && !panelApp(), 'open_chat открыла не окно у Дипи')
  console.log('ok: open_mini, open_dialog, open_chat')

  await ruleAction('open_mini')
  await until(() => shown('mini'), 'open_mini не открыла строку перед close_mini')
  await ruleAction('close_mini')
  await until(() => !shown('mini'), 'close_mini не закрыла строку')
  await ruleAction('toggle_mini')
  await until(() => shown('mini'), 'toggle_mini не открыла строку')
  await ruleAction('toggle_mini')
  await until(() => !shown('mini'), 'toggle_mini не закрыла строку')
  await ruleAction('open_dialog')
  await until(() => shown('popup'), 'open_dialog не открыла маленькое окно перед close_dialog')
  await ruleAction('close_dialog')
  await until(() => !shown('popup'), 'close_dialog не закрыла маленькое окно')
  await ruleAction('toggle_dialog')
  await until(() => shown('popup'), 'toggle_dialog не открыла маленькое окно')
  await ruleAction('toggle_dialog')
  await until(() => !shown('popup'), 'toggle_dialog не закрыла маленькое окно')
  console.log('ok: close_mini, toggle_mini, close_dialog, toggle_dialog')

  await ruleAction('open_app')
  await until(() => panelApp(), 'open_app не открыла окно приложения')
  await ruleAction('close_app')
  await until(() => !shown('panel'), 'close_app не закрыла окно приложения')
  await ruleAction('toggle_app')
  await until(() => panelApp(), 'toggle_app не открыла окно приложения')
  await ruleAction('toggle_app')
  await until(() => !shown('panel'), 'toggle_app не закрыла окно приложения')
  await ruleAction('toggle_chat')
  await until(() => shown('panel') && !panelApp(), 'toggle_chat не открыла окно у Дипи')
  await ruleAction('toggle_chat')
  await until(() => !shown('panel'), 'toggle_chat не закрыла большое окно')
  await ruleAction('open_app')
  await until(() => panelApp(), 'open_app не открыла окно приложения перед close_chat')
  await ruleAction('close_chat')
  await until(() => !shown('panel'), 'close_chat не закрыла окно приложения')
  await ruleAction('open_chat')
  await until(() => shown('panel') && !panelApp(), 'open_chat не открыла окно у Дипи')
  await ruleAction('close_chat')
  await until(() => !shown('panel'), 'close_chat не закрыла окно у Дипи')
  console.log('ok: open_app, close_app, toggle_app, toggle_chat, close_chat, open_chat')

  // 11. Частые клики: с правилами кликов «ой» и злости нет, клик считается; без правил злость остаётся
  await js(petWin, `window.deepe.setSetting('character.form', 'orb')`)
  await js(petWin, `window.deepe.setSetting('character.reactToClicks', true)`)
  await js(petWin, `window.deepe.setSetting('character.emotionIntensity', 80)`)
  await until(() => js(petWin, `document.getElementById('deepe').classList.contains('orb') && Boolean(window.__deepeMascot) && typeof window.__deepeMascot.poke === 'function'`), 'персонаж не готов к проверке тычков')
  await js(petWin, `(() => { const m = window.__deepeMascot; window.__pokeN = 0; const orig = m.poke.bind(m); m.poke = () => { window.__pokeN++; return orig() } })()`)
  const pointerClick = () => js(petWin, `(() => {
    const el = document.getElementById('mascot')
    const o = { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, button: 0, clientX: 120, clientY: 120, screenX: 120, screenY: 120 }
    el.dispatchEvent(new PointerEvent('pointerdown', { ...o, buttons: 1 }))
    el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }))
  })()`)
  await setRules(rules)
  await click()
  await wait(100)
  assert.equal((await counter()).hidden, false, 'с правилами кликов клик не пошёл в счётчик серии')
  await wait(600)
  await js(petWin, 'window.__pokeN = 0')
  for (let i = 0; i < 4; i++) { await pointerClick(); await wait(120) }
  assert.equal(await js(petWin, 'window.__pokeN'), 0, 'с правилами кликов частые клики вызвали тычок')
  await wait(700)
  await setRules([])
  await wait(1100)
  await js(petWin, 'window.__pokeN = 0')
  for (let i = 0; i < 4; i++) { await pointerClick(); await wait(120) }
  const pokesNoRules = await js(petWin, 'window.__pokeN')
  assert.ok(pokesNoRules > 0, 'без правил кликов частые клики не дают тычок')
  console.log(`ok: частые клики без тычков при правилах (0), без правил тычков: ${pokesNoRules}`)

  console.log('check-clicks-live: OK')
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
  app.exit(0)
}

main().catch(fail)
