// Run after building, with: pnpm exec electron scripts/check-immersion-roles.cjs
// Роли участников «Погружения» в настоящем Electron с заглушкой DeepSeek (scripts/mock-deepseek.js):
// роль и фокус в инструкциях участников, соседи по этапу, разведение по фокусу, заметка свободной роли,
// пометка почти дословных повторов, помощник от Дипи (summon_helper, consult к В1, черновик роли),
// инструменты чтения у участников (файл в разрешённой папке, предел запросов с инструментами),
// действия с библиотекой ролей через IPC и прежние инструкции у профиля без ролей.
// DEEPE_SHOTS=<папка>: снимки раздела «Погружение» в тёмной и светлой темах.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-roles-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8799
const shots = process.env.DEEPE_SHOTS ? resolve(process.env.DEEPE_SHOTS) : ''
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`, 'model.chatModel': 'deepseek-flash',
    'agent.confirmations': 'never', 'character.reactToMessages': false, 'agent.allowedDirs': join(profile, 'work')
  }
}))
// файл в разрешённой папке: его читают участники (инструменты участников)
mkdirSync(join(profile, 'work'), { recursive: true })
const noteFile = join(profile, 'work', 'заметка.txt')
writeFileSync(noteFile, 'СЕКРЕТ-42 первая строка\nвторая строка\n')
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

// настройки «Погружения» без поля roles (как до ролей): библиотека начинается с готовых ролей
const card = (id, extra = {}) => ({ id, model: '', effort: 'inherit', roleId: '', focus: '', ...extra })
mkdirSync(join(profile, 'immersion'), { recursive: true })
writeFileSync(join(profile, 'immersion', 'config.json'), JSON.stringify({
  version: 3,
  enabled: true,
  initialized: true,
  lastProfileId: 'standard',
  limits: { steps: { unlimited: true, limit: 40 }, consult: { mode: 'auto', limit: 5 }, remindEveryUsd: null },
  profiles: [
    {
      id: 'standard',
      name: 'Стандартный',
      analysts: [card('a1', { roleId: 'role-facts' }), card('a2', { focus: 'цена' }), card('a3', { roleId: 'role-devil' }), card('a4'), card('a5')],
      rounds: [{ id: 'r1', reviewers: [card('p1', { roleId: 'role-factcheck' }), card('p2')] }],
      spread: true,
      helpers: { enabled: true, max: 2, model: '', effort: 'inherit' },
      deepe: { model: 'deepseek-v4-pro', effort: 'max', maxTokens: null }
    },
    {
      // профиль в том виде, в каком его хранили до ролей: инструкции участников не меняются
      id: 'plain',
      name: 'Как раньше',
      analysts: [{ id: 'b1', model: '', effort: 'inherit' }, { id: 'b2', model: '', effort: 'inherit' }],
      rounds: [{ id: 'q1', reviewers: [{ id: 'c1', model: '', effort: 'inherit' }] }],
      deepe: { model: 'deepseek-v4-pro', effort: 'max', maxTokens: null }
    }
  ]
}))

// пробный плагин с разрешением remote: через него проверка шлёт сообщения и читает чат, как телефон
const driverId = 'test.driver'
const driverDir = join(profile, 'plugins', driverId)
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: driverId, name: 'Проба', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')

// «Погружение» из каталога, включено
const immersionDir = join(profile, 'plugins', 'deepe.immersion')
mkdirSync(immersionDir, { recursive: true })
const immersionZip = readdirSync(join(root, 'plugins', 'packages')).find((f) => f.startsWith('deepe.immersion-'))
execFileSync('unzip', ['-o', '-q', join(root, 'plugins', 'packages', immersionZip), '-d', immersionDir])
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: {
    [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 },
    'deepe.immersion': { enabled: true, settings: { enabled: true, _synced: true }, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 }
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

/** Запрос участника по началу инструкции: «Ты аналитик «Погружения» А1» и т. п. */
function bySystem(entries, start) {
  const found = entries.filter((e) => e.system.startsWith(start))
  assert.ok(found.length > 0, `нет запроса с инструкцией «${start}…»: ${entries.map((e) => `${e.role}: ${e.system.slice(0, 70)}`).join(' | ')}`)
  return found
}

/** Запрос участника по номеру в его вопросе нет: номер есть только в инструкции, поэтому ищем по строке фокуса. */
function withLine(entries, role, text) {
  const found = entries.filter((e) => e.role === role && e.system.includes(text))
  assert.ok(found.length > 0, `нет запроса ${role} со строкой «${text}»`)
  return found[0]
}

async function main() {
  const host = await waitFor(() => globalThis.__driver, 'driver plugin did not start')
  await waitFor(() => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('chibi')), 'chibi window')
  await waitFor(async () => (await host.remote.invoke('immersion:get', [], phone)).enabled, 'immersion is not enabled')
  await wait(800)
  const invoke = (channel, ...args) => host.remote.invoke(channel, args, phone)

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
    const answer = [...view.messages].reverse().find((m) => m.role === 'assistant' && m.content)
    return { answer: answer ? String(answer.content) : '', view }
  }

  // 0. готовые роли появились, карточки сохранили роли
  let cfg = await invoke('immersion:get')
  assert.deepEqual(cfg.roles.map((r) => r.id), ['role-facts', 'role-risks', 'role-devil', 'role-practice', 'role-simple', 'role-factcheck'])
  assert.equal(cfg.profiles[0].analysts[0].roleId, 'role-facts')
  assert.equal(cfg.profiles[1].spread, false, 'профиль до ролей не разводит по фокусу')
  journal()

  // 1. роли, фокус, соседи, заметка свободной роли, помощник от Дипи
  let { answer, view } = await ask('Проверка ролей: позови помощника')
  assert.match(answer, /Итог: учла помощника В1 и консультаций 1/)
  let log = journal()
  const a1 = bySystem(log, 'Ты аналитик «Погружения» А1 в роли «Факты и логика»')[0]
  assert.equal(a1.role, 'analyst')
  assert.match(a1.system, /Роль «Факты и логика» \(инструкцию написал пользователь\): готовь вариант решения с позиции этой роли\.\nПроверяй каждое утверждение/)
  assert.match(a1.system, /Одновременно с тобой отвечают: А2 \(нейтральный, фокус: цена\); А3 \(роль «Адвокат дьявола»\); А4 \(нейтральный, фокус: факты и логика: [^)]*\); А5 \(нейтральный, фокус: крайние случаи и риски: [^)]*\)\. Не повторяй их часть работы/)
  const a2 = withLine(log, 'analyst', 'Твой фокус: цена. Смотри на задачу прежде всего с этой стороны')
  assert.ok(a2.system.startsWith('Ты нейтральный аналитик.'))
  const a3 = bySystem(log, 'Ты участник «Погружения» А3 со свободной ролью «Адвокат дьявола»')[0]
  assert.equal(a3.role, 'free')
  assert.match(a3.system, /Ответь заметкой в свободной форме/)
  withLine(log, 'analyst', 'Твой фокус (Дипи развела участников по фокусу, чтобы ответы не повторяли друг друга): факты и логика')
  withLine(log, 'analyst', 'Твой фокус (Дипи развела участников по фокусу, чтобы ответы не повторяли друг друга): крайние случаи и риски')
  const p11 = bySystem(log, 'Ты проверяющий «Погружения» П1.1 в роли «Проверка фактов»')[0]
  assert.equal(p11.role, 'reviewer')
  assert.match(p11.system, /Обязательно проверь целостность артефактов/)
  assert.match(p11.system, /Одновременно с тобой отвечают: П1\.2 \(нейтральный\)/)
  const p12 = withLine(log, 'reviewer', 'Одновременно с тобой отвечают: П1.1 (роль «Проверка фактов»)')
  assert.ok(p12.system.startsWith('Ты нейтральный проверяющий.'))
  // проверяющие видят варианты, заметку свободной роли нет
  assert.match(p11.last, /\[К0·А1\] вариант · роль «Факты и логика»/)
  assert.doesNotMatch(p11.last, /\[К0·А3\]/)
  const lead = log.filter((e) => e.role === 'deepe')
  assert.ok(lead.length >= 3, 'Дипи: помощник, консультация, итог')
  assert.ok(lead[0].tools.includes('summon_helper'))
  assert.match(lead[0].system, /участники \(у части из них свои роли и фокус\) подготовили/)
  assert.match(lead[0].system, /- А1 · аналитик · роль «Факты и логика» · deepseek-flash/)
  assert.match(lead[0].system, /- А3 · аналитик · роль «Адвокат дьявола» \(свободная, отвечает заметкой\)/)
  assert.match(lead[0].system, /- А4 · аналитик · фокус: факты и логика/)
  assert.match(lead[0].system, /\[К0·А3\] заметка · роль «Адвокат дьявола»/)
  assert.match(lead[0].system, /Заметки участников со свободной ролью не являются вариантами решения/)
  assert.match(lead[0].system, /создай временного помощника инструментом summon_helper/)
  assert.match(lead[0].system, /Не больше 2 на задачу/)
  // системная инструкция Дипи не меняется от шага к шагу: кэш префикса работает
  assert.equal(new Set(lead.map((e) => e.system)).size, 1)
  const helper = bySystem(log, 'Ты временный помощник «Погружения» В1 в роли «Тестировщик»')[0]
  assert.equal(helper.role, 'helper')
  assert.match(helper.system, /Роль «Тестировщик» \(инструкцию написала Дипи\)/)
  assert.match(helper.last, /Вопрос Дипи: Где решение сломается\?/)
  const again = bySystem(log, 'Ты участник «Погружения» В1 (временный помощник) в роли «Тестировщик»')[0]
  assert.equal(again.role, 'advisor')
  const summonResult = lead[1].messages.find((m) => m.role === 'tool')
  assert.match(summonResult.tail, /\[К1·В1\]\nПомощник «Тестировщик»/)
  assert.match(summonResult.tail, /Дальше спрашивай его через consult: «В1»/)
  const consultResult = [...lead[2].messages].reverse().find((m) => m.role === 'tool')
  assert.match(consultResult.tail, /Консультация К2 · вопрос: А что будет при пустом списке\?/)
  // задача на диске: помощник, его ответы и роли участников
  const sessionId = view.meta.id
  const tasks = JSON.parse(readFileSync(join(profile, 'immersion', `tasks-${sessionId}.json`), 'utf8'))
  const t1 = tasks[0]
  assert.deepEqual(t1.helpers.map((h) => [h.n, h.label, h.name]), [[1, 'В1', 'Тестировщик']])
  assert.deepEqual(t1.consults.map((c) => [c.n, c.to]), [[2, ['В1']]])
  assert.deepEqual(t1.advice.filter((a) => a.role === 'helper').map((a) => a.ref), ['К1·В1', 'К2·В1'])
  assert.equal(t1.advice.find((a) => a.ref === 'К0·А3').free, true)
  assert.equal(t1.participants.find((p) => p.label === 'А1').persona, 'Факты и логика')
  assert.equal(t1.participants.find((p) => p.label === 'В1').role, 'helper')
  // черновик помощника для библиотеки
  cfg = await invoke('immersion:get')
  assert.deepEqual(cfg.drafts.map((d) => [d.name, d.source]), [['Тестировщик', 'З1 · Стандартный']])

  // 2. почти дословные повторы: Дипи видит пометку и пояснение
  ;({ answer } = await ask('Ответь одинаково'))
  assert.match(answer, /Итог/)
  log = journal()
  const lead2 = log.find((e) => e.role === 'deepe')
  for (const n of [2, 4, 5]) assert.match(lead2.system, new RegExp(`\\[К0·А${n}\\] вариант \\(deepseek-flash, [^)]+\\) · почти повторяет К0·А1 \\(100%\\)`))
  assert.doesNotMatch(lead2.system, /\[К0·А1\][^\n]*почти повторяет/)
  assert.match(lead2.system, /Новых доводов он не добавляет: считай его подтверждением/)
  const repeats = readFileSync(join(profile, 'logs', 'immersion.log'), 'utf8').split('\n').filter((l) => l.includes('"repeats"'))
  assert.ok(repeats.length > 0, 'повторы записаны в журнал приёмки')

  // 3. профиль, сохранённый до ролей: прежние инструкции слово в слово
  const switched = await invoke('immersion:setChatProfile', sessionId, 'plain')
  assert.equal(switched.ok, true)
  ;({ answer } = await ask('Обычный вопрос'))
  log = journal()
  const plainAnalysts = log.filter((e) => e.role === 'analyst')
  assert.equal(plainAnalysts.length, 2)
  for (const e of plainAnalysts) {
    assert.ok(e.system.startsWith('Ты нейтральный аналитик. Тебе дают вопрос пользователя и переписку до него.\nПодготовь свой вариант решения. Структура:'))
    assert.doesNotMatch(e.system, /фокус|Одновременно|роли/)
  }
  const plainReviewer = log.find((e) => e.role === 'reviewer')
  assert.doesNotMatch(plainReviewer.system, /фокус|Одновременно/)
  const plainLead = log.find((e) => e.role === 'deepe')
  assert.match(plainLead.system, /нейтральные участники подготовили и проверили варианты решения/)
  assert.doesNotMatch(plainLead.system, /summon_helper|почти повторяет|Заметки участников/)
  assert.ok(!plainLead.tools.includes('summon_helper'))
  assert.match(plainLead.system, /\n- А1 · аналитик · deepseek-flash · /)

  // 3б. инструменты участников: аналитики и проверяющий читают файл, только инструменты чтения, чужой текст в метках
  ;({ answer } = await ask(`Что в заметке? ПРОЧИТАЙ:${noteFile}`))
  log = journal()
  const readers = log.filter((e) => e.role === 'analyst' || e.role === 'reviewer')
  assert.ok(readers.every((e) => e.error === null), JSON.stringify(readers.map((e) => e.error)))
  const opened = readers.filter((e) => !e.messages.some((m) => m.role === 'tool'))
  assert.ok(opened.length >= 3, `участники без инструментов: ${opened.length}`)
  for (const e of opened) {
    assert.deepEqual([...e.tools].sort(), ['file_search', 'list_dir', 'read_file', 'web_fetch', 'web_search'])
    assert.match(e.system, /Инструменты только для чтения: файлы в разрешённых папках/)
    assert.match(e.system, /Не больше 4 запросов с инструментами/)
  }
  const afterRead = readers.filter((e) => e.messages.some((m) => m.role === 'tool'))
  assert.equal(afterRead.length, opened.length, 'каждый участник получил ответ инструмента')
  for (const e of afterRead) {
    const toolMsg = e.messages.find((m) => m.role === 'tool')
    assert.match(toolMsg.tail, /\[ВНЕШНИЙ ТЕКСТ · файл заметка\.txt[^\]]*\]\n[\s\S]*СЕКРЕТ-42 первая строка/)
    // размышление шага с вызовом возвращается в API: иначе HTTP 400 у настоящего DeepSeek
    assert.ok(e.messages.filter((m) => m.role === 'assistant').every((m) => m.reasoning), 'reasoning_content не вернулся')
  }
  let tasks2 = JSON.parse(readFileSync(join(profile, 'immersion', `tasks-${sessionId}.json`), 'utf8'))
  const readAdvice = tasks2.at(-1).advice.filter((a) => a.consult === 0 && a.role === 'analyst')
  assert.ok(readAdvice.length === 2 && readAdvice.every((a) => a.ok && /прочитано 1 раз, начало файла «[^»]*СЕКРЕТ-42/.test(a.text)), JSON.stringify(readAdvice.map((a) => a.text)))
  const toolLog = readFileSync(join(profile, 'logs', 'immersion.log'), 'utf8').split('\n').filter((l) => l.includes('"tools":["read_file"]'))
  assert.ok(toolLog.length >= 2, 'инструменты участника записаны в журнал приёмки')

  // 3в. предел: участник зовёт инструменты снова и снова, Deepe выполняет 4 запроса, дальше отказ и ответ текстом
  ;({ answer } = await ask(`Читай без конца ПРОЧИТАЙ-ВСЁ:${noteFile}`))
  log = journal()
  const greedy = log.filter((e) => e.role === 'analyst')
  const lastCall = greedy.reduce((a, b) => (b.messages.length > a.messages.length ? b : a))
  const results = lastCall.messages.filter((m) => m.role === 'tool')
  assert.equal(results.filter((m) => /СЕКРЕТ-42/.test(m.tail)).length, 4, 'выполнено не 4 чтения')
  assert.match(results[3].tail, /Это был последний запрос с инструментами/)
  assert.match(results.at(-1).tail, /Инструменты на этот ответ закончились/)
  tasks2 = JSON.parse(readFileSync(join(profile, 'immersion', `tasks-${sessionId}.json`), 'utf8'))
  const greedyAdvice = tasks2.at(-1).advice.filter((a) => a.consult === 0 && a.role === 'analyst')
  assert.ok(greedyAdvice.every((a) => a.ok && /прочитано 5 раз/.test(a.text)), JSON.stringify(greedyAdvice.map((a) => a.text)))

  // 3г. ведущая упёрлась в лимит токенов: оборванный без текста итог не попадает в ленту, повтор с вдвое большим лимитом даёт целый ответ
  ;({ answer } = await ask('Проверка лимита: впритык'))
  log = journal()
  const leadCalls = log.filter((e) => e.role === 'deepe')
  assert.equal(leadCalls.length, 2, `ведущая: оборванный итог и повтор, а не ${leadCalls.length} вызовов`)
  assert.equal(leadCalls[0].max_tokens, 65536, 'ведущая на максимуме размышления просит не меньше 64К токенов')
  assert.equal(leadCalls[1].max_tokens, 131072, 'повтор после обрыва по лимиту — вдвое больше')
  assert.equal(answer, 'Итог: при повторе уложилась в лимит 131072 токенов.')
  let leadTasks = JSON.parse(readFileSync(join(profile, 'immersion', `tasks-${sessionId}.json`), 'utf8'))
  assert.equal(leadTasks.at(-1).status, 'done')
  assert.equal(leadTasks.at(-1).final, 'Итог: при повторе уложилась в лимит 131072 токенов.')
  assert.equal(leadTasks.at(-1).incomplete, undefined, 'целый итог после повтора не помечается неполным')

  // 3д. ведущая так и не смогла закончить ответ: в историю не пишется «(пустой ответ)», задача закрывается ошибкой
  const beforeFail = (await invoke('chat:current')).messages.length
  assert.equal((await invoke('chat:send', 'Проверка лимита: впритык всегда')).ok, true)
  await waitFor(async () => !(await invoke('chat:current')).busy, 'ход с ошибкой не закончился', 90000)
  const failed = await invoke('chat:current')
  assert.equal(failed.messages.length, beforeFail + 1, 'в историю добавлен только вопрос пользователя')
  assert.ok(!failed.messages.some((m) => /\(пустой ответ\)/.test(String(m.content || ''))), 'пустой ответ не остаётся в истории')
  leadTasks = JSON.parse(readFileSync(join(profile, 'immersion', `tasks-${sessionId}.json`), 'utf8'))
  assert.equal(leadTasks.at(-1).status, 'error')
  assert.equal(leadTasks.at(-1).final, undefined)
  assert.match(leadTasks.at(-1).incomplete, /^finish_reason=length: лимит 131072 токенов/)

  // 4. библиотека ролей через IPC
  let res = await invoke('immersion:role', { op: 'create', name: 'факты и ЛОГИКА', base: 'free', prompt: 'x' })
  assert.deepEqual(res, { ok: false, error: 'Роль с таким именем уже есть' })
  res = await invoke('immersion:role', { op: 'update', id: 'role-facts', name: 'Факты и логика', base: 'reviewer', prompt: 'Проверяй факты.' })
  assert.equal(res.ok, true)
  assert.equal(res.cleared, 1, 'А1 стал нейтральным: «Проверка» не подходит месту аналитика')
  assert.equal(res.config.profiles[0].analysts[0].roleId, '')
  res = await invoke('immersion:role', { op: 'saveDraft', id: cfg.drafts[0].id, name: 'Тестировщик', base: 'free', prompt: cfg.drafts[0].prompt })
  assert.equal(res.ok, true)
  assert.equal(res.config.drafts.length, 0)
  assert.equal(res.config.roles.at(-1).name, 'Тестировщик')
  res = await invoke('immersion:role', { op: 'delete', id: 'role-devil' })
  assert.equal(res.cleared, 1)
  res = await invoke('immersion:role', { op: 'restorePresets' })
  assert.equal(res.restored, 1)
  // окно не может назначить роль не по месту: карточка остаётся нейтральной
  const std = res.config.profiles[0]
  res = await invoke('immersion:profile', { op: 'update', id: 'standard', params: { ...std, analysts: std.analysts.map((c, i) => (i === 0 ? { ...c, roleId: 'role-factcheck' } : c)) } })
  assert.equal(res.config.profiles[0].analysts[0].roleId, '')
  // Дипи видит роли в своих настройках (get_settings в обычном чате)
  await invoke('immersion:toggle', false)
  journal()
  await ask('инструмент app_control {"action":"get_settings","section":"immersion"}')
  const toolAnswer = journal()
    .flatMap((e) => e.messages)
    .find((m) => m.role === 'tool' && /«Тестировщик» · Свободная/.test(m.tail))
  assert.ok(toolAnswer, 'get_settings не вернул роли')
  assert.match(toolAnswer.tail, /«Тестировщик» · Свободная · не назначена · Ищи, как сломать решение/)
  assert.match(toolAnswer.tail, /«Проверка фактов» · Проверка · назначена: 1 карточка \(«Стандартный»\)/)
  await invoke('immersion:toggle', true)

  if (shots) await screenshots(res.config)
}

/** Раздел «Погружение» в настройках: карточки с ролями, разведение, помощники, библиотека и редактор роли. */
async function screenshots(config) {
  mkdirSync(shots, { recursive: true })
  const popup = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('popup'))
  // черновик помощника для снимка библиотеки
  const host = globalThis.__driver
  await host.remote.invoke('immersion:profile', [{ op: 'update', id: 'standard', params: { ...config.profiles[0], analysts: config.profiles[0].analysts.map((c, i) => (i === 0 ? { ...c, roleId: 'role-simple' } : i === 2 ? { ...c, roleId: 'role-devil' } : c)) } }], phone)
  // настройки «Погружения» живут в диалоге плагина: Плагины → «Погружение» → Настройки
  await popup.webContents.executeJavaScript("window.deepe.openPanel('plugins')")
  const panel = await waitFor(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('panel')), 'panel did not open')
  const evaluate = (code) => panel.webContents.executeJavaScript(code)
  const settingsButton = "[...document.querySelectorAll('.pl-card')].find((c) => c.querySelector('.pl-profiles'))?.querySelector('.pl-actions')"
  await waitFor(() => evaluate(`Boolean(${settingsButton})`), 'immersion plugin card did not render')
  await evaluate(`[...${settingsButton}.querySelectorAll('button')].find((b) => b.textContent === 'Настройки').click()`)
  await waitFor(() => evaluate("Boolean(document.querySelector('.imm-roles .imm-role'))"), 'roles block did not render')
  panel.setContentSize(760, 1000)
  await wait(400)
  if (process.env.DEBUG_LAYOUT) {
    console.log(await evaluate(`(() => {
      const body = document.querySelector('.pl-dialog-body')
      const out = ['body ' + body.clientWidth + ' / ' + body.scrollWidth]
      for (const n of document.querySelectorAll('.pl-dialog-body *')) {
        const r = n.getBoundingClientRect()
        if (r.right > body.getBoundingClientRect().right + 2 && n.children.length < 4) out.push(n.tagName + '.' + n.className + ' w=' + Math.round(r.width) + ' right=' + Math.round(r.right))
      }
      return out.slice(0, 25).join('\\n')
    })()`))
  }
  const snap = async (name) => {
    await wait(300)
    writeFileSync(join(shots, name), (await panel.webContents.capturePage()).toPNG())
  }
  const group = (title) => `[...document.querySelectorAll('.imm-settings .imm-group')].find((g) => g.querySelector('.imm-group-title')?.textContent === ${JSON.stringify(title)})`
  const cancelEditor = "[...document.querySelectorAll('.imm-role-editor .tool-btn')].find((b) => b.textContent === 'Отмена').click()"
  for (const theme of ['dark', 'light']) {
    await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    // карточки участников с ролями и фокусом
    await evaluate("document.querySelector('.imm-settings .imm-group').scrollIntoView({ block: 'start' })")
    await snap(`roles-cards-${theme}.png`)
    // «Без повторов» и «Помощники от Дипи»
    await evaluate(`${group('Без повторов')}.scrollIntoView({ block: 'start' })`)
    await snap(`roles-spread-${theme}.png`)
    // «＋ Новая роль…» в карточке А2: редактор под карточкой, основа не по месту
    await evaluate(`(() => {
      const select = document.querySelectorAll('.imm-role-select')[1]
      select.value = '__new'
      select.dispatchEvent(new Event('change'))
    })()`)
    await waitFor(() => evaluate("Boolean(document.querySelector('.imm-card + .imm-role-editor, .imm-card .imm-role-editor, .imm-group .imm-role-editor'))"), 'card role editor did not open')
    await evaluate(`(() => {
      const box = document.querySelector('.imm-role-editor')
      const name = box.querySelector('input')
      name.value = 'Тестировщик API'
      name.dispatchEvent(new Event('input'))
      const area = box.querySelector('textarea')
      area.value = 'Ищи, как сломать решение через API: неверные токены, пустые ответы, таймауты.'
      area.dispatchEvent(new Event('input'))
      ;[...box.querySelectorAll('.imm-seg-btn')].find((b) => b.textContent === 'Проверка').click()
      document.querySelector('.imm-role-editor').scrollIntoView({ block: 'center' })
    })()`)
    await snap(`roles-new-${theme}.png`)
    await evaluate(cancelEditor)
    // библиотека: роль из карточки А1 получает основу «Проверка», окно предупреждает о снятии
    await evaluate("[...document.querySelectorAll('.imm-roles .imm-role')].find((r) => r.querySelector('.imm-role-name')?.textContent === 'Проще и дешевле').querySelector('.imm-role-head').click()")
    await waitFor(() => evaluate("Boolean(document.querySelector('.imm-roles .imm-role-editor'))"), 'role editor did not open')
    await evaluate("[...document.querySelectorAll('.imm-roles .imm-seg-btn')].find((b) => b.textContent === 'Проверка').click()")
    await evaluate("document.querySelector('.imm-roles').scrollIntoView({ block: 'start' })")
    await snap(`roles-library-${theme}.png`)
    await evaluate(cancelEditor)
    await wait(200)
  }
}

main().then(() => {
  console.log('PASS: роли, фокус, соседи, заметки, повторы, помощник, библиотека ролей, прежние инструкции')
  app.quit()
}, (error) => {
  console.error(error)
  app.exit(1)
})
