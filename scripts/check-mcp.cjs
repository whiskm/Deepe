// Unit tests for the MCP client: config import, tool names, results, SSE (src/shared/mcp.ts) and
// the JSON-RPC client over stdio, Streamable HTTP and legacy HTTP+SSE (src/main/mcpClient.ts) against scripts/mock-mcp.cjs.
// Run: node --test scripts/check-mcp.cjs
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync, existsSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const mcp = require('../src/shared/mcp.ts')
const client = require('../src/main/mcpClient.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const MOCK = join(__dirname, 'mock-mcp.cjs')
const tmp = mkdtempSync(join(tmpdir(), 'deepe-mcp-'))
const children = []
after(() => {
  for (const c of children) c.kill('SIGKILL')
  rmSync(tmp, { recursive: true, force: true })
})
const INFO = { name: 'Deepe', version: 'test' }
const journal = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

/** Запустить mock в режиме HTTP и дождаться порта. */
function startHttp(mode, logFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MOCK, mode, '0'], { env: { ...process.env, MOCK_MCP_LOG: logFile }, stdio: ['ignore', 'pipe', 'inherit'] })
    children.push(child)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (line) => {
      const m = /(\d+)\s*$/.exec(line.trim())
      if (m) resolve(Number(m[1]))
    })
    child.once('exit', (code) => reject(new Error(`mock exited ${code}`)))
  })
}

/* ------------------------------ импорт ------------------------------ */

test('parseMcpConfig: Claude Desktop with stdio and http servers', () => {
  const text = JSON.stringify({
    mcpServers: {
      github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_x' } },
      notion: { url: 'https://mcp.notion.com/mcp', headers: { Authorization: 'Bearer n' } },
      off: { command: 'uvx', args: ['mcp-server-time'], disabled: true },
      broken: { foo: 1 }
    }
  })
  const { servers, errors } = mcp.parseMcpConfig(text)
  assert.equal(servers.length, 3)
  assert.deepEqual(servers[0], { name: 'github', transport: 'stdio', enabled: true, command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_x' } })
  assert.equal(servers[1].transport, 'http')
  assert.equal(servers[1].url, 'https://mcp.notion.com/mcp')
  assert.deepEqual(servers[1].headers, { Authorization: 'Bearer n' })
  assert.equal(servers[2].enabled, false)
  assert.deepEqual(errors, ['«broken»: нет command или url'])
})

test('parseMcpConfig: VS Code JSONC, nested mcp.servers, single server and bad input', () => {
  const vscode = `{
    // комментарий
    "servers": {
      "fs": { "type": "stdio", "command": "node", "args": ["server.js", "C:\\\\Users\\\\a // b"], }, /* ещё */
      "remote": { "type": "http", "url": "http://127.0.0.1:9/mcp" },
    },
  }`
  const a = mcp.parseMcpConfig(vscode)
  assert.deepEqual(a.errors, [])
  assert.deepEqual(a.servers.map((s) => s.name), ['fs', 'remote'])
  assert.deepEqual(a.servers[0].args, ['server.js', 'C:\\Users\\a // b'])
  const nested = mcp.parseMcpConfig(JSON.stringify({ mcp: { servers: { t: { command: 'x' } } } }))
  assert.equal(nested.servers[0].name, 't')
  const single = mcp.parseMcpConfig(JSON.stringify({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@1.2.0', 'C:\\x'] }))
  assert.equal(single.servers[0].name, 'filesystem')
  const map = mcp.parseMcpConfig(JSON.stringify({ time: { command: 'uvx', args: ['mcp-server-time'] } }))
  assert.equal(map.servers[0].name, 'time')
  assert.match(mcp.parseMcpConfig('{oops').errors[0], /^Это не JSON/)
  assert.match(mcp.parseMcpConfig('{"a": 1}').errors[0], /Не нашла серверов/)
  assert.equal(mcp.stripJsonc('{"a": "x,}", }'), '{"a": "x,}" }')
})

test('importItems and draftError: warnings, duplicates and validation', () => {
  const { servers } = mcp.parseMcpConfig(JSON.stringify({
    mcpServers: { github: { command: 'npx', env: { T: '${input:token}' } }, Web: { url: 'ftp://x' }, ok: { url: 'https://a.b/mcp' } }
  }))
  const items = mcp.importItems(servers, ['GitHub'])
  assert.equal(items[0].exists, true)
  assert.deepEqual(items[0].env, ['T'])
  assert.match(items[0].warning, /\$\{input/)
  assert.match(items[1].warning, /http/)
  assert.equal(items[2].warning, undefined)
  assert.equal(mcp.draftError({ name: '', transport: 'stdio', command: 'x' }), 'Нужно имя сервера')
  assert.match(mcp.draftError({ name: 'a', transport: 'stdio' }), /команда/)
  assert.match(mcp.draftError({ name: 'a', transport: 'http', url: 'file:///c' }), /http/)
  assert.match(mcp.draftError({ name: 'a', transport: 'stdio', command: 'x', env: { 'BAD NAME': 'v' } }), /латиницу/)
  assert.equal(mcp.draftError({ name: 'a', transport: 'http', url: 'https://x.y/mcp', headers: { Authorization: null } }), null)
})

/* ------------------------------ имена и ответы ------------------------------ */

test('serverSlug, mcpToolKey and assignSlugs keep names valid and unique', () => {
  assert.equal(mcp.serverSlug('Мой GitHub!'), 'moy_github')
  assert.equal(mcp.serverSlug('***'), 'server')
  assert.equal(mcp.mcpToolKey('github', 'create.issue'), 'mcp_github_create_issue')
  const long = mcp.mcpToolKey('github', 'x'.repeat(100))
  assert.equal(long.length, 64)
  assert.match(long, /^[a-zA-Z0-9_-]+$/)
  assert.notEqual(mcp.mcpToolKey('github', 'x'.repeat(100)), mcp.mcpToolKey('github', 'x'.repeat(99) + 'y'))
  const slugs = mcp.assignSlugs([{ id: '1', name: 'GitHub' }, { id: '2', name: 'github' }, { id: '3', name: 'Гитхаб' }])
  assert.deepEqual([...slugs.values()], ['github', 'github_2', 'githab'])
})

test('toolInfo, toolParameters and toolDescription', () => {
  assert.equal(mcp.toolInfo({ description: 'x' }), null)
  const ro = mcp.toolInfo({ name: 'read', annotations: { readOnlyHint: true }, inputSchema: { $schema: 's', type: 'object', properties: { a: { type: 'string' } } } })
  assert.equal(ro.readOnly, true)
  assert.equal(ro.destructive, false)
  const plain = mcp.toolInfo({ name: 'write' })
  assert.equal(plain.readOnly, false)
  assert.equal(plain.destructive, true)
  assert.equal(mcp.toolInfo({ name: 'w', annotations: { destructiveHint: false } }).destructive, false)
  const params = mcp.toolParameters(ro.inputSchema)
  assert.equal(params.$schema, undefined)
  assert.deepEqual(params.properties, { a: { type: 'string' } })
  assert.equal(ro.inputSchema.$schema, 's', 'исходная схема не меняется')
  assert.deepEqual(mcp.toolParameters({}), { type: 'object', properties: {} })
  const d = mcp.toolDescription('GitHub', { ...ro, title: 'Чтение', description: 'Читает   файл.\nБыстро.' })
  assert.equal(d, '[MCP · GitHub · только чтение] Чтение. Читает файл. Быстро.')
  assert.ok(mcp.toolDescription('S', { ...plain, description: 'z'.repeat(5000) }).length <= mcp.MCP_DESCRIPTION_MAX)
})

test('formatToolResult: text, image, resource, link, structured and errors', () => {
  const r = mcp.formatToolResult({
    content: [
      { type: 'text', text: 'привет' },
      { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
      { type: 'resource', resource: { uri: 'file:///a.txt', text: 'внутри' } },
      { type: 'resource', resource: { uri: 'file:///b/c.bin', blob: 'QQ==' } },
      { type: 'resource_link', uri: 'https://x/y', name: 'y', description: 'док' }
    ]
  })
  assert.equal(r.text, 'привет\n\nРесурс file:///a.txt:\nвнутри\n\nСсылка на ресурс: y (https://x/y). док')
  assert.deepEqual(r.files, [{ kind: 'image', mime: 'image/jpeg', data: 'AAAA' }, { kind: 'blob', mime: 'application/octet-stream', data: 'QQ==', name: 'c.bin' }])
  assert.equal(r.isError, false)
  assert.equal(mcp.formatToolResult({ content: [], structuredContent: { t: 1 } }).text, '{\n  "t": 1\n}')
  assert.deepEqual(mcp.formatToolResult({ isError: true, content: [] }), { text: 'Инструмент вернул ошибку без текста', files: [], isError: true })
  assert.equal(mcp.formatToolResult(null).isError, true)
})

test('sseParser: split chunks, CRLF, multi-line data, comments', () => {
  const got = []
  const p = mcp.sseParser((e) => got.push(e))
  p.push(': ping\r\n\r\nevent: endpoint\r')
  p.push('\ndata: /messages?x=1\r\n\r\ndata: {"a":')
  p.push('1}\ndata: 2\n\nid: 7\ndata:tail')
  p.end()
  assert.deepEqual(got, [
    { event: 'endpoint', data: '/messages?x=1', id: undefined },
    { event: 'message', data: '{"a":1}\n2', id: undefined },
    { event: 'message', data: 'tail', id: '7' }
  ])
})

test('mcpToolAsk follows the confirmation policy', () => {
  const base = { server: 'GitHub', trusted: false, readOnly: false, destructive: true }
  assert.equal(mcp.mcpToolAsk({ ...base, policy: 'never' }), null)
  assert.match(mcp.mcpToolAsk({ ...base, policy: 'dangerous' }), /удалить или перезаписать/)
  assert.match(mcp.mcpToolAsk({ ...base, destructive: false, policy: 'dangerous' }), /может изменить данные/)
  assert.equal(mcp.mcpToolAsk({ ...base, readOnly: true, destructive: false, policy: 'dangerous' }), null)
  assert.equal(mcp.mcpToolAsk({ ...base, trusted: true, policy: 'dangerous' }), null)
  assert.equal(mcp.mcpToolAsk({ ...base, readOnly: true, policy: 'always' }), '')
  assert.notEqual(mcp.mcpToolAsk({ ...base, trusted: true, policy: 'always' }), null)
})

/* ------------------------------ запуск на Windows ------------------------------ */

test('findWindowsCommand and launchPlan: npx.cmd goes through cmd with quoted args', () => {
  const files = new Set(['C:\\node\\npx.cmd', 'C:\\py\\uvx.exe'])
  const env = { Path: 'C:\\node;C:\\py', PATHEXT: '.COM;.EXE;.BAT;.CMD' }
  const exists = (p) => files.has(p)
  assert.equal(client.findWindowsCommand('npx', env, exists), 'C:\\node\\npx.cmd')
  assert.equal(client.findWindowsCommand('uvx', env, exists), 'C:\\py\\uvx.exe')
  assert.equal(client.findWindowsCommand('C:\\node\\npx', env, exists), 'C:\\node\\npx.cmd')
  assert.equal(client.findWindowsCommand('nope', env, exists), null)
  assert.equal(client.quoteWindowsArg('-y'), '-y')
  assert.equal(client.quoteWindowsArg('C:\\Program Files\\x'), '"C:\\Program Files\\x"')
  assert.equal(client.quoteWindowsArg('a"b'), '"a\\"b"')
  assert.equal(client.quoteWindowsArg('dir\\'), 'dir\\')
  assert.equal(client.quoteWindowsArg('my dir\\'), '"my dir\\\\"')
  assert.equal(client.quoteWindowsArg(''), '""')
  const plan = client.launchPlan({ command: 'C:\\node\\npx.cmd', args: ['-y', 'pkg', 'C:\\My Docs'], env: {} }, env, true)
  assert.equal(plan.shell, true)
  assert.equal(plan.file, 'C:\\node\\npx.cmd -y pkg "C:\\My Docs"')
  assert.deepEqual(client.launchPlan({ command: 'node', args: ['a b'], env: {} }, env, false), { file: 'node', args: ['a b'], shell: false })
})

/* ------------------------------ клиент против mock ------------------------------ */

test('stdio: handshake, pagination, calls, progress, ping, list_changed, banner', async () => {
  const log = join(tmp, 'stdio.jsonl')
  const notes = []
  const c = await client.openClient(
    { transport: 'stdio', command: process.execPath, args: [MOCK], env: { MOCK_MCP_LOG: log, MOCK_MCP_BANNER: '1', MOCK_MCP_SECRET: 'тайна-42' } },
    INFO,
    { notification: (m) => notes.push(m) }
  )
  try {
    assert.equal(c.serverName, 'mock-mcp-stdio')
    assert.equal(c.serverVersion, '1.2.3')
    assert.equal(c.protocolVersion, client.PROTOCOL_VERSION)
    assert.equal(c.instructions, 'Тестовый сервер Deepe.')
    const tools = await c.listTools()
    assert.equal(tools.length, 10, 'три страницы по 4 склеены')
    assert.equal(tools.find((t) => t.name === 'echo').readOnly, true)
    assert.equal(tools.find((t) => t.name === 'delete_all').destructive, true)
    const echo = await c.callTool('echo', { text: 'привет' }, { timeoutMs: 5000 })
    assert.deepEqual(echo, { content: [{ type: 'text', text: 'эхо: привет' }] })
    const secret = mcp.formatToolResult(await c.callTool('env_check', {}, { timeoutMs: 5000 }))
    assert.equal(secret.text, 'секрет: тайна-42')
    // progress продлевает ожидание: 1200 мс при таймауте 700 мс
    const slow = mcp.formatToolResult(await c.callTool('slow', { ms: 1200 }, { timeoutMs: 700 }))
    assert.equal(slow.text, 'готово за 1200 мс')
    await assert.rejects(c.callTool('nope', {}, { timeoutMs: 5000 }), /Unknown tool: nope \(код -32602\)/)
    await c.callTool('add_tool', {}, { timeoutMs: 5000 })
    await new Promise((r) => setTimeout(r, 100))
    assert.ok(notes.includes('notifications/tools/list_changed'))
    assert.equal((await c.listTools()).length, 11)
    assert.match(c.log(), /mock-mcp: stdio ready/)
    assert.match(c.log(), /Starting mock MCP server/, 'строка не JSON в stdout ушла в журнал')
    const j = journal(log)
    assert.equal(j[0].initialize.clientInfo.name, 'Deepe')
    assert.ok(j.some((e) => e.pong), 'клиент ответил на ping сервера')
    assert.ok(j.find((e) => e.call === 'echo').meta.progressToken, 'tools/call несёт progressToken')
  } finally {
    await c.close()
  }
  await assert.rejects(c.callTool('echo', {}, { timeoutMs: 1000 }), /соединение закрыто/)
})

test('stdio: abort and timeout send notifications/cancelled', async () => {
  const log = join(tmp, 'cancel.jsonl')
  const c = await client.openClient({ transport: 'stdio', command: process.execPath, args: [MOCK], env: { MOCK_MCP_LOG: log } }, INFO, {})
  try {
    const ac = new AbortController()
    const p = c.callTool('slow', { ms: 5000 }, { timeoutMs: 10000, signal: ac.signal })
    setTimeout(() => ac.abort(), 200)
    await assert.rejects(p, /Остановлено/)
    const t = c.request('tools/call', { name: 'slow', arguments: { ms: 5000 } }, { timeoutMs: 300 })
    await assert.rejects(t, /не ответил на tools\/call за 0 с|не ответил на tools\/call/)
    await new Promise((r) => setTimeout(r, 150))
    assert.equal(journal(log).filter((e) => e.notification === 'notifications/cancelled').length, 2)
  } finally {
    await c.close()
  }
})

test('stdio: crash on start and missing program give clear errors', async () => {
  await assert.rejects(
    client.openClient({ transport: 'stdio', command: process.execPath, args: [MOCK], env: { MOCK_MCP_CRASH: '1' } }, INFO, {}, 5000),
    /завершилась \(код 3\).*GITHUB_TOKEN is not set/
  )
  // программа не запустилась: только отказ openClient, хук close не зовётся (клиента ещё нет у вызывающего)
  let closes = 0
  await assert.rejects(
    client.openClient({ transport: 'stdio', command: 'deepe-no-such-program', args: [], env: {} }, INFO, { close: () => closes++ }, 5000),
    /не найдена программа «deepe-no-such-program»/
  )
  assert.equal(closes, 0)
  await assert.rejects(
    client.openClient({ transport: 'stdio', command: 'npx-missing-test', args: [], env: {} }, INFO, {}, 5000),
    /не найдена программа/
  )
})

test('stdio: close hook fires when the server exits by itself', async () => {
  let reason = ''
  const c = await client.openClient({ transport: 'stdio', command: process.execPath, args: ['-e', `
    process.stdin.setEncoding('utf8'); let b='';
    process.stdin.on('data', d => { b += d; let i; while ((i = b.indexOf('\\n')) >= 0) { const m = JSON.parse(b.slice(0, i)); b = b.slice(i + 1);
      if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2099-01-01', capabilities: {}, serverInfo: { name: 'x' } } }) + '\\n');
      if (m.method === 'tools/list') { process.stderr.write('fatal: db gone\\n'); process.exit(7) } } })`], env: {} }, INFO, { close: (r) => (reason = r) })
  assert.equal(c.protocolVersion, client.PROTOCOL_VERSION, 'неизвестная версия: остаёмся на своей')
  await assert.rejects(c.listTools(), /код 7.*db gone/)
  assert.match(reason, /код 7/)
  assert.equal(c.closed, true)
  await c.close()
})

test('Streamable HTTP: session, protocol header, JSON and SSE replies, auth, expiry', async () => {
  const log = join(tmp, 'http.jsonl')
  const port = await startHttp('--http', log)
  const url = `http://127.0.0.1:${port}/mcp`
  await assert.rejects(client.openClient({ transport: 'http', url, headers: {} }, INFO, {}, 5000), /HTTP 401/)
  const notes = []
  let closed = ''
  const c = await client.openClient({ transport: 'http', url, headers: { Authorization: 'Bearer mock-token' } }, INFO, {
    notification: (m) => notes.push(m),
    close: (r) => (closed = r)
  })
  try {
    assert.equal(c.serverName, 'mock-mcp-http')
    assert.equal((await c.listTools()).length, 10)
    // echo отвечает потоком SSE, который сервер держит открытым 3 с: клиент не ждёт конца потока
    const started = Date.now()
    assert.deepEqual(mcp.formatToolResult(await c.callTool('echo', { text: 'http' }, { timeoutMs: 5000 })).text, 'эхо: http')
    assert.ok(Date.now() - started < 2000, `ответ из потока сразу (${Date.now() - started} мс)`)
    // На загруженном Windows runner первый пакет SSE иногда идёт дольше 600 мс.
    // Вызов всё ещё дольше тайм-аута, без продления по progress тест упадёт.
    assert.equal(mcp.formatToolResult(await c.callTool('slow', { ms: 2400 }, { timeoutMs: 1600 })).text, 'готово за 2400 мс')
    await c.callTool('add_tool', {}, { timeoutMs: 5000 })
    assert.ok(notes.includes('notifications/tools/list_changed'), 'уведомление из потока ответа')
    const pic = mcp.formatToolResult(await c.callTool('picture', {}, { timeoutMs: 5000 }))
    assert.equal(pic.files[0].mime, 'image/png')
    const j = journal(log)
    assert.ok(j.filter((e) => 'header' in e).every((e) => e.header === client.PROTOCOL_VERSION), 'MCP-Protocol-Version после initialize')
    assert.ok(j.find((e) => e.call === 'echo').meta.auth === 'Bearer mock-token')
    // сервер забыл сессию: 404, клиент закрывается с понятной причиной
    await fetch(`http://127.0.0.1:${port}/__expire`, { method: 'POST' })
    await assert.rejects(c.callTool('echo', { text: 'x' }, { timeoutMs: 5000 }), /сессия на сервере закончилась|HTTP 404/)
    assert.equal(closed, 'сессия на сервере закончилась')
  } finally {
    await c.close()
  }
})

test('legacy HTTP+SSE: fallback after 405, endpoint event, replies over the stream', async () => {
  const log = join(tmp, 'legacy.jsonl')
  const port = await startHttp('--legacy', log)
  const c = await client.openClient({ transport: 'http', url: `http://127.0.0.1:${port}/sse`, headers: {} }, INFO, {})
  try {
    assert.equal(c.serverName, 'mock-mcp-legacy')
    assert.equal(c.protocolVersion, '2024-11-05')
    assert.equal((await c.listTools()).length, 10)
    assert.equal(mcp.formatToolResult(await c.callTool('echo', { text: 'старый' }, { timeoutMs: 5000 })).text, 'эхо: старый')
    assert.equal(mcp.formatToolResult(await c.callTool('slow', { ms: 600 }, { timeoutMs: 400 })).text, 'готово за 600 мс')
  } finally {
    await c.close()
  }
  await assert.rejects(client.openClient({ transport: 'http', url: `http://127.0.0.1:${port}/nothing`, headers: {} }, INFO, {}, 3000), /HTTP 404/)
})
