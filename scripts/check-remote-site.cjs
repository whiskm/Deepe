// Run after building, with: xvfb-run -a pnpm exec electron --no-sandbox scripts/check-remote-site.cjs
// Сайт «Удалённого подключения» (этап 4) в Chromium через Playwright с эмуляцией iPhone 15 и Pixel 8
// против `wrangler dev` и настоящей Deepe в этом же процессе Electron.
// Привязка через сайт и окно «Новое устройство», панель во фрейме, чат, HTML-окно плагина,
// скачивание и выгрузка файлов, блокировка и сон ПК, два телефона сразу, ширина 320 px,
// уведомления через заглушку сервиса (этап 5), отключение устройства на ПК и «Выйти» на телефоне.
// DEEPE_SHOTS=<папка>: снимки экранов телефонов. Заглушка DeepSeek работает в этом же процессе.
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { generateKeyPairSync, pbkdf2Sync, randomBytes } = require('node:crypto')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const { pathToFileURL } = require('node:url')
const { dirname, join, resolve } = require('node:path')
const { app, BrowserWindow, powerMonitor } = require('electron')
const { chromium, devices } = require('playwright')

const root = resolve(__dirname, '..')
const pluginSrc = join(root, 'plugins', 'src', 'deepe.remote')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-remote-site-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8804
const SERVER_PORT = 8805
const PUSH_PORT = 8806
const ID = 'deepe.remote'
const VIEWS_ID = 'test.views'
const PASSWORD = 'пароль-для-проверки'
const SHOTS = process.env.DEEPE_SHOTS || ''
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
const mockRequests = () => existsSync(mockLog) ? readFileSync(mockLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.messages) : []
const storageFile = join(profile, 'plugin-data', ID, 'storage.json')
const pluginState = () => JSON.parse(JSON.parse(readFileSync(storageFile, 'utf8')).state)

let wrangler = null
let wranglerLog = ''
let browser = null
/** открытые телефоны: при ошибке видно, что было на экране */
const phones = []
const base = `http://127.0.0.1:${SERVER_PORT}`

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

// ─── подготовка: плагины в профиле, ключи ПК ─────────────────────────────────

const plain = text => 'plain:' + Buffer.from(text, 'utf8').toString('base64')

/** Ключ P-256: открытый как 65 байт без сжатия, закрытый как PKCS#8, оба в base64url (как shared/crypto.ts). */
function pcKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
  return { pub: raw.toString('base64url'), priv: plain(privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')) }
}

/** Плагин с HTML-окном во вкладке панели: свой скрипт, стиль с url() и картинка. */
function viewsPlugin() {
  const dir = join(profile, 'plugins', VIEWS_ID)
  mkdirSync(join(dir, 'views'), { recursive: true })
  mkdirSync(join(dir, 'img'), { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    api: 2, id: VIEWS_ID, name: 'Окна (проба)', version: '1.0.0', main: 'index.js', minApp: '0.21.0', permissions: [],
    contributes: { views: [{ id: 'tab', title: 'Проба', slot: 'tab', html: 'views/tab.html' }] }
  }))
  writeFileSync(join(dir, 'index.js'), 'module.exports = async (host) => { host.ui.handle("ping", (data) => ({ pong: data.n + 1 })) }\n')
  writeFileSync(join(dir, 'views', 'tab.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/__deepe__/view.css"><link rel="stylesheet" href="style.css"><script src="/__deepe__/view.js"></script></head><body><p id="t">окно</p><img id="i" src="../img/dot.svg" alt=""><script src="tab.js"></script></body></html>')
  writeFileSync(join(dir, 'views', 'style.css'), '#t { color: rgb(1, 2, 3); } body { background: url("../img/dot.svg") no-repeat right top; }')
  writeFileSync(join(dir, 'views', 'tab.js'), 'deepe.call("ping", { n: 1 }).then((r) => { document.getElementById("t").textContent = "ответ " + r.pong })')
  writeFileSync(join(dir, 'img', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle cx="4" cy="4" r="4" fill="#8b5cf6"/></svg>')
}

/** Синхронно, до готовности Electron: ядро регистрирует свои схемы до события ready. */
function prepare() {
  const dir = join(profile, 'plugins', ID)
  const build = spawnSync(process.env.npm_node_execpath || 'node', ['-e', `
    const { buildPlugin } = require(${JSON.stringify(join(__dirname, 'build-plugins.cjs'))})
    const fs = require('node:fs'), path = require('node:path')
    buildPlugin(${JSON.stringify(pluginSrc)}).then(({ files }) => {
      for (const [rel, bytes] of files) {
        fs.mkdirSync(path.dirname(path.join(${JSON.stringify(dir)}, rel)), { recursive: true })
        fs.writeFileSync(path.join(${JSON.stringify(dir)}, rel), bytes)
      }
    })`], { cwd: root, encoding: 'utf8' })
  assert.equal(build.status, 0, build.stderr)
  viewsPlugin()
  const entry = { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 }
  writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({ version: 1, entries: { [ID]: entry, [VIEWS_ID]: entry } }))
  const sign = pcKey()
  const ecdh = pcKey()
  const salt = randomBytes(16)
  const state = {
    version: 1,
    keys: { sign, ecdh },
    // в проверке 1000 итераций вместо 600 000
    password: { salt: salt.toString('base64url'), hash: pbkdf2Sync(PASSWORD, salt, 1000, 32, 'sha256').toString('base64url'), iterations: 1000 },
    server: null,
    token: null,
    devices: [],
    journal: [],
    failures: [],
    foldersAsked: false
  }
  mkdirSync(dirname(storageFile), { recursive: true })
  writeFileSync(storageFile, JSON.stringify({ state: JSON.stringify(state) }))
  process.env.DEEPE_REMOTE_URL = base
  process.env.DEEPE_PUSH_STUB = `http://127.0.0.1:${PUSH_PORT}/push`
  const version = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version
  return { pc: { signKey: sign.pub, ecdhKey: ecdh.pub }, version }
}

/** worker.js с сайтом собрал build.mjs в prepare: wrangler dev отдаёт его как есть. */
async function startServer(pc, version) {
  const inspector = await freePort()
  const node = process.env.npm_node_execpath || 'node'
  const bin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  wrangler = spawn(node, [bin, 'dev', '--config', 'wrangler.jsonc', '--ip', '127.0.0.1', '--port', String(SERVER_PORT), '--inspector-port', String(inspector),
    '--persist-to', join(profile, 'wrangler'), '--var', `PC_KEYS:${JSON.stringify({ sign: pc.signKey, ecdh: pc.ecdhKey })}`, '--var', `DEEPE_REMOTE_VERSION:${version}`],
  { cwd: join(pluginSrc, 'server'), env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] })
  wrangler.stdout.on('data', c => (wranglerLog += c))
  wrangler.stderr.on('data', c => (wranglerLog += c))
  await waitFor(() => fetch(base + '/api/health').then(r => r.ok), 'wrangler dev did not start', 60000)
}

function stopWrangler() {
  if (wrangler && wrangler.exitCode === null) wrangler.kill('SIGINT')
}

const pcOnline = () => fetch(base + '/api/pair/info').then(r => r.json()).then(b => b.pcOnline)

// ─── телефон в Chromium ──────────────────────────────────────────────────────

async function phone(device, fakePush = null) {
  const context = await browser.newContext({ ...devices[device], acceptDownloads: true, serviceWorkers: 'allow' })
  if (fakePush) await context.addInitScript(installFakePush, fakePush)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(String(err)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('dialog', d => void d.accept())
  await page.goto(base + '/')
  const p = { device, context, page, errors }
  phones.push(p)
  return p
}

async function shot(page, name) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

const panelFrame = page => page.frames().find(f => /\/pc\/[0-9a-f]+\/panel\/index\.html$/.test(f.url()))
const statusText = page => page.locator('#status').textContent()

async function status(page, want, ms = 20000) {
  return waitFor(async () => {
    const text = await statusText(page)
    return (typeof want === 'string' ? text === want : want.test(text)) ? text : null
  }, `status did not become ${want}: ${await statusText(page).catch(() => '?')}`, ms)
}

/** Панель загружена во фрейм и мост телефона поставлен. */
async function panelReady(page) {
  const frame = await waitFor(() => panelFrame(page), 'the panel frame did not appear', 30000)
  await frame.waitForFunction(() => document.documentElement.dataset.remote === 'phone' && !!document.querySelector('.composer textarea'), null, { timeout: 30000 })
  return frame
}

async function pairWindow() {
  const win = await waitFor(() => byUrl('plugin-window'), 'pair window did not open')
  const js = code => win.webContents.mainFrame.frames[0].executeJavaScript(code)
  await waitFor(() => js(`!!document.getElementById('code')`), 'pair window did not show the request')
  return js
}

/** Привязка через сайт: пароль, код на телефоне, тот же код в окне «Новое устройство» на ПК. */
async function pair(p, name) {
  const { page } = p
  await page.locator('#password').waitFor()
  assert.equal(await page.locator('#name').inputValue(), name, 'the default device name comes from the User-Agent')
  await page.fill('#password', PASSWORD)
  await page.getByRole('button', { name: 'Привязать' }).click()
  const code = (await page.locator('#pairCode').textContent({ timeout: 20000 })).replace(/\s/g, '')
  assert.match(code, /^\d{6}$/)
  const js = await pairWindow()
  assert.match(await js('document.body.textContent'), new RegExp(name))
  await js(`(() => { const c = document.getElementById('code'); c.value = ${JSON.stringify(code)}; document.querySelector('button.primary').click() })()`)
  await waitFor(() => !byUrl('plugin-window'), 'the pair window did not close')
  await status(page, 'ПК в сети', 30000)
  return panelReady(page)
}

async function send(frame, text) {
  await frame.fill('.composer textarea', text)
  await frame.click('.send-btn')
}

/** Вкладка с HTML-окном плагина: загрузчик, файлы окна с ПК, вызов плагина, тема панели, нет сети. */
async function pluginView(page, frame) {
  await frame.click(`.tab[data-view="pluginview:${VIEWS_ID}:tab"]`)
  const view = await waitFor(() => page.frames().find(f => f.url().includes(`/plugin-frame.html#${VIEWS_ID}/`)), 'plugin view frame')
  await view.waitForFunction(() => document.getElementById('t') && document.getElementById('t').textContent === 'ответ 2', null, { timeout: 20000 })
  assert.equal(await view.evaluate(() => getComputedStyle(document.getElementById('t')).color), 'rgb(1, 2, 3)', 'the view stylesheet applies')
  await view.waitForFunction(() => document.getElementById('i').naturalWidth > 0, null, { timeout: 10000 })
  assert.match(await view.evaluate(() => getComputedStyle(document.body).backgroundImage), /^url\("blob:/, 'url() in the view CSS becomes blob:')
  await view.waitForFunction(() => document.documentElement.dataset.slot === 'tab', null, { timeout: 10000 })
  assert.equal(await view.evaluate(() => fetch('/api/health').then(() => 'ok', () => 'blocked')), 'blocked', 'the view has no network')
  // путь за пределы плагина ПК не отдаёт
  const outside = await view.evaluate(() => new Promise(resolve => {
    addEventListener('message', e => { if (e.data && e.data.id === 999) resolve(e.data.ok) })
    top.postMessage({ deepeFrame: 'get', id: 999, path: '../deepe.remote/manifest.json' }, '*')
  }))
  assert.equal(outside, false)
  // окно настроек самого удалённого подключения на телефон не попадает
  const ui = await frame.evaluate(() => window.deepe.pluginsUi())
  assert.ok(!ui.views.some(v => v.pluginId === ID), 'no views of the remote plugin on the phone')
  assert.ok(ui.views.every(v => v.url.startsWith('/plugin-frame.html#')), JSON.stringify(ui.views.map(v => v.url)))
  await frame.click('.tab[data-view="chat"]')
}

/** Скачивание: экспорт настроек с телефона приходит файлом. */
async function download(page, frame) {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), frame.evaluate(() => window.deepe.settingsExport())])
  const text = readFileSync(await file.path(), 'utf8')
  assert.ok(JSON.parse(text), 'the export is JSON')
  assert.match(file.suggestedFilename(), /\.json$/)
  return { name: file.suggestedFilename(), text }
}

/** Скрепка: два файла, один 2,5 МБ (10 частей с подтверждениями), к сообщению; модель видит содержимое. */
async function attach(page, frame) {
  const big = Buffer.alloc(2.5 * 1024 * 1024 + 777, 'line of the log 0123456789\n')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), frame.locator('.composer [data-tour="attach"]').click()])
  assert.ok(chooser.isMultiple(), 'several files at once')
  await chooser.setFiles([
    { name: 'заметка.txt', mimeType: 'text/plain', buffer: Buffer.from('Секретное слово: черника-42') },
    { name: 'журнал.txt', mimeType: 'text/plain', buffer: big }
  ])
  await frame.locator('.att-chip', { hasText: 'журнал.txt' }).waitFor({ timeout: 30000 })
  await frame.locator('.att-chip', { hasText: 'заметка.txt' }).waitFor()
  const inbox = join(profile, 'remote-inbox')
  const saved = readdirSync(inbox).map(d => join(inbox, d, 'журнал.txt')).find(f => existsSync(f))
  assert.ok(saved && readFileSync(saved).equals(big), 'the 2.5 MB file matches on the PC')
  const before = mockRequests().length
  await send(frame, 'Что в файле?')
  // журнал заглушки хранит начало и конец сообщения: начало из заметки, конец из журнала
  const request = await waitFor(() => mockRequests().slice(before).find(r => /Секретное слово: черника/.test(JSON.stringify(r.messages))), 'the attached file did not reach the model', 30000)
  const user = request.messages.filter(m => m.role === 'user').pop()
  assert.match(user.head, /файл заметка\.txt/)
  assert.match(user.tail, /line of the log/)
}

/** «Импорт» в настройках: файл выбирается на телефоне, выгружается на ПК, ПК импортирует его. */
async function importSettings(page, frame, exported) {
  await frame.click('.tab[data-view="settings"]')
  const button = frame.locator('button', { hasText: /^Импорт$/ })
  await button.waitFor()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()])
  assert.equal(chooser.isMultiple(), false)
  await chooser.setFiles({ name: exported.name, mimeType: 'application/json', buffer: Buffer.from(exported.text) })
  await frame.locator('.preset-notice', { hasText: 'Импортировано настроек' }).waitFor({ timeout: 30000 })
  await frame.click('.tab[data-view="chat"]')
}

/** Блокировка и сон ПК видны в строке состояния; без ПК панели нет, после пробуждения она снова на месте. */
async function power(page) {
  powerMonitor.emit('lock-screen')
  await status(page, 'ПК заблокирован, Дипи не видит экран')
  assert.equal(await page.locator('#stage').isVisible(), true, 'a locked PC keeps the panel')
  powerMonitor.emit('unlock-screen')
  await status(page, 'ПК в сети')
  powerMonitor.emit('suspend')
  await status(page, /^ПК уснул в \d\d:\d\d$/)
  assert.equal(await page.locator('#stage').isVisible(), false, 'no panel without the PC')
  assert.equal(await page.getByRole('button', { name: 'Повторить' }).first().isVisible(), true)
  const woke = Date.now()
  powerMonitor.emit('resume')
  await status(page, 'ПК в сети', 15000)
  assert.ok(Date.now() - woke < 10000, 'the PC is back within seconds')
  return panelReady(page)
}

// ─── уведомления ─────────────────────────────────────────────────────────────

/** Заглушка сервиса уведомлений: ПК шлёт сюда вместо FCM (DEEPE_PUSH_STUB). */
const pushes = []
function startPushStub() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        pushes.push({ headers: req.headers, body: new Uint8Array(Buffer.concat(chunks)) })
        res.writeHead(201).end()
      })
    })
    server.listen(PUSH_PORT, '127.0.0.1', () => resolve(server))
  })
}

/**
 * Chromium в контейнере не достучится до FCM, поэтому подписка браузера подменена: адрес FCM
 * и ключи телефона, закрытый ключ которых знает проверка. Остальное (разрешение, меню, канал) настоящее.
 */
function installFakePush({ endpoint, p256dh, auth }) {
  const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)).buffer
  let current = null
  PushManager.prototype.subscribe = async function (options) {
    const key = new Uint8Array(options.applicationServerKey)
    current = {
      endpoint,
      options: { userVisibleOnly: true, applicationServerKey: key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) },
      getKey: name => (name === 'p256dh' ? bytes(p256dh) : name === 'auth' ? bytes(auth) : null),
      unsubscribe: async () => { current = null; return true }
    }
    return current
  }
  PushManager.prototype.getSubscription = async function () { return current }
}

/** Ключи «телефона» для подменённой подписки. */
async function pushKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const b64 = b => Buffer.from(b).toString('base64url')
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/deepe-check', p256dh: b64(raw), auth: b64(randomBytes(16)), privateKey: pair.privateKey }
}

async function setVisible(page, visible) {
  await page.evaluate(v => {
    Object.defineProperty(document, 'visibilityState', { value: v ? 'visible' : 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, visible)
  await wait(500)
}

/** Следующее уведомление на заглушке, расшифрованное ключом «телефона». */
async function nextPush(keys, from) {
  const push = await import(pathToFileURL(join(pluginSrc, 'pc/push.ts')).href)
  const got = await waitFor(() => pushes[from], 'the PC did not send a notification', 30000)
  const plain = await push.decryptPush(got.body, keys.privateKey, keys.p256dh, keys.auth)
  assert.ok(plain, 'the notification decrypts with the phone keys')
  return { headers: got.headers, note: JSON.parse(Buffer.from(plain).toString('utf8')), push }
}

/** Показ в service worker: сообщение доставляет сам Chromium (CDP), как сервис уведомлений. */
async function showInServiceWorker(p, note) {
  const cdp = await p.context.newCDPSession(p.page)
  const registration = new Promise(resolve => cdp.on('ServiceWorker.workerRegistrationUpdated', e => {
    const hit = e.registrations.find(r => r.scopeURL === base + '/' && !r.isDeleted)
    if (hit) resolve(hit.registrationId)
  }))
  await cdp.send('ServiceWorker.enable')
  const registrationId = await registration
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId, data: JSON.stringify(note) })
  const shown = await waitFor(() => p.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(n => ({ title: n.title, body: n.body, tag: n.tag, data: n.data }))).then(list => list.length ? list : null), 'the service worker did not show the notification')
  await cdp.detach()
  return shown
}

/**
 * Уведомления (раздел 10): Pixel включает их в меню, ПК получает подписку по каналу.
 * Ход с iPhone при свёрнутом Pixel даёт зашифрованное уведомление с началом ответа, при открытом не даёт.
 * «Текст ответа» выключен: «Дипи ответила». Выключение в меню, затем чат из уведомления.
 */
async function notifications(pixel, keys, iphoneFrame) {
  const pixelName = 'Pixel 8, Chrome'
  const pixelDevice = () => pluginState().devices.find(d => d.cert.cert.name === pixelName)
  await pixel.context.grantPermissions(['notifications'], { origin: base })
  await pixel.page.click('#menu')
  await waitFor(async () => (await pixel.page.locator('#notify').textContent()) === 'Включить уведомления', 'menu item for notifications').catch(async err => {
    throw new Error(`${err.message}: «${await pixel.page.locator('#notify').textContent()}», ${await pixel.page.evaluate(() => [typeof PushManager, typeof Notification, typeof Notification !== 'undefined' && Notification.permission].join(' '))}`)
  })
  await pixel.page.click('#notify')
  await pixel.page.locator('#toast', { hasText: 'Уведомления включены' }).waitFor({ timeout: 20000 })
  await waitFor(() => pixelDevice()?.push?.endpoint === keys.endpoint, 'the PC did not store the subscription')
  assert.equal(pixelDevice().push.keys.p256dh, keys.p256dh)

  // сайт свёрнут: ответ на ход с iPhone приходит уведомлением, Cloudflare его не видит
  await setVisible(pixel.page, false)
  let from = pushes.length
  await send(iphoneFrame, 'Привет, это проверка уведомлений')
  const first = await nextPush(keys, from)
  assert.equal(first.note.title, 'Deepe')
  assert.equal(first.note.body, 'Привет! Чем помочь?')
  assert.match(first.note.tag, /^chat-/)
  assert.equal(first.headers['x-deepe-endpoint'], keys.endpoint)
  assert.equal(first.headers['content-encoding'], 'aes128gcm')
  assert.equal(first.headers.ttl, '600')
  assert.equal(first.headers.urgency, 'high')
  const vapid = /^vapid t=([^,]+), k=(.+)$/.exec(first.headers.authorization)
  assert.equal(vapid[2], pluginState().vapid.pub)
  const claims = await first.push.checkVapidJwt(vapid[1], vapid[2])
  assert.deepEqual([claims.aud, claims.sub], ['https://fcm.googleapis.com', base])
  assert.ok(!wranglerLog.includes('Чем помочь'), 'the server never sees the text')
  const shown = await showInServiceWorker(pixel, first.note)
  assert.deepEqual(shown.map(n => [n.title, n.body, n.tag, n.data.chat]), [['Deepe', 'Привет! Чем помочь?', first.note.tag, first.note.chat]])

  // сайт открыт: уведомления нет
  await setVisible(pixel.page, true)
  from = pushes.length
  const replies = await iphoneFrame.locator('.msg-assistant').count()
  await send(iphoneFrame, 'Привет, сайт открыт')
  await waitFor(async () => (await iphoneFrame.locator('.msg-assistant').count()) > replies, 'no reply on the iPhone')
  await wait(1500)
  assert.equal(pushes.length, from, 'an open site gets no notification')

  // «Текст ответа в уведомлении» выключен: только «Дипи ответила»
  const popup = await waitFor(() => byUrl('/popup/index.html'), 'popup window')
  const set = await popup.webContents.executeJavaScript(`window.deepe.pluginsSetSetting(${JSON.stringify(ID)}, 'pushText', false)`)
  assert.ok(set.ok, JSON.stringify(set))
  await setVisible(pixel.page, false)
  from = pushes.length
  await send(iphoneFrame, 'Привет без текста')
  assert.equal((await nextPush(keys, from)).note.body, 'Дипи ответила')
  await setVisible(pixel.page, true)

  // «Выключить уведомления»: ПК забывает подписку
  await pixel.page.click('#menu')
  await waitFor(async () => (await pixel.page.locator('#notify').textContent()) === 'Выключить уведомления', 'menu shows notifications on')
  await pixel.page.click('#notify')
  await pixel.page.locator('#toast', { hasText: 'Уведомления выключены' }).waitFor({ timeout: 20000 })
  await waitFor(() => pixelDevice() && !pixelDevice().push, 'the PC did not forget the subscription')
  assert.ok(pluginState().journal.some(j => j.kind === 'push' && j.detail === `${pixelName}: включены`))
  assert.ok(pluginState().journal.some(j => j.kind === 'push' && j.detail === `${pixelName}: выключены`))

  // нажатие на уведомление открывает его чат: /?chat=<id> после нового чата
  const pixelFrame = await panelReady(pixel.page)
  await pixelFrame.getByRole('button', { name: /Новый/ }).click()
  await waitFor(async () => (await pixelFrame.locator('.msg-user').count()) === 0, 'a new chat did not open')
  await pixel.page.goto(`${base}/?chat=${encodeURIComponent(first.note.chat)}`)
  const reopened = await panelReady(pixel.page)
  await reopened.locator('.msg-user', { hasText: 'Привет, это проверка уведомлений' }).waitFor({ timeout: 20000 })
  assert.equal(new URL(pixel.page.url()).search, '', 'the chat id leaves the address bar')
  return reopened
}

/** Нет горизонтальной прокрутки ни у оболочки, ни у панели. */
async function noHorizontalScroll(page, label) {
  const shell = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
  assert.ok(shell[0] <= shell[1], `${label}: the shell scrolls sideways ${shell}`)
  const frame = panelFrame(page)
  if (!frame) return
  const panel = await frame.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  assert.ok(panel[0] <= panel[1], `${label}: the panel scrolls sideways ${panel}`)
}

/** Кэши: файлы панели и оболочки, ответов ПК и API там нет. */
async function caches(page) {
  const keys = await page.evaluate(async () => {
    const out = {}
    for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname)
    return out
  })
  const names = Object.keys(keys)
  assert.equal(names.filter(n => n.startsWith('deepe-panel-')).length, 1, JSON.stringify(names))
  assert.ok(names.some(n => n.startsWith('deepe-shell-')), JSON.stringify(names))
  const paths = Object.values(keys).flat()
  assert.ok(paths.some(p => /^\/pc\/[0-9a-f]+\/panel\/index\.html$/.test(p)))
  assert.ok(paths.every(p => !p.startsWith('/api/')), 'no API answers in the cache')
  const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller)
  assert.ok(controlled, 'the service worker controls the site')
}

const prepared = prepare()
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

async function main() {
  const { pc, version } = prepared
  await startPushStub()
  await startServer(pc, version)
  await app.whenReady()
  await waitFor(pcOnline, 'the PC did not connect to the server', 30000)
  // полный Chromium в новом режиме headless: облегчённая сборка headless shell всегда запрещает уведомления
  browser = await chromium.launch({ channel: 'chromium' })

  // iPhone 15: сначала инструкция «На экран Домой», затем привязка
  const iphone = await phone('iPhone 15')
  await iphone.page.getByText('На экран Домой').first().waitFor()
  await shot(iphone.page, 'iphone-hint')
  await iphone.page.getByRole('button', { name: 'Продолжить в Safari' }).click()
  let frame = await pair(iphone, 'iPhone, Safari')
  await noHorizontalScroll(iphone.page, 'iPhone 15')

  const before = mockRequests().length
  await send(frame, 'Привет с телефона')
  await frame.locator('.msg-assistant', { hasText: 'Чем помочь' }).waitFor({ timeout: 30000 })
  await frame.locator('.msg-user .msg-origin').first().waitFor()
  assert.match(JSON.stringify(mockRequests().slice(before).pop().messages), /\[с телефона\] Привет с телефона/)
  await shot(iphone.page, 'iphone-chat')

  await pluginView(iphone.page, frame)
  const exported = await download(iphone.page, frame)
  await attach(iphone.page, frame)
  await importSettings(iphone.page, frame, exported)
  frame = await power(iphone.page)
  await caches(iphone.page)

  // Pixel 8: неверный пароль, привязка; второй телефон видит тот же чат
  const keys = await pushKeys()
  const pixel = await phone('Pixel 8', { endpoint: keys.endpoint, p256dh: keys.p256dh, auth: keys.auth })
  await pixel.page.locator('#password').waitFor()
  await pixel.page.fill('#password', 'неверный-пароль-1')
  await pixel.page.getByRole('button', { name: 'Привязать' }).click()
  await pixel.page.getByText('Неверный пароль').waitFor({ timeout: 20000 })
  const pixelFrame = await pair(pixel, 'Pixel 8, Chrome')
  await send(pixelFrame, 'Сообщение с Pixel')
  await frame.locator('.msg-user', { hasText: 'Сообщение с Pixel' }).waitFor({ timeout: 20000 })
  // ход с Pixel закончился: иначе его уведомление придёт посреди проверки уведомлений
  await pixelFrame.locator('.msg-assistant', { hasText: 'Всё работает' }).waitFor({ timeout: 30000 })
  await pixel.page.setViewportSize({ width: 320, height: 640 })
  await wait(300)
  await noHorizontalScroll(pixel.page, '320 px')
  // строка чата в одну линию: название сжимается, «+» не уходит на вторую строку
  const rows = await pixelFrame.evaluate(() => {
    const tops = [...document.querySelectorAll('.chat-toolbar > :not([hidden]):not(.spacer)')].map((n) => Math.round(n.getBoundingClientRect().top + n.getBoundingClientRect().height / 2))
    return new Set(tops).size
  })
  assert.equal(rows, 1, '320 px: the chat toolbar wraps onto a second line')
  await shot(pixel.page, 'pixel-320')
  await pixel.page.setViewportSize(devices['Pixel 8'].viewport)
  await notifications(pixel, keys, frame)

  // отключение iPhone на ПК: сайт возвращается на экран привязки
  const iphoneId = pluginState().devices.find(d => d.cert.cert.name === 'iPhone, Safari').cert.cert.deviceId
  const popup = await waitFor(() => byUrl('/popup/index.html'), 'popup window')
  const revoked = await popup.webContents.executeJavaScript(`window.deepe.pluginsViewCall(${JSON.stringify(ID)}, 'main', 'revoke', { deviceId: ${JSON.stringify(iphoneId)} })`)
  assert.ok(revoked.ok, JSON.stringify(revoked))
  await iphone.page.getByText('отключено на ПК').first().waitFor({ timeout: 20000 })
  // во вкладке Safari сначала подсказка «На экран Домой», пояснение видно и на ней, и на форме
  await iphone.page.getByRole('button', { name: 'Продолжить в Safari' }).click()
  await iphone.page.locator('#password').waitFor()
  assert.equal(await iphone.page.getByText('отключено на ПК').first().isVisible(), true)
  assert.equal(await iphone.page.locator('#bar').isVisible(), false)

  // «Выйти» на Pixel: ключи телефона стёрты, список ПК не меняется
  await pixel.page.click('#menu')
  await pixel.page.click('#logout')
  await pixel.page.locator('#password').waitFor({ timeout: 20000 })
  await pixel.page.reload()
  await pixel.page.locator('#password').waitFor()
  assert.ok(pluginState().devices.some(d => d.cert.cert.name === 'Pixel 8, Chrome'), 'logout does not change the PC list')

  for (const p of [iphone, pixel]) {
    // сетевые сбои при сне ПК и выходе ожидаемы, как и блокировка fetch('/api/health') из окна плагина (шаг pluginView)
    const real = p.errors.filter(e => !/Failed to load resource|ERR_|net::/.test(e) && !/\/api\/health/.test(e))
    assert.deepEqual(real, [], `${p.device}: console errors`)
  }
}

main().then(async () => {
  console.log('PASS: remote site in iPhone 15 and Pixel 8 against wrangler dev')
  await browser?.close()
  stopWrangler()
  app.exit(0)
}, async error => {
  console.error(error)
  console.error(wranglerLog.slice(-1500))
  for (const p of phones) {
    const text = sel => p.page.locator(sel).textContent({ timeout: 1000 }).catch(() => '?')
    console.error(`${p.device}: status «${await text('#status')}», toast «${await text('#toast')}», screen «${await text('#screen')}»`)
    console.error(`${p.device}: console`, p.errors.slice(-10))
    await shot(p.page, `fail-${p.device.replace(/\s+/g, '-')}`).catch(() => undefined)
  }
  await browser?.close().catch(() => undefined)
  stopWrangler()
  app.exit(1)
})
