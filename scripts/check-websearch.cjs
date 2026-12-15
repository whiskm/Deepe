// Run after building, with: pnpm exec electron scripts/check-websearch.cjs
// Поиск через сервисы DeepSeek в настоящем Electron против заглушки scripts/mock-deepseek.js:
// web_search через Search API (выжимки, даты, пометка авторитетности, ошибка сервиса уходит в бесплатный поиск),
// web_fetch через Fetch API (Markdown, длинная страница частями с offset без повторной оплаты, адреса 127.0.0.1 напрямую),
// deep_research отдельным запросом с deepseek_web_search без других инструментов, источники ответа,
// записи расхода kind tool с номером чата.
const assert = require('node:assert/strict')
const http = require('node:http')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-web-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8799
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.webSearch': 'deepseek',
    'agent.confirmations': 'never', 'agent.maxSteps': 20, 'agent.allowedDirs': join(profile, 'work'),
    'tokens.toolResultChars': 10000, 'character.reactToMessages': false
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
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: { [driverId]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
}))

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
// заглушка пересказывает ответ инструмента целиком: видна подсказка о продолжении в конце страницы
process.env.MOCK_TOOL_SLICE = '60000'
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

function journal() {
  if (!existsSync(mockLog)) return []
  return readFileSync(mockLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function ledger() {
  const dir = join(profile, 'ledger')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean))
    .map((line) => JSON.parse(line))
}

async function main() {
  const host = await waitFor(() => globalThis.__driver, 'driver plugin did not start')
  await waitFor(() => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('chibi')), 'chibi window')
  await wait(1000)

  async function say(text) {
    const before = (await host.remote.invoke('chat:current', [], phone)).messages.length
    const sent = await host.remote.invoke('chat:send', [text], phone)
    assert.equal(sent.ok, true, JSON.stringify(sent))
    await waitFor(async () => {
      const view = await host.remote.invoke('chat:current', [], phone)
      return !view.busy && view.messages.length > before
    }, `turn did not finish: ${text}`, 90000)
    const view = await host.remote.invoke('chat:current', [], phone)
    const answer = [...view.messages].reverse().find((m) => m.role === 'assistant' && m.content)
    return answer ? String(answer.content) : ''
  }
  const tool = (name, args) => say(`инструмент ${name} ${JSON.stringify(args)}`)

  // 1. Search API: выжимка, дата, сайт, пометка авторитетности; в описании web_search операторы, deep_research в списке
  let out = await tool('web_search', { query: 'высота Токийской башни' })
  assert.match(out, /1\. Результат DeepSeek 1: высота Токийской башни\nhttps:\/\/example\.com\/ds\/1\n2026-06-01 · Официальный сайт · авторитетный источник\nДлинная выжимка 1/)
  assert.doesNotMatch(out, /Короткое описание/)
  const search = journal().filter((e) => e.role === 'web-search')
  assert.deepEqual(search.map((e) => [e.query, e.count]), [['высота Токийской башни', 8]])
  const chat = journal().find((e) => e.role === 'chat' && e.tools.length > 0)
  assert.ok(chat.tools.includes('deep_research'), 'deep_research is missing with the DeepSeek provider')
  const sessionId = (await host.remote.invoke('chat:current', [], phone)).meta.id

  // 2. ошибка сервиса и пустая выдача: бесплатный поиск, причина видна модели, ничего не оплачено
  out = await tool('web_search', { query: 'сбой сервиса' })
  assert.match(out, /DeepSeek search: HTTP 500/)
  out = await tool('web_search', { query: 'безденег' })
  assert.match(out, /DeepSeek search: HTTP 402, на счёте DeepSeek нет денег/)
  await tool('web_search', { query: 'пусто совсем' })
  assert.equal(ledger().filter((e) => e.label === 'web-search').length, 1, 'a failed or empty search was billed')

  // 3. Fetch API: Markdown страницы
  out = await tool('web_fetch', { url: 'https://example.com/page' })
  assert.match(out, /https:\/\/example\.com\/page\nСтраница через DeepSeek\n\n# Заголовок\n\nТекст страницы https:\/\/example\.com\/page в Markdown\./)

  // 4. длинная страница частями: продолжение из памяти без второго запроса к Fetch API
  out = await tool('web_fetch', { url: 'https://example.com/long' })
  assert.match(out, /ЧАСТЬ-1/)
  const next = /offset (\d+), всего (\d+) символов/.exec(out)
  assert.ok(next, `no continuation hint: ${out.slice(-300)}`)
  out = await tool('web_fetch', { url: 'https://example.com/long', offset: Number(next[1]) })
  assert.match(out, new RegExp(`^(Ответ web_fetch: )?[\\s\\S]*символы с ${next[1]} по \\d+ из ${next[2]}`))
  assert.match(out, /ЧАСТЬ-2/)
  assert.equal(journal().filter((e) => e.role === 'web-fetch' && /long/.test(e.url)).length, 1, 'the continuation fetched the page again')

  // 5. адрес 127.0.0.1 читается напрямую, сервису не уходит
  const pages = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(`локальная страница ${req.url}`)
  })
  await new Promise((done) => pages.listen(0, '127.0.0.1', done))
  const local = `http://127.0.0.1:${pages.address().port}/x`
  out = await tool('web_fetch', { url: local })
  assert.match(out, /HTTP 200 .*\/x\n\nлокальная страница \/x/)
  assert.equal(journal().filter((e) => e.role === 'web-fetch' && e.url === local).length, 0, 'a local address went to the service')
  pages.close()

  // 6. отказ Fetch API (403): чтение напрямую, причина сервиса в ошибке
  out = await tool('web_fetch', { url: 'https://blocked.invalid/page' })
  assert.match(out, /DeepSeek fetch: HTTP 403, сервис не открывает этот адрес; напрямую:/)

  // 7. глубокий поиск: отдельный запрос flash с размышлением и только deepseek_web_search, ответ с источниками
  out = await tool('deep_research', { question: 'Какая высота Токийской башни?' })
  assert.match(out, /Вывод глубокого поиска: Какая высота Токийской башни\?\. Высота 330 м\./)
  assert.match(out, /Источники:\n1\. Источник A: https:\/\/example\.com\/a\n2\. https:\/\/example\.com\/c/)
  assert.match(out, /\(поисков 1, страниц 2, не удалось 1\)/)
  const research = journal().filter((e) => e.role === 'research')
  assert.equal(research.length, 1)
  assert.equal(research[0].error, null)
  assert.deepEqual(research[0].tools, ['deepseek_web_search'])
  assert.equal(research[0].model, 'deepseek-flash')
  assert.equal(research[0].thinking, 'enabled')
  assert.equal(research[0].reasoning_effort, 'high')
  assert.ok(research[0].max_tokens >= 16000, String(research[0].max_tokens))

  // 8. расход: поиск и страницы по $0.00075, глубокий поиск по токенам; всё на этот чат
  const spent = ledger().filter((e) => e.kind === 'tool')
  assert.deepEqual(spent.map((e) => e.label).sort(), ['deep-research', 'web-fetch', 'web-fetch', 'web-search'])
  for (const e of spent) assert.equal(e.sessionId, sessionId, JSON.stringify(e))
  for (const e of spent.filter((x) => x.label !== 'deep-research')) assert.equal(e.costUsd, 0.00075)
  const deep = spent.find((e) => e.label === 'deep-research')
  assert.equal(deep.model, 'deepseek-flash')
  assert.deepEqual([deep.tokensIn, deep.tokensOut, deep.cacheHit], [30000, 2000, 20000])
  assert.ok(deep.costUsd > 0)

  console.log('PASS: поиск DeepSeek, страницы частями, глубокий поиск и расход инструментов')
}

app.whenReady().then(() => main()).then(() => app.exit(0), (err) => {
  console.error(err)
  app.exit(1)
})
