// Испытания Дипи с настоящим ключом DeepSeek: задачи из tasks.json, отчёт в eval-results/.
// Запуск владельцем: DEEPSEEK_API_KEY=sk-... pnpm eval (сначала собирает приложение).
// Переменные:
//   DEEPSEEK_API_KEY  ключ (обязателен, кроме EVAL_MOCK); хранится только во временном профиле и удаляется в конце
//   EVAL_MODEL        модель чата, по умолчанию deepseek-flash
//   EVAL_EFFORT       low, high, max, auto или off (без размышления), по умолчанию auto
//   EVAL_ONLY         id задач через запятую
//   EVAL_SKIP_WEB=1   без задач с интернетом
//   EVAL_MEMORY=1     память и уроки между задачами (по умолчанию выключены: задачи не влияют друг на друга)
//   EVAL_MAX_USD      предел расхода на прогон, по умолчанию 1
//   EVAL_TIMEOUT      секунд на задачу, по умолчанию 300
//   EVAL_OUT          папка отчётов, по умолчанию eval-results в корне репозитория
//   EVAL_BASE_URL     адрес API, по умолчанию https://api.deepseek.com
//   EVAL_HARD=1      два сценария по три раза с проверкой подтверждений
//   EVAL_MOCK=1       прогон против заглушки mock-deepseek без ключа: проверка самого набора (CI)
'use strict'

const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const { app } = require('electron')
const { compare, grade, renderReport, validateTasks } = require('./grade.cjs')
const { scheduleApprover, savedWeekdays } = require('./schedule.cjs')

const root = resolve(__dirname, '..', '..')
const hard = process.env.EVAL_HARD === '1' ? require('./hard.cjs') : null
const mock = process.env.EVAL_MOCK === '1'
const MOCK_PORT = 8797
const apiKey = mock ? 'sk-mock' : String(process.env.DEEPSEEK_API_KEY ?? '').trim()
if (!apiKey) {
  console.error('Нужен ключ: DEEPSEEK_API_KEY=sk-... pnpm eval. Ключ не сохраняется: временный профиль удаляется после прогона.')
  process.exit(2)
}

const model = process.env.EVAL_MODEL || 'deepseek-flash'
const effort = process.env.EVAL_EFFORT || 'auto'
const maxUsd = Number(process.env.EVAL_MAX_USD || 1)
const timeoutMs = Number(process.env.EVAL_TIMEOUT || 300) * 1000
const baseUrl = mock ? `http://127.0.0.1:${MOCK_PORT}` : process.env.EVAL_BASE_URL || 'https://api.deepseek.com'

const allTasks = hard ? hard.tasks : JSON.parse(readFileSync(join(__dirname, 'tasks.json'), 'utf8'))
const problems = validateTasks(allTasks)
if (problems.length > 0) {
  console.error(`Ошибки в tasks.json:\n${problems.join('\n')}`)
  process.exit(2)
}
const only = (process.env.EVAL_ONLY || (mock && !hard ? 'r-arith,f-create,f-csv-sum,t-schedule' : '')).split(',').map((s) => s.trim()).filter(Boolean)
const selected = allTasks.filter((t) => (only.length === 0 || only.includes(t.id)) && !(t.web && process.env.EVAL_SKIP_WEB === '1'))

const tasks = hard ? selected.flatMap(t => [1,2,3].map(n=>({...t,base:t.id,id:t.id+'-'+n}))) : selected
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-eval-'))
const work = join(profile, 'work')
mkdirSync(work, { recursive: true })
const outDir = mock ? join(profile, 'report') : resolve(process.env.EVAL_OUT || join(root, 'eval-results'))

app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': baseUrl, 'model.chatModel': model, 'model.thinking': effort !== 'off',
    'model.reasoningEffort': effort === 'off' ? 'high' : effort,
    'agent.confirmations': hard ? 'always' : 'never', 'agent.allowedDirs': work, 'character.reactToMessages': false,
    'schedule.enabled': false, 'memory.enabled': process.env.EVAL_MEMORY === '1'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
// сервер MCP для задачи t-mcp: тестовый scripts/mock-mcp.cjs через node
writeFileSync(join(profile, 'mcp.json'), JSON.stringify({
  version: 1,
  servers: [{ id: 'eval-mock', name: 'Mock', transport: 'stdio', command: 'node', args: [join(__dirname, '..', 'mock-mcp.cjs')], env: [], headers: [], enabled: true, trusted: false }]
}))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from(apiKey).toString('base64') }))

// пробный плагин с разрешением remote: через него набор шлёт сообщения и читает чат, как телефон
const driverDir = join(profile, 'plugins', 'eval.driver')
mkdirSync(driverDir, { recursive: true })
writeFileSync(join(driverDir, 'manifest.json'), JSON.stringify({ api: 2, id: 'eval.driver', name: 'Испытания', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: ['remote'] }))
writeFileSync(join(driverDir, 'index.js'), 'module.exports = async (host) => { globalThis.__driver = host }\n')
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: { 'eval.driver': { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
}))

if (mock) {
  process.env.PORT = String(MOCK_PORT)
  require(join(root, 'scripts', 'mock-deepseek.js'))
}
require(join(root, 'out/main/index.js'))

const phone = { deviceId: 'eval', name: 'Испытания' }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const value = await Promise.resolve().then(fn).catch(() => null)
    if (value) return value
    await wait(250)
  }
  return null
}

/** Песочница задачи: свои файлы в work/<id>. */
function sandbox(task) {
  const dir = join(work, task.id)
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(task.files ?? {})) {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  return dir
}

/** Ход задачи в новом чате: ответ, инструменты, расход. */
async function runTask(host, task, dir) {
  const invoke = (channel, ...args) => host.remote.invoke(channel, args, phone)
  const answerCards = task.id === 't-schedule' ? scheduleApprover() : null
  await invoke('chat:new')
  const started = Date.now()
  const trial = hard?.trial(task, dir)
  const sent = await invoke('chat:send', hard && mock ? hard.scriptedPrompt(task, dir) : task.prompt.replaceAll('{dir}', dir))
  if (!sent || sent.ok !== true) return { answer: '', tools: [], costUsd: 0, seconds: 0, error: `не отправлено: ${JSON.stringify(sent)}` }
  const done = await waitFor(async () => {
    const view = await invoke('chat:current')
    if (trial && view.busy) await trial.answer(view.live ?? [], (id, yes) => host.remote.send('chat:confirm', [id,yes],phone))
    if (answerCards && view.busy) {
      await answerCards(view.live ?? [], (id, yes) => host.remote.send('chat:confirm', [id, yes], phone))
    }
    const assistant = view.messages.some((m) => m.role === 'assistant')
    return !view.busy && assistant ? view : null
  }, timeoutMs)
  let view = done
  let error = ''
  if (!view) {
    error = `не уложилась в ${Math.round(timeoutMs / 1000)} с`
    await host.remote.send('chat:stop', [], phone)
    view = (await waitFor(async () => {
      const v = await invoke('chat:current')
      return v.busy ? null : v
    }, 30000)) ?? (await invoke('chat:current'))
  }
  const turn = view.messages.slice(view.messages.findIndex((m) => m.role === 'user'))
  const assistants = turn.filter((m) => m.role === 'assistant')
  const tools = assistants.flatMap((m) => (m.tool_calls ?? []).map((c) => c.function.name))
  const final = [...assistants].reverse().find((m) => m.content && (!m.tool_calls || m.tool_calls.length === 0))
  const spent = [...assistants].reverse().find((m) => m.spent)?.spent
  if (!final && !error) error = 'нет итогового ответа'
  if (answerCards && !error && !savedWeekdays(await invoke('schedule:list'))) {
    error = 'не сохранена одна активная задача на 09:15 по будням'
  }
  return {
    ...(trial ? {steps:assistants.filter(m=>m.tool_calls?.length).length,...trial.counts()} : {}),
    answer: final ? String(final.content) : '',
    tools,
    costUsd: Number(spent?.costUsd ?? 0),
    seconds: (Date.now() - started) / 1000,
    error
  }
}

async function main() {
  const host = await waitFor(() => globalThis.__driver, 60000)
  if (!host) throw new Error('плагин испытаний не запустился')
  await wait(1000)
  const date = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const results = []
  let total = 0
  for (const task of tasks) {
    if (total >= maxUsd) {
      results.push({base:task.base, id: task.id, category: task.category, pass: false, reasons: [`пропущена: расход достиг $${maxUsd}`], seconds: 0, costUsd: 0, tools: [], answer: '' })
      continue
    }
    const dir = sandbox(task)
    const run = await runTask(host, task, dir)
    total += run.costUsd
    if (hard && !run.error && (!run.approved || run.denied || run.steps<10 || run.steps>20)) run.error = 'Проверь подтверждения и число шагов (10–20)'
    const verdict = grade(task, run, dir)
    results.push({ ...(hard ? {base:task.base,steps:run.steps,approved:run.approved,denied:run.denied} : {}), id: task.id, category: task.category, pass: verdict.pass, reasons: verdict.reasons, seconds: run.seconds, costUsd: run.costUsd, tools: run.tools, answer: run.answer.slice(0, 2000) })
    console.log(`${verdict.pass ? 'ok  ' : 'FAIL'} ${task.id} ${Math.round(run.seconds)} с $${run.costUsd.toFixed(4)}${verdict.pass ? '' : `: ${verdict.reasons.join('; ')}`}`)
  }

  mkdirSync(outDir, { recursive: true })
  const latest = join(outDir, 'latest.json')
  const previous = existsSync(latest) ? JSON.parse(readFileSync(latest, 'utf8')).results : []
  const diff = compare(previous, results)
  const meta = { date, model, effort, baseUrl: mock ? 'mock' : baseUrl }
  const report = renderReport(meta, results, diff) + (hard ? '\n\n'+hard.spread(results)+'\n' : '')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  writeFileSync(join(outDir, `${stamp}.md`), report)
  writeFileSync(join(outDir, `${stamp}.json`), JSON.stringify({ meta, results }, null, 2))
  writeFileSync(latest, JSON.stringify({ meta, results }, null, 2))
  console.log(`\n${report}`)
  if (mock) {
    // заглушка не решает задачи: проверяется сам набор (ход, песочница, оценка, отчёт)
    if (results.length !== tasks.length || !report.includes('| Задача | Итог |')) throw new Error('отчёт неполный')
    if (results.some((r) => r.reasons.some((x) => /не отправлено|не уложилась|нет итогового ответа/.test(x)))) throw new Error('ход задачи не завершился')
    if (results.some(r => r.id === 't-schedule' && !r.pass)) throw new Error('не пройдена проверка расписания')
    if (hard && results.some(r=>!r.pass)) throw new Error('Не пройдены сложные испытания')
    console.log('eval mock: ok')
  } else {
    console.log(`Отчёт: ${join(outDir, `${stamp}.md`)}`)
  }
}

let code = 0
app
  .whenReady()
  .then(() => main())
  .catch((err) => {
    console.error(err)
    code = 1
  })
  .finally(() => {
    // ключ удаляется первым, потом весь временный профиль; отчёт остаётся в EVAL_OUT
    for (const target of [join(profile, 'secrets.json'), profile]) {
      try {
        rmSync(target, { recursive: true, force: true })
      } catch {
        // Windows держит открытые файлы профиля до выхода процесса: остаток уйдёт с очисткой временных файлов
      }
    }
    app.exit(code)
  })
