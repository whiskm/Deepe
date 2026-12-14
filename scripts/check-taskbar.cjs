// Run after building, with: pnpm exec electron scripts/check-taskbar.cjs
// Только Windows: значок Deepe на панели задач у большого окна чата и у окна приложения («На весь экран»).
// Глазами Windows (scripts/taskbar-probe.ps1): окно получает кнопку (видно, без WS_EX_TOOLWINDOW и владельца),
// AppUserModelID com.whiskm.deepe, значки WM_GETICON не пустые; icon.ico и icon-orb.ico читаются оболочкой и
// Electron в 16-48 px; DEEPE_EXE=<путь к Deepe.exe>: значок самого exe (по нему ярлыки и кнопка собранного Deepe).
// Свойства кнопки собранного приложения (setAppDetails с командой перезапуска) проверка ставит сама, как
// appDetails в src/main/windows.ts для сферы: значок кнопки тогда берётся из RelaunchIconResource.
// Снимок кнопки на панели задач сравнивается со значком; без панели задач (нет Explorer) только печатается.
// DEEPE_SHOTS=<папка>: снимки кнопок.
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow } = electron

if (process.platform !== 'win32') {
  console.log('skip: значок на панели задач проверяется только на Windows')
  process.exit(0)
}

const APP_ID = 'com.whiskm.deepe'
const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-taskbar-'))
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : profile
const exe = process.env.DEEPE_EXE ? resolve(process.env.DEEPE_EXE) : ''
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
const js = (win, code) => win.webContents.executeJavaScript(code)
const byUrl = (end) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(end))

async function waitFor(fn, message, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(50)
  }
}

function hwnd(win) {
  const h = win.getNativeWindowHandle()
  return h.length >= 8 ? h.readBigUInt64LE(0).toString() : String(h.readUInt32LE(0))
}

/** Пробник работает в отдельном процессе: главный поток Electron свободен и отвечает на WM_GETICON. */
function probe(spec) {
  const file = join(profile, `probe-${Date.now()}.json`)
  writeFileSync(file, JSON.stringify(spec))
  return new Promise((done, fail) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'taskbar-probe.ps1'), '-Spec', file],
      { windowsHide: true, timeout: 90_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) return fail(new Error(`taskbar-probe.ps1: ${err.message}\n${stderr}`))
        const line = stdout.trim().split(/\r?\n/).pop() || ''
        try {
          done(JSON.parse(line))
        } catch {
          fail(new Error(`taskbar-probe.ps1 вернул не JSON: ${stdout}\n${stderr}`))
        }
      })
  })
}

// значок нарисован: видно не меньше 20% точек и больше 4 цветов (пустой значок Windows тоже не прозрачен,
// поэтому сам значок окна сравнивается ещё и с файлом на панели задач)
function drawn(pic, label) {
  assert.ok(pic, `${label}: значка нет`)
  assert.ok(pic.visible >= 0.2, `${label}: значок почти прозрачный (${pic.visible})`)
  assert.ok(pic.colors > 4, `${label}: в значке ${pic.colors} цвета`)
}

const notes = []
function note(text) {
  console.log(text)
  notes.push(text)
}

function checkWindow(w, label, { relaunch } = {}) {
  assert.equal(w.visible, true, `${label}: окно не видно`)
  assert.equal(w.toolwindow, false, `${label}: WS_EX_TOOLWINDOW, кнопки на панели задач нет`)
  assert.equal(w.owner, 0, `${label}: у окна есть владелец, кнопки на панели задач нет`)
  assert.equal(w.appId, APP_ID, `${label}: AppUserModelID ${w.appId}`)
  drawn(w.big, `${label}: WM_GETICON ICON_BIG`)
  drawn(w.small, `${label}: WM_GETICON ICON_SMALL`)
  if (relaunch) assert.equal(w.relaunchIcon, relaunch, `${label}: RelaunchIconResource ${w.relaunchIcon}`)
}

function checkFile(f) {
  for (const size of [16, 24, 32, 48]) {
    drawn(f[`shell${size}`], `${f.name} в ${size} px глазами оболочки`)
    if (f.path.toLowerCase().endsWith('.ico')) drawn(f[`load${size}`], `${f.name} в ${size} px глазами Electron`)
  }
}

function taskbarNote(result, label) {
  const bar = result.taskbar
  if (!bar || bar.error) return note(`${label}: панель задач недоступна (${bar ? bar.error : 'нет данных'})`)
  if (!bar.found) {
    return note(`${label}: кнопки Deepe на панели задач нет, кнопки: ${bar.buttons.map((b) => b.name).join(' | ') || 'нет'}`)
  }
  const m = bar.found.match
  note(`${label}: кнопка «${bar.found.name}» ${bar.found.box.w}×${bar.found.box.h}, значок ${m.size} px в (${m.x}, ${m.y}), ` +
    `разница со значком ${m.diff} из 765, цветов на кнопке ${m.colors}`)
  return m
}

async function look(win, label, iconFile, extra = {}) {
  await wait(1500)
  const files = [
    { name: 'icon.ico', path: join(root, 'build', 'icon.ico'), index: 0 },
    { name: 'icon-orb.ico', path: join(root, 'build', 'icon-orb.ico'), index: 0 }
  ]
  if (exe && existsSync(exe)) files.push({ name: 'Deepe.exe', path: exe, index: 0 })
  mkdirSync(shots, { recursive: true })
  const handle = hwnd(win)
  const result = await probe({
    pid: process.pid,
    windows: [{ name: label, hwnd: handle }],
    files,
    match: { pattern: 'Deepe', path: join(root, 'build', iconFile), save: join(shots, `taskbar-${label}.png`) }
  })
  try {
    checkWindow(result.windows[0], label, extra)
  } catch (err) {
    // для разбора: что видит Electron и какие окна у процесса Deepe глазами Windows
    const { big, small, classIcon, ...seen } = result.windows[0]
    const electronSide = { hwnd: handle, destroyed: win.isDestroyed(), visible: !win.isDestroyed() && win.isVisible() }
    throw new Error(`${err.message}\nElectron: ${JSON.stringify(electronSide)}\nWindows: ${JSON.stringify(seen)}\nокна процесса: ${JSON.stringify(result.own)}`)
  }
  for (const f of result.files) checkFile(f)
  // у Deepe.exe значок Дипи из build/icon.ico, а не значок Electron
  const exeIcon = result.files.find((f) => f.name === 'Deepe.exe')
  if (exeIcon) {
    const ico = result.files.find((f) => f.name === 'icon.ico')
    for (const size of [16, 32, 48]) assert.equal(exeIcon[`shell${size}`].hash, ico[`shell${size}`].hash, `значок Deepe.exe в ${size} px не из icon.ico`)
  }
  const m = taskbarNote(result, label)
  // на кнопке значок Deepe: средняя разница каналов на точках значка до 60 из 765
  if (m && m.diff !== null) assert.ok(m.diff <= 60, `${label}: на кнопке панели задач не значок Deepe (разница ${m.diff})`)
  return result
}

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byUrl('/chibi/index.html'), 'нет окна Дипи')
  await waitFor(() => pet.isVisible(), 'Дипи не на экране')
  await wait(800)

  // большое окно чата у Дипи
  await js(pet, `window.deepe.openPanel('chat')`)
  const panel = await waitFor(() => {
    const w = byUrl('/panel/index.html')
    return w && w.isVisible() ? w : null
  }, 'большое окно не открылось')
  await look(panel, 'большое окно', 'icon.ico')
  console.log('ok: большое окно: кнопка на панели задач, AppUserModelID, значки окна и файлов')

  // окно приложения «На весь экран»
  await js(panel, `document.querySelector('.tab[data-view="settings"]').click()`)
  await js(panel, `document.getElementById('appBtn').click()`)
  const appWin = await waitFor(() => {
    const w = byUrl('/panel/index.html?shell=app')
    return w && w.isVisible() ? w : null
  }, 'окно приложения не открылось')
  await look(appWin, 'окно приложения', 'icon.ico')
  console.log('ok: окно приложения: кнопка на панели задач, AppUserModelID, значки окна')

  // сфера: значок окна меняется; свойства кнопки как у собранного приложения, значок из RelaunchIconResource
  await js(appWin, `window.deepe.setSetting('character.form', 'orb')`)
  const orbIcon = join(root, 'build', 'icon-orb.ico')
  appWin.setAppDetails({ appId: APP_ID, appIconPath: orbIcon, appIconIndex: 0, relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: 'Deepe' })
  await look(appWin, 'сфера', 'icon-orb.ico', { relaunch: `${orbIcon},0` })
  console.log('ok: сфера: значок окна и RelaunchIconResource')

  if (process.env.GITHUB_ACTIONS) for (const n of notes) console.log(`::notice title=Значок на панели задач::${n}`)
  console.log('PASS: значок Deepe на панели задач')
  app.exit(0)
}

main().catch((err) => {
  console.error(err)
  if (process.env.GITHUB_ACTIONS) {
    for (const n of notes) console.log(`::notice title=Значок на панели задач::${n}`)
    console.log(`::error title=check-taskbar::${String(err && err.message ? err.message : err).replace(/\r?\n/g, ' ')}`)
  }
  app.exit(1)
})
