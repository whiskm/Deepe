// Шифрование «Удалённого подключения»: plugins/src/deepe.remote/shared/crypto.ts.
// Запуск: pnpm test:remote
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { b64, fromB64, randomBytes, toB64, utf8 } from '../../plugins/src/deepe.remote/shared/bytes.ts'
import {
  ChannelError,
  HandshakeError,
  answerHandshake,
  checkCert,
  checkPassword,
  exportPrivate,
  exportPublic,
  finishHandshake,
  generateKeys,
  hashPassword,
  idOf,
  importPrivate,
  openPassword,
  pairingCode,
  sealPassword,
  sessionBytes,
  sign,
  signCert,
  startHandshake,
  verify,
  type HandshakeStart
} from '../../plugins/src/deepe.remote/shared/crypto.ts'
import { isHs1, isHs2, isSealedPassword, isSignedCert } from '../../plugins/src/deepe.remote/shared/protocol.ts'

interface Party {
  sign: CryptoKeyPair
  ecdh: CryptoKeyPair
  signKey: string
  ecdhKey: string
  id: string
}

async function party(extractable = false): Promise<Party> {
  const signPair = await generateKeys('sign', extractable)
  const ecdhPair = await generateKeys('ecdh', extractable)
  const signKey = await exportPublic(signPair.publicKey)
  return { sign: signPair, ecdh: ecdhPair, signKey, ecdhKey: await exportPublic(ecdhPair.publicKey), id: await idOf(signKey) }
}

test('base64url: туда и обратно, посторонние символы отклоняются', () => {
  for (const n of [0, 1, 2, 3, 16, 65, 1000, 70000]) {
    const bytes = randomBytes(n)
    const text = toB64(bytes)
    assert.match(text, /^[A-Za-z0-9_-]*$/)
    assert.deepEqual(fromB64(text), bytes)
  }
  assert.equal(fromB64('ab+c'), null)
  assert.equal(fromB64('abc='), null)
  assert.equal(fromB64('a'), null)
})

test('ключи: открытый ключ 65 байт, id из 32 hex, закрытый ключ ПК переживает экспорт', async () => {
  const pc = await party(true)
  assert.equal(b64(pc.signKey).length, 65)
  assert.match(pc.id, /^[0-9a-f]{32}$/)
  assert.equal(await idOf(pc.signKey), pc.id)
  const restored = await importPrivate('sign', await exportPrivate(pc.sign.privateKey))
  const data = utf8('проверка')
  assert.equal(await verify(pc.signKey, await sign(restored, data), data), true)
  const phone = await party(false)
  await assert.rejects(exportPrivate(phone.sign.privateKey), 'ключ телефона неизвлекаемый')
})

test('подпись: чужой ключ, другие данные и мусор дают false', async () => {
  const a = await party()
  const b = await party()
  const data = sessionBytes(toB64(randomBytes(38)), a.id)
  const sig = await sign(a.sign.privateKey, data)
  assert.equal(await verify(a.signKey, sig, data), true)
  assert.equal(await verify(b.signKey, sig, data), false)
  assert.equal(await verify(a.signKey, sig, utf8('другое')), false)
  assert.equal(await verify(a.signKey, 'AAAA', data), false)
  assert.equal(await verify('мусор', sig, data), false)
  assert.equal(await verify(toB64(new Uint8Array(65)), sig, data), false, 'точка не на кривой')
})

test('код привязки: одинаковый у телефона и ПК, замена любого ключа меняет код', async () => {
  const phone = await party()
  const pc = await party()
  const pairingId = 'a'.repeat(32)
  // телефон считает из своих ключей и ключей ПК из /api/pair/info
  const onPhone = await pairingCode({ phoneSign: phone.signKey, phoneEcdh: phone.ecdhKey, pcSign: pc.signKey, pcEcdh: pc.ecdhKey, pairingId })
  // ПК считает из ключей телефона в pairRequest и своих
  const onPc = await pairingCode({ phoneSign: phone.signKey, phoneEcdh: phone.ecdhKey, pcSign: pc.signKey, pcEcdh: pc.ecdhKey, pairingId })
  assert.match(onPhone, /^\d{6}$/)
  assert.equal(onPhone, onPc)
  const other = await party()
  const base = { phoneSign: phone.signKey, phoneEcdh: phone.ecdhKey, pcSign: pc.signKey, pcEcdh: pc.ecdhKey, pairingId }
  for (const swap of [
    { phoneSign: other.signKey },
    { phoneEcdh: other.ecdhKey },
    { pcSign: other.signKey },
    { pcEcdh: other.ecdhKey },
    { pairingId: 'b'.repeat(32) }
  ]) {
    assert.notEqual(await pairingCode({ ...base, ...swap }), onPhone, JSON.stringify(Object.keys(swap)))
  }
})

test('пароль: телефон шифрует ключом ПК, ПК расшифровывает; подмена ключей телефона ломает расшифровку', async () => {
  const phone = await party()
  const pc = await party(true)
  const sealed = await sealPassword('пароль-для-дипи', pc.ecdhKey, phone.signKey, phone.ecdhKey)
  assert.ok(isSealedPassword(sealed))
  assert.ok(!JSON.stringify(sealed).includes('пароль'))
  assert.equal(await openPassword(sealed, pc.ecdh.privateKey, phone.signKey, phone.ecdhKey), 'пароль-для-дипи')
  const thief = await party()
  assert.equal(await openPassword(sealed, pc.ecdh.privateKey, thief.signKey, phone.ecdhKey), null, 'сервер подставил свой ключ подписи')
  assert.equal(await openPassword(sealed, pc.ecdh.privateKey, phone.signKey, thief.ecdhKey), null, 'сервер подставил свой ECDH')
  assert.equal(await openPassword(sealed, thief.ecdh.privateKey, phone.signKey, phone.ecdhKey), null, 'чужой ПК')
  const ct = b64(sealed.ct)
  ct[0] ^= 1
  assert.equal(await openPassword({ ...sealed, ct: toB64(ct) }, pc.ecdh.privateKey, phone.signKey, phone.ecdhKey), null)
})

test('пароль: PBKDF2 на ПК, сравнение хеша', async () => {
  const salt = randomBytes(16)
  const hash = await hashPassword('верный пароль', salt)
  assert.equal(hash.length, 32)
  assert.equal(await checkPassword('верный пароль', salt, hash), true)
  assert.equal(await checkPassword('неверный пароль', salt, hash), false)
  assert.equal(await checkPassword('верный пароль', randomBytes(16), hash), false)
})

test('сертификат устройства: подпись ПК, id совпадает с ключом', async () => {
  const phone = await party()
  const pc = await party(true)
  const signed = await signCert(pc.sign.privateKey, { deviceId: phone.id, name: 'iPhone, Safari', signKey: phone.signKey, ecdhKey: phone.ecdhKey, addedAt: 1_700_000_000_000 })
  assert.ok(isSignedCert(signed))
  assert.equal(await checkCert(pc.signKey, signed), true)
  assert.equal(await checkCert(phone.signKey, signed), false, 'чужой ключ ПК')
  assert.equal(await checkCert(pc.signKey, { ...signed, cert: { ...signed.cert, name: 'другое' } }), false)
  const other = await party()
  const wrongId = await signCert(pc.sign.privateKey, { ...signed.cert, signKey: other.signKey })
  assert.equal(await checkCert(pc.signKey, wrongId), false, 'id не от этого ключа')
})

async function handshake(): Promise<{ phone: Party; pc: Party; start: HandshakeStart }> {
  const phone = await party()
  const pc = await party(true)
  return { phone, pc, start: await startHandshake(phone.id, phone.sign.privateKey) }
}

test('рукопожатие: обе стороны получают одинаковые ключи', async () => {
  const { phone, pc, start } = await handshake()
  assert.ok(isHs1(start.hs1))
  const answer = await answerHandshake(start.hs1, phone.signKey, pc.sign.privateKey)
  assert.ok(isHs2(answer.hs2))
  const onPhone = await finishHandshake(start, answer.hs2, pc.signKey)
  const onPc = answer.channel
  assert.deepEqual(await onPc.open(await onPhone.seal({ type: 'call', seq: 1 })), { type: 'call', seq: 1 })
  assert.deepEqual(await onPhone.open(await onPc.seal({ type: 'reply', seq: 1, ok: true, value: 'привет' })), { type: 'reply', seq: 1, ok: true, value: 'привет' })
  // по 50 сообщений в обе стороны без ожидания: порядок счётчиков сохраняется
  const up = await Promise.all(Array.from({ length: 50 }, (_, i) => onPhone.seal({ i })))
  const got = await Promise.all(up.map((frame) => onPc.open(frame)))
  assert.deepEqual(got, Array.from({ length: 50 }, (_, i) => ({ i })))
  // ключи направлений разные: свой кадр сам себе не открывается
  const echo = await onPhone.seal({ x: 1 })
  await assert.rejects(onPhone.open(echo), ChannelError)
})

test('рукопожатие: чужая подпись и устройство не из списка ПК дают ошибку', async () => {
  const { phone, pc, start } = await handshake()
  const thief = await party()
  await assert.rejects(answerHandshake(start.hs1, null, pc.sign.privateKey), HandshakeError)
  await assert.rejects(answerHandshake(start.hs1, thief.signKey, pc.sign.privateKey), HandshakeError)
  const forged = await startHandshake(phone.id, thief.sign.privateKey)
  await assert.rejects(answerHandshake(forged.hs1, phone.signKey, pc.sign.privateKey), HandshakeError)
  const swapped = { ...start.hs1, e: forged.hs1.e }
  await assert.rejects(answerHandshake(swapped, phone.signKey, pc.sign.privateKey), HandshakeError, 'сервер подменил одноразовый ключ')
  // телефон не принимает hs2, подписанный не ключом ПК из привязки
  const fakePc = await party(true)
  const fake = await answerHandshake(start.hs1, phone.signKey, fakePc.sign.privateKey)
  await assert.rejects(finishHandshake(start, fake.hs2, pc.signKey), HandshakeError)
  // hs2 от настоящего ПК для другого hs1 тоже не подходит
  const other = await startHandshake(phone.id, phone.sign.privateKey)
  const foreign = await answerHandshake(other.hs1, phone.signKey, pc.sign.privateKey)
  await assert.rejects(finishHandshake(start, foreign.hs2, pc.signKey), HandshakeError)
})

test('канал: повтор, пропуск и подделка кадра закрывают канал', async () => {
  const { phone, pc, start } = await handshake()
  const answer = await answerHandshake(start.hs1, phone.signKey, pc.sign.privateKey)
  const onPhone = await finishHandshake(start, answer.hs2, pc.signKey)

  const first = await onPhone.seal({ n: 1 })
  assert.deepEqual(await answer.channel.open(first), { n: 1 })
  await assert.rejects(answer.channel.open(first), ChannelError, 'повтор')
  assert.equal(answer.channel.closed, true)
  await assert.rejects(answer.channel.open(await onPhone.seal({ n: 2 })), ChannelError, 'после ошибки канал закрыт')

  const again = await handshake()
  const a2 = await answerHandshake(again.start.hs1, again.phone.signKey, again.pc.sign.privateKey)
  const p2 = await finishHandshake(again.start, a2.hs2, again.pc.signKey)
  await p2.seal({ n: 1 })
  await assert.rejects(a2.channel.open(await p2.seal({ n: 2 })), ChannelError, 'пропуск')

  const third = await handshake()
  const a3 = await answerHandshake(third.start.hs1, third.phone.signKey, third.pc.sign.privateKey)
  const p3 = await finishHandshake(third.start, a3.hs2, third.pc.signKey)
  const frame = await p3.seal({ n: 1 })
  frame[frame.length - 1] ^= 1
  await assert.rejects(a3.channel.open(frame), ChannelError, 'подделка')
})
