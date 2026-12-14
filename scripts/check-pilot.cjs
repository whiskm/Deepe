// Run after building: pnpm exec electron scripts/check-pilot.cjs (под Linux через xvfb-run).
// Пауза управления ПК по TAB в настоящем Electron: модель (scripts/mock-deepseek.js) жмёт клавиши, поддельный helper
// (scripts/fake-input-helper.js) «нажимает TAB» посреди 2-го, 4-го и 5-го действия ввода (FAKE_TAB_ON).
// Проверяется: карточка паузы, «Продолжить» из карточки и хоткеем, устаревшие действия пачки не выполняются,
// «Остановить управление» заканчивает управление в задаче, новая задача снова управляет ПК.
// Ещё: окна чата прячутся на время управления и возвращаются на паузе и после, карточка подтверждения
// внутри режима отпускает мышь и клавиатуру. После «Продолжить» ввод ждёт свежего снимка.
// Повтор клика без реакции: в области 40 px после 2 промахов нужен новый снимок, после 4 force, в точке 6 px force после 2.
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-pilot-'))
const MOCK_PORT = 8799
const helperLog = join(profile, 'helper.log')
process.env.FAKE_HELPER_LOG = helperLog
process.env.FAKE_TAB_ON = '2,4,5'
// TAB посреди 5-го действия: ответ helper приходит после «Остановить управление», решение всё равно доходит до модели
process.env.FAKE_TAB_LATE = '5'
process.env.DEEPE_FAKE_HELPER = join(root, 'scripts', 'fake-input-helper.js')
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.confirmations': 'never', 'agent.maxSteps': 20, 'character.reactToMessages': false,
    // клик по Дипи открывает маленькое окно (по умолчанию строку быстрого вопроса, её проверяет check-mini)
    'ui.clickOpens': 'popup'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

// пробный плагин с разрешением remote: через него проверка шлёт сообщения и жмёт кнопки, как телефон
const driverId = 'test.driver'
const driverDir = join(profile, 'plugins', driverId)
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: driverId, name: 'Проба', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: { [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
}))

process.env.PORT = String(MOCK_PORT)
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const phone = { deviceId: 'dev-1', name: 'Проверка' }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, message, ms = 30000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const value = await Promise.resolve().then(fn).catch(() => null)
    if (value) return value
    await wait(100)
  }
  throw new Error(message)
}

const events = []
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)
/** DEEPE_SHOTS=<папка>: снимок окна для просмотра глазами. */
async function shot(win, name) {
  const dir = process.env.DEEPE_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await wait(400)
  writeFileSync(join(dir, `${name}.png`), (await win.webContents.capturePage()).toPNG())
}

async function main() {
  const host = await waitFor(() => globalThis.__driver, 'driver plugin did not start')
  host.remote.onEvent((channel, args) => {
    if (channel === 'chat:event') events.push(args[0])
  })
  const pet = await waitFor(() => byPage('chibi'), 'chibi window')
  await wait(1500)

  // оба окна чата открыты: большое и мини-чат
  await js(pet, "window.deepe.openPanel('chat')")
  const panel = await waitFor(() => byPage('panel'), 'нет большого окна')
  await waitFor(() => panel.isVisible(), 'большое окно не открылось')
  await js(pet, 'window.deepe.chibiClick()')
  const popup = await waitFor(() => byPage('popup'), 'нет мини-чата')
  await waitFor(() => popup.isVisible(), 'мини-чат не открылся')
  const hides = { popup: 0, panel: 0 }
  popup.on('hide', () => hides.popup++)
  panel.on('hide', () => hides.panel++)

  const call = (channel, ...args) => host.remote.invoke(channel, args, phone)
  /** Отправить сообщение, не дожидаясь конца хода. Ответ: ожидание итогового ответа Дипи. */
  async function start(text) {
    const before = (await call('chat:current')).messages.length
    const sent = await call('chat:send', text)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    return async () => {
      await waitFor(async () => {
        const view = await call('chat:current')
        return !view.busy && view.messages.length > before
      }, `turn did not finish: ${text}`, 60000)
      const view = await call('chat:current')
      const answer = [...view.messages].reverse().find((m) => m.role === 'assistant' && m.content)
      return answer ? String(answer.content) : ''
    }
  }
  const pauseCards = () => events.filter((e) => e.type === 'confirm' && e.payload.kind === 'pause')
  const resolvedOf = (id) => events.find((e) => e.type === 'confirmResolved' && e.payload.id === id)
  const inputCalls = () => readFileSync(helperLog, 'utf8').split('\n').filter((l) => /^(@\d+ )?(move|click|key|type|scroll) /.test(l)).length

  // 1. TAB посреди действия: пауза, «Продолжить» в карточке. Ввод ждёт свежего снимка, после него снова управляет ПК
  let finish = await start('цепочка ui_key [{"key":"down"},{"key":"down"},{"key":"down"},{"$tool":"screen_capture"},{"key":"down"}]')
  let card = await waitFor(() => pauseCards()[0], 'pause card did not appear')
  let status = await call('app:status')
  assert.equal(status.pilotPaused, true, 'app:status без паузы')
  // окна прятались на время управления и вернулись на паузу: кнопки в карточке
  assert.ok(hides.popup >= 1 && hides.panel >= 1, `окна не прятались: ${JSON.stringify(hides)}`)
  await waitFor(() => popup.isVisible() && panel.isVisible(), 'окна не вернулись на паузе')
  for (const win of [popup, panel]) {
    await waitFor(() => js(win, "Boolean(document.querySelector('.confirm-card.pause:not(.resolved) .confirm-yes'))"), 'в окне нет карточки паузы', 5000)
  }
  await shot(popup, 'pause-popup')
  assert.equal(status.pilot, false, 'ввод не отпущен на паузе')
  await wait(400)
  assert.equal(inputCalls(), 2, 'на паузе helper получил новые действия')
  await call('chat:confirm', card.payload.id, true)
  let out = await finish()
  assert.equal(resolvedOf(card.payload.id)?.payload.approved, true)
  assert.match(out, /действие прервано/)
  assert.match(out, /потом «Продолжить»\. Экран мог измениться/)
  assert.match(out, /Действие не выполнено: после паузы экран и окно в фокусе могли смениться/)
  assert.equal(inputCalls(), 3, 'после «Продолжить» и снимка действие не дошло до helper')
  assert.equal((await call('app:status')).pilotPaused, false)
  assert.ok(hides.popup >= 2, 'после «Продолжить» окна не спрятались снова')
  await waitFor(() => popup.isVisible() && panel.isVisible(), 'окна не вернулись после задачи')

  // 2. TAB посреди первого действия пачки, «Продолжить» хоткеем: остальные действия пачки устарели и не выполняются
  finish = await start('пачка 3 ui_key {"key":"up"}')
  card = await waitFor(() => pauseCards()[1], 'second pause card did not appear')
  await call('pilot:toggle')
  out = await finish()
  assert.equal(resolvedOf(card.payload.id)?.payload.approved, true, 'хоткей не продолжил')
  assert.equal((out.match(/Действие не выполнено\. Пользователь нажал TAB \(пауза\), потом «Продолжить»/g) || []).length, 2, out)
  assert.equal(inputCalls(), 4, 'устаревшие действия пачки дошли до helper')

  // 3. «Остановить управление»: Дипи больше не управляет ПК в этой задаче
  finish = await start('повтори 3 раз ui_key {"key":"left"}')
  card = await waitFor(() => pauseCards()[2], 'third pause card did not appear')
  await call('chat:confirm', card.payload.id, false)
  out = await finish()
  assert.equal(resolvedOf(card.payload.id)?.payload.reason, 'user')
  assert.match(out, /«Остановить управление»\. Больше не управляй ПК в этой задаче/)
  assert.match(out, /Пользователь вернул себе управление компьютером/)
  assert.equal(inputCalls(), 5, 'после остановки действия дошли до helper')

  // 4. новая задача: управление снова работает, без карточки паузы
  finish = await start('инструмент ui_key {"key":"right"}')
  out = await finish()
  assert.match(out, /Клавиша right: ввод доставлен/)
  assert.equal(inputCalls(), 6)
  assert.equal(pauseCards().length, 3, 'лишняя карточка паузы')

  // 5. повтор клика без реакции: точки в 40 px одна область. После 2 промахов клик ждёт нового снимка,
  // после 4 только с force. В точке 6 px после 2 промахов только с force
  finish = await start('инструмент screen_capture {}')
  await finish()
  const look = '{"$tool":"screen_capture"}'
  // точки дальше 12 px друг от друга: LoopWatch (src/main/loops.ts) считает их разными вызовами
  finish = await start(
    `цепочка ui_click [{"x":280,"y":280},{"x":320,"y":280},{"x":280,"y":320},${look},{"x":280,"y":320},${look},{"x":320,"y":320},${look},` +
      '{"x":300,"y":300},{"x":300,"y":300,"force":true}]'
  )
  out = await finish()
  assert.equal((out.match(/Видимой реакции нет/g) || []).length, 5, out)
  assert.match(out, /Два клика в эту область \(40 px\) уже не дали видимой реакции\. Клик не выполнен: сначала посмотри/)
  assert.match(out, /4 клика в эту область \(40 px\) не дали видимой реакции\..*только с параметром force: true/)
  assert.equal(inputCalls(), 11, 'клик без нового снимка или без force дошёл до helper')
  finish = await start(`цепочка ui_click [{"x":600,"y":600},${look},{"x":602,"y":601},${look},{"x":601,"y":599}]`)
  out = await finish()
  assert.match(out, /Два клика в эту точку уже не дали видимой реакции\..*Третий клик в эту точку только с параметром force: true/)
  assert.equal(inputCalls(), 13, 'третий клик в ту же точку дошёл до helper')

  // 6. вопрос внутри режима: карточка отпускает ввод, после «Разрешить» режим возвращается без второго вопроса
  await js(popup, "window.deepe.setSetting('agent.confirmations', 'dangerous')")
  const asked = () => events.filter((e) => e.type === 'confirm' && e.payload.kind === 'tool')
  finish = await start('цепочка ui_key [{"key":"down"},{"key":"win+r"},{"key":"up"}]')
  let ask = await waitFor(() => asked()[0], 'нет карточки «Дипи возьмёт управление»')
  assert.match(String(ask.payload.reason), /возьмёт управление/)
  await call('chat:confirm', ask.payload.id, true)
  ask = await waitFor(() => asked()[1], 'нет карточки для Win+R')
  assert.match(String(ask.payload.reason), /Выполнить/)
  status = await call('app:status')
  assert.equal(status.pilot, false, 'карточка ждёт ответа, а ввод заблокирован')
  await waitFor(() => popup.isVisible(), 'мини-чат не показал карточку')
  await call('chat:confirm', ask.payload.id, true)
  out = await finish()
  assert.equal(asked().length, 2, `лишняя карточка: ${JSON.stringify(asked().map((e) => e.payload.reason))}`)
  assert.equal((out.match(/ввод доставлен/g) || []).length, 3, out)

  console.log('check-pilot: ok')
}

app.whenReady().then(() => main()).then(() => app.exit(0), (err) => {
  console.error(err)
  app.exit(1)
})
