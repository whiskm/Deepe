// Run after building, with: pnpm exec electron scripts/check-remote-plugin.cjs
// Плагин «Удалённое подключение» (этап 3) в настоящем Electron против сервера под `wrangler dev`.
// Телефон здесь клиент на Node с модулями shared/*: привязка через окно «Новое устройство», отказ,
// 5 неверных паролей, рукопожатие, вызовы панели и события чата, файлы панели, скачивание и выгрузка,
// блокировка и сон ПК, окно настроек, отключение устройства, выключение плагина.
// DEEPE_REMOTE_URL указывает на wrangler dev, поэтому развёртывание в Cloudflare не нужно и не идёт.
// Заглушка DeepSeek (scripts/mock-deepseek.js) работает в этом же процессе.
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { generateKeyPairSync, pbkdf2Sync, randomBytes } = require('node:crypto')
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } = require('node:fs')
const net = require('node:net')
const { dirname, join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, Notification, powerMonitor } = require('electron')

const root = resolve(__dirname, '..')
const pluginSrc = join(root, 'plugins', 'src', 'deepe.remote')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-remote-plugin-'))
const mockLog = join(profile, 'mock.jsonl')
const MOCK_PORT = 8798
const SERVER_PORT = 8799
const ID = 'deepe.remote'
const PASSWORD = 'пароль-для-проверки'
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
const windows = part => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.webContents.getURL().includes(part))
const byUrl = part => windows(part)[0]
const mockRequests = () => existsSync(mockLog) ? readFileSync(mockLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.messages) : []
const storageFile = join(profile, 'plugin-data', ID, 'storage.json')
const pluginState = () => JSON.parse(JSON.parse(readFileSync(storageFile, 'utf8')).state)

// уведомления плагина: «5 неверных паролей»
const notices = []
Notification.isSupported = () => true
Notification.prototype.show = function show() { notices.push(this.body) }

let shared = null
let wrangler = null
let base = ''
let wranglerLog = ''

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

// ─── подготовка: плагин в профиле, ключи ПК, wrangler dev ────────────────────

async function keys(extractable) {
  const { generateKeys, exportPublic, idOf } = shared.crypto
  const sign = await generateKeys('sign', extractable)
  const ecdh = await generateKeys('ecdh', extractable)
  const signKey = await exportPublic(sign.publicKey)
  return { sign, ecdh, signKey, ecdhKey: await exportPublic(ecdh.publicKey), id: await idOf(signKey) }
}

/** Запись Sealer без шифрования: так плагин хранит ключи там, где safeStorage недоступен. */
const plain = text => 'plain:' + Buffer.from(text, 'utf8').toString('base64')

/** Ключ P-256: открытый как 65 байт без сжатия, закрытый как PKCS#8, оба в base64url (как shared/crypto.ts). */
function pcKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
  return { pub: raw.toString('base64url'), priv: plain(privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')) }
}

/**
 * Синхронно, до готовности Electron: ядро регистрирует свои схемы до события ready.
 * Плагин собирается в профиль, ключи ПК и пароль ложатся в его хранилище, адрес сервера в DEEPE_REMOTE_URL.
 */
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
  writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({
    version: 1,
    entries: { [ID]: { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 } }
  }))
  const sign = pcKey()
  const ecdh = pcKey()
  const salt = randomBytes(16)
  const state = {
    version: 1,
    keys: { sign, ecdh },
    // в проверке 1000 итераций вместо 600 000: так 7 привязок идут быстро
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
  base = `http://127.0.0.1:${SERVER_PORT}`
  process.env.DEEPE_REMOTE_URL = base
  const version = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version
  return { pc: { signKey: sign.pub, ecdhKey: ecdh.pub }, version }
}

/** Сервер с ключами ПК. ПК пока переподключается сам: его первые попытки уходят в пустой порт. */
async function startServer(pc, version) {
  const load = rel => import(pathToFileURL(join(pluginSrc, rel)).href)
  shared = { crypto: await load('shared/crypto.ts'), protocol: await load('shared/protocol.ts'), bytes: await load('shared/bytes.ts') }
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

// ─── телефон ─────────────────────────────────────────────────────────────────

async function http(method, path, body) {
  const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, body: await res.json().catch(() => null) }
}

async function pairStart(pc, phone, password, name) {
  const sealed = await shared.crypto.sealPassword(password, pc.ecdhKey, phone.signKey, phone.ecdhKey)
  const reply = await http('POST', '/api/pair/start', { sign: phone.signKey, ecdh: phone.ecdhKey, name, password: sealed })
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  return reply.body.pairingId
}

async function pairStatus(pairingId, want, ms = 15000) {
  return waitFor(async () => {
    const reply = await http('GET', '/api/pair/' + pairingId)
    return want.includes(reply.body.status) ? reply.body : null
  }, `pairing ${pairingId} did not reach ${want.join('/')}`, ms)
}

/** Сессия телефона, WebSocket, рукопожатие: канал к плагину на ПК. */
class Phone {
  constructor(keys, pc) {
    this.keys = keys
    this.pc = pc
    this.inbox = []
    this.closeCode = null
    this.seq = 0
  }

  async connect() {
    const { sign, sessionBytes, startHandshake, finishHandshake } = shared.crypto
    const { packFrame, unpackFrame, FRAME_HANDSHAKE, parseJson, isHs2 } = shared.protocol
    const { utf8, fromUtf8 } = shared.bytes
    const ch = await http('POST', '/api/session/challenge', { id: this.keys.id })
    const session = await http('POST', '/api/session', { id: this.keys.id, challenge: ch.body.challenge, sig: await sign(this.keys.sign.privateKey, sessionBytes(ch.body.challenge, this.keys.id)) })
    if (session.status !== 200) return session.status
    this.ws = new WebSocket(base.replace('http', 'ws') + '/api/ws')
    this.ws.binaryType = 'arraybuffer'
    this.ws.addEventListener('message', event => {
      this.inbox.push(typeof event.data === 'string' ? { text: event.data } : { binary: unpackFrame(new Uint8Array(event.data)) })
    })
    this.ws.addEventListener('close', event => { this.closeCode = event.code })
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', () => reject(new Error('phone WebSocket did not open')), { once: true })
    })
    this.ws.send(JSON.stringify({ type: 'auth', token: session.body.token }))
    await this.frame(f => f.type === 'ready', 'ready')
    const start = await startHandshake(this.keys.id, this.keys.sign.privateKey)
    this.ws.send(packFrame({ kind: FRAME_HANDSHAKE, deviceId: '0'.repeat(32), payload: utf8(JSON.stringify(start.hs1)) }))
    const hs2 = await this.take(item => item.binary && item.binary.kind === FRAME_HANDSHAKE ? parseJson(fromUtf8(item.binary.payload) ?? '') : undefined, 'hs2')
    assert.ok(isHs2(hs2), 'hs2 from the PC')
    this.channel = await finishHandshake(start, hs2, this.pc.signKey)
    this.messages = []
    this.pump()
    return 200
  }

  async take(pick, what, ms = 15000) {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const i = this.inbox.findIndex(item => pick(item) !== undefined)
      if (i >= 0) return pick(this.inbox.splice(i, 1)[0])
      if (this.closeCode !== null) throw new Error(`phone socket closed (${this.closeCode}) while waiting for ${what}`)
      await wait(20)
    }
    throw new Error('phone did not get ' + what)
  }

  frame(pick, what, ms) {
    return this.take(item => {
      if (!item.text) return undefined
      const frame = JSON.parse(item.text)
      return pick(frame) ? frame : undefined
    }, what, ms)
  }

  /** Расшифровка по порядку: счётчик канала требует открывать кадры в том порядке, в каком они пришли. */
  pump() {
    const loop = async () => {
      while (this.closeCode === null) {
        const i = this.inbox.findIndex(item => item.binary && item.binary.kind === shared.protocol.FRAME_SEALED)
        if (i < 0) { await wait(10); continue }
        const item = this.inbox.splice(i, 1)[0]
        const msg = await this.channel.open(item.binary.payload)
        assert.ok(shared.protocol.isPcMessage(msg), 'PC message passes the protocol check: ' + JSON.stringify(msg).slice(0, 200))
        this.messages.push(msg)
      }
    }
    void loop().catch(err => { this.error = err })
  }

  async post(msg) {
    const { packFrame, FRAME_SEALED } = shared.protocol
    this.ws.send(packFrame({ kind: FRAME_SEALED, deviceId: this.keys.id, payload: await this.channel.seal(msg) }))
  }

  async next(pick, what, ms = 15000) {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (this.error) throw this.error
      const i = this.messages.findIndex(m => pick(m))
      if (i >= 0) return this.messages.splice(i, 1)[0]
      await wait(20)
    }
    throw new Error('phone did not get ' + what)
  }

  async call(channel, ...args) {
    const seq = ++this.seq
    await this.post({ type: 'call', seq, channel, args })
    return this.next(m => m.type === 'reply' && m.seq === seq, 'reply to ' + channel, 30000)
  }

  /** Файл с ПК: fileMeta, части с подтверждением каждые 8, сборка. */
  async download(request) {
    const seq = ++this.seq
    await this.post({ ...request, seq })
    const first = await this.next(m => (m.type === 'fileMeta' || m.type === 'reply') && m.seq === seq, 'fileMeta')
    if (first.type === 'reply') return { error: first.error }
    const parts = []
    for (let index = 0; index < first.chunks; index++) {
      const chunk = await this.next(m => m.type === 'fileChunk' && m.fileId === first.fileId && m.index === index, `chunk ${index}`)
      parts.push(Buffer.from(chunk.data, 'base64url'))
      if ((index + 1) % 8 === 0 || chunk.last) await this.post({ type: 'fileAck', fileId: first.fileId, index })
    }
    return { meta: first, data: Buffer.concat(parts) }
  }

  /** Файл на ПК: части по 256 КиБ, ждёт подтверждение каждые 8. */
  async upload(name, data, attach) {
    const uploadId = shared.bytes.toHex(shared.bytes.randomBytes(16))
    await this.post({ type: 'upload', uploadId, name, size: data.length, attach })
    const chunk = 256 * 1024
    const chunks = Math.max(1, Math.ceil(data.length / chunk))
    for (let index = 0; index < chunks; index++) {
      const last = index === chunks - 1
      await this.post({ type: 'uploadChunk', uploadId, index, last, data: data.subarray(index * chunk, (index + 1) * chunk).toString('base64url') })
      if (!last && (index + 1) % 8 === 0) {
        const ack = await this.next(m => (m.type === 'uploadAck' || m.type === 'uploadError') && m.uploadId === uploadId, 'uploadAck')
        if (ack.type === 'uploadError') return ack
        assert.equal(ack.index, index)
      }
      const failed = this.messages.find(m => m.type === 'uploadError' && m.uploadId === uploadId)
      if (failed) return failed
    }
    return this.next(m => (m.type === 'uploadDone' || m.type === 'uploadError') && m.uploadId === uploadId, 'uploadDone')
  }

  async closed(ms = 10000) {
    await waitFor(() => this.closeCode !== null, 'phone socket did not close', ms)
    return this.closeCode
  }

  close() {
    if (this.ws && this.closeCode === null) this.ws.close()
  }
}

// ─── сценарий ────────────────────────────────────────────────────────────────

async function pairWindow() {
  const win = await waitFor(() => byUrl('plugin-window'), 'pair window did not open')
  const js = code => win.webContents.mainFrame.frames[0].executeJavaScript(code)
  await waitFor(() => js(`!!document.getElementById('code')`), 'pair window did not show the request')
  return { win, js }
}

async function enterCode(js, code) {
  await js(`(() => { const c = document.getElementById('code'); c.value = ${JSON.stringify(code)}; document.querySelector('button.primary').click() })()`)
}

async function pairing(pc) {
  const phone = await keys(false)
  // верный пароль: окно поверх всех, неверный код, затем верный
  const pairingId = await pairStart(pc, phone, PASSWORD, 'iPhone, Safari')
  await pairStatus(pairingId, ['code'])
  const { win, js } = await pairWindow()
  assert.ok(win.isAlwaysOnTop(), 'the pair window stays on top')
  assert.match(await js('document.body.textContent'), /iPhone, Safari/)
  const code = await shared.crypto.pairingCode({ phoneSign: phone.signKey, phoneEcdh: phone.ecdhKey, pcSign: pc.signKey, pcEcdh: pc.ecdhKey, pairingId })
  await enterCode(js, code === '000000' ? '111111' : '000000')
  await waitFor(() => js(`document.querySelector('.error').textContent.includes('Код не совпал')`), 'wrong code was not reported')
  await enterCode(js, code)
  const done = await pairStatus(pairingId, ['accepted'])
  assert.equal(await shared.crypto.checkCert(pc.signKey, done.cert), true, 'the phone checks the certificate with the PC key')
  await waitFor(() => !byUrl('plugin-window'), 'the pair window did not close after accepting')
  await waitFor(() => pluginState().devices.some(d => d.cert.cert.deviceId === phone.id), 'the device was not saved on the PC')

  // «Отклонить»
  const other = await keys(false)
  const rejectedId = await pairStart(pc, other, PASSWORD, 'Pixel')
  await pairStatus(rejectedId, ['code'])
  const second = await pairWindow()
  await second.js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Отклонить').click()`)
  await pairStatus(rejectedId, ['rejected'])
  await waitFor(() => !byUrl('plugin-window'), 'the pair window did not close after rejecting')

  // 5 неверных паролей за час: приём выключен, уведомление на ПК, окно не открывалось
  const thief = await keys(false)
  for (let i = 0; i < 5; i++) {
    const id = await pairStart(pc, thief, 'неверный-пароль-' + i, 'Вор')
    await pairStatus(id, ['wrong_password'])
  }
  assert.equal(byUrl('plugin-window'), undefined, 'a wrong password opens no window')
  await waitFor(() => notices.some(n => /5 раз ввёл неверный пароль/.test(n)), 'no notice after 5 wrong passwords')
  const late = await pairStart(pc, other, PASSWORD, 'Pixel')
  await pairStatus(late, ['closed'])
  const journal = pluginState().journal.map(e => e.kind)
  assert.ok(journal.filter(k => k === 'password').length >= 5 && journal.includes('pair'), JSON.stringify(journal))
  return phone
}

async function panelCalls(phone) {
  // чат: задача с телефона, пометка для модели, строка системного промпта плагина, поток событий
  const before = mockRequests().length
  const sent = await phone.call('chat:send', 'Привет с телефона')
  assert.ok(sent.value && sent.value.ok, JSON.stringify(sent))
  const end = await phone.next(m => m.type === 'event' && m.channel === 'chat:event' && m.args[0] && m.args[0].type === 'done', 'chat done event', 60000)
  assert.ok(end)
  const requests = mockRequests().slice(before)
  const last = requests[requests.length - 1]
  const user = [...last.messages].reverse().find(m => m.role === 'user')
  assert.match(JSON.stringify(user), /\[с телефона\] Привет с телефона/)
  // строка плагина в общей инструкции, после неё блок чата (рабочая папка): смотрим весь текст
  assert.match(last.messages.find(m => m.role === 'system').full, /пользователь пишет с телефона через удалённое подключение/)
  const deltas = phone.messages.filter(m => m.type === 'event' && m.channel === 'chat:event' && m.args[0].type === 'delta')
  phone.messages = phone.messages.filter(m => !deltas.includes(m))
  const current = await phone.call('chat:current')
  assert.ok(current.value.messages.some(m => m.role === 'user' && m.origin === 'phone'), 'the message is marked as from the phone')
  assert.ok(pluginState().journal.some(e => e.kind === 'task' && e.detail.includes('Привет с телефона')), 'the task is in the journal')

  // запреты ядра доходят до телефона текстом
  assert.equal((await phone.call('app:quit')).error, 'Меняется только на ПК')
  assert.equal((await phone.call('plugins:setEnabled', ID, false)).error, 'Меняется только на ПК')

  // файлы панели: список и файл, совпадающий с диском; чужой путь не отдаётся
  const seq = ++phone.seq
  await phone.post({ type: 'bundleGet', seq })
  const bundle = await phone.next(m => m.type === 'bundle' && m.seq === seq, 'bundle')
  assert.ok(bundle.files.includes('panel/index.html'), JSON.stringify(bundle.files.slice(0, 5)))
  const big = bundle.files.map(f => [f, readFileSync(join(root, 'out', 'renderer', f)).length]).sort((a, b) => b[1] - a[1])[0]
  const file = await phone.download({ type: 'bundleFile', path: big[0] })
  assert.ok(file.data, file.error)
  assert.ok(file.data.equals(readFileSync(join(root, 'out', 'renderer', big[0]))), 'bundle file matches the disk: ' + big[0])
  assert.match((await phone.download({ type: 'bundleFile', path: '../settings.json' })).error ?? '', /./)

  // экспорт настроек скачивается файлом
  const exported = await phone.call('settings:export')
  assert.ok(exported.value && exported.value.download, JSON.stringify(exported))
  const download = await phone.download({ type: 'fileGet', ref: exported.value.download })
  assert.ok(download.data, download.error)
  assert.ok(JSON.parse(download.data.toString('utf8')), 'the export is JSON')

  // выгрузка: большой файл с подтверждениями, файл больше files.maxFileMb, вложение к сообщению
  const inbox = join(profile, 'remote-inbox')
  const blob = Buffer.alloc(3 * 1024 * 1024 + 12345)
  for (let i = 0; i < blob.length; i++) blob[i] = (i * 31 + 7) % 251
  const up = await phone.upload('архив.bin', blob, false)
  assert.equal(up.type, 'uploadDone', JSON.stringify(up))
  const saved = readdirSync(inbox).map(d => join(inbox, d, 'архив.bin')).find(f => existsSync(f))
  assert.ok(saved && readFileSync(saved).equals(blob), 'the upload matches on the PC')
  // больше files.maxFileMb (по умолчанию 50 МБ)
  const refused = await phone.post({ type: 'upload', uploadId: 'a'.repeat(32), name: 'x.bin', size: 60 * 1024 * 1024, attach: false })
    .then(() => phone.next(m => m.type === 'uploadError' && m.uploadId === 'a'.repeat(32), 'uploadError for a big file'))
  assert.match(refused.error, /МБ/)
  const note = await phone.upload('заметка.txt', Buffer.from('Секретное слово: черника-42'), true)
  assert.equal(note.type, 'uploadDone', JSON.stringify(note))
  const before2 = mockRequests().length
  await phone.call('chat:send', 'Что в файле?')
  await phone.next(m => m.type === 'event' && m.channel === 'chat:event' && m.args[0].type === 'done', 'second done', 60000)
  const withFile = mockRequests().slice(before2).pop()
  assert.match(JSON.stringify(withFile.messages), /черника-42/, 'the attached file reaches the model')
  assert.match(JSON.stringify(withFile.messages), /файл заметка\.txt/, 'the model sees the name from the phone')
}

async function power(phone) {
  const status = state => phone.frame(f => f.type === 'pcStatus' && f.pc.state === state, 'pcStatus ' + state)
  powerMonitor.emit('lock-screen')
  await status('locked')
  powerMonitor.emit('unlock-screen')
  await status('online')
  powerMonitor.emit('suspend')
  const asleep = await phone.frame(f => f.type === 'pcStatus' && !f.pc.online, 'PC offline after suspend')
  assert.equal(asleep.pc.state, 'sleep')
  const woke = Date.now()
  powerMonitor.emit('resume')
  await phone.frame(f => f.type === 'pcStatus' && f.pc.online, 'PC online after resume')
  assert.ok(Date.now() - woke < 5000, 'the PC is back online within seconds')
}

async function settingsView() {
  const popup = await waitFor(() => byUrl('/popup/index.html'), 'popup window')
  await waitFor(() => !popup.webContents.isLoading(), 'popup did not load')
  await popup.webContents.executeJavaScript("window.deepe.openPanel('plugins')")
  const panel = await waitFor(() => byUrl('/panel/index.html'), 'panel window')
  const js = code => panel.webContents.executeJavaScript(code)
  await waitFor(() => js(`[...document.querySelectorAll('.pl-card')].some(c => c.textContent.includes('Удалённое подключение'))`), 'plugin card')
  await js(`[...[...document.querySelectorAll('.pl-card')].find(c => c.textContent.includes('Удалённое подключение')).querySelectorAll('button')].find(b => b.textContent === 'Настройки').click()`)
  const frame = await waitFor(() => panel.webContents.mainFrame.framesInSubtree.find(f => f.url.includes('views/main.html')), 'settings view frame')
  const view = code => frame.executeJavaScript(code)
  await waitFor(() => view(`document.body.textContent.includes('Подключено')`), 'settings view shows the connection')
  const text = await view('document.body.textContent')
  assert.ok(text.includes(base), 'the address is shown')
  assert.ok(text.includes('iPhone, Safari'), 'the device is listed')
  assert.ok(await view(`!!document.querySelector('.qr svg path')`), 'the QR code is drawn')
  assert.ok(!text.includes('Шаг 1 из 5'), 'manual server: no wizard')
  return { panel, view }
}

async function revoke(view, phone) {
  const click = `[...document.querySelectorAll('button')].find(b => b.textContent === 'Отключить' || b.textContent === 'Точно отключить?').click()`
  await view(click)
  await view(click)
  const code = await phone.closed()
  assert.equal(code, shared.protocol.CLOSE.revoked)
  await waitFor(() => pluginState().devices.length === 0, 'the device stayed in the PC list')
  assert.equal(await phone.connect(), 401, 'a revoked phone cannot log in')
  await waitFor(() => view(`document.body.textContent.includes('Устройств нет')`), 'the settings view did not update')
}

const prepared = prepare()
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = mockLog
process.env.MOCK_LOG_FULL = '1'
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

async function main() {
  const { pc, version } = prepared
  await startServer(pc, version)
  await app.whenReady()

  // ПК входит своими ключами из хранилища и держит соединение
  await waitFor(async () => (await http('GET', '/api/pair/info')).body.pcOnline, 'the PC did not connect to the server', 30000)
  const info = await http('GET', '/api/pair/info')
  assert.deepEqual(info.body.pc, { sign: pc.signKey, ecdh: pc.ecdhKey })

  const phoneKeys = await pairing(pc)
  const phone = new Phone(phoneKeys, pc)
  assert.equal(await phone.connect(), 200)
  await panelCalls(phone)
  await power(phone)
  const { panel, view } = await settingsView()
  await revoke(view, phone)

  // выключение плагина: ПК уходит из сети
  const off = await panel.webContents.executeJavaScript(`window.deepe.pluginsSetEnabled(${JSON.stringify(ID)}, false)`)
  assert.ok(off.ok, off.error)
  await waitFor(async () => !(await http('GET', '/api/pair/info')).body.pcOnline, 'the PC stayed online after disabling the plugin')
}

main().then(() => {
  console.log('PASS: remote plugin against wrangler dev')
  stopWrangler()
  app.exit(0)
}, error => {
  console.error(error)
  console.error(wranglerLog.slice(-1500))
  stopWrangler()
  app.exit(1)
})
