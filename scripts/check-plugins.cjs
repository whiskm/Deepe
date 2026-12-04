// Integration tests for the real plugin manager. Only Electron and host services are replaced.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const Module = require('node:module')
const ts = require('typescript')
const JSZip = require('jszip')
const root = path.resolve(__dirname, '..')

test('plugin manager', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'deepe-plugins-'))
  const profile = path.join(tmp, 'profile')
  const realLoad = Module._load
  const realFetch = global.fetch
  const tsLoader = require.extensions['.ts']
  const electron = { app: { getAppPath: () => root, getPath: () => profile, getVersion: () => '0.19.0' },
    powerMonitor: { getSystemIdleTime: () => 0 } }
  Module._load = function (id, ...args) { return id === 'electron' ? electron : realLoad.call(this, id, ...args) }
  require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(require('node:fs').readFileSync(file, 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)

  const manager = require('../src/main/plugins.ts')
  const abilities = require('../src/shared/abilities.ts')
  const animations = require('../src/shared/animations.ts')
  const { compareVersions } = require('../src/shared/plugins.ts')
  let intercept = null
  let url = ''
  let mode = false
  await manager.initPlugins({
    getSetting: () => url,
    setUserInterceptor: fn => { intercept = fn },
    turnDelegate: () => {},
    immersionConfig: () => ({ enabled: mode, profiles: [] }),
    immersionSetEnabled: async enabled => { mode = enabled; return { enabled, profiles: [] } },
    abilityRegister: abilities.registerPluginAbility,
    abilityUnregister: abilities.unregisterPluginAbility,
    chibiAnimAdd: animations.registerPluginAnimation,
    chibiAnimRemove: animations.unregisterPluginAnimation,
    moodRegister: animations.registerPluginMood,
    moodUnregister: animations.unregisterPluginMood,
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
  const install = async () => { const result = await manager.installFromPath(src); assert.equal(result.ok, true, result.error) }
  const manifest = { id, name: 'Sample', api: 1, version: '1.0.0', settings: [{ key: 'count', type: 'number', label: 'Count', default: 0 }] }
  await fs.mkdir(src)
  await fs.writeFile(path.join(src, 'manifest.json'), JSON.stringify(manifest))
  const code = [
    "module.exports = host => {",
    "  const version = require('./value');",
    "  host.app.register({ name: 'sample_action', title: 'Sample', description: 'Test action', run: () => version });",
    "  host.chibi.addAnimation({ name: 'sample-wave', kind: 'reaction', ru: 'Взмах', css: '.pafx-sample-wave { opacity: .8 }' });",
    "  host.moods.register({ name: 'sample-mood', ru: 'Настроение', reaction: 'sample-wave' });",
    "  host.chat.intercept(async () => version);",
    "  host.tools.register({ name: 'sample_version', description: 'version', parameters: { type: 'object' } }, () => version);",
    "  for (const kind of ['widget','settingsSection','panelTab'])",
    "    host.ui[kind]({ id: 'same', title: kind, controls: [{ kind: 'button', label: kind, run: () => kind }] });",
    "}"
  ].join('\n')
  await fs.writeFile(path.join(src, 'index.js'), code)
  await fs.writeFile(path.join(src, 'value.js'), "module.exports = 'first'")

  await t.test('three offline catalog packages match the source files and their SHA-256 and activate', async () => {
    assert.equal(catalog.length, 3)
    for (const entry of catalog) {
      const bytes = await fs.readFile(path.join(root, 'plugins/packages', entry.id + '-' + entry.version + '.zip'))
      assert.equal(createHash('sha256').update(bytes).digest('base64'), entry.sha256)
      const zip = await JSZip.loadAsync(bytes)
      const dir = path.join(root, 'plugins/src', entry.id)
      for (const file of await fs.readdir(dir)) assert.deepEqual(await zip.file(file).async('nodebuffer'), await fs.readFile(path.join(dir, file)))
      const r = await manager.installFromCatalog(entry.id)
      assert.ok(r.ok, r.error)
    }
    assert.equal(manager.pluginTools().filter(t => t.name.startsWith('window_')).length, 4)
    assert.ok(manager.pluginTools().some(t => t.name === 'curiosity'))
    await manager.setPluginEnabled('deepe.immersion', false)
  })
  await t.test('widget, settings section and panel tab dispatch independently', async () => {
    await install()
    const ui = manager.pluginsUiView()
    for (const [group, kind] of [['widgets', 'widget'], ['sections', 'settingsSection'], ['tabs', 'panelTab']]) {
      const block = ui[group].find(x => x.pluginId === id)
      assert.equal((await manager.pluginUiCall(id, block.controls[0].id, 'run')).value, kind)
    }
    assert.ok(get().hasSettingsSection)
    assert.equal(await intercept({ text: 'test', signal: new AbortController().signal }), 'first')
  })
  await t.test('registered actions, moods and animations reach the application registries', async () => {
    assert.equal(await abilities.runAbility('sample_action', {}, 'agent'), 'first')
    assert.ok(abilities.appControlParameters().properties.action.enum.includes('sample_action'))
    assert.equal(animations.moodToReaction('sample-mood'), 'sample-wave')
    assert.equal(animations.buildShowcase(['sample-wave']).items[0].kind, 'reaction')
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
    await fs.writeFile(path.join(src, 'index.js'), "module.exports = h => { h.chat.intercept(async () => 'unused'); throw Error('activation failed') }")
    assert.equal((await manager.installFromPath(src)).ok, false)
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
    assert.equal(manager.pluginsUiView().tabs.some(t => t.pluginId === id), false)
  })
  await t.test('catalog refresh replaces old entries, enforces archive identity, and handles an empty URL', async () => {
    url = 'https://catalog.invalid/catalog.json'
    const first = catalog[0]
    const bytes = await fs.readFile(path.join(root, 'plugins/packages', first.id + '-' + first.version + '.zip'))
    const entry = { ...first, id: 'sample.catalog', url: 'https://catalog.invalid/package.zip' }
    let rows = [entry]
    global.fetch = async address => String(address) === url ? Response.json({ plugins: rows }) : new Response(bytes)
    await manager.refreshPluginCatalog()
    const bad = await manager.installFromCatalog(entry.id)
    assert.equal(bad.ok, false)
    assert.match(bad.error, /ID|версия/)
    rows = []
    assert.equal((await manager.refreshPluginCatalog()).catalog.some(x => x.id === entry.id), false)
    url = ''
    assert.deepEqual((await manager.refreshPluginCatalog()).catalog, catalog)
  })
  await t.test('rapid setting changes survive save; uninstall + reinstall restores retained settings', async () => {
    await fs.writeFile(path.join(src, 'index.js'), code)
    for (let i = 0; i < 45; i++) manager.setPluginSetting(id, 'count', i)
    assert.ok((await manager.uninstallPlugin(id, true)).ok)
    const state = JSON.parse(await fs.readFile(path.join(profile, 'plugins/state.json'), 'utf8'))
    assert.equal(state.removed[id].settings.count, 44)
    await install()
    assert.equal(get().settings.values.count, 44)
    assert.ok((await manager.uninstallPlugin(id, false)).ok)
    assert.equal(intercept, null)
  })
})
