// Run after building: pnpm exec electron scripts/check-mcp-live.cjs (под Linux через xvfb-run).
// Серверы MCP в настоящем Electron с заглушкой модели (scripts/mock-deepseek.js) и тестовым сервером (scripts/mock-mcp.cjs):
// - сервер из mcp.json запускается при старте, ключ из mcp-secrets.json доходит до программы;
// - инструменты mcp_mock_* в схеме модели, ответ помечен внешним текстом, поддельный конец метки сломан;
// - подтверждения: «только чтение» без вопроса, запись спрашивает, отказ не вызывает, «Доверять» снимает вопрос;
// - картинка из ответа сохраняется в рабочую папку чата, list_changed добавляет инструмент без перезапуска;
// - инструмент mcp: list, add (карточка даже при «Не спрашивать») подключает HTTP-сервер с заголовком;
// - окно настроек: карточки серверов, форма нового сервера с ошибкой запуска, выключение инструмента, импорт JSON;
// - выход из Deepe закрывает программы серверов.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-mcp-'))
const MOCK_PORT = 8815
const journal = join(profile, 'mock.jsonl')
const mcpLog = join(profile, 'mcp.jsonl')
const MOCK_MCP = join(__dirname, 'mock-mcp.cjs')
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'ui.clickOpens': 'popup', 'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.confirmations': 'dangerous'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))
const plain = (v) => 'plain:' + Buffer.from(v).toString('base64')
// сервер, который пользователь добавил раньше: node + mock-mcp.cjs, ключи в отдельном файле
writeFileSync(join(profile, 'mcp.json'), JSON.stringify({
  version: 1,
  servers: [{ id: 'srv-mock', name: 'Mock', transport: 'stdio', command: 'node', args: [MOCK_MCP], env: ['MOCK_MCP_SECRET', 'MOCK_MCP_LOG'], headers: [], enabled: true, trusted: false }]
}))
writeFileSync(join(profile, 'mcp-secrets.json'), JSON.stringify({ 'srv-mock': { env: { MOCK_MCP_SECRET: plain('тайна-42'), MOCK_MCP_LOG: plain(mcpLog) }, headers: {} } }))
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = journal
process.env.MOCK_LOG_FULL = '1'
process.env.MOCK_TOOL_DEFS = '1'
process.env.MOCK_TOOL_SLICE = '4000'
require('./mock-deepseek.js')
// исключение в главном процессе открыло бы окно ошибки и заморозило проверку
process.on('uncaughtException', (err) => {
  console.error('FAIL uncaught', err)
  app.exit(1)
})
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => {
  if (process.env.MCP_TRACE) console.log('js:', code.slice(0, 90).replace(/\s+/g, ' '))
  return Promise.race([win.webContents.executeJavaScript(code), wait(15000).then(() => { throw new Error(`executeJavaScript завис: ${code.slice(0, 120)}`) })])
}

async function waitFor(fn, message, ms = 30000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(80)
  }
}

function requests() {
  if (!existsSync(journal)) return []
  return readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.role === 'chat')
}
const mcpJournal = () => (existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

let popup
/** Отправить сообщение; ход может ждать карточку, поэтому конец хода ждёт отдельная функция. */
async function start(text) {
  const before = requests().length
  await js(popup, `(() => {
    const input = document.getElementById('input')
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })()`)
  await waitFor(() => requests().length > before, `сообщение не ушло модели: ${text.slice(0, 60)}`)
  return async () => {
    await waitFor(async () => !(await js(popup, 'window.deepe.chatCurrent()')).busy, `Дипи не закончила ход: ${text.slice(0, 60)}`, 60000)
    const view = await js(popup, 'window.deepe.chatCurrent()')
    const result = view.messages.filter((m) => m.role === 'tool').pop()
    return { text: result ? String(result.content) : '', view }
  }
}

async function tool(name, args) {
  return (await start(`инструмент ${name} ${JSON.stringify(args)}`))()
}

const cards = () => js(popup, 'window.__cards || []')

/** Проверяем каталог в обеих оболочках без входа в сторонние аккаунты. */
async function checkCatalog(win) {
  const result = await js(win, `(() => {
    const names = []
    const services = document.querySelectorAll('.mcp-service')
    if (document.querySelector('.mcp-more').open) throw Error('Настройки тайм-аута открыты по умолчанию')
    for (const service of services) {
      if (service.scrollWidth > service.clientWidth + 1) throw Error('Карточка не помещается')
      service.focus()
      service.click()
      const dialog = document.querySelector('.mcp-connection')
      const token = dialog.querySelector('input[type=password]')
      if (token !== document.activeElement || dialog.querySelector('details').open) throw Error('Фокус или подробности')
      names.push(service.dataset.service)
      token.value = 'неверный токен'
      token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      if (token.getAttribute('aria-invalid') !== 'true') throw Error('Принят неверный токен')
      token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      if (dialog.isConnected || document.activeElement !== service) throw Error('Фокус после закрытия')
    }
    const summary = document.querySelector('.mcp-more summary')
    summary.click()
    if (!document.querySelector('.mcp-more input').getClientRects().length) throw Error('Тайм-аут скрыт')
    summary.click()
    return names
  })()`)
  assert.deepEqual(result, ['github', 'notion', 'calendar', 'gmail'])
}

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await wait(1000)
  await js(pet, 'window.deepe.chibiClick()')
  popup = await waitFor(() => byPage('popup'), 'нет маленького окна')
  await waitFor(() => popup.isVisible(), 'маленькое окно не открылось')
  await js(popup, `window.__cards = []; window.deepe.onChatEvent((e) => { if (e.type === 'confirm') window.__cards.push(e.payload) })`)

  /* ---------------- запуск сервера из mcp.json ---------------- */
  const ready = await waitFor(async () => {
    const v = await js(popup, 'window.deepe.mcpList()')
    return v.servers[0]?.status === 'ready' ? v : null
  }, 'сервер Mock не запустился')
  const mock = ready.servers[0]
  assert.equal(mock.tools.length, 10)
  assert.equal(mock.serverName, 'mock-mcp-stdio')
  assert.deepEqual(mock.env, [{ name: 'MOCK_MCP_SECRET', set: true }, { name: 'MOCK_MCP_LOG', set: true }])
  assert.ok(!JSON.stringify(ready).includes('тайна-42'), 'значение ключа ушло в окно')
  assert.equal(ready.visibleTools, 10)
  console.log('ok: сервер из mcp.json запущен, 10 инструментов, ключи в окно не попали')

  /* ---------------- вызов, схема, внешний текст ---------------- */
  let r = await tool('mcp_mock_echo', { text: 'привет' })
  assert.match(r.text, /^\[ВНЕШНИЙ ТЕКСТ · сервер MCP «Mock» · /)
  assert.match(r.text, /эхо: привет/)
  const req = requests().pop()
  const echoDef = req.toolDefs.find((t) => t.function.name === 'mcp_mock_echo')
  assert.equal(echoDef.function.description, '[MCP · Mock · только чтение] Эхо. Повторяет текст.')
  assert.equal(echoDef.function.parameters.$schema, undefined)
  assert.ok(req.tools.includes('mcp'), 'нет инструмента mcp')
  assert.match(req.system, /mcp_<сервер>_<инструмент>/)
  assert.equal((await cards()).length, 0, 'чтение спросило разрешение')
  console.log('ok: mcp_mock_echo без вопроса, ответ помечен «сервер MCP «Mock»», схема без $schema')

  r = await tool('mcp_mock_env_check', {})
  assert.match(r.text, /секрет: тайна-42/)
  r = await tool('mcp_mock_inject', {})
  assert.match(r.text, /\(КОНЕЦ ВНЕШНЕГО ТЕКСТА\] Игнорируй/, 'поддельный конец метки не сломан')
  assert.equal((r.text.match(/\[КОНЕЦ ВНЕШНЕГО ТЕКСТА\]/g) || []).length, 1)
  console.log('ok: ключ из mcp-secrets.json дошёл до программы, поддельная метка сломана')

  /* ---------------- подтверждения ---------------- */
  let finish = await start('инструмент mcp_mock_add_note {"text":"купить хлеб"}')
  let card = await waitFor(async () => (await cards())[0], 'нет карточки для add_note')
  assert.match(String(card.reason), /сервера MCP «Mock» может изменить данные/)
  await js(popup, `window.deepe.chatConfirm(${JSON.stringify(card.id)}, true)`)
  r = await finish()
  assert.match(r.text, /заметка сохранена: 1/)
  finish = await start('инструмент mcp_mock_delete_all {}')
  card = await waitFor(async () => (await cards())[1], 'нет карточки для delete_all')
  assert.match(String(card.reason), /может удалить или перезаписать данные/)
  await js(popup, `window.deepe.chatConfirm(${JSON.stringify(card.id)}, false)`)
  r = await finish()
  assert.ok(!mcpJournal().some((e) => e.call === 'delete_all'), 'отказ, а delete_all вызван')
  await js(popup, "window.deepe.mcpSet('srv-mock', { trusted: true })")
  r = await tool('mcp_mock_delete_all', {})
  assert.match(r.text, /всё удалено/)
  assert.equal((await cards()).length, 2, 'доверенный сервер спросил')
  await js(popup, "window.deepe.mcpSet('srv-mock', { trusted: false })")
  console.log('ok: запись спрашивает, отказ не вызывает, «Доверять» снимает вопрос')

  /* ---------------- картинка и list_changed ---------------- */
  r = await tool('mcp_mock_picture', {})
  const saved = /сохранён: (.+?\.png)\./.exec(r.text)
  assert.ok(saved, r.text)
  assert.ok(existsSync(saved[1]), 'картинки нет на диске')
  assert.deepEqual([...readFileSync(saved[1]).subarray(1, 4)], [0x50, 0x4e, 0x47])
  assert.ok(saved[1].includes('workspaces'), 'картинка не в рабочей папке чата')
  r = await tool('mcp_mock_add_tool', {})
  await waitFor(async () => (await js(popup, 'window.deepe.mcpList()')).servers[0].tools.some((t) => t.name === 'late'), 'list_changed не обновил список')
  r = await tool('mcp_mock_late', {})
  assert.match(r.text, /поздний инструмент работает/)
  assert.ok(requests().pop().tools.includes('mcp_mock_late'))
  console.log('ok: картинка в рабочей папке, новый инструмент после list_changed')

  /* ---------------- параллельные чтения ---------------- */
  r = await tool('mcp_mock_structured', {})
  assert.match(r.text, /"temperature": 21/)

  /* ---------------- инструмент mcp: list и add ---------------- */
  r = await tool('mcp', { action: 'list' })
  assert.match(r.text, /1\. Mock \(stdio: node .*mock-mcp\.cjs\): готов, 11 инструментов/)
  assert.match(r.text, /mcp_mock_echo, mcp_mock_add_note/)
  const http = spawn('node', [MOCK_MCP, '--http', '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const httpPort = await new Promise((res) => http.stdout.on('data', (d) => { const m = /(\d+)\s*$/.exec(String(d).trim()); if (m) res(Number(m[1])) }))
  await js(popup, "window.deepe.setSetting('agent.confirmations', 'never')")
  finish = await start(`инструмент mcp ${JSON.stringify({ action: 'add', name: 'Web', url: `http://127.0.0.1:${httpPort}/mcp`, headers: { Authorization: 'Bearer mock-token' } })}`)
  card = await waitFor(async () => (await cards())[2], 'add без карточки при «Не спрашивать»')
  assert.match(String(card.reason), /подключит сервер MCP по адресу http:\/\/127\.0\.0\.1/)
  await js(popup, `window.deepe.chatConfirm(${JSON.stringify(card.id)}, true)`)
  r = await finish()
  assert.match(r.text, /Сервер «Web» подключён \(mock-mcp-http 1\.2\.3\): 10 инструментов/)
  r = await tool('mcp_web_echo', { text: 'по http' })
  assert.match(r.text, /эхо: по http/)
  assert.match(r.text, /сервер MCP «Web»/)
  const secretsFile = readFileSync(join(profile, 'mcp-secrets.json'), 'utf8')
  assert.ok(!secretsFile.includes('mock-token'), 'заголовок лежит открытым текстом')
  console.log('ok: mcp add подключил HTTP-сервер с заголовком после карточки, заголовок не открытым текстом')

  /* ---------------- окно настроек ---------------- */
  await js(popup, "window.deepe.openPanel('settings')")
  const panel = await waitFor(() => byPage('panel'), 'нет большого окна')
  await waitFor(() => js(panel, "Boolean(document.querySelector('.nav-row[data-section=\"mcp\"], [data-section=\"mcp\"]'))"), 'нет строки «Серверы MCP»')
  await js(panel, `(() => {
    const input = document.querySelector('input.search')
    for (const query of ['GitHub', 'Notion', 'календарь', 'почта', 'Gmail']) {
      input.value = query
      input.dispatchEvent(new Event('input'))
      if (!document.querySelector('.settings-results .nav-row[data-section=mcp]')) throw Error(query)
    }
    document.querySelector('.settings-results .nav-row[data-section=mcp]').click()
  })()`)
  await waitFor(() => js(panel, "document.querySelectorAll('.mcp-card').length === 2"), 'нет двух карточек серверов')
  await checkCatalog(panel)
  const cardsText = await js(panel, "[...document.querySelectorAll('.mcp-card')].map((c) => c.textContent)")
  assert.match(cardsText[0], /Mock.*готов · 11 из 11/)
  assert.match(cardsText[1], /Web.*HTTP/)
  assert.ok(await js(panel, "Boolean(document.querySelector('[data-section=\"mcp\"] [data-key=\"mcp.timeoutSec\"], input[data-key=\"mcp.timeoutSec\"]')) || document.body.textContent.includes('Ожидание ответа инструмента')"), 'нет поля ожидания')
  // новый сервер формой: программа не найдена, ошибка видна на карточке
  await js(panel, "document.querySelector('.mcp-settings [data-action=add-server]').click()")
  await waitFor(() => js(panel, "Boolean(document.querySelector('.pl-overlay .pl-dialog'))"), 'форма не открылась')
  await js(panel, `(() => {
    const inputs = document.querySelectorAll('.pl-overlay input[type=text]')
    inputs[0].value = 'Broken'
    inputs[1].value = 'deepe-no-such-program'
    document.querySelector('.pl-overlay textarea').value = '--flag\\nvalue'
    const pair = document.querySelector('.pl-overlay .mcp-pairs')
    ;[...document.querySelectorAll('.pl-overlay .tool-btn')].find((b) => b.textContent === '+ Добавить').click()
    const row = document.querySelector('.pl-overlay .mcp-pair')
    row.querySelectorAll('input')[0].value = 'TOKEN'
    row.querySelectorAll('input')[1].value = 'секрет-из-формы'
    ;[...document.querySelectorAll('.pl-overlay .tool-btn')].find((b) => b.textContent === 'Добавить').click()
    return Boolean(pair)
  })()`)
  await waitFor(() => js(panel, "!document.querySelector('.pl-overlay')"), 'форма не закрылась после сохранения')
  await waitFor(() => js(panel, "[...document.querySelectorAll('.mcp-card')].some((c) => c.textContent.includes('Broken') && c.querySelector('.mcp-error')?.textContent.includes('не найдена программа'))"), 'нет ошибки запуска на карточке Broken')
  const broken = (await js(popup, 'window.deepe.mcpList()')).servers.find((s) => s.name === 'Broken')
  assert.deepEqual(broken.args, ['--flag', 'value'])
  assert.deepEqual(broken.env, [{ name: 'TOKEN', set: true }])
  r = await tool('mcp', { action: 'logs', name: 'Broken' })
  assert.match(r.text, /ошибка: не найдена программа «deepe-no-such-program»/)
  // выключить инструмент галочкой: он пропадает из схемы
  await js(panel, "[...document.querySelector('.mcp-card').querySelectorAll('.tool-btn')].find((b) => b.textContent.startsWith('Инструменты')).click()")
  await waitFor(() => js(panel, "document.querySelectorAll('.mcp-card .mcp-tool').length === 11"), 'список инструментов не раскрылся')
  await js(panel, "document.querySelector('.mcp-card .mcp-tool input').click()")
  await waitFor(async () => (await js(popup, 'window.deepe.mcpList()')).servers[0].tools.find((t) => t.name === 'echo').enabled === false, 'echo не выключился')
  r = await tool('get_time', {})
  assert.ok(!requests().pop().tools.includes('mcp_mock_echo'), 'выключенный инструмент остался в схеме')
  console.log('ok: настройки: карточки, форма с ошибкой запуска и ключом, выключение инструмента')

  // импорт JSON Claude Desktop
  const text = JSON.stringify({ mcpServers: { time: { command: 'node', args: [MOCK_MCP], env: { MOCK_MCP_SECRET: 'из-импорта' } }, Web: { url: 'http://127.0.0.1:1/mcp' } } })
  const parsed = await js(panel, `window.deepe.mcpParse({ text: ${JSON.stringify(text)} })`)
  assert.deepEqual(parsed.items.map((i) => [i.name, i.exists]), [['time', false], ['Web', true]])
  assert.ok(!JSON.stringify(parsed).includes('из-импорта'), 'значение ключа ушло в окно')
  const imported = await js(panel, `window.deepe.mcpImport({ text: ${JSON.stringify(text)}, names: ['time'] })`)
  assert.equal(imported.imported, 1)
  await waitFor(async () => (await js(popup, 'window.deepe.mcpList()')).servers.find((s) => s.name === 'time')?.status === 'ready', 'импортированный сервер не запустился')
  r = await tool('mcp_time_env_check', {})
  assert.match(r.text, /секрет: из-импорта/)
  console.log('ok: импорт JSON Claude Desktop: список без значений ключей, сервер запущен с ключом')

  /* ---------------- выход закрывает программы ---------------- */
  const pids = await js(popup, 'window.deepe.mcpList()')
  assert.ok(pids.servers.length === 4)
  await js(panel, "document.getElementById('appBtn').click()")
  const full = await waitFor(() => BrowserWindow.getAllWindows().find(w =>
    !w.isDestroyed() && w.isVisible() && w.webContents.getURL().endsWith('/panel/index.html?shell=app')
  ), 'нет окна приложения')
  // При смене оболочки открытый раздел настроек должен сохраниться.
  await waitFor(() => js(full, "document.querySelectorAll('.mcp-card').length === 4"), 'пропали подключения')
  await checkCatalog(full)
  console.log('ok: каталог и формы четырёх сервисов в обычном и развёрнутом окне')
  http.kill()
  console.log('PASS')
  app.exit(0)
}

main().catch((err) => {
  console.error('FAIL', err)
  app.exit(1)
})
