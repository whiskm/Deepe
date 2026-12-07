// Run after building, with: pnpm exec electron scripts/check-remote.cjs
// Проверяет ядро удалённого подключения в настоящем Electron: официальный пробный плагин с разрешением
// remote ведёт себя как телефон. Задача с телефона (пометка, [с телефона] у модели, подпись над Дипи,
// пробуждение), отказы, файлы панели, скачивание и вложения, отдельное окно плагина (слот window), и
// панель во фрейме сайта на 390 px с мостом bridge.js, как её откроет сайт на телефоне.
// Заглушка DeepSeek (scripts/mock-deepseek.js) работает в этом же процессе.
const assert = require('node:assert/strict')
const http = require('node:http')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { extname, join, resolve } = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-remote-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8796
const WEB_PORT = 8797
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))

// официальный плагин, как после установки из каталога Deepe
const id = 'test.remote'
const dir = join(profile, 'plugins', id)
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  api: 2,
  id,
  name: 'Удалённое (проба)',
  version: '1.0.0',
  main: 'index.js',
  minApp: '0.21.0',
  permissions: ['remote'],
  contributes: {
    views: [
      { id: 'wizard', title: 'Мастер', slot: 'window', html: 'wizard.html' },
      { id: 'cfg', title: 'Настройки', slot: 'settings', html: 'wizard.html' }
    ]
  }
}))
writeFileSync(join(dir, 'wizard.html'), '<!doctype html><link rel="stylesheet" href="/__deepe__/view.css"><script src="/__deepe__/view.js"></script><p id="t">мастер</p><script src="wizard.js"></script>')
writeFileSync(join(dir, 'wizard.js'), 'deepe.call("ping", { n: 1 }).then((r) => { document.getElementById("t").textContent = "ответ " + r.pong })')
writeFileSync(join(dir, 'index.js'), 'module.exports = async (host) => { globalThis.__remoteHost = host; host.ui.handle("ping", (data) => ({ pong: data.n + 1 })) }\n')
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: { [id]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
}))

process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const phone = { deviceId: 'dev-1', name: 'iPhone' }
const wait = ms => new Promise(r => setTimeout(r, ms))
async function waitFor(fn, message, ms = 20000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const value = await Promise.resolve().then(fn).catch(() => null)
    if (value) return value
    await wait(100)
  }
  throw new Error(message)
}
const byUrl = part => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes(part))
const lastUserMessage = () => {
  const requests = readFileSync(mockLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.messages)
  return JSON.stringify([...requests[requests.length - 1].messages].reverse().find(m => m.role === 'user'))
}

async function core(host) {
  const chibi = await waitFor(() => byUrl('chibi'), 'chibi window')
  const events = []
  host.remote.onEvent((channel, args) => events.push([channel, args]))
  let badge = ''
  host.remote.onEvent((channel, args) => {
    if (channel === 'chat:event' && args[0].type === 'start') {
      setTimeout(() => void chibi.webContents.executeJavaScript('document.getElementById("badge")?.textContent ?? ""').then(t => { badge = t }), 50)
    }
  })
  await wait(1000)

  // задача с телефона идёт как с ПК, но с пометкой
  const sent = await host.remote.invoke('chat:send', ['Привет, скинь мне файл'], phone)
  assert.equal(sent.ok, true, JSON.stringify(sent))
  await waitFor(async () => !(await host.remote.invoke('chat:current', [], phone)).busy, 'phone turn did not finish', 60000)
  assert.ok(events.some(([c, a]) => c === 'chat:event' && a[0].type === 'start' && a[0].payload.origin === 'phone'), 'start carries origin phone')
  assert.match(badge, /Задача с телефона/)
  assert.match(lastUserMessage(), /\[с телефона\] Привет, скинь мне файл/)
  const stored = (await host.remote.invoke('chat:current', [], phone)).messages.find(m => m.role === 'user')
  assert.equal(stored.origin, 'phone')
  assert.equal(stored.content, 'Привет, скинь мне файл', 'the mark is not stored in the text')
  assert.equal((await chibi.webContents.executeJavaScript('document.getElementById("badge")?.textContent ?? ""')).trim(), '')

  // отказы: окна и выход ПК, плагин-посредник, неизвестный канал, вызов без устройства
  const refusal = (channel, args, from = phone) => host.remote.invoke(channel, args, from).then(() => 'ok', e => e.message)
  assert.equal(await refusal('app:quit', []), 'Меняется только на ПК')
  assert.equal(await refusal('plugins:setEnabled', [id, false]), 'Меняется только на ПК')
  assert.equal(await refusal('plugins:uninstall', [id]), 'Меняется только на ПК')
  assert.match(await refusal('no:such', []), /Неизвестный канал/)
  assert.match(await refusal('chat:list', [], { deviceId: '', name: 'x' }), /устройство/)

  // файлы панели, скачивание, вложения
  const bundle = await host.remote.bundle()
  assert.ok(bundle.files.includes('panel/index.html') && bundle.files.includes('web-bridge/bridge.js'), JSON.stringify(bundle.files))
  assert.ok(!bundle.files.some(f => f.startsWith('mascot/')), 'sprites stay on the PC')
  assert.equal((await host.remote.bundle()).version, bundle.version)
  const exported = await host.remote.invoke('settings:export', [], phone)
  const path = await host.remote.filePath(exported.download)
  assert.ok(path && existsSync(path), JSON.stringify(exported))
  assert.equal(await host.remote.filePath({ kind: 'download', token: 'nope' }), null)
  const inbox = await host.remote.inbox()
  writeFileSync(join(inbox, 'заметка.txt'), 'текст с телефона')
  const errors = await host.remote.attach([join(inbox, 'заметка.txt'), join(profile, 'settings.json')])
  assert.equal(errors.length, 1, JSON.stringify(errors))
  assert.match(errors[0], /settings\.json/, 'a file outside the inbox is refused')
  assert.ok(events.some(([c, a]) => c === 'chat:event' && a[0].type === 'attachment'), 'attachment event reaches the phone')
  await host.remote.invoke('chat:clearAttachment', [], phone)
  assert.equal(await host.remote.pluginFile(id, 'manifest.json'), null, 'own plugin files are not served')
  await host.remote.invoke('settings:set', ['character.reactToMessages', false], phone)
  await waitFor(() => events.some(([c]) => c === 'settings:changed'), 'settings:changed did not reach the phone')
  assert.ok(!events.some(([c]) => c.startsWith('chibi:')), 'chibi events stay on the PC')

  // задача с телефона будит Дипи
  await host.remote.invoke('presence:sleep', [], phone)
  await wait(400)
  assert.equal((await host.remote.invoke('app:status', [], phone)).presence, 'asleep')
  await host.remote.invoke('chat:send', ['проснись и сделай'], phone)
  await wait(400)
  assert.equal((await host.remote.invoke('app:status', [], phone)).presence, 'awake')
  await waitFor(async () => !(await host.remote.invoke('chat:current', [], phone)).busy, 'second turn did not finish', 60000)
}

async function pluginWindow(host) {
  assert.equal(await host.ui.openWindow('cfg'), false, 'only window views open as windows')
  assert.equal(await host.ui.openWindow('nope'), false)
  assert.equal(await host.ui.openWindow('wizard', { width: 500, height: 600, onTop: true }), true)
  const win = await waitFor(() => byUrl('plugin-window'), 'plugin window did not open')
  await waitFor(async () => {
    const frame = win.webContents.mainFrame.frames[0]
    return frame && (await frame.executeJavaScript('document.getElementById("t")?.textContent')) === 'ответ 2'
  }, 'plugin window frame did not reach the plugin')
  assert.equal(win.getTitle(), 'Удалённое (проба): Мастер')
  assert.ok(win.isAlwaysOnTop())
  const [frameHeight, innerHeight] = await win.webContents.executeJavaScript('[document.querySelector(".plugin-frame").getBoundingClientRect().height, innerHeight]')
  assert.ok(Math.abs(frameHeight - innerHeight) <= 2, 'the frame fills the window')
  await host.ui.openWindow('wizard')
  assert.equal(BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.webContents.getURL().includes('plugin-window')).length, 1)
  await host.ui.closeWindow('wizard')
  await waitFor(() => !byUrl('plugin-window'), 'closeWindow did not close the window')
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }
const SHELL_PRELOAD = `
const { contextBridge, ipcRenderer } = require('electron')
const listeners = new Map()
ipcRenderer.on('shell:event', (_e, channel, args) => { for (const fn of listeners.get(channel) ?? []) fn(...args) })
contextBridge.exposeInMainWorld('deepeShell', {
  via: ${JSON.stringify(id)},
  invoke: (channel, ...args) => ipcRenderer.invoke('shell:invoke', channel, args),
  send: (channel, ...args) => { void ipcRenderer.invoke('shell:send', channel, args) },
  on: (channel, fn) => { if (!listeners.has(channel)) listeners.set(channel, []); listeners.get(channel).push(fn) },
  upload: (options) => ipcRenderer.invoke('shell:upload', options),
  attach: () => ipcRenderer.invoke('shell:attach'),
  download: (ref) => ipcRenderer.invoke('shell:download', ref),
  openExternal: (url) => { void ipcRenderer.invoke('shell:open', url) },
  pluginUrl: (pluginId, path) => '/plugin/' + pluginId + '/' + path
})`

/** Панель во фрейме сайта: файлы из bundle, bridge.js перед модулем панели (так сделает service worker). */
async function phonePanel(host) {
  const bundle = await host.remote.bundle()
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(String(req.url).split('?')[0])
    if (url === '/shell.html') {
      res.writeHead(200, { 'content-type': MIME['.html'] })
      res.end('<!doctype html><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="/pc/v1/panel/index.html"></iframe>')
      return
    }
    const m = /^\/pc\/v1\/(.+)$/.exec(url)
    if (!m || !bundle.files.includes(m[1])) {
      res.writeHead(404)
      res.end()
      return
    }
    let body = readFileSync(join(bundle.root, m[1]))
    if (m[1] === 'panel/index.html') body = Buffer.from(body.toString('utf8').replace('<script type="module"', '<script src="../web-bridge/bridge.js"></script><script type="module"'))
    res.writeHead(200, { 'content-type': MIME[extname(m[1])] ?? 'application/octet-stream' })
    res.end(body)
  }).listen(WEB_PORT, '127.0.0.1')
  const opened = []
  const downloads = []
  let attached = 0
  let win = null
  host.remote.onEvent((channel, args) => { if (win && !win.isDestroyed()) win.webContents.send('shell:event', channel, args) })
  ipcMain.handle('shell:invoke', (_e, channel, args) => host.remote.invoke(channel, args, phone))
  ipcMain.handle('shell:send', (_e, channel, args) => host.remote.send(channel, args, phone))
  ipcMain.handle('shell:open', (_e, url) => { opened.push(url) })
  ipcMain.handle('shell:download', async (_e, ref) => { downloads.push(await host.remote.filePath(ref)) })
  ipcMain.handle('shell:upload', async () => [])
  ipcMain.handle('shell:attach', async () => {
    const inbox = await host.remote.inbox()
    writeFileSync(join(inbox, 'фото.txt'), 'с телефона')
    attached++
    return host.remote.attach([join(inbox, 'фото.txt')])
  })
  const preload = join(profile, 'shell-preload.js')
  writeFileSync(preload, SHELL_PRELOAD)
  win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, webPreferences: { preload, contextIsolation: true, sandbox: false } })
  try {
    await win.loadURL(`http://127.0.0.1:${WEB_PORT}/shell.html`)
    const js = code => win.webContents.mainFrame.frames[0].executeJavaScript(code)
    await waitFor(() => js('document.querySelector(".composer textarea") !== null'), 'phone panel did not start')
    await wait(500)
    assert.equal(await js('document.documentElement.dataset.remote + "/" + document.documentElement.dataset.remoteVia'), `phone/${id}`)
    assert.ok(await js(`['closeBtn', 'compactBtn'].every((b) => getComputedStyle(document.getElementById(b)).display === 'none')`), 'PC window buttons hidden')
    assert.ok(await js('document.documentElement.scrollWidth <= 390'), 'no horizontal scroll at 390 px')
    assert.equal(await js(`Math.round(document.querySelector('.send-btn').getBoundingClientRect().width)`), 44)

    await js(`(() => { const t = document.querySelector('.composer textarea'); t.value = 'Скинь реферат с рабочего стола'; t.dispatchEvent(new Event('input')); document.querySelector('.send-btn').click() })()`)
    await waitFor(() => js('document.querySelectorAll(".msg-origin").length > 0'), 'phone mark not shown on the phone')
    await waitFor(async () => !(await host.remote.invoke('chat:current', [], phone)).busy, 'phone panel turn did not finish', 60000)
    await waitFor(() => js(`[...document.querySelectorAll('.msg')].some((m) => m.textContent.includes('Всё работает'))`), 'reply did not stream to the phone')
    assert.match(lastUserMessage(), /\[с телефона\] Скинь реферат/)

    await js('window.deepe.chatPickFiles()')
    await waitFor(() => attached === 1, '📎 did not go through the shell')
    await js('window.deepe.chatClearAttachment()')
    const exported = await js('window.deepe.settingsExport()')
    await waitFor(() => downloads.length > 0, 'export did not download to the phone')
    assert.ok(exported.ok && existsSync(downloads[0]))
    await js(`window.deepe.openExternal('https://example.com/x')`)
    await js(`window.deepe.quit()`)
    await wait(300)
    assert.deepEqual(opened, ['https://example.com/x'])
    assert.ok(byUrl('chibi'), 'quit from the phone does nothing on the PC')

    await js(`window.deepe.openPanel('plugins')`)
    const card = await waitFor(() => js(`(() => {
      const c = [...document.querySelectorAll('.pl-card')].find((c) => c.textContent.includes('Удалённое (проба)'))
      return c && { hint: c.textContent.includes('Настраивается только на ПК'), disabled: c.querySelector('.pl-switch input').disabled, buttons: c.querySelectorAll('.pl-actions button').length }
    })()`), 'plugins view on the phone')
    assert.deepEqual(card, { hint: true, disabled: true, buttons: 0 })
  } finally {
    server.close()
    win.destroy()
  }
}

async function main() {
  await app.whenReady()
  const host = await waitFor(() => globalThis.__remoteHost, 'test plugin did not start')
  await core(host)
  await pluginWindow(host)
  await phonePanel(host)
  // выключение плагина закрывает его окна и обрывает host.remote
  await host.ui.openWindow('wizard')
  await waitFor(() => byUrl('plugin-window'), 'plugin window did not reopen')
  const panel = byUrl('chibi')
  const off = await panel.webContents.executeJavaScript(`window.deepe.pluginsSetEnabled(${JSON.stringify(id)}, false)`)
  assert.ok(off.ok, off.error)
  await waitFor(() => !byUrl('plugin-window'), 'disabling the plugin did not close its window')
  assert.match(await host.remote.invoke('chat:list', [], phone).then(() => 'ok', e => e.message), /выключен/)
}

main().then(() => {
  console.log('PASS: remote connection core')
  app.exit(0)
}, error => {
  console.error(error)
  app.exit(1)
})
