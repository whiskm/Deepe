// Протокол «Удалённого подключения»: plugins/src/deepe.remote/shared/protocol.ts.
// Каждая проверка принимает верный образец и отклоняет лишнее поле, пропущенное поле и неверный тип.
// Запуск: pnpm test:remote
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes, toB64 } from '../../plugins/src/deepe.remote/shared/bytes.ts'
import * as p from '../../plugins/src/deepe.remote/shared/protocol.ts'

const KEY = toB64(randomBytes(65))
const SIG = toB64(randomBytes(64))
const NONCE = toB64(randomBytes(16))
const TOKEN = toB64(randomBytes(32))
const ID = 'ab'.repeat(16)
const SEALED = { epk: KEY, iv: toB64(randomBytes(12)), ct: toB64(randomBytes(40)) }
const CERT = { deviceId: ID, name: 'iPhone, Safari', signKey: KEY, ecdhKey: KEY, addedAt: 1_700_000_000_000 }
const SIGNED = { cert: CERT, sig: SIG }
const STATUS = { online: true, state: 'online', since: 1_700_000_000_000 }
const SUB = { endpoint: 'https://web.push.apple.com/QGuQyavXutnMH', keys: { p256dh: KEY, auth: NONCE } }

/** optional: поля, без которых образец верен; free: поля с любым значением JSON */
type Sample = [name: string, check: p.Check<unknown>, sample: Record<string, unknown>, optional?: string[], free?: string[]]

const SAMPLES: Sample[] = [
  ['PcKeys', p.isPcKeys, { sign: KEY, ecdh: KEY }],
  ['SealedPassword', p.isSealedPassword, SEALED],
  ['DeviceCert', p.isDeviceCert, CERT],
  ['SignedCert', p.isSignedCert, SIGNED],
  ['HealthResponse', p.isHealthResponse, { ok: true, version: '1.0.0', protocol: 1 }],
  ['ErrorResponse', p.isErrorResponse, { error: 'pc_offline', message: 'ПК не в сети' }],
  ['PairInfoResponse', p.isPairInfoResponse, { pc: { sign: KEY, ecdh: KEY }, pcOnline: false, protocol: 1 }],
  ['PairStartRequest', p.isPairStartRequest, { sign: KEY, ecdh: KEY, name: 'Pixel 8', password: SEALED }],
  ['PairStartResponse', p.isPairStartResponse, { pairingId: ID }],
  ['PairStatusResponse', p.isPairStatusResponse, { status: 'accepted', cert: SIGNED }, ['cert']],
  ['ChallengeRequest', p.isChallengeRequest, { id: ID }],
  ['ChallengeResponse', p.isChallengeResponse, { challenge: toB64(randomBytes(38)) }],
  ['SessionRequest', p.isSessionRequest, { id: ID, challenge: toB64(randomBytes(38)), sig: SIG }],
  ['SessionResponse', p.isSessionResponse, { token: TOKEN, role: 'device', expiresAt: 1 }],
  ['AuthFrame', p.isAuthFrame, { type: 'auth', token: TOKEN }],
  ['ByeFrame', p.isByeFrame, { type: 'bye', reason: 'sleep' }],
  ['HelloFrame', p.isHelloFrame, { type: 'hello', version: '1.0.0', devices: [ID] }],
  ['PairDecisionFrame', p.isPairDecisionFrame, { type: 'pairDecision', pairingId: ID, status: 'accepted', cert: SIGNED }, ['cert']],
  ['RevokeFrame', p.isRevokeFrame, { type: 'revoke', deviceId: ID }],
  ['PcStateFrame', p.isPcStateFrame, { type: 'pcState', state: 'locked' }],
  ['AuditGetFrame', p.isAuditGetFrame, { type: 'auditGet' }],
  ['ReadyFrame', p.isReadyFrame, { type: 'ready', role: 'pc', deviceId: ID, pc: STATUS, devices: [ID] }],
  ['PcStatusFrame', p.isPcStatusFrame, { type: 'pcStatus', pc: STATUS }],
  [
    'PairRequestFrame',
    p.isPairRequestFrame,
    { type: 'pairRequest', pairingId: ID, deviceId: ID, sign: KEY, ecdh: KEY, name: 'iPhone', password: SEALED, country: 'RU', at: 1 }
  ],
  ['DeviceOnlineFrame', p.isDeviceOnlineFrame, { type: 'deviceOnline', deviceId: ID }],
  ['DeviceOfflineFrame', p.isDeviceOfflineFrame, { type: 'deviceOffline', deviceId: ID }],
  ['AuditFrame', p.isAuditFrame, { type: 'audit', entries: [{ ts: 1, kind: 'paired', detail: 'iPhone' }] }],
  ['ErrorFrame', p.isErrorFrame, { type: 'error', code: 'device_offline', message: 'нет', deviceId: ID }, ['deviceId']],
  ['Hs1', p.isHs1, { type: 'hs1', deviceId: ID, e: KEY, n: NONCE, sig: SIG }],
  ['Hs2', p.isHs2, { type: 'hs2', e: KEY, n: NONCE, sig: SIG }],
  ['CallMessage', p.isCallMessage, { type: 'call', seq: 1, channel: 'chat:send', args: ['привет', { a: [1, null] }] }],
  ['SendMessage', p.isSendMessage, { type: 'send', channel: 'chat:stop', args: [] }],
  ['FileGetMessage', p.isFileGetMessage, { type: 'fileGet', seq: 2, ref: { kind: 'out', id: 'f1' } }],
  ['FileAckMessage', p.isFileAckMessage, { type: 'fileAck', fileId: ID, index: 7 }],
  ['FileCancelMessage', p.isFileCancelMessage, { type: 'fileCancel', fileId: ID }],
  ['UploadMessage', p.isUploadMessage, { type: 'upload', uploadId: ID, name: 'фото.jpg', size: 10, attach: true }],
  ['UploadChunkMessage', p.isUploadChunkMessage, { type: 'uploadChunk', uploadId: ID, index: 0, last: true, data: NONCE }],
  ['VisibleMessage', p.isVisibleMessage, { type: 'visible', value: false }],
  ['PushSubscribeMessage', p.isPushSubscribeMessage, { type: 'pushSubscribe', subscription: SUB }],
  ['PushUnsubscribeMessage', p.isPushUnsubscribeMessage, { type: 'pushUnsubscribe' }],
  ['BundleGetMessage', p.isBundleGetMessage, { type: 'bundleGet', seq: 3 }],
  ['BundleFileMessage', p.isBundleFileMessage, { type: 'bundleFile', seq: 4, path: 'panel/index.html' }],
  ['PluginFileMessage', p.isPluginFileMessage, { type: 'pluginFile', seq: 5, pluginId: 'deepe.immersion', path: 'views/main.html' }],
  ['ReplyMessage', p.isReplyMessage, { type: 'reply', seq: 1, ok: false, value: null, error: 'Меняется только на ПК' }, ['value', 'error'], ['value']],
  ['EventMessage', p.isEventMessage, { type: 'event', channel: 'chat:event', args: [{ type: 'delta', text: 'а' }] }],
  ['FileMetaMessage', p.isFileMetaMessage, { type: 'fileMeta', seq: 2, fileId: ID, name: 'реферат.docx', mime: 'application/octet-stream', size: 300000, chunks: 2 }],
  ['FileChunkMessage', p.isFileChunkMessage, { type: 'fileChunk', fileId: ID, index: 1, last: true, data: NONCE }],
  ['UploadAckMessage', p.isUploadAckMessage, { type: 'uploadAck', uploadId: ID, index: 7 }],
  ['UploadDoneMessage', p.isUploadDoneMessage, { type: 'uploadDone', uploadId: ID, path: 'C:\\Users\\me\\remote-inbox\\фото.jpg' }],
  ['UploadErrorMessage', p.isUploadErrorMessage, { type: 'uploadError', uploadId: ID, error: 'Файл больше 25 МБ' }],
  ['BundleMessage', p.isBundleMessage, { type: 'bundle', seq: 3, version: '0123456789abcdef', files: ['panel/index.html'] }],
  ['VapidMessage', p.isVapidMessage, { type: 'vapid', key: KEY }]
]

/** Значение другого типа для поля. */
function wrongType(value: unknown): unknown {
  if (typeof value === 'string') return 12345
  if (typeof value === 'number') return '1'
  if (typeof value === 'boolean') return 'true'
  if (Array.isArray(value)) return { 0: value[0] }
  return 'объект'
}

for (const [name, check, sample, optional = [], free = []] of SAMPLES) {
  test(`${name}: образец проходит, лишнее, пропущенное и неверное поле отклоняются`, () => {
    assert.equal(check(sample), true, 'образец')
    assert.equal(check(JSON.parse(JSON.stringify(sample))), true, 'после JSON')
    assert.equal(check({ ...sample, extra: 1 }), false, 'лишнее поле')
    assert.equal(check(JSON.parse(`{"__proto__":{"x":1},${JSON.stringify(sample).slice(1)}`)), false, '__proto__')
    assert.equal(check(null), false)
    assert.equal(check([sample]), false)
    assert.equal(check('строка'), false)
    for (const key of Object.keys(sample)) {
      const { [key]: _, ...rest } = sample
      assert.equal(check(rest), optional.includes(key), `без поля ${key}`)
      if (!free.includes(key)) assert.equal(check({ ...sample, [key]: wrongType(sample[key]) }), false, `неверный тип ${key}`)
    }
  })
}

test('объединения: неизвестный тип и кадр чужой роли отклоняются', () => {
  assert.equal(p.isPcFrame({ type: 'hello', version: '1', devices: [] }), true)
  assert.equal(p.isDeviceFrame({ type: 'hello', version: '1', devices: [] }), false, 'hello только от ПК')
  assert.equal(p.isDeviceFrame({ type: 'revoke', deviceId: ID }), false, 'телефон не отключает устройства')
  assert.equal(p.isDeviceFrame({ type: 'auth', token: TOKEN }), true)
  assert.equal(p.isServerFrame({ type: 'ping' }), false)
  assert.equal(p.isPhoneMessage({ type: 'reply', seq: 1, ok: true }), false, 'reply только от ПК')
  assert.equal(p.isPcMessage({ type: 'reply', seq: 1, ok: true }), true)
  assert.equal(p.isPhoneMessage({ type: 'toString' }), false)
  assert.equal(p.isPhoneMessage({ type: '__proto__' }), false)
})

test('поля: длины, символы и границы', () => {
  assert.equal(p.isPairStartRequest({ sign: KEY, ecdh: KEY, name: 'a'.repeat(65), password: SEALED }), false, 'длинное имя')
  assert.equal(p.isPairStartRequest({ sign: KEY, ecdh: KEY, name: '   ', password: SEALED }), false, 'пустое имя')
  assert.equal(p.isPairStartRequest({ sign: KEY, ecdh: KEY, name: 'a\nb', password: SEALED }), false, 'перевод строки в имени')
  assert.equal(p.isPairStartRequest({ sign: KEY, ecdh: KEY, name: 'a\u202eb\u2028', password: SEALED }), false, 'разделитель строк')
  assert.equal(p.isAuthFrame({ type: 'auth', token: TOKEN + 'A' }), false, 'длина токена')
  assert.equal(p.isAuthFrame({ type: 'auth', token: TOKEN.slice(0, -1) + '+' }), false, 'символ вне base64url')
  assert.equal(p.isRevokeFrame({ type: 'revoke', deviceId: ID.toUpperCase() }), false, 'id только строчными')
  assert.equal(p.isCallMessage({ type: 'call', seq: -1, channel: 'a', args: [] }), false, 'seq < 0')
  assert.equal(p.isCallMessage({ type: 'call', seq: 1.5, channel: 'a', args: [] }), false, 'seq дробный')
  assert.equal(p.isCallMessage({ type: 'call', seq: 1, channel: '', args: [] }), false, 'пустой канал')
  assert.equal(p.isCallMessage({ type: 'call', seq: 1, channel: 'a', args: new Array(33).fill(0) }), false, '33 аргумента')
  let deep: unknown = 1
  for (let i = 0; i < 40; i++) deep = [deep]
  assert.equal(p.isCallMessage({ type: 'call', seq: 1, channel: 'a', args: [deep] }), false, 'вложенность 40')
  assert.equal(p.isJson(Number.NaN), false)
  assert.equal(p.isJson(new Date()), false)
  const big = toB64(randomBytes(p.LIMITS.chunk))
  assert.equal(p.isFileChunkMessage({ type: 'fileChunk', fileId: ID, index: 0, last: true, data: big }), true, 'часть 256 КиБ')
  assert.equal(p.isFileChunkMessage({ type: 'fileChunk', fileId: ID, index: 0, last: true, data: big + 'AAAA' }), false, 'часть больше 256 КиБ')
  assert.equal(p.isFileRef({ kind: 'download', token: 'x' }), true)
  assert.equal(p.isFileRef({ kind: 'download', id: 'x' }), false)
})

test('адрес уведомлений: только https сервисов Apple, Google, Mozilla, Microsoft', () => {
  for (const ok of [
    'https://web.push.apple.com/QGuQyavXutnMH',
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA'
  ]) {
    assert.equal(p.isPushEndpoint(ok), true, ok)
  }
  for (const bad of [
    'http://web.push.apple.com/x',
    'https://evil.example.com/x',
    'https://fcm.googleapis.com.evil.com/x',
    'https://push.apple.com.evil.com/x',
    'https://evilpush.apple.com/x',
    'https://user:pass@fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://notify.windows.com.attacker.net/x',
    'not a url',
    'https://fcm.googleapis.com/' + 'a'.repeat(2048)
  ]) {
    assert.equal(p.isPushEndpoint(bad), false, bad)
  }
})

test('двоичный кадр: заголовок 17 байт, неверный вид и размер отклоняются', () => {
  const payload = randomBytes(100)
  const packed = p.packFrame({ kind: p.FRAME_SEALED, deviceId: ID, payload })
  assert.equal(packed.length, 117)
  const back = p.unpackFrame(packed)
  assert.ok(back)
  assert.equal(back.kind, p.FRAME_SEALED)
  assert.equal(back.deviceId, ID)
  assert.deepEqual(back.payload, payload)
  const bad = packed.slice()
  bad[0] = 9
  assert.equal(p.unpackFrame(bad), null)
  assert.equal(p.unpackFrame(packed.subarray(0, 16)), null)
  assert.equal(p.unpackFrame(new Uint8Array(p.LIMITS.binary + 1)), null)
  assert.throws(() => p.packFrame({ kind: p.FRAME_HANDSHAKE, deviceId: 'xyz', payload }))
})
