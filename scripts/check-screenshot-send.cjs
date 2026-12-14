// Run after building: pnpm exec electron scripts/check-screenshot-send.cjs (под Linux через xvfb-run).
// Снимок экрана кнопкой «глаз» без текста в настоящем Electron с заглушкой модели (scripts/mock-deepseek.js):
// - отправка без текста кладёт в ленту пузырь «снимок экрана», к модели не уходит ни одного запроса,
//   Дипи не занята и не отвечает, у сообщения в истории пустой текст и пометка снимка;
// - следующий вопрос уходит вместе с этим снимком: картинка с подписью «прислал перед этим сообщением»,
//   а само сообщение-снимок модель видит текстом «(Снимок экрана без вопроса.)»;
// - ещё один вопрос уже без картинки, снимок не тянется дальше;
// - снимок вместе с текстом работает как раньше: одна картинка «приложил к сообщению», Дипи отвечает;
// - снимок, отправленный в одном чате, не уходит с вопросом из другого чата;
// - chatSend отвечает quiet: true, чтобы строка быстрого вопроса не ждала ответа.
// DEEPE_SHOTS=<папка>: снимок маленького окна с пузырём снимка.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-shot-send-'))
const MOCK_PORT = 8806
const journal = join(profile, 'mock.jsonl')
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'ui.clickOpens': 'popup',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = journal
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)

async function waitFor(fn, message, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(60)
  }
}

/** Запросы к заглушке обычного чата (без служебных: краткое содержание, самопроверка). */
function requests() {
  if (!existsSync(journal)) return []
  return readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.role === 'chat')
}

const current = (win) => js(win, 'window.deepe.chatCurrent()')

/** Снимок кнопкой «глаз»: ждём миниатюру вложения в окне. */
async function attachShot(popup) {
  await js(popup, `document.getElementById('eyeBtn').click()`)
  await waitFor(() => js(popup, `document.querySelectorAll('.att-tray:not([hidden]) .att-chip').length > 0`), 'снимок не приложился')
}

/** Отправка из поля маленького окна, как руками: текст и Enter. */
async function send(popup, text) {
  await js(popup, `(() => {
    const input = document.getElementById('input')
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })()`)
}

async function idle(win) {
  await waitFor(async () => !(await current(win)).busy, 'Дипи не закончила ход')
}

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await wait(1200)
  await js(pet, 'window.deepe.chibiClick()')
  const popup = await waitFor(() => byPage('popup'), 'нет маленького окна')
  await waitFor(() => popup.isVisible(), 'маленькое окно не открылось')
  await wait(500)

  // 1. Только снимок: пузырь в ленте, запроса к модели нет, Дипи свободна
  await attachShot(popup)
  await send(popup, '')
  await waitFor(() => js(popup, `[...document.querySelectorAll('.bubble-user')].some((b) => b.textContent.includes('снимок экрана'))`), 'нет пузыря со снимком')
  await wait(1500)
  assert.equal(requests().length, 0, 'снимок без текста ушёл модели')
  let view = await current(popup)
  assert.equal(view.busy, false, 'Дипи занята после снимка без текста')
  const quiet = view.messages.filter((m) => m.role === 'user')
  assert.equal(quiet.length, 1)
  assert.equal(quiet[0].content, '')
  assert.equal(quiet[0].image, true)
  assert.ok(!view.messages.some((m) => m.role === 'assistant' && m.content), 'Дипи ответила на снимок без текста')
  const bubble = await js(popup, `(() => {
    const b = [...document.querySelectorAll('.bubble-user')].pop()
    const tag = b.querySelector('.image-tag')
    return { text: b.textContent.trim(), only: Boolean(tag && tag.classList.contains('only')), height: b.getBoundingClientRect().height }
  })()`)
  assert.equal(bubble.text, '📷 снимок экрана')
  assert.ok(bubble.only, 'у пометки нет класса only')
  assert.ok(bubble.height < 60, `пузырь снимка высотой ${bubble.height}px`)
  const attachedAfter = await js(popup, `document.querySelectorAll('.att-tray:not([hidden]) .att-chip').length`)
  assert.equal(attachedAfter, 0, 'вложение осталось в поле после отправки')
  if (shots) {
    mkdirSync(shots, { recursive: true })
    writeFileSync(join(shots, 'quiet-shot.png'), (await popup.webContents.capturePage()).toPNG())
  }
  console.log('ok: снимок без текста лёг в ленту без запроса к модели')

  // 2. Следующий вопрос уходит со снимком
  await send(popup, 'Что за окно слева?')
  await waitFor(() => requests().length > 0, 'вопрос не ушёл модели')
  await idle(popup)
  let first = requests()[0]
  const images = first.messages.filter((m) => m.image)
  assert.equal(images.length, 1, `картинок в запросе ${images.length}`)
  assert.match(images[0].head, /прислал перед этим сообщением отдельно, без вопроса/)
  const users = first.messages.filter((m) => m.role === 'user' && !m.image).map((m) => m.head)
  assert.ok(users.some((h) => h.includes('(Снимок экрана без вопроса.)')), 'модель не видит сообщения-снимка')
  assert.ok(users.some((h) => h.includes('Что за окно слева?')), 'нет вопроса')
  assert.equal(first.error, null, `заглушка отклонила запрос: ${first.error}`)
  view = await current(popup)
  assert.ok(view.messages.some((m) => m.role === 'assistant' && m.content), 'нет ответа на вопрос')
  console.log('ok: вопрос после снимка уходит вместе со снимком')

  // 3. Ещё вопрос: снимок не тянется дальше
  const before = requests().length
  await send(popup, 'А теперь просто привет')
  await waitFor(() => requests().length > before, 'второй вопрос не ушёл модели')
  await idle(popup)
  const second = requests()[before]
  assert.equal(second.messages.filter((m) => m.image).length, 0, 'снимок ушёл и со вторым вопросом')
  console.log('ok: снимок уходит только с одним вопросом')

  // 4. Снимок с текстом: как раньше
  const withText = requests().length
  await attachShot(popup)
  await send(popup, 'Посмотри сюда')
  await waitFor(() => requests().length > withText, 'снимок с текстом не ушёл модели')
  await idle(popup)
  const attached = requests()[withText]
  const fresh = attached.messages.filter((m) => m.image)
  assert.equal(fresh.length, 1)
  assert.match(fresh[0].head, /приложил к сообщению/)
  console.log('ok: снимок с текстом уходит сразу')

  // 5. Снимок в одном чате, вопрос в другом: снимок не уходит. Ответ main говорит окнам, что хода не будет (quiet)
  await attachShot(popup)
  const quietReply = await js(popup, "window.deepe.chatSend('')")
  assert.deepEqual([quietReply.ok, quietReply.quiet], [true, true], `ответ на снимок без текста: ${JSON.stringify(quietReply)}`)
  await waitFor(async () => (await current(popup)).messages.filter((m) => m.role === 'user' && m.image && !m.content).length === 2, 'второй снимок без текста не лёг в ленту')
  const oldSession = (await current(popup)).meta.id
  await js(popup, 'window.deepe.chatNew()')
  await waitFor(async () => (await current(popup)).meta?.id !== oldSession, 'новый чат не открылся')
  const other = requests().length
  await send(popup, 'Новый вопрос в новом чате')
  await waitFor(() => requests().length > other, 'вопрос в новом чате не ушёл')
  await idle(popup)
  assert.equal(requests()[other].messages.filter((m) => m.image).length, 0, 'снимок из другого чата ушёл с вопросом')
  console.log('ok: снимок не переходит в другой чат')

  console.log('PASS check-screenshot-send')
}

main()
  .then(() => app.exit(0))
  .catch((err) => {
    console.error('FAIL', err)
    app.exit(1)
  })
