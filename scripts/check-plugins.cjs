// Integration tests for the real plugin manager (API 2). Only Electron and host services are replaced.
// Local plugins run in a sandboxed window and are covered by scripts/check-plugin-sandbox.cjs;
// here plugins are installed as official, so their code runs in this process.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const Module = require('node:module')
const ts = require('typescript')
const JSZip = require('jszip')
const { buildPlugin, zip } = require('./build-plugins.cjs')
const root = path.resolve(__dirname, '..')

/** Пути архива, чьи байты отличаются от свежей сборки (или есть только с одной стороны). */
async function changedFiles(bytes, files) {
  const packed = await JSZip.loadAsync(bytes)
  const names = new Set([...files.keys(), ...Object.keys(packed.files).filter(name => !packed.files[name].dir)])
  const out = []
  for (const name of [...names].sort()) {
    const old = packed.file(name)
    const now = files.get(name)
    if (!old || !now || !Buffer.from(await old.async('uint8array')).equals(now)) out.push(name)
  }
  return out
}

test('plugin manager', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'deepe-plugins-'))
  const profile = path.join(tmp, 'profile')
  const realLoad = Module._load
  const appVersion = require('../package.json').version
  const realFetch = global.fetch
  const tsLoader = require.extensions['.ts']
  const noop = () => {}
  const electron = {
    app: { getAppPath: () => root, getPath: () => profile, getVersion: () => appVersion, isPackaged: false },
    shell: { openPath: async () => '', openExternal: async () => {} },
    // «Удалённое подключение»: без сервера и ключей плагин только ждёт настройки
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => { throw new Error('no safeStorage') }, decryptString: () => { throw new Error('no safeStorage') } },
    powerMonitor: { on: noop, off: noop, removeListener: noop, isOnBatteryPower: () => false },
    powerSaveBlocker: { start: () => 1, stop: noop, isStarted: () => false },
    clipboard: { writeText: noop },
    Notification: class { show() {} static isSupported() { return false } },
    ipcMain: { on: noop, handle: noop, removeHandler: noop, removeAllListeners: noop },
    session: { fromPartition: () => { throw new Error('no sandbox in node tests') }, defaultSession: {} },
    protocol: { handle: noop },
    BrowserWindow: class { constructor() { throw new Error('no sandbox in node tests') } }
  }
  Module._load = function (id, ...args) { return id === 'electron' ? electron : realLoad.call(this, id, ...args) }
  require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(require('node:fs').readFileSync(file, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)

  const manager = require('../src/main/plugins/index.ts')
  const { animationCss } = require('../src/main/plugins/host.ts')
  const abilities = require('../src/shared/abilities.ts')
  const animations = require('../src/shared/animations.ts')
  const { compareVersions } = require('../src/shared/plugins.ts')
  let intercept = null
  let url = ''
  let mode = false
  let armed = false
  let extended = null
  await manager.initPlugins({
    getSetting: () => url,
    setSetting: noop,
    setUserInterceptor: fn => { intercept = fn },
    turnDelegate: on => { armed = on },
    immersionConfig: () => ({ enabled: mode, profiles: [] }),
    immersionSetEnabled: async enabled => { mode = enabled; return { enabled, profiles: [] } },
    immersionRecover: () => 0,
    extendedArm: config => { extended = config; return true },
    extendedDisarm: () => { extended = null },
    extendedConfigure: config => { extended = config },
    abilityRegister: abilities.registerPluginAbility,
    abilityUnregister: abilities.unregisterPluginAbility,
    chibiAnimAdd: animations.registerPluginAnimation,
    chibiAnimRemove: animations.unregisterPluginAnimation,
    moodRegister: animations.registerPluginMood,
    moodUnregister: animations.unregisterPluginMood,
    capture: async () => ({ data: Buffer.from('png'), mime: 'image/png' }),
    send: () => true,
    canAsk: () => false
  })
  t.after(async () => {
    await manager.stopPlugins()
    global.fetch = realFetch
    Module._load = realLoad
    if (tsLoader) require.extensions['.ts'] = tsLoader
    else delete require.extensions['.ts']
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const id = 'sample.lifecycle'
  const src = path.join(tmp, 'source')
  const get = () => manager.pluginsView().installed.find(p => p.id === id)
  const catalog = manager.pluginsView().catalog
  const install = async () => { const result = await manager.installFromPath(src, { trust: 'official' }); assert.equal(result.ok, true, result.error) }
  const manifest = {
    id, name: 'Sample', api: 2, version: '1.0.0',
    permissions: ['app.control', 'chat.intercept', 'tools'],
    settings: [{ key: 'count', type: 'number', label: 'Count', default: 0 }]
  }
  await fs.mkdir(src)
  await fs.writeFile(path.join(src, 'manifest.json'), JSON.stringify(manifest))
  const code = [
    "module.exports = async host => {",
    "  const version = require('./value');",
    "  await host.app.register({ name: 'sample_action', title: 'Sample', description: 'Test action' }, () => version);",
    "  await host.chibi.addAnimation({ name: 'sample-wave', kind: 'reaction', ru: 'Взмах', css: '.pafx-sample-wave { opacity: .8 }' });",
    "  await host.moods.register({ name: 'sample-mood', ru: 'Настроение', reaction: 'sample-wave' });",
    "  await host.chat.intercept(async () => version);",
    "  await host.tools.register({ name: 'sample_version', description: 'version', parameters: { type: 'object' } }, () => version);",
    "  await host.tools.register({ name: 'sample_screen', description: 'screen', parameters: { type: 'object' } }, () => host.screen.capture().then(() => 'ok', e => e.message));",
    "  await host.tools.register({ name: 'sample_store', description: 'store', parameters: { type: 'object' } }, async a => { await host.storage.set('k', a.v ?? null); return JSON.stringify(await host.storage.get('k')) });",
    "  for (const kind of ['widget','settingsSection','panelTab'])",
    "    await host.ui[kind]({ id: 'same', title: kind, controls: [{ kind: 'button', label: kind, run: () => kind }] });",
    "}"
  ].join('\n')
  await fs.writeFile(path.join(src, 'index.js'), code)
  await fs.writeFile(path.join(src, 'value.js'), "module.exports = 'first'")

  await t.test('catalog packages are built from the current sources and activate offline', async () => {
    assert.equal(catalog.length, 5)
    // устаревшие пакеты проверяются в конце: остальные шаги выключают «Погружение», иначе падают следующие тесты
    const stale = []
    for (const entry of catalog) {
      const bytes = await fs.readFile(path.join(root, 'plugins/packages', entry.id + '-' + entry.version + '.zip'))
      assert.equal(createHash('sha256').update(bytes).digest('base64'), entry.sha256)
      // пересборка исходников даёт тот же архив: пакеты не устарели относительно plugins/src
      const built = await buildPlugin(path.join(root, 'plugins/src', entry.id))
      if (createHash('sha256').update(await zip(built.files)).digest('base64') !== entry.sha256) {
        stale.push(`${entry.id}: ${(await changedFiles(bytes, built.files)).join(', ') || 'same files, other zip'}`)
      }
      const packed = JSON.parse(await (await JSZip.loadAsync(bytes)).file('manifest.json').async('string'))
      assert.equal(packed.api, 2)
      assert.deepEqual(entry.permissions, packed.permissions)
      const r = await manager.installFromCatalog(entry.id)
      assert.ok(r.ok, r.error)
    }
    for (const entry of catalog) {
      const info = manager.pluginsView().installed.find(p => p.id === entry.id)
      assert.equal(info.trust, 'official')
      assert.equal(info.error, '', `${entry.id}: ${info.error}`)
      assert.ok(info.permissions.every(p => p.granted), 'official plugins get every permission they declare')
    }
    assert.equal(manager.pluginTools().filter(t => t.name.startsWith('window_')).length, 5)
    assert.ok(manager.pluginTools().some(t => t.name === 'curiosity'))
    assert.match(await manager.pluginRunTool('curiosity', { action: 'add', text: 'Что читаешь?' }), /Добавила/)
    assert.equal(armed, true, 'immersion plugin owns the chat turn while enabled')
    await manager.setPluginEnabled('deepe.immersion', false)
    assert.equal(armed, false)
    // «Расширенные возможности»: движок получает настройки плагина, их изменения и выключение
    assert.equal(extended?.memory, true, 'extended engine is armed with the plugin settings')
    assert.equal(extended?.memoryLimit, 2500)
    await manager.setPluginSetting('deepe.extended', 'selfCheck', 'tools')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(extended?.selfCheck, 'tools', 'settings changes reach the engine')
    await manager.setPluginEnabled('deepe.extended', false)
    assert.equal(extended, null, 'disabling the plugin disarms the engine')
    assert.deepEqual(stale, [], 'run pnpm plugins:build; the files listed differ from the package')
  })
  await t.test('an api 1 plugin is refused with a hint', async () => {
    const old = path.join(tmp, 'old')
    await fs.mkdir(old)
    await fs.writeFile(path.join(old, 'manifest.json'), JSON.stringify({ ...manifest, id: 'sample.old', api: 1 }))
    const r = await manager.installFromPath(old)
    assert.equal(r.ok, false)
    assert.match(r.error, /API 1/)
  })
  await t.test('widget, settings section and panel tab dispatch independently', async () => {
    await install()
    const ui = await manager.pluginsUiView()
    for (const [group, kind] of [['widgets', 'widget'], ['sections', 'settingsSection'], ['tabs', 'panelTab']]) {
      const block = ui[group].find(x => x.pluginId === id)
      assert.equal((await manager.pluginUiCall(id, block.controls[0].id, 'run')).value, kind)
    }
    assert.ok(get().hasSettingsSection)
    assert.equal(await intercept({ text: 'test', signal: new AbortController().signal }), 'first')
  })
  await t.test('a permission missing from the manifest is refused even for an official plugin', async () => {
    assert.match(await manager.pluginRunTool('sample_screen', {}), /не выдано разрешение «Снимок экрана»/)
  })
  await t.test('plugin storage keeps JSON values', async () => {
    assert.equal(await manager.pluginRunTool('sample_store', { v: { a: [1, 2] } }), '{"a":[1,2]}')
    const stored = JSON.parse(await fs.readFile(path.join(profile, 'plugin-data', id, 'storage.json'), 'utf8'))
    assert.deepEqual(stored.k, { a: [1, 2] })
  })
  await t.test('registered actions, moods and animations reach the application registries', async () => {
    assert.equal(await abilities.runAbility('sample_action', {}, 'agent'), 'first')
    assert.ok(abilities.appControlParameters().properties.action.enum.includes('sample_action'))
    assert.equal(animations.moodToReaction('sample-mood'), 'sample-wave')
    assert.equal(animations.buildShowcase(['sample-wave']).items[0].kind, 'reaction')
  })
  await t.test('contributions without code: moods, animations and skins from the examples', async () => {
    for (const example of ['example.moods', 'example.night']) {
      const r = await manager.installFromPath(path.join(root, 'plugins/examples', example))
      assert.ok(r.ok, r.error)
    }
    assert.equal(animations.moodToReaction('inlove'), 'hearts-rain')
    const skin = manager.skinOptions().find(s => s.value === 'example.night:night')
    assert.equal(skin.base, 'deepe-plugin://example.night/skins/night/')
    assert.equal(skin.preview, 'deepe-plugin://example.night/preview.webp')
    assert.ok((await manager.setPluginEnabled('example.night', false)).ok)
    assert.equal(manager.skinOptions().length, 0)
  })
  await t.test('animation CSS of a local plugin cannot reach the network', () => {
    const local = { trust: 'local', granted: new Set(), manifest: { id: 'Sample.Css' } }
    assert.equal(animationCss(local, '.pafx-a { background: url("https://evil.example/x.png") }'), '.pafx-a { background: url(about:invalid) }')
    assert.equal(animationCss(local, '.pafx-a { background: url(deepe-plugin://sample.css/a.png) }'), '.pafx-a { background: url(deepe-plugin://sample.css/a.png) }')
    assert.equal(animationCss(local, '.pafx-a { background: url(data:image/png;base64,AA==) }'), '.pafx-a { background: url(data:image/png;base64,AA==) }')
    assert.equal(animationCss(local, '@import "https://evil.example/a.css";'), null)
    assert.equal(animationCss(local, '.pafx-a { background: u\\72l(https://evil.example) }'), null)
    assert.equal(animationCss({ ...local, granted: new Set(['network']) }, '@import "https://ok.example/a.css";'), '@import "https://ok.example/a.css";')
  })
  await t.test('version comparisons distinguish prereleases, stable releases and build metadata', () => {
    assert.equal(compareVersions('1.2', '1.2.0'), 0)
    assert.equal(compareVersions('1.2.0-beta.2', '1.2.0-beta.11'), -1)
    assert.equal(compareVersions('1.2.0', '1.2.0-beta.11'), 1)
    assert.equal(compareVersions('1.2.0+windows', '1.2.0'), 0)
  })
  await t.test('updating reloads child CommonJS modules and preserves settings', async () => {
    manager.setPluginSetting(id, 'count', 42)
    await fs.writeFile(path.join(src, 'value.js'), "module.exports = 'second'")
    await install()
    assert.equal(await manager.pluginRunTool('sample_version', {}), 'second')
    assert.equal(get().settings.values.count, 42)
  })
  await t.test('failed activation restores the previous files, tools, settings and chat handler', async () => {
    await fs.writeFile(path.join(src, 'index.js'), "module.exports = async h => { await h.chat.intercept(async () => 'unused'); throw Error('activation failed') }")
    assert.equal((await manager.installFromPath(src, { trust: 'official' })).ok, false)
    assert.equal(await manager.pluginRunTool('sample_version', {}), 'second')
    assert.equal(await intercept({ text: 'test', signal: new AbortController().signal }), 'second')
    assert.equal(get().settings.values.count, 42)
  })
  await t.test('disable releases the interceptor and removes controls and tools', async () => {
    assert.ok((await manager.setPluginEnabled(id, false)).ok)
    assert.equal(intercept, null)
    assert.equal(abilities.abilityByName('sample_action'), undefined)
    assert.equal(animations.moodToReaction('sample-mood'), null)
    assert.equal(animations.buildShowcase(['sample-wave']).items.length, 0)
    assert.equal(await manager.pluginRunTool('sample_version', {}), null)
    assert.equal((await manager.pluginsUiView()).tabs.some(t => t.pluginId === id), false)
  })
  await t.test('catalog refresh replaces old entries, enforces archive identity, and handles an empty URL', async () => {
    url = 'https://catalog.invalid/catalog.json'
    const first = catalog[0]
    const bytes = await fs.readFile(path.join(root, 'plugins/packages', first.id + '-' + first.version + '.zip'))
    const entry = { ...first, id: 'sample.catalog', url: 'https://catalog.invalid/package.zip', permissions: ['tools', 'root.access'] }
    let rows = [entry]
    global.fetch = async address => String(address) === url ? Response.json({ plugins: rows }) : new Response(bytes)
    const refreshed = await manager.refreshPluginCatalog()
    const listed = refreshed.catalog.find(x => x.id === entry.id)
    assert.deepEqual(listed.permissions, ['tools'], 'unknown permissions are dropped from catalog entries')
    assert.equal(listed.trust, 'local', 'a custom catalog installs local plugins')
    const bad = await manager.installFromCatalog(entry.id)
    assert.equal(bad.ok, false)
    assert.match(bad.error, new RegExp(`В архиве ${first.id} v${first.version}, а в каталоге sample\\.catalog v`))
    rows = []
    assert.equal((await manager.refreshPluginCatalog()).catalog.some(x => x.id === entry.id), false)
    url = ''
    assert.deepEqual((await manager.refreshPluginCatalog()).catalog, catalog)
  })
  await t.test('a plugin for a newer Deepe is refused before download, with the real reason', async () => {
    url = 'https://catalog.invalid/catalog.json'
    const first = catalog[0]
    const archive = await JSZip.loadAsync(await fs.readFile(path.join(root, 'plugins/packages', first.id + '-' + first.version + '.zip')))
    const packed = JSON.parse(await archive.file('manifest.json').async('string'))
    archive.file('manifest.json', JSON.stringify({ ...packed, minApp: '9.0.0' }))
    const newer = await archive.generateAsync({ type: 'nodebuffer' })
    const sha256 = createHash('sha256').update(newer).digest('base64')
    const downloads = []
    let rows = []
    global.fetch = async address => {
      if (String(address) === url) return Response.json({ plugins: rows })
      downloads.push(String(address))
      return new Response(newer)
    }
    // каталог знает minApp: карточка помечена, архив не скачивается
    rows = [{ ...first, id: 'sample.newer', url: 'https://catalog.invalid/newer.zip', sha256, minApp: '9.0.0' }]
    assert.equal((await manager.refreshPluginCatalog()).catalog.find(x => x.id === 'sample.newer').needsApp, '9.0.0')
    let r = await manager.installFromCatalog('sample.newer')
    assert.equal(r.ok, false)
    assert.match(r.error, new RegExp(`Нужна Deepe 9\\.0\\.0 \\(установлена ${appVersion.replace(/\./g, '\\.')}\\)`))
    assert.deepEqual(downloads, [])
    // каталог не знает minApp: ошибка из манифеста архива
    rows = [{ ...first, id: 'sample.archive', url: 'https://catalog.invalid/archive.zip', sha256, minApp: undefined }]
    const listed = (await manager.refreshPluginCatalog()).catalog.find(x => x.id === 'sample.archive')
    assert.equal(listed.needsApp, undefined)
    r = await manager.installFromCatalog('sample.archive')
    assert.equal(r.ok, false)
    assert.match(r.error, /Нужна Deepe 9\.0\.0/)
    assert.deepEqual(downloads, ['https://catalog.invalid/archive.zip'])
    // обновление установленного плагина для новой Deepe: кнопки нет, вызов отклонён без скачивания
    rows = [{ ...first, version: '9.9.9', url: 'https://catalog.invalid/update.zip', sha256, minApp: '9.0.0' }]
    const info = (await manager.refreshPluginCatalog()).installed.find(p => p.id === first.id)
    assert.equal(info.hasUpdate, true)
    assert.equal(info.updateNeedsApp, '9.0.0')
    r = await manager.updatePlugin(first.id)
    assert.equal(r.ok, false)
    assert.match(r.error, /Нужна Deepe 9\.0\.0/)
    assert.equal(downloads.length, 1)
    assert.equal(manager.pluginsView().installed.find(p => p.id === first.id).version, first.version)
    rows = []
    url = ''
    assert.deepEqual((await manager.refreshPluginCatalog()).catalog, catalog)
  })
  await t.test('rapid setting changes survive save; uninstall keeps settings on request and drops plugin data', async () => {
    await fs.writeFile(path.join(src, 'index.js'), code)
    for (let i = 0; i < 45; i++) manager.setPluginSetting(id, 'count', i)
    assert.ok((await manager.uninstallPlugin(id, true)).ok)
    const state = JSON.parse(await fs.readFile(path.join(profile, 'plugins/state.json'), 'utf8'))
    assert.equal(state.removed[id].settings.count, 44)
    await install()
    assert.equal(get().settings.values.count, 44)
    assert.ok((await manager.uninstallPlugin(id, false)).ok)
    assert.equal(intercept, null)
    await assert.rejects(fs.access(path.join(profile, 'plugin-data', id)), 'storage removed with the plugin')
  })
  await t.test('plugin settings export and import apply values and enabled state', async () => {
    await install()
    manager.setPluginSetting(id, 'count', 7)
    const exported = manager.pluginSettingsExport()
    assert.equal(exported.entries[id].settings.count, 7)
    assert.equal(exported.entries[id].enabled, true)

    const result = await manager.pluginSettingsImport({
      version: 1,
      entries: {
        [id]: { enabled: false, settings: { count: 9, unknown: 'лишнее' } },
        'future.plugin': { enabled: false, settings: { a: 'b', bad: { no: true } } }
      },
      removed: { 'old.plugin': { settings: { k: 1 } } }
    })
    assert.equal(result.ok, true)
    assert.equal(result.count, 2)
    assert.equal(get().settings.values.count, 9)
    assert.equal(get().enabled, false)
    const state = JSON.parse(await fs.readFile(path.join(profile, 'plugins/state.json'), 'utf8'))
    assert.deepEqual(state.entries['future.plugin'].settings, { a: 'b' })
    assert.equal(state.entries['future.plugin'].enabled, false)
    assert.equal(state.removed['old.plugin'].settings.k, 1)

    const back = await manager.pluginSettingsImport({ version: 1, entries: { [id]: { enabled: true, settings: { count: 4 } } } })
    assert.equal(back.ok, true)
    assert.equal(get().enabled, true)
    assert.equal(get().settings.values.count, 4)
    assert.equal((await manager.pluginSettingsImport({ version: 1, entries: {} })).ok, false)
  })
})
