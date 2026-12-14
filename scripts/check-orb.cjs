// Run after building, with: pnpm exec electron scripts/check-orb.cjs
// (для перехода на модельку и обратно нужен WebGL: под Xvfb добавьте --ignore-gpu-blocklist --enable-unsafe-swiftshader --use-angle=swiftshader)
// Облик «Сфера» (character.form = 'orb') в настоящем Electron с заглушкой DeepSeek (scripts/mock-deepseek.js):
// сфера вместо модельки, режимы и реакции, показ анимации, «Погружение», клик, перетаскивание, прогулка,
// попадание курсора по кругу, файл на сферу, знание Дипи о своём облике, значок в трее и смена облика на ходу,
// свой размер сферы (character.orbScale) и значок большого чата на панели задач по облику.
// DEEPE_SHOTS=<папка>: снимки окна персонажа.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { basename, join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow, Tray } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-orb-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8797
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`, 'model.chatModel': 'deepseek-flash',
    'agent.confirmations': 'never', 'character.reactToMessages': false,
    // сама не гуляет: прогулку запускает проверка
    'walk.wander': false,
    'character.form': 'orb'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

// пробный плагин с разрешением remote: через него проверка пишет в чат, как телефон
const driverId = 'test.driver'
const driverDir = join(profile, 'plugins', driverId)
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: driverId, name: 'Проба', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: { [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
}))

// значок трея: конструктор Tray не подменить, смена значка идёт через setImage
const trayImages = []
const setImage = Tray.prototype.setImage
Tray.prototype.setImage = function (image) {
  trayImages.push(typeof image === 'string' ? basename(image) : 'image')
  return setImage.call(this, image)
}
// значок окна на панели задач (applyWindowIcon в src/main/windows.ts): id окна и имя файла
const windowIcons = []
const setIcon = BrowserWindow.prototype.setIcon
BrowserWindow.prototype.setIcon = function (icon) {
  windowIcons.push({ id: this.id, name: typeof icon === 'string' ? basename(icon) : 'image' })
  return setIcon.call(this, icon)
}
let trayMenu = null
const setMenu = Tray.prototype.setContextMenu
Tray.prototype.setContextMenu = function (menu) {
  trayMenu = menu
  return setMenu.call(this, menu)
}

// курсор задаёт проверка: настоящий под Xvfb стоит посреди экрана
let cursor = { x: -10000, y: -10000 }
app.whenReady().then(() => {
  electron.screen.getCursorScreenPoint = () => ({ ...cursor })
})

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const phone = { deviceId: 'dev-1', name: 'Проверка' }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, message, ms = 15000) {
  const start = Date.now()
  let last
  while (Date.now() - start < ms) {
    last = await Promise.resolve().then(fn).catch((err) => { last = err; return null })
    if (last) return last
    await wait(50)
  }
  throw new Error(message)
}

function chibiWindow() {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/chibi/index.html'))
}
function popupWindow() {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/popup/index.html'))
}

/** Рамка персонажа в окне и круг сферы в координатах окна (как src/shared/layout.ts). */
async function orbGeometry(pet) {
  return pet.webContents.executeJavaScript(`(() => {
    const box = document.querySelector('.box').getBoundingClientRect()
    const r = Math.min(box.height * 0.42, box.width * 0.48)
    return { box: { x: box.x, y: box.y, w: box.width, h: box.height }, cx: box.x + box.width / 2, cy: box.y + box.height / 2, r }
  })()`)
}

const player = (pet, expr) => pet.webContents.executeJavaScript(`(() => { const p = window.__deepeMascot; return ${expr} })()`)

let shotIndex = 0
async function shot(pet, name) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  const image = await pet.webContents.capturePage()
  writeFileSync(join(shots, `${String(++shotIndex).padStart(2, '0')}-${name}.png`), image.toPNG())
}

/** Состояние плеера сейчас равно одному из names. */
function stateIs(pet, names, message, ms) {
  return waitFor(async () => names.includes(await player(pet, 'p && p.state')), message, ms)
}

async function checkOrbWindow(pet) {
  const info = await waitFor(() => player(pet, `p && p.rig && p.rig.walk && p.rig.walk.glide === true && ({
    orb: document.getElementById('deepe').classList.contains('orb'),
    canvas: p.canvas instanceof HTMLCanvasElement && document.getElementById('mascot').contains(p.canvas),
    fallback: !document.getElementById('fallback').innerHTML,
    webgl: !!document.querySelector('#mascot canvas[data-engine="webgl"]'),
    state: p.state
  })`), 'сфера не создана')
  assert.deepEqual({ orb: info.orb, canvas: info.canvas, fallback: info.fallback }, { orb: true, canvas: true, fallback: true }, JSON.stringify(info))
  // моделька не загружена ни в каком виде
  const model = await pet.webContents.executeJavaScript(`!!document.querySelector('#fallback svg, #fallback img')`)
  assert.equal(model, false, 'в облике сферы видна запасная картинка модельки')
  await wait(1500)
  // кадр: центр круга светится, угол окна прозрачный
  const g = await orbGeometry(pet)
  const image = await pet.webContents.capturePage()
  const size = image.getSize()
  const scale = size.width / pet.getContentBounds().width
  const bitmap = image.toBitmap()
  const pixel = (x, y) => {
    const i = (Math.round(y * scale) * size.width + Math.round(x * scale)) * 4
    return { b: bitmap[i], g: bitmap[i + 1], r: bitmap[i + 2], a: bitmap[i + 3] }
  }
  // самая яркая точка в четверти радиуса от центра: глаза и блики сферы двигаются и иногда закрывают сам центр
  const near = []
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) near.push(pixel(g.cx + (dx * g.r) / 8, g.cy + (dy * g.r) / 8))
  const center = near.reduce((best, p) => (p.a > 200 && p.r + p.g + p.b > best.r + best.g + best.b ? p : best), { b: 0, g: 0, r: 0, a: 0 })
  const corner = pixel(2, 2)
  assert.ok(center.a > 200 && center.r + center.g + center.b > 450, 'центр сферы не светится: ' + JSON.stringify(near))
  assert.ok(corner.a < 10, 'угол окна не прозрачный: ' + JSON.stringify(corner))
  // кольцо на 0.79 радиуса справа видно
  const ring = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => {
    const a = (deg * Math.PI) / 180
    return pixel(g.cx + Math.cos(a) * g.r * 0.79, g.cy + Math.sin(a) * g.r * 0.79).a
  })
  assert.ok(ring.some((a) => a > 150), 'кольца сферы не видны: ' + ring.join(','))
  await shot(pet, 'idle')
  console.log('ok: окно сферы, моделька не загружена, кадр', JSON.stringify({ center, corner }))
}

async function checkModes(pet) {
  pet.webContents.send('mode', 'thinking')
  await stateIs(pet, ['thinking'], 'режим thinking не дошёл до сферы')
  await wait(700)
  assert.ok(await player(pet, 'p.mix.think > 0.5'), 'у «думает» нет своего рисунка')
  await shot(pet, 'thinking')
  pet.webContents.send('mode', 'success')
  await stateIs(pet, ['happy'], 'реакция success не сыграла happy')
  await wait(500)
  await shot(pet, 'happy')
  pet.webContents.send('mode', 'idle')
  await stateIs(pet, ['idle'], 'сфера не вернулась в покой', 8000)
  pet.webContents.send('chibi:showcase', [{ name: 'love', kind: 'reaction', ms: 1500 }])
  await stateIs(pet, ['love'], 'показ анимации love не сыграл')
  await wait(600)
  await shot(pet, 'love')
  await stateIs(pet, ['idle'], 'после показа сфера не вернулась в покой', 8000)
  console.log('ok: режимы, реакция и показ анимации')
}

async function checkImmersion(pet) {
  pet.webContents.send('chibi:immerse', { op: 'start', helpers: 3, stage: 'prepare' })
  await waitFor(() => player(pet, 'p.immersed'), 'сфера не вошла в «Погружение»')
  pet.webContents.send('chibi:immerse', { op: 'stage', stage: 'consult' })
  await waitFor(async () => String(await player(pet, 'p.stagePose')).startsWith('consult'), 'поза этапа consult не встала')
  pet.webContents.send('chibi:immerse', { op: 'talk', slot: 1 })
  await wait(800)
  await shot(pet, 'immersion')
  pet.webContents.send('chibi:immerse', { op: 'end', kind: 'done' })
  await waitFor(async () => !(await player(pet, 'p.immersed')), 'сфера не вышла из «Погружения»')
  await stateIs(pet, ['idle', 'happy', 'celebrate'], 'после «Погружения» нет покоя или радости', 8000)
  await stateIs(pet, ['idle'], 'после «Погружения» сфера не вернулась в покой', 10000)
  console.log('ok: «Погружение»')
}

async function checkHover(pet) {
  const b = pet.getBounds()
  const g = await orbGeometry(pet)
  const hover = () => pet.webContents.executeJavaScript(`document.getElementById('deepe').classList.contains('hover')`)
  cursor = { x: Math.round(b.x + g.cx), y: Math.round(b.y + g.cy) }
  await waitFor(hover, 'курсор над центром сферы не наводит')
  await waitFor(() => player(pet, 'p.zoom > 1'), 'сфера не увеличилась под курсором')
  // точка внутри прежнего эллипса модельки, но за кругом сферы: мимо
  cursor = { x: Math.round(b.x + g.cx), y: Math.round(b.y + g.cy + g.r + 10) }
  await waitFor(async () => !(await hover()), 'точка за кругом сферы наводит на неё')
  cursor = { x: -10000, y: -10000 }
  await waitFor(async () => !(await hover()), 'наведение не снялось')
  console.log('ok: попадание курсора по кругу сферы')
}

async function checkDrop(pet) {
  // файл, отпущенный на сферу, ловит тот же элемент, что и у модельки
  const target = await pet.webContents.executeJavaScript(`(() => {
    const box = document.querySelector('.box').getBoundingClientRect()
    const el = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return !!el && document.getElementById('mascot').contains(el)
  })()`)
  assert.equal(target, true, 'центр сферы не попадает в элемент, который принимает файлы')
  console.log('ok: файл на сферу попадает в обработчик модельки')
}

async function checkClick(pet, popup) {
  if (popup.isVisible()) popup.hide()
  const g = await orbGeometry(pet)
  const at = { x: Math.round(g.cx), y: Math.round(g.cy), button: 'left', clickCount: 1 }
  pet.webContents.sendInputEvent({ ...at, type: 'mouseDown' })
  pet.webContents.sendInputEvent({ ...at, type: 'mouseUp' })
  // по умолчанию клик открывает строку быстрого вопроса: над сферой или под ней, не поверх
  const mini = await waitFor(() => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible() && w.webContents.getURL().endsWith('/mini/index.html')), 'клик по сфере не открыл строку быстрого вопроса')
  assert.ok(!popup.isVisible(), 'клик по сфере открыл маленькое окно вместо строки')
  const mb = mini.getBounds()
  const pb = pet.getBounds()
  assert.ok(mb.y + mb.height <= pb.y + pb.height / 2 || mb.y >= pb.y + pb.height / 2, `строка легла на сферу: ${JSON.stringify(mb)} при ${JSON.stringify(pb)}`)
  await stateIs(pet, ['greet', 'happy', 'idle'], 'после клика нет приветствия', 4000)
  mini.hide()
  console.log('ok: клик по сфере открывает строку быстрого вопроса')
}

async function checkDrag(pet) {
  await stateIs(pet, ['idle'], 'перед перетаскиванием сфера не в покое', 8000)
  const before = pet.getBounds()
  const g = await orbGeometry(pet)
  const x = Math.round(g.cx)
  const y = Math.round(g.cy)
  // screenX у событий берётся из globalX: без него main.ts не видит сдвига дальше 6 px
  pet.webContents.sendInputEvent({ type: 'mouseDown', x, y, globalX: before.x + x, globalY: before.y + y, button: 'left', clickCount: 1 })
  // кнопка зажата: без leftButtonDown у pointermove нет buttons, и main.ts считает, что её отпустили
  for (let i = 1; i <= 8; i++) {
    cursor = { x: before.x + x + i * 6, y: before.y + y + i * 3 }
    pet.webContents.sendInputEvent({ type: 'mouseMove', x, y, globalX: cursor.x, globalY: cursor.y, modifiers: ['leftButtonDown'] })
    await wait(40)
  }
  await stateIs(pet, ['dragged'], 'сфера не перешла в «тащат»')
  await waitFor(() => {
    const now = pet.getBounds()
    return now.x !== before.x || now.y !== before.y
  }, 'окно сферы не едет за курсором')
  await shot(pet, 'dragged')
  pet.webContents.sendInputEvent({ type: 'mouseUp', x, y, globalX: cursor.x, globalY: cursor.y, button: 'left', clickCount: 1 })
  cursor = { x: -10000, y: -10000 }
  await stateIs(pet, ['surprised', 'idle'], 'после перетаскивания нет реакции', 4000)
  await stateIs(pet, ['idle'], 'после перетаскивания сфера не вернулась в покой', 8000)
  console.log('ok: перетаскивание')
}

async function checkWalk(pet) {
  assert.ok(trayMenu, 'нет меню трея')
  const submenu = trayMenu.items.find((item) => item.submenu && item.submenu.items.some((i) => i.label === 'Пройтись'))
  assert.ok(submenu, 'нет действия «Пройтись» в трее')
  const start = pet.getBounds()
  submenu.submenu.items.find((i) => i.label === 'Пройтись').click()
  await stateIs(pet, ['walk-left', 'walk-right'], 'прогулка не началась')
  // скорость растёт плавно и окно едет
  const speeds = []
  for (let i = 0; i < 8; i++) {
    speeds.push(Math.abs(await player(pet, 'p.walkVelocity()')))
    await wait(80)
  }
  assert.ok(speeds[speeds.length - 1] > speeds[0], 'скорость не растёт: ' + speeds.join(','))
  await waitFor(() => {
    const now = pet.getBounds()
    return Math.abs(now.x - start.x) + Math.abs(now.y - start.y) > 20
  }, 'окно сферы не едет на прогулке')
  await shot(pet, 'walk')
  // доезжает, тормозит до нуля и встаёт в покой
  await stateIs(pet, ['idle'], 'сфера не остановилась после прогулки', 30000)
  assert.equal(await player(pet, 'p.walkVelocity()'), 0, 'после остановки скорость не ноль')
  console.log('ok: прогулка', JSON.stringify(speeds.map((v) => Math.round(v))))
}

async function checkKnowledge(host) {
  const invoke = (channel, ...args) => host.remote.invoke(channel, args, phone)
  const before = (await invoke('chat:current')).messages.length
  const sent = await invoke('chat:send', 'Как ты сейчас выглядишь?')
  assert.equal(sent.ok, true, JSON.stringify(sent))
  await waitFor(async () => {
    const view = await invoke('chat:current')
    return !view.busy && view.messages.length > before + 1
  }, 'ход не закончился', 60000)
  const lines = existsSync(mockLog) ? readFileSync(mockLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const main = lines.filter((e) => typeof e.system === 'string' && e.system.includes('Дипи')).at(-1)
  assert.ok(main, 'нет запроса Дипи в журнале заглушки')
  assert.ok(main.system.includes('Твой облик сейчас «Сфера»'), 'Дипи не знает, что моделька выключена: ' + main.system.slice(0, 300))
  console.log('ok: Дипи знает про облик «Сфера»')
}

/** Размер сферы свой: меньше модельки, размер модельки сферу не трогает, низ и центр остаются на месте. */
async function checkOrbSize(pet, popup) {
  const setSetting = (key, value) => popup.webContents.executeJavaScript(`window.deepe.setSetting(${JSON.stringify(key)}, ${JSON.stringify(value)})`)
  const before = pet.getBounds()
  const foot = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height })
  await setSetting('character.orbScale', 0.4)
  // рамка 240 × 0.4 = 96 px, окно с полями в 1.5 раза шире (src/shared/layout.ts); при 100% окно ещё и упирается в 5% экрана
  const small = await waitFor(() => {
    const b = pet.getBounds()
    return b.width < before.width ? b : null
  }, 'окно сферы не уменьшилось: ' + JSON.stringify(pet.getBounds()))
  assert.ok(Math.abs(small.width - 144) <= 1, `ширина окна сферы ${small.width}, ждали 144`)
  assert.ok(Math.abs(foot(small).x - foot(before).x) <= 2 && Math.abs(foot(small).y - foot(before).y) <= 2, `сфера сдвинулась: ${JSON.stringify(before)} → ${JSON.stringify(small)}`)
  // размер модельки сферу не меняет
  await setSetting('character.scale', 1.5)
  await wait(600)
  assert.deepEqual(pet.getBounds(), small, 'размер модельки поменял сферу')
  await setSetting('character.scale', 1)
  await setSetting('character.orbScale', 1)
  await waitFor(() => pet.getBounds().width === before.width, 'размер сферы не вернулся')
  console.log('ok: размер сферы отдельно от модельки:', before.width, '→', small.width)
}

async function checkFormSwitch(popup) {
  const set = (value) => popup.webContents.executeJavaScript(`window.deepe.setSetting('character.form', ${JSON.stringify(value)})`)
  // большой чат на панели задач: значок сферы, потом Дипи, потом снова сфера
  await popup.webContents.executeJavaScript(`window.deepe.openPanel('chat')`)
  const panel = await waitFor(() => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/panel/index.html')), 'большой чат не открылся')
  const iconOf = () => windowIcons.filter((i) => i.id === panel.id).at(-1)?.name
  // на Windows значок .ico с мелкими размерами, на других системах PNG (windowIconPath)
  const ext = process.platform === 'win32' ? 'ico' : 'png'
  await waitFor(() => iconOf() === `icon-orb.${ext}`, 'у большого чата не значок сферы: ' + JSON.stringify(windowIcons))
  const marks = trayImages.length
  await set('chibi')
  await waitFor(() => iconOf() === `icon.${ext}`, 'значок большого чата не сменился на Дипи: ' + JSON.stringify(windowIcons))
  await waitFor(() => trayImages.slice(marks).includes('tray.png'), 'значок трея не сменился на лицо Дипи')
  const chibi = await waitFor(async () => {
    const pet = chibiWindow()
    if (!pet) return null
    const ok = await pet.webContents.executeJavaScript(`(() => {
      const p = window.__deepeMascot
      return !!p && !document.getElementById('deepe').classList.contains('orb') && !(p.rig && p.rig.walk && p.rig.walk.glide)
    })()`).catch(() => false)
    return ok ? pet : null
  }, 'окно не перезагрузилось в модельку', 30000)
  await shot(chibi, 'chibi')
  await set('orb')
  await waitFor(() => trayImages.slice(marks).at(-1) === 'tray-orb.png', 'значок трея не вернулся к сфере')
  await waitFor(() => iconOf() === `icon-orb.${ext}`, 'значок большого чата не вернулся к сфере')
  panel.hide()
  const back = await waitFor(async () => {
    const pet = chibiWindow()
    if (!pet) return null
    const ok = await pet.webContents.executeJavaScript(`(() => {
      const p = window.__deepeMascot
      return !!p && document.getElementById('deepe').classList.contains('orb') && !!(p.rig && p.rig.walk && p.rig.walk.glide)
    })()`).catch(() => false)
    return ok ? pet : null
  }, 'окно не вернулось к сфере', 30000)
  console.log('ok: смена облика на ходу, значок трея и большого чата', JSON.stringify(trayImages))
  return back
}

async function main() {
  await app.whenReady()
  const host = await waitFor(() => globalThis.__driver, 'пробный плагин не запустился')
  const pet = await waitFor(() => chibiWindow(), 'нет окна персонажа')
  const popup = await waitFor(() => popupWindow(), 'нет окна диалога')
  await waitFor(() => pet.isVisible(), 'окно персонажа не показано')
  await checkOrbWindow(pet)
  await checkModes(pet)
  await checkImmersion(pet)
  await checkHover(pet)
  await checkDrop(pet)
  await checkClick(pet, popup)
  await checkDrag(pet)
  await checkWalk(pet)
  await checkKnowledge(host)
  await checkOrbSize(pet, popup)
  await checkFormSwitch(popup)
}

main().then(() => {
  console.log('PASS: облик «Сфера»')
  app.quit()
}, (error) => {
  console.error(error)
  app.exit(1)
})
