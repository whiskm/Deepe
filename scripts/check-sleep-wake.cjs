// Run after building, with: pnpm exec electron scripts/check-sleep-wake.cjs
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow, Tray } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-wake-'))
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 2,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': true, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': ''
  }
}))
// Профиль без API-ключа: первый запуск будит Дипи и просит ключ в чате. Здесь проверяется
// повторный запуск спящей Дипи, поэтому приветствие помечено как уже показанное.
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))

// A disk plugin with no manifest settings exercises discovery, the settings button and real renderer IPC.
// It has no state entry, so it is local and runs in the plugin sandbox.
const sampleDir = join(profile, 'plugins', 'sample.panel')
mkdirSync(sampleDir, { recursive: true })
writeFileSync(join(sampleDir, 'manifest.json'), JSON.stringify({
  api: 2, id: 'sample.panel', name: 'Panel smoke', version: '1.0.0'
}))
writeFileSync(join(sampleDir, 'index.js'), `
module.exports = async host => {
  for (const type of ['widget', 'settingsSection', 'panelTab']) {
    let clicks = 0
    await host.ui[type]({ id: 'common', title: type, controls: [
      { kind: 'button', label: type, run: () => { clicks++ } },
      { kind: 'status', text: () => type + '=' + clicks }
    ] })
  }
}
`)

let menu
let finishSleep
const schedule = global.setTimeout
// Drive the application's own hide callback once the first sleep frame is rendered.
global.setTimeout = function (callback, ms, ...args) {
  const timer = schedule(callback, ms, ...args)
  if (ms === 4 * 60000) {
    finishSleep = () => {
      clearTimeout(timer)
      callback(...args)
    }
  }
  return timer
}
const setMenu = Tray.prototype.setContextMenu
Tray.prototype.setContextMenu = function (next) {
  menu = next
  return setMenu.call(this, next)
}
require(join(root, 'out/main/index.js'))

async function waitFor(check, message, timeout = 10000, interval = 50) {
  const end = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await new Promise(resolve => schedule(resolve, interval))
  } while (Date.now() < end)
  throw new Error(message)
}

function findWindow(page) {
  return BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/' + page + '/index.html'))
}

async function checkSleepWake() {
  await app.whenReady()
  const pet = await waitFor(() => findWindow('chibi'), 'Missing mascot window')
  const popup = await waitFor(() => findWindow('popup'), 'Missing dialog')
  const state = await waitFor(() => pet.webContents.executeJavaScript(`
    (() => {
      const player = window.__deepeMascot
      if (!player || !player.fx.some(fx => fx.tag === 'zzz')) return null
      return { mode: player.state, visiblePose: player.layers.at(-1)?.pose }
    })()
  `), 'Sleep effect never appeared')
  assert.deepEqual(state, { mode: 'sleep', visiblePose: 'sleep' })

  assert.ok(finishSleep, 'Missing four-minute sleep timer')
  global.setTimeout = schedule
  finishSleep()
  await waitFor(() => !pet.isVisible(), 'Mascot did not hide after sleep')
  const wake = menu.items.find(item => item.label === 'Разбудить')
  assert.ok(wake, 'Missing tray wake action')
  wake.click()
  await waitFor(() => pet.isVisible(), 'Tray action did not show the mascot')
  // Chromium-injected events alone bypass Win32 activation and also pass on 0.12.0.
  assert.ok(pet.isFocusable(), 'Windows must deliver the activating mouse press after showInactive')
  const { width, height } = pet.getContentBounds()
  const click = { x: Math.round(width / 2), y: Math.round(height / 2), button: 'left', clickCount: 1 }
  pet.webContents.sendInputEvent({ ...click, type: 'mouseDown' })
  pet.webContents.sendInputEvent({ ...click, type: 'mouseUp' })
  await waitFor(() => popup.isVisible(), 'First click after waking did not open the dialog')
}

async function checkPluginPanel() {
  const popup = findWindow('popup')
  await popup.webContents.executeJavaScript("window.deepe.openPanel('plugins')")
  const panel = await waitFor(() => findWindow('panel'), 'Panel did not open')
  const evaluate = code => panel.webContents.executeJavaScript(code)
  const click = async selector => {
    await waitFor(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), 'Missing ' + selector)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  }
  const byLabel = label => `Array.from(document.querySelectorAll('.pl-card button')).find(b => b.textContent === ${JSON.stringify(label)})`
  await waitFor(() => evaluate('Boolean(' + byLabel('Настройки') + ')'), 'Settings section unavailable without manifest fields')
  await evaluate(byLabel('Настройки') + '.click()')
  await click('.pl-dialog .pui-btn')
  const seen = (selector, label) => evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).some(n => n.textContent === ${JSON.stringify(label)})`)
  await waitFor(() => seen('.pl-dialog .pui-status', 'settingsSection=1'), 'Settings button reached the wrong control')
  await click('.pl-dialog .icon-btn')
  await click('[data-view="plugin:sample.panel:common"]')
  await click('.plugin-tab-view .pui-btn')
  await waitFor(() => seen('.plugin-tab-view .pui-status', 'panelTab=1'), 'Panel button reached the wrong control')
  const removed = await evaluate("window.deepe.pluginsUninstall('sample.panel', false)")
  assert.ok(removed.ok, removed.error)
  await waitFor(() => evaluate("!document.querySelector('.tab[data-plugin]')"), 'Tab survived plugin removal')
}

checkSleepWake().then(checkPluginPanel).then(() => {
  console.log('PASS: sleep, tray wake, plugin settings, panel tab and uninstall')
  app.quit()
}, error => {
  console.error(error)
  app.exit(1)
})
