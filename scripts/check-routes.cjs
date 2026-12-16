// Unit tests for the window channels table (src/main/apiRoutes.ts), the window.deepe client
// (src/shared/api-client.ts) and the panel files for the phone (src/main/remoteBundle.ts): every
// channel has a rule for the phone, and the phone cannot reach what the remote plan forbids.
// Run: node --test scripts/check-routes.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const routes = require('../src/main/apiRoutes.ts')
const client = require('../src/shared/api-client.ts')
const bundle = require('../src/main/remoteBundle.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

/** Каналы, которые вызывает window.deepe: invoke и send, без подписок на события. */
function clientChannels() {
  const used = new Map()
  const transport = {
    invoke: (channel) => { used.set(channel, 'invoke'); return Promise.resolve(null) },
    send: (channel) => { used.set(channel, 'send') },
    on: () => {},
    pathForFile: () => ''
  }
  const api = client.createDeepeApi(transport)
  for (const [name, fn] of Object.entries(api)) {
    if (name.startsWith('on')) continue
    fn('a', 'b', 'c', 'd')
  }
  return used
}

const device = { id: 'dev1', name: 'iPhone' }

/** Таблица, где каждый канал из правил зарегистрирован пробным обработчиком. */
function registerAll(kinds) {
  routes.resetRoutesForTests()
  for (const channel of Object.keys(routes.PHONE_RULES)) {
    const kind = kinds.get(channel) ?? 'invoke'
    const pc = (ctx, ...args) => ({ by: 'pc', origin: ctx.origin, args })
    if (kind === 'invoke') routes.routeInvoke(channel, pc)
    else routes.routeSend(channel, pc)
    if (routes.PHONE_RULES[channel] === 'phone') routes.phoneRoute(channel, (ctx, ...args) => ({ by: 'phone', origin: ctx.origin, args }))
  }
}

test('every window.deepe channel has a phone rule, and every rule has a channel', () => {
  const used = clientChannels()
  const rules = new Set(Object.keys(routes.PHONE_RULES))
  const missing = [...used.keys()].filter((c) => !rules.has(c))
  const stale = [...rules].filter((c) => !used.has(c))
  assert.deepEqual(missing, [], 'channels without a rule')
  assert.deepEqual(stale, [], 'rules without a window.deepe method')
})

test('full table has no problems', () => {
  registerAll(clientChannels())
  assert.deepEqual(routes.routeProblems(), [])
})

test('phone can read the schedule but cannot change it or start a task', async () => {
  registerAll(clientChannels())
  assert.equal((await routes.callRoute('schedule:list', [], device, 'deepe.remote')).by, 'pc')
  for (const action of ['save', 'remove', 'set', 'run']) {
    await assert.rejects(routes.callRoute('schedule:' + action, [], device, 'deepe.remote'), { message: routes.PHONE_DENIED })
  }
})

test('phone cannot touch PC windows, quit, clipboard or PC file paths', async () => {
  registerAll(clientChannels())
  for (const channel of ['app:quit', 'panel:open', 'chibi:click', 'window:dragStart', 'menu:pick', 'clipboard:write',
    'shell:openExternal', 'shell:showItem', 'chat:attachPaths', 'chat:pickFiles', 'plugins:openFolder', 'presence:activity']) {
    await assert.rejects(routes.callRoute(channel, [], device, 'deepe.remote'), { message: routes.PHONE_DENIED }, channel)
  }
})

test('phone cannot change the plugin it comes through, other plugins are fine', async () => {
  registerAll(clientChannels())
  for (const channel of routes.PLUGIN_ID_CHANNELS) {
    await assert.rejects(routes.callRoute(channel, ['deepe.remote', true], device, 'deepe.remote'), { message: routes.PHONE_DENIED }, channel)
    const other = await routes.callRoute(channel, ['deepe.curiosity', true], device, 'deepe.remote')
    if (routes.routeKind(channel) === 'invoke') assert.equal(other.by, 'pc', channel)
  }
})

test('phone gets the same handler for allowed channels and its own for phone rules', async () => {
  registerAll(clientChannels())
  const sent = await routes.callRoute('chat:send', ['привет'], device, 'deepe.remote')
  assert.deepEqual(sent, { by: 'pc', origin: 'phone', args: ['привет'] })
  const saved = await routes.callRoute('chat:saveFile', ['abc123'], device, 'deepe.remote')
  assert.equal(saved.by, 'phone')
  assert.equal(await routes.callRoute('chat:stop', [], device, 'deepe.remote'), undefined, 'send channels answer nothing')
  await assert.rejects(routes.callRoute('no:such', [], device, 'deepe.remote'), /Неизвестный канал/)
})

test('phone rule without its handler is a table problem and refuses the call', async () => {
  routes.resetRoutesForTests()
  routes.routeInvoke('chat:export', () => 'pc')
  assert.ok(routes.routeProblems().some((p) => p.includes('chat:export') && p.includes('без обработчика')))
  await assert.rejects(routes.callRoute('chat:export', ['id'], device, 'deepe.remote'), { message: routes.PHONE_DENIED })
})

test('a channel cannot be registered twice', () => {
  routes.resetRoutesForTests()
  routes.routeInvoke('chat:list', () => [])
  assert.throws(() => routes.routeInvoke('chat:list', () => []), /уже зарегистрирован/)
})

test('panel bundle: files the panel loads, the bridge, nothing outside out/renderer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deepe-bundle-'))
  for (const dir of ['panel', 'assets', 'mascot', 'web-bridge']) mkdirSync(join(root, dir))
  writeFileSync(join(root, 'panel/index.html'), '<script type="module" src="../assets/panel-A.js"></script><link rel="stylesheet" href="../assets/panel-B.css"><a href="https://x.ru">x</a><img src="../../secret.png">')
  writeFileSync(join(root, 'assets/panel-A.js'), 'import{a}from"./ui-C.js";import("./lazy-D.js");const u="./not-a-module.txt"')
  writeFileSync(join(root, 'assets/ui-C.js'), 'import{b}from"./panel-A.js"')
  writeFileSync(join(root, 'assets/lazy-D.js'), 'export const d=1')
  writeFileSync(join(root, 'assets/panel-B.css'), '.a{background:url(./bg.png)}.b{background:url("data:image/png;base64,AA")}')
  writeFileSync(join(root, 'assets/bg.png'), 'png')
  writeFileSync(join(root, 'assets/chibi-E.js'), 'chibi only')
  writeFileSync(join(root, 'mascot/idle.png'), 'sprite')
  writeFileSync(join(root, 'web-bridge/bridge.js'), 'bridge')
  writeFileSync(join(tmpdir(), 'secret.png'), 'outside')
  const first = await bundle.panelBundle(root)
  assert.deepEqual(first.files, ['assets/bg.png', 'assets/lazy-D.js', 'assets/panel-A.js', 'assets/panel-B.css', 'assets/ui-C.js', 'panel/index.html', 'web-bridge/bridge.js'])
  assert.match(first.version, /^[0-9a-f]{16}$/)
  assert.equal((await bundle.panelBundle(root)).version, first.version, 'same files, same version')
  writeFileSync(join(root, 'assets/ui-C.js'), 'import{b}from"./panel-A.js";//changed')
  assert.notEqual((await bundle.panelBundle(root)).version, first.version, 'a changed file changes the version')
  await assert.rejects(bundle.panelBundle(join(root, 'mascot')), /Панель не собрана/)
})
