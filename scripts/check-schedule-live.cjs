// После сборки: pnpm exec electron scripts/check-schedule-live.cjs
const assert = require('node:assert/strict')
const { app, BrowserWindow, Notification, powerMonitor } = require('electron')
const { appendFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, mkdirSync } = require('node:fs')
const { join, resolve } = require('node:path')
const root = resolve(__dirname, '..')
const dir = realpathSync.native(mkdtempSync(join(app.getPath('temp'), 'deepe-schedule-')))
const project = join(dir, 'project')
mkdirSync(project)
app.setAppPath(root)
app.setPath('userData', dir)
const put = (name, value) => writeFileSync(join(dir, name + '.json'), JSON.stringify(value))
const port = 8829
put('state', { keyGreeted: true, onboarded: true })
put('secrets', { apiKey: 'plain:' + Buffer.from('mock-only').toString('base64') })
put('settings', { version: 5, values: {
  'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
  'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
  'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
  'model.baseUrl': `http://127.0.0.1:${port}`, 'agent.confirmations': 'never', 'agent.allowedDirs': project,
  'schedule.confirmTimeoutMin': 1, 'ui.clickOpens': 'popup', 'ui.toasts': true, 'ui.sound': false,
  'limits.chat.enabled': false, 'limits.week.enabled': false
} })
writeFileSync(join(dir, 'schedule.json'), '{broken')
const now = new Date(2030, 0, 1, 8).getTime()
process.env.DEEPE_SCHEDULE_TEST_NOW = String(now)
process.env.PORT = String(port)
process.env.MOCK_LOG = join(dir, 'requests.jsonl')
process.env.MOCK_LOG_FULL = '1'
require('./mock-deepseek.js')
const toasts = []
// Не отправляем тестовые всплывающие сообщения на рабочий стол разработчика.
Notification.prototype.show = function () { toasts.push(this) }
process.on('uncaughtException', fail)
require(join(root, 'out/main/index.js'))

function fail(err) { console.error('FAIL', err); app.exit(1) }
const wait = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, what, timeout = 30000) {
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
let popup
const api = (method, ...args) => js(popup, `window.deepe.${method}(...${JSON.stringify(args)})`)
const list = () => api('scheduleList')
const current = () => api('chatCurrent')
const lastSystem = () => readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n')
  .map(line => JSON.parse(line)).findLast(r => r.role === 'chat').messages[0].full
const item = async id => (await list()).find(t => t.id === id)
const history = (id, n = 1) => until(async () => {
  const task = await item(id)
  return task?.history.length >= n && task
}, `Нет запуска ${id} №${n}`)
const tool = data => 'инструмент schedule ' + JSON.stringify(data)
const draft = { title: 'Новости', prompt: 'инструмент get_time {}', rule: { kind: 'daily', time: '09:00' }, enabled: true, catchUp: 'once' }
async function save(over) {
  const result = await api('scheduleSave', { ...draft, ...over })
  assert.ok(result.ok, result.error)
  return result.id
}
async function ask(data) {
  const sent = await api('chatSend', tool(data))
  assert.ok(sent.ok, sent.error)
  return until(async () => (await current()).live?.find(e => e.type === 'confirm')?.payload, 'Нет карточки подтверждения')
}
async function respond(card, yes) {
  await api('chatConfirm', card.id, yes)
  await until(async () => !(await current()).busy, 'Не завершился обычный ход')
}

async function main() {
  await app.whenReady()
  const pet = await page('chibi')
  await js(pet, 'window.deepe.chibiClick()')
  popup = await page('popup')
  await until(() => popup.isVisible(), 'Диалог не открылся')
  assert.equal(readFileSync(join(dir, 'schedule.json.bad'), 'utf8'), '{broken')
  assert.deepEqual(await list(), [])
  console.log('ok: повреждённый файл изолирован')

  const create = { action: 'create', ...draft }
  const card = await ask(create)
  assert.match(card.message, /Новости.*каждый день в 09:00/)
  assert.ok(card.message.includes(draft.prompt) && card.message.includes('Ближайший запуск'))
  await respond(card, false)
  assert.deepEqual(await list(), [])
  await respond(await ask(create), true)
  const [first] = await list()
  assert.equal(first.createdBy, 'agent')
  await respond(await ask({ action: 'update', id: first.id, prompt: 'Другой текст' }), false)
  assert.equal((await item(first.id)).prompt, draft.prompt)
  await api('scheduleSet', first.id, { enabled: false })
  await respond(await ask({ action: 'enable', id: first.id }), true)
  assert.equal((await item(first.id)).enabled, true)
  console.log('ok: create, update и enable с карточкой даже при «Не спрашивать»')

  const active = (await current()).meta.id
  const chats = (await api('chatList')).length
  const waiting = await ask(create)
  await js(popup, "document.getElementById('input').value = 'мой черновик'")
  await api('scheduleRun', first.id)
  await api('scheduleRun', first.id)
  assert.equal((await api('chatList')).filter(s => s.title.startsWith('⏰')).length, 0)
  await respond(waiting, false)
  const done = (await history(first.id)).lastRun
  assert.equal(done.status, 'ok', done.note)
  // задача без newChat продолжает тот же чат, где её создали: новый чат не появляется
  assert.equal(done.sessionId, active)
  assert.equal((await item(first.id)).sessionId, active)
  assert.equal((await api('chatList')).length, chats)
  assert.equal((await current()).meta.id, active)
  assert.equal(await js(popup, "document.getElementById('input').value"), 'мой черновик')
  const toast = toasts.find(t => t.title === '⏰ Новости')
  assert.ok(toast && toast.silent)
  assert.equal(toast.body, done.note.slice(0, 120))
  toast.emit('click')
  const view = await current()
  assert.equal(view.meta.id, active)
  const scheduled = view.messages.find(m => m.origin === 'schedule')
  assert.ok(scheduled, 'Нет сообщения задачи в чате создания')
  assert.match(scheduled.content, /^Задача по расписанию «Новости», запуск .+\nинструмент get_time \{\}$/)
  assert.ok(view.messages.some(m => m.role === 'tool' && m.name === 'get_time'))
  assert.match(lastSystem(), /Сейчас идёт автоматический запуск/)
  const followUp = await ask({ action: 'update', id: first.id, title: 'Новое название' })
  assert.match(lastSystem(), /Сейчас обычный запрос пользователя/)
  await respond(followUp, false)
  assert.equal((await item(first.id)).title, 'Новости')
  await api('chatLoad', active)
  console.log('ok: очередь без дублей, чат задачи, черновик и клик по уведомлению')

  const loop = await save({ title: 'Самоповтор', prompt: tool(create), enabled: false, projectDir: project })
  await api('scheduleRun', loop)
  const blocked = await history(loop)
  assert.equal((await list()).length, 2)
  const log = await api('chatLoad', blocked.lastRun.sessionId)
  assert.equal(realpathSync.native(log.project.dir), realpathSync.native(project))
  assert.ok(log.messages.some(m => m.role === 'tool' && m.content.includes('только читать')))
  await api('chatLoad', active)
  console.log('ok: папка проекта и запрет создания задачи из задачи')

  // newChat: каждый запуск — в отдельном новом чате
  const fresh = await save({ title: 'Новый чат', prompt: 'инструмент get_time {}', enabled: false, newChat: true })
  await api('scheduleRun', fresh)
  const fresh1 = (await history(fresh, 1)).lastRun
  assert.equal(fresh1.status, 'ok', fresh1.note)
  await api('scheduleRun', fresh)
  const fresh2 = (await history(fresh, 2)).lastRun
  assert.equal(fresh2.status, 'ok', fresh2.note)
  assert.notEqual(fresh1.sessionId, fresh2.sessionId)
  assert.notEqual(fresh1.sessionId, active)
  assert.equal((await item(fresh)).sessionId, undefined)
  assert.equal((await api('chatList')).filter(s => s.title === '⏰ Новый чат').length, 2)
  await api('scheduleRemove', fresh)
  await api('chatLoad', active)
  console.log('ok: newChat создаёт новый чат на каждый запуск')

  await api('setSetting', 'agent.confirmations', 'always')
  const danger = await save({ title: 'Ожидание', prompt: 'инструмент list_dir {}', enabled: false })
  await api('scheduleRun', danger)
  await until(() => toasts.find(t => t.title === 'Дипи ждёт разрешения'), 'Нет уведомления о разрешении')
  const denied = (await history(danger)).lastRun
  assert.equal(denied.status, 'denied')
  assert.equal((await current()).meta.id, active)
  const messages = (await api('chatLoad', denied.sessionId)).messages
  assert.ok(messages.some(m => m.notice && m.content.includes('не выполнено')))
  assert.equal(messages.at(-1).role, 'assistant')
  await api('chatLoad', active)
  await api('setSetting', 'agent.confirmations', 'never')
  console.log('ok: таймаут, отказ и продолжение хода')

  // В новом чате карточка доступна даже после открытия по уведомлению посреди хода.
  await api('setSetting', 'agent.confirmations', 'always')
  await api('setSetting', 'schedule.confirmTimeoutMin', 30)
  const mark = toasts.length
  await api('scheduleRun', danger)
  const askToast = await until(() => toasts.slice(mark).find(t => t.title === 'Дипи ждёт разрешения'), 'Нет повторного уведомления')
  askToast.emit('click')
  const live = await current()
  const pending = live.live.find(e => e.type === 'confirm').payload
  assert.equal(pending.origin, 'schedule')
  assert.equal(pending.sessionId, live.meta.id)
  await api('chatConfirm', pending.id, false)
  assert.equal((await history(danger, 2)).lastRun.status, 'denied')
  await api('chatLoad', active)
  await api('setSetting', 'agent.confirmations', 'never')

  const sleeper = await save({ title: 'Догон', rule: { kind: 'interval', minutes: 15 } })
  const skip = await save({ title: 'Пропуск', catchUp: 'skip' })
  const once = await save({ title: 'Один раз', rule: { kind: 'once', at: '2030-01-01T12:00' } })
  await api('scheduleSet', first.id, { enabled: false })
  process.env.DEEPE_SCHEDULE_TEST_NOW = String(now + 5 * 3600000)
  powerMonitor.emit('resume')
  powerMonitor.emit('unlock-screen')
  assert.equal((await history(sleeper)).lastRun.status, 'ok')
  assert.equal((await history(skip)).lastRun.status, 'skipped')
  assert.equal((await history(once)).enabled, false)
  assert.equal((await item(sleeper)).history.length, 1)
  assert.equal(JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf8')).version, 1)
  console.log('ok: resume и unlock-screen, один догон, пропуск и выключение разовой задачи')

  await api('openPanel', 'settings')
  const panel = await page('panel')
  const ui = code => js(panel, code)
  await until(() => ui('document.querySelector("[data-section=schedule]") !== null'), 'Нет раздела')
  await ui('document.querySelector("[data-section=schedule]").click()')
  await until(() => ui('document.querySelectorAll(".schedule-card").length === 6'), 'Нет карточек задач')
  await ui('document.querySelector(".schedule-settings .pl-toolbar button").click()')
  await ui('document.querySelector(".schedule-form .pl-dialog-actions button:last-child").click()')
  assert.match(await ui('document.querySelector(".schedule-error").textContent'), /название/)
  await ui(`(() => {
    const box = document.querySelector('.schedule-form')
    box.querySelector('input[type=text]').value = 'Из формы'
    box.querySelector('textarea').value = 'инструмент get_time {}'
    box.querySelector('[data-kind=weekly]').click()
    box.querySelector('.pl-dialog-actions button:last-child').click()
  })()`)
  await until(() => ui('document.querySelectorAll(".schedule-card").length === 7'), 'Задача из формы не сохранилась')
  const added = (await list()).find(t => t.title === 'Из формы')
  assert.equal(added.createdBy, 'user')
  assert.deepEqual(added.rule.days, [1, 2, 3, 4, 5])
  await ui(`document.querySelector('[data-task="${added.id}"] .pl-actions button').click()`)
  assert.equal((await history(added.id)).lastRun.status, 'ok')
  await api('scheduleRemove', added.id)
  assert.equal((await list()).length, 6)
  console.log('ok: карточки, ошибка у поля, создание, запуск и удаление')

  await api('setSetting', 'schedule.enabled', false)
  assert.equal((await api('scheduleRun', sleeper)).ok, false)
  const paused = await ask(create)
  assert.match(paused.message, /Общая пауза.*не запустится/)
  await respond(paused, true)
  const pausedTask = (await list()).at(-1)
  assert.equal(pausedTask.createdBy, 'agent')
  assert.equal((await api('scheduleRun', pausedTask.id)).ok, false)
  assert.ok((await current()).messages.some(m => m.role === 'tool' && m.content.includes('Общая пауза')))
  await api('scheduleRemove', pausedTask.id)
  await api('setSetting', 'schedule.enabled', true)
  // Временный журнал Дипи, без обращения к платному API.
  const stamp = new Date()
  const month = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}`
  mkdirSync(join(dir, 'ledger'), { recursive: true })
  appendFileSync(join(dir, 'ledger', month + '.jsonl'), JSON.stringify({ ts: +stamp, model: 'deepseek-flash', kind: 'chat', costUsd: 1, tokensIn: 1, tokensOut: 1, cacheHit: 0 }) + '\n')
  await api('setSetting', 'limits.enabled', true)
  await api('setSetting', 'limits.chat.window', 'rolling')
  await api('setSetting', 'limits.chat.usd', 0.01)
  await api('setSetting', 'limits.chat.enabled', true)
  assert.ok((await api('limitsState')).limits.find(i => i.id === 'chat').exceeded)
  const before = (await api('chatList')).length
  for (const [n, mode] of ['hard', 'soft'].entries()) {
    await api('setSetting', 'limits.chat.mode', mode)
    await api('scheduleRun', sleeper)
    const result = (await history(sleeper, n + 2)).lastRun
    assert.equal(result.status, 'skipped', result.note)
    assert.match(result.note, /лимит/i)
  }
  assert.equal((await api('chatList')).length, before)
  assert.match(toasts.at(-1).body, /лимит/i)
  for (let i = 0; i < 20; i++) await api('scheduleRun', sleeper)
  assert.equal((await item(sleeper)).history.length, 20)
  console.log('ok: общая пауза, запрет расхода и запрос перерасхода')
  console.log('PASS check-schedule-live')
  app.exit(0)
}
main().catch(fail)
