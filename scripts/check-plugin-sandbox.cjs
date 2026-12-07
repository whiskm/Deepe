// Run after building, with: pnpm exec electron scripts/check-plugin-sandbox.cjs
// Проверяет песочницу локального плагина в настоящем Electron: нет Node, нет сети без разрешения,
// невыданное разрешение отклоняется, выданные работают, контролы и HTML-окно доходят до плагина.
const assert = require('node:assert/strict')
const { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-sandbox-'))
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 2,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': true, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': ''
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))

const id = 'sample.sandbox'
const dir = join(profile, 'plugins', id)
mkdirSync(join(dir, 'views'), { recursive: true })
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  api: 2,
  id,
  name: 'Sandbox smoke',
  version: '1.0.0',
  permissions: ['tools', 'chat.read', 'network'],
  settings: [{ key: 'count', label: 'Count', type: 'number', default: 7 }],
  contributes: {
    views: [{ id: 'main', title: 'Sandbox', slot: 'tab', html: 'views/main.html' }],
    moods: [{ name: 'sandboxed', ru: 'проверка песочницы', reaction: 'happy' }]
  }
}))
writeFileSync(join(dir, 'views', 'main.html'), '<!doctype html><link rel="stylesheet" href="/__deepe__/view.css"><script src="/__deepe__/view.js"></script><script src="main.js"></script><p id="x">view</p><script>window.inline = 1</script>')
// окно: ждёт init, зовёт плагин, отвечает на его сообщения; inline-скрипт CSP не пускает
writeFileSync(join(dir, 'views', 'main.js'), `
deepe.on(msg => deepe.call('got', { kind: 'message', msg, theme: document.documentElement.dataset.theme || '' }))
window.addEventListener('DOMContentLoaded', async () => {
  while (!deepe.info.plugin) await new Promise(r => setTimeout(r, 20))
  const pong = await deepe.call('ping', { n: 2 })
  let denied = ''
  try { await deepe.call('nope') } catch (e) { denied = e.message }
  await deepe.call('got', { kind: 'first', pong, info: deepe.info, inline: typeof window.inline, parent: (() => { try { return typeof window.parent.deepe.pluginsList } catch (e) { return 'blocked' } })(), denied })
})
`)
writeFileSync(join(dir, 'index.js'), `
module.exports = async (host) => {
  const report = { api: host.api, trust: host.trust, permissions: host.permissions.slice().sort() }
  try { require('fs'); report.require = 'ok' } catch (e) { report.require = 'blocked' }
  report.process = typeof process
  report.ipc = typeof ipcRenderer
  report.bridgeKeys = Object.keys(window.__deepeBridge).sort()
  try { await fetch('https://example.com/'); report.fetch = 'ok' } catch (e) { report.fetch = 'blocked' }
  try { await host.chat.recent(3); report.chatRead = 'ok' } catch (e) { report.chatRead = e.message }
  try { await host.screen.capture(); report.screen = 'ok' } catch (e) { report.screen = e.message }
  report.count = host.settings.get('count')
  await host.settings.set('count', 9)
  report.countAfter = host.settings.get('count')
  let clicks = 0
  await host.tools.register({ name: 'sample_echo', description: 'echo', parameters: { type: 'object', properties: {} } }, async (args) => 'echo:' + JSON.stringify(args))
  await host.ui.panelTab({ id: 'tab', title: 'Sandbox controls', controls: [
    { kind: 'button', label: 'Press', run: () => { clicks++; return 'pressed ' + clicks } },
    { kind: 'status', text: () => 'clicks=' + clicks }
  ] })
  host.ui.handle('ping', (data, view) => ({ pong: data, view }))
  host.ui.handle('got', async (data) => {
    await host.storage.set(data.kind === 'first' ? 'viewFirst' : 'viewMessage', data)
    if (data.kind === 'first') await host.ui.post({ hello: 1 }, 'main')
    return true
  })
  await host.storage.set('report', report)
  return { deactivate: () => host.storage.set('stopped', true) }
}
`)
// скин без кода: пример из plugins/examples
const skinId = 'example.night'
cpSync(join(root, 'plugins', 'examples', skinId), join(profile, 'plugins', skinId), { recursive: true })
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
  version: 1,
  entries: {
    [id]: { enabled: true, settings: {}, source: 'file', trust: 'local', granted: ['tools'], installedAt: 1, updatedAt: 1 },
    [skinId]: { enabled: true, settings: {}, source: 'file', trust: 'local', granted: [], installedAt: 1, updatedAt: 1 }
  },
  removed: {}
}))

// установка из файла: системный диалог выбора подменён, «выбран» плагин, который просит четыре разрешения
const consentDir = join(profile, 'incoming', 'sample.consent')
mkdirSync(consentDir, { recursive: true })
writeFileSync(join(consentDir, 'manifest.json'), JSON.stringify({ api: 2, id: 'sample.consent', name: 'Consent smoke', version: '1.0.0', permissions: ['tools', 'screen', 'immersion', 'remote'] }))
writeFileSync(join(consentDir, 'index.js'), 'module.exports = async (host) => {' +
  ' const remote = await host.remote.invoke("chat:list", [], { deviceId: "d", name: "n" }).then(() => "ok", (e) => String(e && e.message));' +
  ' await host.storage.set("remote", remote); await host.storage.set("perms", host.permissions.slice().sort()) }')
require('electron').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [consentDir] })

require(join(root, 'out/main/index.js'))

async function waitFor(check, message, timeout = 15000, interval = 100) {
  const end = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await new Promise(r => setTimeout(r, interval))
  } while (Date.now() < end)
  throw new Error(message)
}

const storageFile = join(profile, 'plugin-data', id, 'storage.json')
const storage = () => (existsSync(storageFile) ? JSON.parse(readFileSync(storageFile, 'utf8')) : {})

async function main() {
  await app.whenReady()
  // большая панель создаётся при первом открытии
  const popup = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/popup/index.html')), 'Missing popup')
  await waitFor(() => !popup.webContents.isLoading(), 'Popup did not load')
  await popup.webContents.executeJavaScript("window.deepe.openPanel('chat')")
  const panel = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/panel/index.html')), 'Missing panel')
  await waitFor(() => !panel.webContents.isLoading(), 'Panel did not load')
  const evaluate = (code) => panel.webContents.executeJavaScript(code).catch(err => { throw new Error('evaluate failed: ' + code.slice(0, 120) + ' :: ' + err.message) })

  const report = await waitFor(() => storage().report, 'Plugin never reported')
  assert.equal(report.api, 2)
  assert.equal(report.trust, 'local')
  assert.deepEqual(report.permissions, ['tools'])
  assert.equal(report.require, 'blocked', 'require() must not work in the sandbox')
  assert.equal(report.process, 'undefined', 'process must not exist in the sandbox')
  assert.equal(report.ipc, 'undefined', 'ipcRenderer must not leak into the sandbox')
  assert.deepEqual(report.bridgeKeys, ['error', 'failed', 'host', 'onAbort', 'onStop', 'ready'])
  assert.equal(report.fetch, 'blocked', 'network must be blocked without the network permission')
  assert.match(report.chatRead, /не выдано разрешение «Читать чат»/)
  assert.match(report.screen, /не выдано разрешение «Снимок экрана»/)
  assert.equal(report.count, 7)
  assert.equal(report.countAfter, 9)

  const list = await evaluate('window.deepe.pluginsList()')
  const info = list.installed.find(p => p.id === id)
  assert.ok(info, 'plugin listed')
  assert.equal(info.error, '')
  assert.equal(info.trust, 'local')
  assert.deepEqual(info.permissions.map(p => [p.id, p.granted]), [['tools', true], ['chat.read', false], ['network', false]])

  const ui = await evaluate('window.deepe.pluginsUi()')
  const tab = ui.tabs.find(t => t.pluginId === id)
  assert.ok(tab, 'declarative tab from the sandbox')
  assert.equal(tab.controls[1].value, 'clicks=0')
  const pressed = await evaluate(`window.deepe.pluginsUiCall(${JSON.stringify(id)}, ${JSON.stringify(tab.controls[0].id)}, 'run')`)
  assert.deepEqual(pressed, { ok: true, value: 'pressed 1' })
  const ui2 = await evaluate('window.deepe.pluginsUi()')
  assert.equal(ui2.tabs.find(t => t.pluginId === id).controls[1].value, 'clicks=1')
  const view = ui.views.find(v => v.pluginId === id)
  assert.equal(view.url, 'deepe-plugin://sample.sandbox/views/main.html')
  const pong = await evaluate(`window.deepe.pluginsViewCall(${JSON.stringify(id)}, 'main', 'ping', { n: 1 })`)
  assert.deepEqual(pong, { ok: true, data: { pong: { n: 1 }, view: 'main' } })

  // вкладка с HTML-окном: фрейм в песочнице, вызовы доходят до плагина, сообщения плагина: до окна
  const tabView = 'pluginview:' + id + ':main'
  await waitFor(() => evaluate(`Boolean(document.querySelector('.tab[data-view="${tabView}"]'))`), 'view tab button missing')
  await evaluate(`document.querySelector('.tab[data-view="${tabView}"]').click()`)
  const frameAttrs = await waitFor(() => evaluate(`(() => { const f = document.querySelector('iframe.plugin-frame'); return f && [f.getAttribute('sandbox'), f.src] })()`), 'frame missing')
  assert.deepEqual(frameAttrs, ['allow-scripts allow-forms', 'deepe-plugin://sample.sandbox/views/main.html'])
  const first = await waitFor(() => storage().viewFirst, 'view never called the plugin')
  assert.deepEqual(first.pong, { pong: { n: 2 }, view: 'main' })
  assert.deepEqual(first.info, { plugin: id, view: 'main', slot: 'tab' })
  assert.equal(first.inline, 'undefined', 'inline scripts must be blocked by CSP')
  assert.equal(first.parent, 'blocked', 'frame must not reach the Deepe window')
  assert.match(first.denied, /nope/)
  const viewMessage = await waitFor(() => storage().viewMessage, 'plugin message never reached the view')
  assert.deepEqual(viewMessage.msg, { hello: 1 })
  assert.equal(viewMessage.theme, 'dark')

  // файл окна отдаётся с CSP, служебный путь закрыт, выход из папки плагина невозможен
  const fetched = await evaluate(`fetch('deepe-plugin://sample.sandbox/views/main.html').then(r => [r.status, r.headers.get('content-security-policy')])`)
  assert.equal(fetched[0], 200)
  assert.match(fetched[1], /connect-src 'self' deepe-plugin:\/\/sample\.sandbox;/)
  const escape = await evaluate(`fetch('deepe-plugin://sample.sandbox/..%2f..%2fsettings.json').then(r => r.status)`)
  assert.equal(escape, 404)

  // скин: вариант настройки «Скин», rig.json и картинки скина доступны окну персонажа
  const skin = list.skins.find(x => x.value === skinId + ':night')
  assert.ok(skin, 'skin listed')
  assert.equal(skin.base, 'deepe-plugin://example.night/skins/night/')
  const settings = await evaluate('window.deepe.getSettings()')
  const skinField = settings.sections.flatMap(x => x.fields).find(f => f.key === 'character.skin')
  assert.ok(skinField.options.some(o => o.value === skinId + ':night'), 'skin option in settings')
  const chibi = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/chibi/index.html'))
  assert.ok(chibi, 'chibi window')
  const skinRig = await chibi.webContents.executeJavaScript(`fetch(${JSON.stringify(skin.base + 'rig.json')}).then(r => r.json()).then(r => r.poses.sleep.src)`)
  assert.equal(skinRig, 'sleep.webp')
  const imageOk = await chibi.webContents.executeJavaScript(`new Promise(res => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i.width); i.onerror = () => res(0); i.src = ${JSON.stringify(skin.base + 'sleep.webp')} })`)
  assert.ok(imageOk > 0, 'skin image loads with CORS for WebGL')
  const saved = await evaluate(`window.deepe.setSetting('character.skin', ${JSON.stringify(skinId + ':night')})`)
  assert.equal(saved.values['character.skin'], skinId + ':night')
  // плеер есть только при WebGL2: тогда окно перезагружается и плеер берёт позу сна из скина
  // WebGL2 без видеокарты: electron --ignore-gpu-blocklist --enable-unsafe-swiftshader --use-angle=swiftshader
  const hasWebGL = await chibi.webContents.executeJavaScript(`Boolean(document.createElement('canvas').getContext('webgl2'))`).catch(() => false)
  if (hasWebGL) {
    const src = await waitFor(() => chibi.webContents.executeJavaScript('window.__deepeMascot && window.__deepeMascot.rig.poses.sleep.src').catch(() => ''), 'skin not applied',)
    assert.equal(src, skin.base + 'sleep.webp')
  } else {
    console.log('note: no WebGL2 in this environment, skin rendering not checked')
  }
  // выключить плагин скина: значение настройки сохраняется до его включения
  const skinOff = await evaluate(`window.deepe.pluginsSetEnabled(${JSON.stringify(skinId)}, false)`)
  assert.ok(skinOff.ok, skinOff.error)
  const afterOff = await evaluate('window.deepe.getSettings()')
  assert.equal(afterOff.values['character.skin'], skinId + ':night', 'skin choice kept while plugin is off')
  assert.ok(!afterOff.sections.flatMap(x => x.fields).find(f => f.key === 'character.skin').options.some(o => o.value === skinId + ':night'))

  // окно согласия: низкий риск отмечен, высокий нет, «только для официальных» недоступно
  await evaluate(`document.querySelector('.tab[data-view="plugins"]').click()`)
  await waitFor(() => evaluate(`[...document.querySelectorAll('.pl-toolbar .tool-btn')].some(b => b.textContent.includes('из файла'))`), 'plugins tab')
  await evaluate(`[...document.querySelectorAll('.pl-toolbar .tool-btn')].find(b => b.textContent.includes('из файла')).click()`)
  const consent = await waitFor(() => evaluate(`(() => {
    const d = document.querySelector('body > .pl-overlay .pl-dialog')
    if (!d) return null
    return { title: d.querySelector('.pl-name').textContent, perms: [...d.querySelectorAll('.pl-perm')].map(r => [r.textContent.slice(0, 20), r.querySelector('input').checked, r.querySelector('input').disabled]) }
  })()`), 'consent dialog did not open')
  assert.equal(consent.title, 'Установить «Consent smoke»?')
  assert.deepEqual(consent.perms.map(p => p.slice(1)), [[true, false], [false, false], [false, true], [false, true]])
  await evaluate(`(() => { const inputs = document.querySelectorAll('body > .pl-overlay .pl-perm input'); inputs[1].click(); inputs[2].click() })()`)
  await evaluate(`[...document.querySelectorAll('body > .pl-overlay .tool-btn')].find(b => b.textContent === 'Установить').click()`)
  const consentStorage = join(profile, 'plugin-data', 'sample.consent', 'storage.json')
  const consentPerms = await waitFor(() => existsSync(consentStorage) && JSON.parse(readFileSync(consentStorage, 'utf8')).perms, 'consent plugin did not start')
  assert.deepEqual(consentPerms, ['screen', 'tools'], 'granted exactly what was ticked; immersion and remote are official-only')
  assert.match(JSON.parse(readFileSync(consentStorage, 'utf8')).remote, /Удалённое подключение/, 'a local plugin cannot call the phone channels')
  // плагин пишет хранилище при запуске, а установка ещё идёт: менеджер выполняет одну операцию за раз
  await waitFor(() => evaluate('window.deepe.pluginsList().then((l) => !l.busy)'), 'consent install never finished')

  // выдать разрешение: плагин перезапускается и видит его
  const granted = await evaluate(`window.deepe.pluginsSetPermission(${JSON.stringify(id)}, 'chat.read', true)`)
  assert.ok(granted.ok, granted.error)
  await waitFor(() => storage().stopped === true, 'deactivate did not run on restart')
  await waitFor(() => storage().report && storage().report.chatRead === 'ok', 'chat.read did not apply after grant')

  // выключить: окно песочницы закрыто, инструменты и вкладки сняты
  const before = BrowserWindow.getAllWindows().length
  const off = await evaluate(`window.deepe.pluginsSetEnabled(${JSON.stringify(id)}, false)`)
  assert.ok(off.ok, off.error)
  assert.equal(BrowserWindow.getAllWindows().length, before - 1, 'sandbox window must close')
  const ui3 = await evaluate('window.deepe.pluginsUi()')
  assert.ok(!ui3.tabs.some(t => t.pluginId === id) && !ui3.views.some(v => v.pluginId === id), 'ui removed')
}

main().then(() => {
  console.log('PASS: plugin sandbox')
  app.quit()
}, error => {
  console.error(error)
  app.exit(1)
})
