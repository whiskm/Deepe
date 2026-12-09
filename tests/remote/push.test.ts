// Уведомления Web Push: plugins/src/deepe.remote/pc/push.ts (раздел 10 плана).
// Запуск: pnpm test:remote
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { b64, fromUtf8, toB64, utf8 } from '../../plugins/src/deepe.remote/shared/bytes.ts'
import type { PushSubscriptionData } from '../../plugins/src/deepe.remote/shared/protocol.ts'
import type { JsonValue } from '../../plugins/sdk'
import {
  MAX_PUSH_PLAIN,
  Notifier,
  noteFor,
  checkVapidJwt,
  decryptPush,
  encryptPush,
  plainText,
  sendPush,
  shorten,
  vapidJwt,
  type PushNote
} from '../../plugins/src/deepe.remote/pc/push.ts'

/** Пример из приложения A RFC 8291. */
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  header: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  record: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ'
}

/** Закрытый ключ P-256 из 32 байт d и 65 байт открытого ключа: JWK для WebCrypto. */
async function ecKey(name: 'ECDH' | 'ECDSA', d: string, pub: string, usages: KeyUsage[]): Promise<CryptoKey> {
  const raw = b64(pub)
  const jwk: JsonWebKey = { kty: 'EC', crv: 'P-256', d, x: toB64(raw.subarray(1, 33)), y: toB64(raw.subarray(33)), ext: false }
  return crypto.subtle.importKey('jwk', jwk, { name, namedCurve: 'P-256' }, false, usages)
}

async function publicKey(name: 'ECDH' | 'ECDSA', raw: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', b64(raw), { name, namedCurve: 'P-256' }, true, [])
}

/** Подписка телефона с ключами, которые знает тест. */
async function phone(endpoint = 'https://fcm.googleapis.com/fcm/send/abc'): Promise<{ sub: PushSubscriptionData; key: CryptoKey }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const p256dh = toB64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  return { sub: { endpoint, keys: { p256dh, auth: toB64(crypto.getRandomValues(new Uint8Array(16))) } }, key: pair.privateKey }
}

test('RFC 8291, приложение A: шифротекст совпадает побайтно', async () => {
  const keys = { privateKey: await ecKey('ECDH', RFC.asPrivate, RFC.asPublic, ['deriveBits']), publicKey: await publicKey('ECDH', RFC.asPublic) }
  const sub: PushSubscriptionData = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: RFC.uaPublic, auth: RFC.auth } }
  const body = await encryptPush(sub, utf8(RFC.plaintext), { keys, salt: b64(RFC.salt) })
  const header = b64(RFC.header)
  assert.equal(toB64(body.subarray(0, header.length)), RFC.header)
  assert.equal(toB64(body.subarray(header.length)), RFC.record)
})

test('RFC 8291, приложение A: телефон расшифровывает пример', async () => {
  const body = new Uint8Array([...b64(RFC.header), ...b64(RFC.record)])
  const ua = await ecKey('ECDH', RFC.uaPrivate, RFC.uaPublic, ['deriveBits'])
  const plain = await decryptPush(body, ua, RFC.uaPublic, RFC.auth)
  assert.equal(plain && fromUtf8(plain), RFC.plaintext)
  const wrong = await phone()
  assert.equal(await decryptPush(body, wrong.key, RFC.uaPublic, RFC.auth), null, 'чужой ключ')
  const forged = new Uint8Array(body)
  forged[forged.length - 1] ^= 1
  assert.equal(await decryptPush(forged, ua, RFC.uaPublic, RFC.auth), null, 'подделка')
})

test('шифрование: каждое сообщение со своей солью и ключом, длинный текст отклонён', async () => {
  const { sub, key } = await phone()
  const a = await encryptPush(sub, utf8('Привет'))
  const b = await encryptPush(sub, utf8('Привет'))
  assert.notEqual(toB64(a), toB64(b))
  for (const body of [a, b]) assert.equal(fromUtf8((await decryptPush(body, key, sub.keys.p256dh, sub.keys.auth)) ?? new Uint8Array()), 'Привет')
  await assert.rejects(encryptPush(sub, new Uint8Array(MAX_PUSH_PLAIN + 1)), /слишком длинный/)
})

test('VAPID: JWT ES256 проверяется открытым ключом, aud это адрес сервиса', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = toB64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  const now = Date.UTC(2026, 11, 8, 12)
  const jwt = await vapidJwt('https://web.push.apple.com/QGuQyavXutnMH9e/abc', 'https://deepe-remote.example.workers.dev', pair.privateKey, now)
  const [header] = jwt.split('.')
  assert.deepEqual(JSON.parse(fromUtf8(b64(header)) ?? ''), { typ: 'JWT', alg: 'ES256' })
  assert.deepEqual(await checkVapidJwt(jwt, pub), {
    aud: 'https://web.push.apple.com',
    exp: now / 1000 + 12 * 3600,
    sub: 'https://deepe-remote.example.workers.dev'
  })
  const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  assert.equal(await checkVapidJwt(jwt, toB64(new Uint8Array(await crypto.subtle.exportKey('raw', other.publicKey)))), null)
  assert.equal(await checkVapidJwt(jwt.slice(0, -2) + 'AA', pub), null)
})

test('отправка: заголовки RFC 8030 и 8292, 404 и 410 значат «подписки нет»', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = toB64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  const { sub, key } = await phone()
  const note: PushNote = { title: 'Deepe', body: 'Готово', tag: 'chat-1', chat: '1' }
  const seen: Array<{ url: string; headers: Headers; body: Uint8Array }> = []
  let status = 201
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers), body: new Uint8Array(init?.body as ArrayBuffer) })
    return new Response(null, { status })
  }) as typeof fetch
  const sender = { vapid: { privateKey: pair.privateKey, publicKey: pub }, subject: 'https://deepe-remote.example.workers.dev', fetch: fetchStub }

  assert.deepEqual(await sendPush(sender, sub, note), { kind: 'sent' })
  const sent = seen[0]
  assert.equal(sent.url, sub.endpoint)
  assert.equal(sent.headers.get('content-encoding'), 'aes128gcm')
  assert.equal(sent.headers.get('ttl'), '600')
  assert.equal(sent.headers.get('urgency'), 'high')
  const auth = /^vapid t=([^,]+), k=(.+)$/.exec(sent.headers.get('authorization') ?? '')
  assert.ok(auth, 'Authorization: vapid t=…, k=…')
  assert.equal(auth[2], pub)
  assert.equal((await checkVapidJwt(auth[1], pub))?.aud, 'https://fcm.googleapis.com')
  const plain = await decryptPush(new Uint8Array(sent.body), key, sub.keys.p256dh, sub.keys.auth)
  assert.deepEqual(JSON.parse(fromUtf8(plain ?? new Uint8Array()) ?? ''), note)

  status = 410
  assert.deepEqual(await sendPush(sender, sub, note), { kind: 'gone' })
  status = 404
  assert.deepEqual(await sendPush(sender, sub, note), { kind: 'gone' })
  status = 429
  assert.equal((await sendPush(sender, sub, note)).kind, 'failed')

  status = 201
  await sendPush({ ...sender, stub: 'http://127.0.0.1:1/push' }, sub, note)
  assert.equal(seen.at(-1)?.url, 'http://127.0.0.1:1/push')
  assert.equal(seen.at(-1)?.headers.get('x-deepe-endpoint'), sub.endpoint)
})

test('текст уведомления: без разметки и тегов, не длиннее 100 символов', () => {
  assert.equal(plainText('[[mood:joy]] **Готово!** Файл `отчёт.md` лежит [здесь](https://x.y).'), 'Готово! Файл отчёт.md лежит здесь.')
  assert.equal(plainText('# Итог\n\n- первый\n- второй\n\n> цитата\n\n```js\nlet a = 1\n```'), 'Итог первый второй цитата let a = 1')
  assert.equal(plainText('a | b |\n|---|'), 'a b ---')
  const long = 'слово '.repeat(40).trim()
  const short = shorten(long)
  assert.equal([...short].length <= 100, true)
  assert.ok(short.endsWith('…'))
  assert.equal(shorten('коротко'), 'коротко')
  assert.equal([...shorten('😀'.repeat(150))].length, 100, 'эмодзи не режется пополам')
})

const ev = (type: string, payload: Record<string, JsonValue>): ['chat:event', JsonValue[]] => ['chat:event', [{ type, payload }]]

test('правила: только ходы с телефона, без «Остановить», текст по настройке', () => {
  const phone = { sessionId: 's1', origin: 'phone' }
  assert.equal(noteFor('done', { sessionId: 's1' }, 'Готово', true), null, 'ход с ПК')
  assert.equal(noteFor('done', { ...phone, aborted: true }, 'Готово', true), null)
  assert.equal(noteFor('start', phone, '', true), null)
  assert.deepEqual(noteFor('done', phone, '**Готово!** Файл `a.txt` лежит на столе.', true), { title: 'Deepe', body: 'Готово! Файл a.txt лежит на столе.', tag: 'chat-s1', chat: 's1' })
  assert.equal(noteFor('done', phone, '', true)?.body, 'Дипи ответила')
  assert.equal(noteFor('done', phone, 'Секретный ответ', false)?.body, 'Дипи ответила')
  assert.equal(noteFor('confirm', { ...phone, name: 'shell_run', args: '{}' }, '', true)?.body, 'Дипи просит подтвердить: команду')
  assert.equal(noteFor('confirm', { ...phone, message: 'Обновить Deepe до 0.22.0?' }, '', true)?.body, 'Дипи просит подтвердить: Обновить Deepe до 0.22.0')
  assert.equal(noteFor('confirm', { ...phone, pilot: true, name: 'ui_click' }, '', true)?.body, 'Дипи просит подтвердить: управление компьютером')
  assert.equal(noteFor('confirm', { ...phone, name: 'shell_run' }, '', false)?.body, 'Дипи ждёт подтверждения')
  assert.equal(noteFor('error', { ...phone, message: 'Нет ключа API' }, '', true)?.body, 'Задача остановилась: Нет ключа API')
  assert.equal(noteFor('error', { ...phone, message: 'Нет ключа API' }, '', false)?.body, 'Задача остановилась')
  assert.ok([...(noteFor('done', phone, 'а'.repeat(500), true)?.body ?? '')].length <= 100)
})

test('Notifier: последний ответ хода, только свёрнутые телефоны, 410 забывает подписку', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = toB64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  const a = await phone('https://fcm.googleapis.com/fcm/send/a')
  const b = await phone('https://web.push.apple.com/b')
  const keyOf = new Map([[a.sub.endpoint, a], [b.sub.endpoint, b]])
  const got: Array<{ endpoint: string; note: PushNote }> = []
  const gone: string[] = []
  const status = new Map<string, number>()
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    const endpoint = String(input)
    const target = keyOf.get(endpoint)
    assert.ok(target)
    const plain = await decryptPush(new Uint8Array(init?.body as ArrayBuffer), target.key, target.sub.keys.p256dh, target.sub.keys.auth)
    got.push({ endpoint, note: JSON.parse(fromUtf8(plain ?? new Uint8Array()) ?? '') as PushNote })
    return new Response(null, { status: status.get(endpoint) ?? 201 })
  }) as typeof fetch
  let visible: string[] = []
  let withText = true
  const notifier = new Notifier({
    subscriptions: () => [{ deviceId: 'A', subscription: a.sub }, { deviceId: 'B', subscription: b.sub }],
    visible: () => visible,
    pushText: () => withText,
    sender: () => ({ vapid: { privateKey: pair.privateKey, publicKey: pub }, subject: 'https://deepe-remote.example.workers.dev', fetch: fetchStub }),
    gone: (deviceId) => gone.push(deviceId),
    log: () => undefined
  })
  const phoneTurn = { sessionId: 's1', origin: 'phone' }

  await notifier.event(...ev('start', phoneTurn))
  await notifier.event(...ev('assistant', { sessionId: 's1', message: { role: 'assistant', content: 'Сейчас посмотрю.', tool_calls: [] } }))
  await notifier.event(...ev('assistant', { sessionId: 's1', message: { role: 'assistant', content: '' } }))
  await notifier.event(...ev('assistant', { sessionId: 's1', message: { role: 'assistant', content: 'Нашла: **3 файла**.' } }))
  visible = ['B']
  await notifier.event(...ev('done', phoneTurn))
  assert.deepEqual(got, [{ endpoint: a.sub.endpoint, note: { title: 'Deepe', body: 'Нашла: 3 файла.', tag: 'chat-s1', chat: 's1' } }])

  got.length = 0
  visible = []
  await notifier.event(...ev('done', { sessionId: 's1' }))
  await notifier.event('update:state', [{ type: 'done', payload: phoneTurn }])
  assert.equal(got.length, 0, 'ход с ПК и чужой канал')

  withText = false
  status.set(b.sub.endpoint, 410)
  await notifier.event(...ev('error', { ...phoneTurn, message: 'Сеть пропала' }))
  assert.deepEqual(got.map((g) => g.note.body).sort(), ['Задача остановилась', 'Задача остановилась'])
  assert.deepEqual(gone, ['B'])
})
