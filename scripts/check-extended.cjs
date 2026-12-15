// Run after building, with: pnpm exec electron scripts/check-extended.cjs
// «Расширенные возможности» в настоящем Electron с заглушкой DeepSeek (scripts/mock-deepseek.js):
// правила и инструменты в запросе, закреплённое, память чата и план (инструменты и правки из окна),
// закрепление сообщения, настройки чата (окно и chat_settings), самопроверка, поиск по чатам,
// постепенное забывание, шаблоны и новый чат по шаблону, строка и карточка в окнах (список «⚙ Чат» без залипания),
// выключение плагина.
// DEEPE_SHOTS=<папка>: снимки мини-чата, панели и настроек плагина в тёмной и светлой темах.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-extended-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8798
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`, 'model.chatModel': 'deepseek-flash', 'model.thinking': false,
    'agent.confirmations': 'never', 'character.reactToMessages': false
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

// пробный плагин с разрешением remote: через него проверка шлёт сообщения и читает чат, как телефон
const driverId = 'test.driver'
const driverDir = join(profile, 'plugins', driverId)
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: driverId, name: 'Проба', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')

// «Расширенные возможности» из каталога, включены
const pluginId = 'deepe.extended'
const pluginDir = join(profile, 'plugins', pluginId)
mkdirSync(pluginDir, { recursive: true })
const zip = readdirSync(join(root, 'plugins', 'packages')).find((f) => f.startsWith(`${pluginId}-`))
execFileSync('unzip', ['-o', '-q', join(root, 'plugins', 'packages', zip), '-d', pluginDir])
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: {
    [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 },
    [pluginId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 }
  }
}))

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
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

/** Запросы к заглушке с прошлого замера. */
let seen = 0
function journal() {
  const lines = existsSync(mockLog) ? readFileSync(mockLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const fresh = lines.slice(seen)
  seen = lines.length
  return fresh
}

const window = (part) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes(part))

async function main() {
  const host = await waitFor(() => globalThis.__driver, 'driver plugin did not start')
  await waitFor(() => window('chibi'), 'chibi window')
  const invoke = (channel, ...args) => host.remote.invoke(channel, args, phone)
  let st = await waitFor(async () => {
    const s = await invoke('extended:state')
    return s.active ? s : null
  }, 'extended engine is not armed')
  assert.equal(st.settings.memoryLimit, 2500)
  assert.equal(st.settings.selfCheck, 'off')
  await wait(500)

  /** Сообщение в чат и итоговый ответ Дипи. */
  async function ask(text) {
    const before = (await invoke('chat:current')).messages.length
    const sent = await invoke('chat:send', text)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await waitFor(async () => {
      const view = await invoke('chat:current')
      return !view.busy && view.messages.length > before + 1
    }, `turn did not finish: ${text}`, 90000)
    const view = await invoke('chat:current')
    const last = [...view.messages].reverse().find((m) => m.role === 'assistant' && m.content)
    return { answer: last ? String(last.content) : '', message: last, view }
  }
  const chatRequests = () => journal().filter((e) => e.role === 'chat')
  const toolNames = ['chat_memory', 'plan', 'view_pinned', 'chat_search', 'chat_read', 'chat_settings']
  journal()

  // 1. первый ход: правила, пояснения и инструменты плагина; состояние чата в последнем сообщении
  let { view } = await ask('Привет! Задача: отчёт по продажам за март')
  const chatA = view.meta.id
  let log = chatRequests()
  assert.ok(log.length >= 1)
  assert.match(log[0].system, /Как работать \(правила плагина «Расширенные возможности»\):\n1\. Пойми задачу/)
  assert.match(log[0].system, /блок «Состояние чата»/)
  for (const name of toolNames) assert.ok(log[0].tools.includes(name), `нет инструмента ${name}`)
  const lastUser = (entry) => [...entry.messages].reverse().find((m) => m.role === 'user')
  assert.match(lastUser(log[0]).head, /^\[Состояние чата: видно только тебе, пользователь этого не писал\]\nПамять чата пуста\./)

  // 2. закреплённый текст из окна: в системной инструкции следующего запроса
  let r = await invoke('extended:op', chatA, { op: 'pinText', title: 'Формат', text: 'Отчёт только таблицей Markdown' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.state.data.pins.map((p) => [p.id, p.title]), [['p1', 'Формат']])
  // память чата: Дипи пишет инструментом
  let { answer } = await ask('инструмент chat_memory {"action":"add","section":"goal","text":"Отчёт по продажам за март"}')
  assert.match(answer, /Ответ chat_memory: Добавлено \[m1\] в «Цель»/)
  log = chatRequests()
  assert.match(log[0].system, /Закреплено пользователем для этого чата\.[\s\S]*\[p1\] Текст «Формат»:\nОтчёт только таблицей Markdown/)
  st = await invoke('extended:state', chatA)
  assert.deepEqual(st.data.memory.map((m) => [m.id, m.section, m.by, m.text]), [['m1', 'goal', 'deepe', 'Отчёт по продажам за март']])
  // план задачи
  ;({ answer } = await ask('инструмент plan {"action":"set","title":"Отчёт","steps":["Собрать данные","Посчитать","Оформить"]}'))
  st = await invoke('extended:state', chatA)
  assert.deepEqual(st.data.plan.steps.map((s) => s.status), ['active', 'todo', 'todo'])
  // следующий ход: память и план в состоянии чата, одно и то же на всех шагах хода (кэш префикса)
  journal()
  await ask('что дальше')
  log = chatRequests()
  assert.ok(log.length >= 2, 'ход с инструментом: два запроса')
  const state0 = lastUser(log[0]).head
  assert.match(state0, /Память чата \(\d+ из 2500 симв\.\):/)
  assert.equal(new Set(log.map((e) => lastUser(e).head)).size, 1, 'состояние чата меняется между шагами хода')
  const stateFull = log[0].messages.find((m) => m.role === 'user' && m.head === state0)
  assert.ok(stateFull.len > 100)
  assert.match(log[0].messages.filter((m) => m.role === 'user').at(-1).tail, /Отчёт по продажам за март[\s\S]*План задачи «Отчёт» \(0 из 3\):\n\[>\] 1\. Собрать данные[\s\S]*\[Конец состояния чата\]\n\n\[с телефона\] что дальше$/)

  assert.match(state0 + lastUser(log[0]).tail, /Веди этот план: закончила шаг, сразу отметь его/)

  // напоминание о плане: после трёх действий без отметки текст приходит в ответе третьего инструмента
  journal()
  await ask('сделай 4 шагов')
  log = chatRequests()
  const nudgeTurn = log.at(-1).messages
  const results = nudgeTurn.slice(nudgeTurn.map((m) => m.role).lastIndexOf('user')).filter((m) => m.role === 'tool')
  assert.equal(results.length, 4)
  assert.deepEqual(results.map((m) => /\[Deepe: план\]/.test(m.tail)), [false, false, true, false])
  assert.match(results[2].tail, /\[Deepe: план\] Текущий шаг 1: «Собрать данные»\. Сделан: plan update step=1 status=done/)
  // отметка Дипи: время и автор видны в окне, следующий шаг становится текущим
  ;({ answer } = await ask('инструмент plan {"action":"update","step":1,"status":"done","note":"выгрузила из CRM"}'))
  assert.doesNotMatch(answer, /Добавляй note/)
  st = await invoke('extended:state', chatA)
  assert.deepEqual(st.data.plan.steps.map((s) => [s.status, s.doneBy, s.doneAt > 0]), [['done', 'assistant', true], ['active', '', false], ['todo', '', false]])

  // 3. пункт, закреплённый пользователем, Дипи не меняет
  r = await invoke('extended:op', chatA, { op: 'memLock', id: 'm1', locked: true })
  assert.equal(r.state.data.memory[0].locked, true)
  ;({ answer } = await ask('инструмент chat_memory {"action":"update","id":"m1","text":"другое"}'))
  assert.match(answer, /закрепил пользователь/)
  st = await invoke('extended:state', chatA)
  assert.equal(st.data.memory[0].text, 'Отчёт по продажам за март')

  // 4. сообщение из ленты: закрепить и открепить
  view = await invoke('chat:current')
  const firstUser = view.messages.find((m) => m.role === 'user')
  r = await invoke('extended:pinMessage', chatA, firstUser.ts)
  assert.equal(r.ok, true)
  assert.equal(r.state.data.pins.at(-1).fromTs, firstUser.ts)
  assert.match(r.state.data.pins.at(-1).title, /^Ваше сообщение /)
  r = await invoke('extended:pinMessage', chatA, firstUser.ts)
  assert.equal(r.state.data.pins.length, 1, 'повторное нажатие открепляет')
  // view_pinned: полный текст пункта
  ;({ answer } = await ask('инструмент view_pinned {"id":"p1"}'))
  assert.match(answer, /Отчёт только таблицей Markdown/)

  // 5. настройки чата: Дипи меняет модель (подтверждения выключены), запрос идёт новой моделью
  ;({ answer } = await ask('инструмент chat_settings {"action":"set","key":"model.chatModel","value":"deepseek-v4-pro","reason":"сложная задача"}'))
  st = await invoke('extended:state', chatA)
  assert.equal(st.data.overrides['model.chatModel'], 'deepseek-v4-pro', answer)
  journal()
  await ask('просто ответь')
  log = chatRequests()
  assert.equal(log[0].model, 'deepseek-v4-pro')
  // неизвестная модель не ставится
  ;({ answer } = await ask('инструмент chat_settings {"action":"set","key":"model.chatModel","value":"gpt-9","reason":"x"}'))
  assert.match(answer, /Модели gpt-9 нет в списке API/)
  // шагов на задачу у этого чата: 2
  r = await invoke('extended:op', chatA, { op: 'set', key: 'agent.maxSteps', value: 2 })
  assert.equal(r.state.data.overrides['agent.maxSteps'], 2)
  view = (await ask('сделай 5 шагов')).view
  const lastAsk = view.messages.map((m) => m.role === 'user').lastIndexOf(true)
  const calls = view.messages.slice(lastAsk).filter((m) => m.role === 'assistant' && m.tool_calls?.length).length
  assert.ok(calls <= 2, `шагов ${calls} при пределе 2`)
  await invoke('extended:op', chatA, { op: 'reset', key: 'agent.maxSteps' })

  // 6. самопроверка: черновик с ошибкой исправлен, черновика в чате нет
  r = await invoke('extended:op', chatA, { op: 'set', key: 'ext.selfCheck', value: 'always' })
  assert.equal(r.ok, true)
  journal()
  let message
  ;({ answer, message, view } = await ask('посчитай с ошибкой'))
  assert.equal(answer, 'Исправила: 2+2=4.')
  assert.equal(message.check, 'fixed')
  assert.ok(!view.messages.some((m) => /ОШИБКА/.test(m.content)), 'черновик остался в чате')
  log = journal()
  const reviews = log.filter((e) => e.role === 'review')
  assert.equal(reviews.length, 1, 'одна проверка за ход')
  // проверка с коротким размышлением и ответом строго в JSON
  assert.deepEqual([reviews[0].thinking, reviews[0].reasoning_effort, reviews[0].response_format], ['enabled', 'low', 'json_object'])
  assert.ok(reviews[0].max_tokens >= 4000, `лимит проверки ${reviews[0].max_tokens}`)
  assert.match(reviews[0].system, /Проверь делом:/)
  assert.match(reviews[0].last, /Требования и закреплённое:\n- Отчёт по продажам за март\n- Формат: Отчёт только таблицей Markdown/)
  assert.match(reviews[0].last, /Черновик ответа:\n2\+2=5 ОШИБКА$/)
  // прошлый обмен репликами виден проверке: вопрос может ссылаться на него
  assert.match(reviews[0].last, /^Перед этим в чате:\n/)
  const fixReq = log.filter((e) => e.role === 'chat').at(-1)
  assert.match(fixReq.last, /^\[Самопроверка Deepe перед отправкой ответа/)
  ;({ message } = await ask('просто ответь'))
  assert.equal(message.check, 'ok')
  // непонятный вердикт не засчитывается: повтор, потом ответ без отметки «проверено»
  for (const [prompt, word] of [['ответь невнятно', 'НЕВНЯТНО'], ['ответь пустой', 'ПУСТОЙ']]) {
    journal()
    ;({ answer, message } = await ask(prompt))
    assert.match(answer, new RegExp(word))
    assert.equal(message.check, undefined, `${word}: ответ отмечен как проверенный`)
    assert.equal(journal().filter((e) => e.role === 'review').length, 2, `${word}: проверка не повторилась`)
  }
  // после замечаний модель повторила тот же ответ: отметки «исправлено» нет
  ;({ answer, message } = await ask('посчитай упрямо'))
  assert.equal(answer, 'Ответ: 15 УПРЯМО')
  assert.equal(message.check, undefined, 'тот же ответ отмечен как исправленный')
  await invoke('extended:op', chatA, { op: 'reset', key: 'ext.selfCheck' })

  // 6в. обрывы потока: вызов из неполного ответа не выполняется, обрезанный текст помечается, CRLF читается
  const notices = []
  host.events.on('chat:notice', (p) => notices.push(String((p && p.message) || '')))
  /** Сообщение без ожидания ответа с текстом: ход может кончиться пустым ответом. */
  async function sendAndWait(text) {
    const before = (await invoke('chat:current')).messages.length
    assert.equal((await invoke('chat:send', text)).ok, true)
    await wait(300)
    await waitFor(async () => !(await invoke('chat:current')).busy, `turn did not finish: ${text}`, 60000)
    return (await invoke('chat:current')).messages.slice(before)
  }
  journal()
  let added = await sendAndWait('оборви вызов')
  assert.ok(!added.some((m) => m.role === 'tool' || (m.tool_calls && m.tool_calls.length > 0)), `вызов из оборванного ответа выполнен: ${JSON.stringify(added)}`)
  assert.equal(chatRequests().length, 3, 'обрыв до первого слова повторяется дважды')
  assert.ok(notices.some((n) => /оборвался в самом начале/.test(n)), `нет заметки о повторе: ${notices}`)
  assert.ok(notices.some((n) => /Вызов get_time не выполнен: связь оборвалась/.test(n)), `нет заметки о невыполненном вызове: ${notices}`)
  ;({ answer } = await ask('оборви ответ'))
  assert.equal(answer, 'Начало ответа, дальше обрыв')
  assert.ok(notices.some((n) => /^Ответ неполный: связь оборвалась/.test(n)), `нет заметки о неполном ответе: ${notices}`)
  ;({ answer } = await ask('ответь через CRLF'))
  assert.equal(answer, 'Ответ по CRLF.')

  // 6б. уровень «Авто» у этого чата: привет на низком, два сбоя инструментов поднимают ход до максимума
  await invoke('extended:op', chatA, { op: 'set', key: 'model.thinking', value: true })
  r = await invoke('extended:op', chatA, { op: 'set', key: 'model.reasoningEffort', value: 'auto' })
  assert.equal(r.state.data.overrides['model.reasoningEffort'], 'auto', JSON.stringify(r))
  journal()
  await ask('Привет!')
  assert.deepEqual(chatRequests().map((e) => e.reasoning_effort), ['low'], '«Авто» на приветствии')
  const missing = [1, 2, 3].map((n) => ({ path: join(root, `нет-такого-${n}.txt`) }))
  ;({ answer } = await ask(`цепочка read_file ${JSON.stringify(missing)}`))
  assert.match(answer, /Файл не найден/)
  // шаг 1 до сбоев, шаг 2 после одного, шаги 3 и 4 после двух
  assert.deepEqual(chatRequests().map((e) => e.reasoning_effort), ['high', 'high', 'max', 'max'], '«Авто» после сбоев инструментов')
  await ask('Исправь баг в функции сортировки')
  // заглушка может сначала вызвать инструмент: весь ход идёт на максимуме
  const fixEfforts = chatRequests().map((e) => e.reasoning_effort)
  assert.ok(fixEfforts.length > 0 && fixEfforts.every((e) => e === 'max'), `«Авто» на задаче с кодом: ${fixEfforts}`)
  await invoke('extended:op', chatA, { op: 'reset', key: 'model.reasoningEffort' })
  await invoke('extended:op', chatA, { op: 'reset', key: 'model.thinking' })

  // 7. шаблон из чата, шаблон новых чатов, новый чат по шаблону и без
  r = await invoke('extended:template', chatA, { op: 'save', name: 'Отчёты', pins: true })
  assert.equal(r.ok, true, JSON.stringify(r))
  const tpl = r.state.templates.templates[0]
  assert.deepEqual(tpl.overrides, { 'model.chatModel': 'deepseek-v4-pro' })
  assert.deepEqual(tpl.pins, [{ title: 'Формат', text: 'Отчёт только таблицей Markdown' }])
  assert.equal(r.state.data.templateId, tpl.id)
  r = await invoke('extended:template', chatA, { op: 'save', name: 'отчёты', pins: false })
  assert.deepEqual([r.ok, r.error], [false, 'Шаблон с таким именем уже есть'])
  r = await invoke('extended:template', '', { op: 'default', id: tpl.id })
  assert.equal(r.state.templates.defaultId, tpl.id)
  const chatB = (await invoke('chat:new')).id
  assert.notEqual(chatB, chatA)
  st = await invoke('extended:state', chatB)
  assert.deepEqual(st.data.overrides, { 'model.chatModel': 'deepseek-v4-pro' })
  assert.deepEqual(st.data.pins.map((p) => p.text), ['Отчёт только таблицей Markdown'])
  // «Без шаблона»: пустой чат тот же, шаблон снят
  assert.equal((await invoke('extended:newChat', '')).id, chatB)
  st = await invoke('extended:state', chatB)
  assert.deepEqual([st.data.overrides, st.data.pins.length, st.data.templateId], [{}, 0, ''])
  assert.equal((await invoke('extended:newChat', tpl.id)).id, chatB)
  st = await invoke('extended:state', chatB)
  assert.equal(st.data.templateId, tpl.id)
  await invoke('extended:newChat', '')
  await invoke('extended:template', '', { op: 'default', id: '' })

  // 8. поиск по чатам: из нового чата находится первый, chat_read открывает место
  ;({ answer } = await ask('инструмент chat_search {"query":"продажи за март","limit":3}'))
  assert.match(answer, new RegExp(`\\[${chatA}#\\d+\\] «[^»]+», .*Пользователь: [^\\n]*продажам за март`))
  assert.doesNotMatch(answer, /этот чат/, 'поиск нашёл свой же вопрос')
  assert.match(answer, /\[ВНЕШНИЙ ТЕКСТ · архив чатов/)
  const ref = new RegExp(`\\[(${chatA}#\\d+)\\]`).exec(answer)[1]
  ;({ answer } = await ask(`инструмент chat_read {"ref":"${ref}"}`))
  assert.match(answer, /Привет! Задача: отчёт по продажам за март/)
  // поиск только в открытом чате
  const popup = window('popup')
  const ui = (code) => popup.webContents.executeJavaScript(code)
  await ui(`window.deepe.pluginsSetSetting('${pluginId}', 'searchOther', false)`)
  await waitFor(async () => (await invoke('extended:state')).settings.searchOther === false, 'searchOther did not reach the engine')
  ;({ answer } = await ask('инструмент chat_search {"query":"продажи за март"}'))
  assert.match(answer, /поиск в других чатах выключен/)
  const found = [...answer.matchAll(/^\d+\. \[([^\]#]+)#\d+\]/gm)].map((m) => m[1])
  assert.ok(found.length > 0 && found.every((id) => id === chatB), `чужой чат в выдаче: ${found}`)
  await ui(`window.deepe.pluginsSetSetting('${pluginId}', 'searchOther', true)`)

  // 9. постепенное забывание: дословно 4 реплики, сокращённо 2, раньше хроника
  await ui(`window.deepe.pluginsSetSetting('${pluginId}', 'shortReplies', 2)`)
  await waitFor(async () => (await invoke('extended:state')).settings.shortReplies === 2, 'shortReplies did not reach the engine')
  await invoke('extended:op', chatB, { op: 'set', key: 'model.historyMessages', value: 4 })
  for (let i = 1; i <= 9; i++) await ask(`просто ответь ${i}`)
  journal()
  await ask('просто ответь последнее')
  log = chatRequests()
  const req = log[0]
  assert.match(req.system, /Начало этого чата \(первое сообщение пользователя, помни его\):\nПользователь: инструмент chat_search/)
  assert.match(req.system, /Хроника более ранних ходов[^\n]*:\n/)
  const users = req.messages.filter((m) => m.role === 'user')
  assert.ok(users.length <= 5, `в запросе ${users.length} сообщений пользователя`)
  assert.ok(!users.some((m) => /просто ответь 1$/.test(m.tail)), 'самая старая реплика осталась дословной')
  st = await invoke('extended:state', chatB)
  assert.ok(st.window.fullFromTs > 0 && st.window.shortFromTs > 0 && st.window.shortFromTs < st.window.fullFromTs, JSON.stringify(st.window))
  assert.ok(st.window.chronicleTurns > 0)

  // 10. окна: строка над полем ввода, кнопки 📌 у сообщений, черты памяти, карточка чата
  popup.showInactive()
  await ui('window.dispatchEvent(new Event("focus"))')
  await waitFor(() => ui("Boolean(document.querySelector('.ext-bar:not([hidden]) .ext-chip.pins'))"), 'extended bar did not show in popup')
  assert.equal(await ui("document.documentElement.classList.contains('ext-pins')"), true)
  await waitFor(() => ui("document.querySelectorAll('.msg[data-ts] .msg-pin').length > 0"), 'pin buttons did not render')
  await waitFor(() => ui("Boolean(document.querySelector('.ext-mark.full'))"), 'memory boundary did not render')
  assert.equal(await ui("document.getElementById('pinBtn').hidden"), false)
  await ui("document.querySelector('.ext-chip.memory').click()")
  await waitFor(() => ui("document.querySelector('.ext-card .ext-tab.on')?.textContent.startsWith('Память')"), 'chat card did not open')
  // закрепление мини-чата
  assert.equal(await ui('window.deepe.extendedPopupPin(true)'), true)
  assert.equal((await invoke('extended:state')).popupPinned, true)
  await waitFor(() => ui("document.getElementById('pinBtn').classList.contains('on')"), 'pin button did not turn on')
  // карточка «⚙ Чат»: выбор в списке сразу помечает строку изменённой, фокус остаётся на списке
  await ui("(() => { document.querySelector('.ext-card .ext-x')?.click(); document.querySelector('.ext-chip.settings').click() })()")
  await waitFor(() => ui("Boolean(document.querySelector('.ext-card .ext-set select'))"), 'chat settings card did not open')
  const keysBefore = Object.keys((await invoke('extended:state', chatB)).data.overrides)
  const setLabel = await ui(`(() => {
    const s = [...document.querySelectorAll('.ext-card .ext-set:not(.mod) select')].find((x) => x.options.length >= 3 && x.value === '__inherit')
    s.focus()
    return s.closest('.ext-set').querySelector('.ext-set-label').textContent
  })()`)
  popup.webContents.focus()
  popup.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' })
  popup.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' })
  const setRow = `[...document.querySelectorAll('.ext-card .ext-set')].find((r) => r.querySelector('.ext-set-label').textContent === ${JSON.stringify(setLabel)})`
  await waitFor(() => ui(`Boolean(${setRow}?.classList.contains('mod'))`), `chat setting «${setLabel}»: row is not marked while the list keeps focus`, 3000)
  assert.equal(await ui(`document.activeElement === ${setRow}.querySelector('select')`), true, 'фокус ушёл со списка настройки чата')
  const setKey = Object.keys((await invoke('extended:state', chatB)).data.overrides).find((k) => !keysBefore.includes(k))
  assert.ok(setKey, 'настройка чата не сохранилась')
  await invoke('extended:op', chatB, { op: 'reset', key: setKey })
  if (shots) await screenshots(chatA, ui)
  await ui('window.deepe.extendedPopupPin(false)')

  // 11. удалённый чат: данные плагина тоже удалены
  const chatFile = join(profile, 'extended', 'chats', `${chatA}.json`)
  assert.ok(existsSync(chatFile))
  await invoke('chat:delete', chatA)
  await waitFor(() => !existsSync(chatFile), 'chat data was not deleted')

  // 12. плагин выключен: обычный чат как раньше, строка в окне исчезает
  await ui(`window.deepe.pluginsSetEnabled('${pluginId}', false)`)
  await waitFor(async () => !(await invoke('extended:state')).active, 'engine is still active')
  journal()
  await ask('просто ответь без плагина')
  log = chatRequests()
  assert.doesNotMatch(log[0].system, /Как работать|Закреплено пользователем|Хроника/)
  for (const name of toolNames) assert.ok(!log[0].tools.includes(name), `инструмент ${name} остался`)
  assert.doesNotMatch(lastUser(log[0]).head, /Состояние чата/)
  assert.equal(log[0].model, 'deepseek-flash', 'модель чата из шаблона осталась при выключенном плагине')
  await waitFor(() => ui("!document.querySelector('.ext-bar') && !document.documentElement.classList.contains('ext-pins')"), 'extended bar is still in popup')
  assert.equal(await ui("document.getElementById('pinBtn').hidden"), true)
}

/** Мини-чат (строка, карточка: все вкладки) и панель (карточка, настройки плагина) в двух темах. */
async function screenshots(chatA, ui) {
  mkdirSync(shots, { recursive: true })
  const host = globalThis.__driver
  const invoke = (channel, ...args) => host.remote.invoke(channel, args, phone)
  // данные для снимков: план, память, закреплённое, свои настройки
  const chatB = (await invoke('chat:current')).meta.id
  await invoke('extended:op', chatB, { op: 'memAdd', section: 'goal', text: 'Сводный отчёт по продажам за март с разбивкой по регионам' })
  await invoke('extended:op', chatB, { op: 'memAdd', section: 'requirements', text: 'Таблица Markdown, суммы в рублях, без НДС' })
  await invoke('extended:op', chatB, { op: 'memAdd', section: 'failures', text: 'Выгрузка из CRM через API: таймаут на 50 000 строк, нужен экспорт CSV' })
  await invoke('extended:op', chatB, { op: 'pinText', title: 'Формат', text: 'Отчёт только таблицей Markdown. Колонки: регион, выручка, рост к февралю.' })
  await invoke('extended:op', chatB, { op: 'set', key: 'model.reasoningEffort', value: 'max' })
  await ui(`(async () => {
    const id = ${JSON.stringify(chatB)}
    await window.deepe.extendedTemplate(id, { op: 'save', name: 'Аналитика', pins: true })
  })()`)
  await host.remote.invoke('chat:send', ['инструмент plan {"action":"set","title":"Отчёт за март","steps":["Выгрузить продажи в CSV","Свести по регионам","Посчитать рост к февралю","Оформить таблицу"]}'], phone)
  await waitFor(async () => !(await invoke('chat:current')).busy, 'plan turn', 60000)
  await invoke('extended:op', chatB, { op: 'planStep', n: 1, status: 'done' })
  const popup = window('popup')
  const snap = async (win, name) => {
    await wait(350)
    writeFileSync(join(shots, name), (await win.webContents.capturePage()).toPNG())
  }
  for (const theme of ['dark', 'light']) {
    await ui(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    await ui("document.querySelector('.ext-card .ext-x')?.click()")
    await snap(popup, `popup-bar-${theme}.png`)
    for (const tab of ['plan', 'memory', 'pins', 'settings']) {
      await ui(`(() => { document.querySelector('.ext-card .ext-x')?.click(); document.querySelector('.ext-chip.${tab}').click() })()`)
      await snap(popup, `popup-${tab}-${theme}.png`)
    }
    await ui("document.querySelector('.ext-card .ext-x')?.click()")
  }
  // панель: карточка «Память» и настройки плагина
  await ui("window.deepe.switchChatWindow('panel')")
  const panel = await waitFor(() => window('panel'), 'panel did not open')
  const evaluate = (code) => panel.webContents.executeJavaScript(code)
  panel.setContentSize(980, 760)
  await waitFor(() => evaluate("Boolean(document.querySelector('.ext-bar:not([hidden]) .ext-chip.memory'))"), 'extended bar did not show in panel')
  for (const theme of ['dark', 'light']) {
    await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    await evaluate("(() => { document.querySelector('.ext-card .ext-x')?.click(); document.querySelector('.ext-chip.memory').click() })()")
    await snap(panel, `panel-memory-${theme}.png`)
    await evaluate("document.querySelector('.ext-card .ext-x')?.click()")
    await snap(panel, `panel-chat-${theme}.png`)
  }
  await evaluate("window.deepe.openPanel('plugins')")
  const settingsButton = `[...document.querySelectorAll('.pl-card')].find((c) => c.textContent.includes('Расширенные возможности'))?.querySelector('.pl-actions')`
  await waitFor(() => evaluate(`Boolean(${settingsButton})`), 'extended plugin card did not render')
  await evaluate(`[...${settingsButton}.querySelectorAll('button')].find((b) => b.textContent === 'Настройки').click()`)
  await waitFor(() => evaluate("Boolean(document.querySelector('.xs-wrap .xs-tpl'))"), 'extended settings did not render')
  panel.setContentSize(820, 1000)
  for (const theme of ['dark', 'light']) {
    await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    await evaluate("document.querySelector('.pl-dialog-body').scrollTop = 0")
    await snap(panel, `settings-top-${theme}.png`)
    await evaluate("document.querySelector('.pl-dialog-body').scrollTop = 100000")
    await snap(panel, `settings-bottom-${theme}.png`)
  }
}

main().then(() => {
  console.log('PASS: правила и инструменты, закреплённое, память, план, настройки чата, самопроверка, шаблоны, поиск, забывание, окна, выключение')
  app.quit()
}, (error) => {
  console.error(error)
  app.exit(1)
})
