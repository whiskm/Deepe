// Сервер «Удалённого подключения» целиком: worker.js под `wrangler dev` и клиенты ПК и телефона на Node.
// Привязка, сессии, пересылка кадров с рукопожатием, состояние ПК, отключение устройства, журнал,
// ограничения попыток и смена ПК. Сеть не нужна: wrangler запускает Worker и Hub локально.
// Запуск: pnpm test:remote-server (сначала собирает worker.js). Идёт около 80 с: вызов живёт 60 с.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fromUtf8, randomBytes, toB64, utf8, type Bytes } from '../../plugins/src/deepe.remote/shared/bytes.ts'
import {
  answerHandshake,
  checkCert,
  exportPublic,
  finishHandshake,
  generateKeys,
  idOf,
  openPassword,
  pairingCode,
  sealPassword,
  sessionBytes,
  sign,
  signCert,
  startHandshake,
  type Channel
} from '../../plugins/src/deepe.remote/shared/crypto.ts'
import {
  CLOSE,
  FRAME_HANDSHAKE,
  FRAME_SEALED,
  PING_TEXT,
  PONG_TEXT,
  isChallengeResponse,
  isErrorResponse,
  isHealthResponse,
  isHs1,
  isHs2,
  isPairInfoResponse,
  isPairStartResponse,
  isPairStatusResponse,
  isServerFrame,
  isSessionResponse,
  packFrame,
  parseJson,
  unpackFrame,
  type BinaryFrame,
  type PairStatus,
  type ServerFrame
} from '../../plugins/src/deepe.remote/shared/protocol.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const serverDir = join(root, 'plugins', 'src', 'deepe.remote', 'server')
const state = mkdtempSync(join(tmpdir(), 'deepe-remote-server-'))
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface Keys {
  sign: CryptoKeyPair
  ecdh: CryptoKeyPair
  signKey: string
  ecdhKey: string
  id: string
}

async function keys(extractable: boolean): Promise<Keys> {
  const signPair = await generateKeys('sign', extractable)
  const ecdhPair = await generateKeys('ecdh', extractable)
  const signKey = await exportPublic(signPair.publicKey)
  return { sign: signPair, ecdh: ecdhPair, signKey, ecdhKey: await exportPublic(ecdhPair.publicKey), id: await idOf(signKey) }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

// ─── wrangler dev ────────────────────────────────────────────────────────────

let wrangler: ChildProcess | null = null
let base = ''
let log = ''

async function startServer(pc: Keys): Promise<void> {
  const port = await freePort()
  const inspector = await freePort()
  base = `http://127.0.0.1:${port}`
  const bin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  const pcKeys = JSON.stringify({ sign: pc.signKey, ecdh: pc.ecdhKey })
  wrangler = spawn(
    process.execPath,
    [bin, 'dev', '--config', 'wrangler.jsonc', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector),
      '--persist-to', state, '--var', `PC_KEYS:${pcKeys}`, '--var', 'DEEPE_REMOTE_VERSION:test'],
    { cwd: serverDir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  wrangler.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()))
  wrangler.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()))
  const started = Date.now()
  while (Date.now() - started < 60_000) {
    const ok = await fetch(base + '/api/health').then((r) => r.ok, () => false)
    if (ok) return
    await wait(300)
  }
  throw new Error('wrangler dev не запустился:\n' + log.slice(-3000))
}

async function stopServer(): Promise<void> {
  const child = wrangler
  wrangler = null
  if (!child || child.exitCode !== null) return
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGINT')
  await Promise.race([exited, wait(10_000)])
  if (child.exitCode === null) child.kill('SIGKILL')
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

interface Reply {
  status: number
  body: unknown
  headers: Headers
}

async function get(path: string, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await fetch(base + path, { headers })
  return { status: res.status, body: parseJson(await res.text()), headers: res.headers }
}

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
  return { status: res.status, body: parseJson(await res.text()), headers: res.headers }
}

function errorCode(reply: Reply): string {
  return isErrorResponse(reply.body) ? reply.body.error : `нет ошибки: ${reply.status} ${JSON.stringify(reply.body)}`
}

async function challenge(id: string): Promise<string> {
  const reply = await post('/api/session/challenge', { id })
  assert.ok(isChallengeResponse(reply.body), JSON.stringify(reply.body))
  return reply.body.challenge
}

/** Сессия по ключу подписи: вызов, подпись, токен. */
async function login(who: Keys, id = who.id): Promise<Reply> {
  const value = await challenge(id)
  return post('/api/session', { id, challenge: value, sig: await sign(who.sign.privateKey, sessionBytes(value, id)) })
}

async function token(who: Keys): Promise<string> {
  const reply = await login(who)
  assert.ok(isSessionResponse(reply.body), JSON.stringify(reply.body))
  return reply.body.token
}

// ─── WebSocket ───────────────────────────────────────────────────────────────

type Incoming = { text: string } | { binary: Bytes }

class Client {
  readonly ws: WebSocket
  private readonly inbox: Incoming[] = []
  private readonly waiters = new Set<() => void>()
  closeCode: number | null = null

  constructor() {
    this.ws = new WebSocket(base.replace('http', 'ws') + '/api/ws')
    this.ws.binaryType = 'arraybuffer'
    this.ws.addEventListener('message', (event: MessageEvent) => {
      const data: unknown = event.data
      this.inbox.push(typeof data === 'string' ? { text: data } : { binary: new Uint8Array(data as ArrayBuffer) })
      this.wake()
    })
    this.ws.addEventListener('close', (event: CloseEvent) => {
      this.closeCode = event.code
      this.wake()
    })
  }

  private wake(): void {
    for (const waiter of this.waiters) waiter()
  }

  static async open(sessionToken?: string): Promise<Client> {
    const client = new Client()
    await new Promise<void>((resolve, reject) => {
      client.ws.addEventListener('open', () => resolve(), { once: true })
      client.ws.addEventListener('error', () => reject(new Error('WebSocket не открылся')), { once: true })
    })
    if (sessionToken) client.send({ type: 'auth', token: sessionToken })
    return client
  }

  send(frame: unknown): void {
    this.ws.send(JSON.stringify(frame))
  }

  /** Следующее сообщение, которое подходит под pick; остальные до него пропускаются. */
  async next<T>(pick: (item: Incoming) => T | undefined, what: string, ms = 8000): Promise<T> {
    const deadline = Date.now() + ms
    for (;;) {
      while (this.inbox.length > 0) {
        const value = pick(this.inbox.shift() as Incoming)
        if (value !== undefined) return value
      }
      if (this.closeCode !== null) throw new Error(`соединение закрыто (${this.closeCode}), ждали ${what}`)
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`нет сообщения: ${what}`)
      await new Promise<void>((resolve) => {
        const done = (): void => {
          this.waiters.delete(done)
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(done, left)
        this.waiters.add(done)
      })
    }
  }

  frame<K extends ServerFrame['type']>(type: K, ms?: number): Promise<Extract<ServerFrame, { type: K }>> {
    return this.next((item) => {
      if (!('text' in item)) return undefined
      const frame = parseJson(item.text)
      assert.ok(isServerFrame(frame), 'кадр сервера не прошёл проверку: ' + item.text)
      return frame.type === type ? (frame as Extract<ServerFrame, { type: K }>) : undefined
    }, type, ms)
  }

  binary(ms?: number): Promise<BinaryFrame> {
    return this.next((item) => ('binary' in item ? (unpackFrame(item.binary) ?? undefined) : undefined), 'двоичный кадр', ms)
  }

  text(ms?: number): Promise<string> {
    return this.next((item) => ('text' in item ? item.text : undefined), 'текст', ms)
  }

  async closed(ms = 10_000): Promise<number> {
    const deadline = Date.now() + ms
    while (this.closeCode === null && Date.now() < deadline) await wait(50)
    if (this.closeCode === null) throw new Error('соединение не закрылось')
    return this.closeCode
  }

  close(): void {
    this.ws.close()
  }
}

// ─── сценарий ────────────────────────────────────────────────────────────────

let pc: Keys
let phone: Keys
let pcClient: Client
let phoneClient: Client
let staleChallenge = ''
let staleAt = 0

before(async () => {
  pc = await keys(true)
  phone = await keys(false)
  await startServer(pc)
})

after(async () => {
  for (const client of [pcClient, phoneClient]) client?.close()
  await stopServer()
  rmSync(state, { recursive: true, force: true })
})

test('здоровье, оболочка и заголовки защиты', async () => {
  const health = await get('/api/health')
  assert.ok(isHealthResponse(health.body))
  assert.equal(health.body.version, 'test')
  for (const name of ['strict-transport-security', 'x-frame-options', 'referrer-policy', 'x-content-type-options']) {
    assert.ok(health.headers.get(name), name)
  }
  const shell = await fetch(base + '/')
  assert.equal(shell.status, 200)
  assert.match(shell.headers.get('content-security-policy') ?? '', /default-src 'self'/)
  assert.equal(shell.headers.get('access-control-allow-origin'), null, 'CORS нет')
  const etag = shell.headers.get('etag') ?? ''
  assert.equal((await fetch(base + '/', { headers: { 'If-None-Match': etag } })).status, 304)
  assert.equal((await fetch(base + '/nope.js')).status, 404)
  // загрузчик окон плагинов: своя CSP без сети; service worker и манифест сайта на месте
  const frameCsp = (await fetch(base + '/plugin-frame.html')).headers.get('content-security-policy') ?? ''
  assert.match(frameCsp, /script-src 'self' blob:/)
  assert.match(frameCsp, /connect-src 'none'/)
  const sw = await fetch(base + '/sw.js')
  assert.equal(sw.status, 200)
  assert.match(sw.headers.get('content-type') ?? '', /javascript/)
  assert.match(await (await fetch(base + '/manifest.webmanifest')).text(), /"display": "standalone"/)
  // вызов для проверки срока в конце сценария
  staleChallenge = await challenge(pc.id)
  staleAt = Date.now()
})

test('ПК входит своим ключом и подключается', async () => {
  const info = await get('/api/pair/info')
  assert.ok(isPairInfoResponse(info.body))
  assert.deepEqual(info.body.pc, { sign: pc.signKey, ecdh: pc.ecdhKey })
  assert.equal(info.body.pcOnline, false)
  const sealed = await sealPassword('пароль-пароль', pc.ecdhKey, phone.signKey, phone.ecdhKey)
  const offline = await post('/api/pair/start', { sign: phone.signKey, ecdh: phone.ecdhKey, name: 'iPhone', password: sealed })
  assert.equal(offline.status, 409)
  assert.equal(errorCode(offline), 'pc_offline')

  const session = await login(pc)
  assert.ok(isSessionResponse(session.body), JSON.stringify(session.body))
  assert.equal(session.body.role, 'pc')
  pcClient = await Client.open(session.body.token)
  const ready = await pcClient.frame('ready')
  assert.equal(ready.role, 'pc')
  assert.equal(ready.deviceId, pc.id)
  assert.equal(ready.pc.online, true)
  pcClient.send({ type: 'hello', version: '1.0.0', devices: [] })
  pcClient.ws.send(PING_TEXT)
  assert.equal(await pcClient.text(), PONG_TEXT, 'ping отвечается сразу')
})

test('привязка: пароль, код, сертификат', async () => {
  const sealed = await sealPassword('пароль-пароль', pc.ecdhKey, phone.signKey, phone.ecdhKey)
  const start = await post('/api/pair/start', { sign: phone.signKey, ecdh: phone.ecdhKey, name: '  iPhone, Safari ', password: sealed })
  assert.ok(isPairStartResponse(start.body), JSON.stringify(start.body))
  const pairingId = start.body.pairingId

  const request = await pcClient.frame('pairRequest')
  assert.equal(request.pairingId, pairingId)
  assert.equal(request.deviceId, phone.id, 'id считает сервер из ключа')
  assert.equal(request.name, 'iPhone, Safari')
  assert.equal(await openPassword(request.password, pc.ecdh.privateKey, request.sign, request.ecdh), 'пароль-пароль')

  const status = async (): Promise<PairStatus> => {
    const reply = await get('/api/pair/' + pairingId)
    assert.ok(isPairStatusResponse(reply.body), JSON.stringify(reply.body))
    return reply.body.status
  }
  assert.equal(await status(), 'pending')
  pcClient.send({ type: 'pairDecision', pairingId, status: 'code' })
  for (let i = 0; i < 20 && (await status()) !== 'code'; i++) await wait(100)
  assert.equal(await status(), 'code')

  const codeKeys = { phoneSign: phone.signKey, phoneEcdh: phone.ecdhKey, pcSign: pc.signKey, pcEcdh: pc.ecdhKey, pairingId }
  const phoneCode = await pairingCode(codeKeys)
  const pcCode = await pairingCode({ ...codeKeys, phoneSign: request.sign, phoneEcdh: request.ecdh })
  assert.equal(phoneCode, pcCode)

  // сертификат с чужими ключами сервер не принимает
  const thief = await keys(false)
  const bad = await signCert(pc.sign.privateKey, { deviceId: thief.id, name: 'вор', signKey: thief.signKey, ecdhKey: thief.ecdhKey, addedAt: Date.now() })
  pcClient.send({ type: 'pairDecision', pairingId, status: 'accepted', cert: bad })
  const refused = await pcClient.frame('error')
  assert.equal(refused.code, 'bad_request')
  // и подпись не ключом ПК тоже
  const unsigned = await signCert(thief.sign.privateKey, { deviceId: phone.id, name: 'iPhone', signKey: phone.signKey, ecdhKey: phone.ecdhKey, addedAt: Date.now() })
  pcClient.send({ type: 'pairDecision', pairingId, status: 'accepted', cert: unsigned })
  assert.equal((await pcClient.frame('error')).code, 'bad_request')

  const cert = await signCert(pc.sign.privateKey, { deviceId: phone.id, name: 'iPhone, Safari', signKey: phone.signKey, ecdhKey: phone.ecdhKey, addedAt: Date.now() })
  pcClient.send({ type: 'pairDecision', pairingId, status: 'accepted', cert })
  let final: unknown
  for (let i = 0; i < 20; i++) {
    final = (await get('/api/pair/' + pairingId)).body
    if (isPairStatusResponse(final) && final.status === 'accepted') break
    await wait(100)
  }
  assert.ok(isPairStatusResponse(final) && final.status === 'accepted' && final.cert, JSON.stringify(final))
  assert.equal(await checkCert(pc.signKey, final.cert), true, 'телефон проверяет сертификат ключом ПК')

  pcClient.send({ type: 'pairDecision', pairingId, status: 'rejected' })
  assert.equal((await pcClient.frame('error')).code, 'expired', 'завершённую привязку не изменить')
})

test('сессия телефона и пересылка кадров с рукопожатием', async () => {
  const session = await login(phone)
  assert.ok(isSessionResponse(session.body))
  assert.equal(session.body.role, 'device')
  phoneClient = await Client.open(session.body.token)
  const ready = await phoneClient.frame('ready')
  assert.equal(ready.role, 'device')
  assert.equal(ready.deviceId, phone.id)
  assert.deepEqual(ready.devices, [])
  assert.equal(ready.pc.online, true)
  assert.equal((await pcClient.frame('deviceOnline')).deviceId, phone.id)

  // телефон пишет в кадр нули вместо своего id: сервер ставит настоящий
  const start = await startHandshake(phone.id, phone.sign.privateKey)
  phoneClient.ws.send(packFrame({ kind: FRAME_HANDSHAKE, deviceId: '0'.repeat(32), payload: utf8(JSON.stringify(start.hs1)) }))
  const hs1Frame = await pcClient.binary()
  assert.equal(hs1Frame.kind, FRAME_HANDSHAKE)
  assert.equal(hs1Frame.deviceId, phone.id)
  const hs1 = parseJson(fromUtf8(hs1Frame.payload) ?? '')
  assert.ok(isHs1(hs1))
  const answer = await answerHandshake(hs1, phone.signKey, pc.sign.privateKey)
  pcClient.ws.send(packFrame({ kind: FRAME_HANDSHAKE, deviceId: phone.id, payload: utf8(JSON.stringify(answer.hs2)) }))
  const hs2Frame = await phoneClient.binary()
  const hs2 = parseJson(fromUtf8(hs2Frame.payload) ?? '')
  assert.ok(isHs2(hs2))
  const onPhone: Channel = await finishHandshake(start, hs2, pc.signKey)

  phoneClient.ws.send(packFrame({ kind: FRAME_SEALED, deviceId: phone.id, payload: await onPhone.seal({ type: 'call', seq: 1, channel: 'chat:list', args: [] }) }))
  const up = await pcClient.binary()
  assert.deepEqual(await answer.channel.open(up.payload), { type: 'call', seq: 1, channel: 'chat:list', args: [] })
  // часть файла 256 КиБ проходит через сервер одним кадром
  const big = toB64(randomBytes(256 * 1024))
  pcClient.ws.send(packFrame({ kind: FRAME_SEALED, deviceId: phone.id, payload: await answer.channel.seal({ type: 'fileChunk', data: big }) }))
  const down = await phoneClient.binary()
  assert.deepEqual(await onPhone.open(down.payload), { type: 'fileChunk', data: big })

  // ПК пишет неизвестному устройству
  pcClient.ws.send(packFrame({ kind: FRAME_SEALED, deviceId: 'f'.repeat(32), payload: randomBytes(32) }))
  const offline = await pcClient.frame('error')
  assert.equal(offline.code, 'device_offline')
  assert.equal(offline.deviceId, 'f'.repeat(32))
})

test('состояние ПК: блокировка, сон, возвращение', async () => {
  pcClient.send({ type: 'pcState', state: 'locked' })
  const locked = await phoneClient.frame('pcStatus')
  assert.deepEqual([locked.pc.online, locked.pc.state], [true, 'locked'])

  pcClient.send({ type: 'bye', reason: 'sleep' })
  const asleep = await phoneClient.frame('pcStatus')
  assert.deepEqual([asleep.pc.online, asleep.pc.state], [false, 'sleep'])
  assert.ok(asleep.pc.since > Date.now() - 10_000)
  await pcClient.closed()

  // телефон пишет ПК, которого нет
  phoneClient.ws.send(packFrame({ kind: FRAME_SEALED, deviceId: phone.id, payload: randomBytes(32) }))
  assert.equal((await phoneClient.frame('error')).code, 'pc_offline')

  pcClient = await Client.open(await token(pc))
  const ready = await pcClient.frame('ready')
  assert.deepEqual(ready.devices, [phone.id], 'ПК видит телефон в сети')
  const back = await phoneClient.frame('pcStatus')
  assert.deepEqual([back.pc.online, back.pc.state], [true, 'online'])
  pcClient.send({ type: 'hello', version: '1.0.0', devices: [phone.id] })
})

test('соединения: без входа, чужой токен, неверный кадр, повторное подключение', async () => {
  // Без входа сервер закрывает соединение будильником через 5 с. Hub получает закрытие с кодом 4001,
  // но локальный wrangler, вероятно из-за своего прокси, не рвёт TCP: клиент остаётся в CLOSING (2) без события close.
  // Сам клиент close не вызывал: CLOSING значит, что кадр закрытия пришёл от сервера.
  const silent = await Client.open()
  const started = Date.now()
  while (silent.ws.readyState === WebSocket.OPEN && Date.now() - started < 10_000) await wait(50)
  assert.notEqual(silent.ws.readyState, WebSocket.OPEN, 'соединение без входа не закрылось за 10 с')
  assert.ok(Date.now() - started >= 4000, 'без входа соединение живёт около 5 с')
  if (silent.closeCode !== null) assert.equal(silent.closeCode, CLOSE.unauthorized)

  const stranger = await Client.open(toB64(randomBytes(32)))
  assert.equal((await stranger.frame('error')).code, 'unauthorized')
  assert.equal(await stranger.closed(), CLOSE.unauthorized)

  const noisy = await Client.open(await token(phone))
  await noisy.frame('ready')
  assert.equal(await phoneClient.closed(), CLOSE.replaced, 'второе подключение того же телефона заменяет первое')
  noisy.send({ type: 'revoke', deviceId: phone.id })
  assert.equal(await noisy.closed(), CLOSE.badFrame, 'телефон не отключает устройства')

  phoneClient = await Client.open(await token(phone))
  await phoneClient.frame('ready')
})

test('сессии: чужой вызов, повтор, чужая подпись, неизвестное устройство дают 401', async () => {
  const thief = await keys(false)
  const forPc = await challenge(pc.id)
  // вызов выдан для id ПК, а подписан и предъявлен для телефона
  const swapped = await post('/api/session', { id: phone.id, challenge: forPc, sig: await sign(phone.sign.privateKey, sessionBytes(forPc, phone.id)) })
  assert.equal(swapped.status, 401)

  const value = await challenge(phone.id)
  const body = { id: phone.id, challenge: value, sig: await sign(phone.sign.privateKey, sessionBytes(value, phone.id)) }
  assert.equal((await post('/api/session', body)).status, 200)
  assert.equal((await post('/api/session', body)).status, 401, 'повтор того же вызова')

  const foreign = await challenge(phone.id)
  assert.equal((await post('/api/session', { id: phone.id, challenge: foreign, sig: await sign(thief.sign.privateKey, sessionBytes(foreign, phone.id)) })).status, 401)
  assert.equal((await login(thief)).status, 401, 'устройство не привязано')

  assert.equal((await post('/api/session', { id: phone.id })).status, 400)
  const plain = await fetch(base + '/api/session/challenge', { method: 'POST', body: JSON.stringify({ id: phone.id }) })
  assert.equal(plain.status, 400, 'без application/json тело не принимается')
  assert.equal((await post('/api/session/challenge', { id: phone.id }, { Origin: 'https://evil.example.com' })).status, 403)
})

test('отключение устройства на ПК и журнал', async () => {
  pcClient.send({ type: 'revoke', deviceId: phone.id })
  assert.equal((await phoneClient.frame('error')).code, 'revoked')
  assert.equal(await phoneClient.closed(), CLOSE.revoked)
  assert.equal((await login(phone)).status, 401, 'отключённое устройство не входит')

  pcClient.send({ type: 'auditGet' })
  const audit = await pcClient.frame('audit')
  const kinds = audit.entries.map((e) => e.kind)
  for (const kind of ['pair', 'paired', 'login', 'login_failed', 'revoked']) assert.ok(kinds.includes(kind as never), `${kind} в журнале: ${kinds}`)
  assert.ok(audit.entries[0].ts >= audit.entries[audit.entries.length - 1].ts, 'новые записи первыми')
})

test('привязка: не больше 10 попыток в час', async () => {
  const codes: number[] = []
  for (let i = 0; i < 10; i++) codes.push((await post('/api/pair/start', { bad: true })).status)
  assert.equal(codes.filter((c) => c === 429).length, 2, `две попытки ушли на привязку выше: ${codes}`)
  assert.equal(codes.at(-1), 429)
})

test('вызов живёт 60 с', async () => {
  const left = staleAt + 61_000 - Date.now()
  if (left > 0) await wait(left)
  const reply = await post('/api/session', { id: pc.id, challenge: staleChallenge, sig: await sign(pc.sign.privateKey, sessionBytes(staleChallenge, pc.id)) })
  assert.equal(reply.status, 401)
})

test('сервер с ключами другого ПК забывает устройства и сессии прошлого', async () => {
  const pcToken = await token(pc)
  pcClient.close()
  await stopServer()
  const other = await keys(true)
  await startServer(other)
  const info = await get('/api/pair/info')
  assert.ok(isPairInfoResponse(info.body))
  assert.equal(info.body.pc.sign, other.signKey)
  const old = await Client.open(pcToken)
  assert.equal(await old.closed(), CLOSE.unauthorized, 'токен прошлого ПК не действует')
  assert.equal((await login(pc)).status, 401)
  const fresh = await Client.open(await token(other))
  assert.equal((await fresh.frame('ready')).deviceId, other.id)
  fresh.close()
  pcClient = fresh
})
