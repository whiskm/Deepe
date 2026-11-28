// Run after building, with: pnpm exec electron scripts/check-sleep-wake.cjs
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow, Tray } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-wake-'))
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 2,
  values: {
    'presence.startAsleep': true, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': ''
  }
}))
// Профиль без API-ключа: первый запуск будит Дипи и просит ключ в чате. Здесь проверяется
// повторный запуск спящей Дипи, поэтому приветствие помечено как уже показанное.
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))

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

checkSleepWake().then(() => {
  console.log('PASS: initial sleep pose and first click after tray wake')
  app.quit()
}, error => {
  console.error(error)
  app.exit(1)
})
