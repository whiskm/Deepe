// Файлы частями: plugins/src/deepe.remote/shared/files.ts.
// Запуск: pnpm test:remote
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { test } from 'node:test'
import { Upload } from '../../plugins/src/deepe.remote/pc/files.ts'
import { concat, fromB64, randomBytes, toB64 } from '../../plugins/src/deepe.remote/shared/bytes.ts'
import { ChunkError, ChunkReceiver, canSend, chunkCount, chunkRange, needsAck } from '../../plugins/src/deepe.remote/shared/files.ts'
import { LIMITS, isFileChunkMessage, type FileChunkMessage } from '../../plugins/src/deepe.remote/shared/protocol.ts'

const ID = 'cd'.repeat(16)

/** Отправитель: файл в сообщения fileChunk, как их шлёт ПК. */
function split(file: Uint8Array, chunk: number = LIMITS.chunk): FileChunkMessage[] {
  const count = chunkCount(file.length, chunk)
  return Array.from({ length: count }, (_, index) => {
    const [start, end] = chunkRange(file.length, index, chunk)
    return { type: 'fileChunk', fileId: ID, index, last: index === count - 1, data: toB64(file.subarray(start, end)) }
  })
}

/** Получатель: проверка частей и сборка. */
function join(size: number, messages: FileChunkMessage[], chunk: number = LIMITS.chunk): Uint8Array {
  const receiver = new ChunkReceiver(size, chunkCount(size, chunk), chunk)
  const parts: Uint8Array[] = []
  for (const message of messages) {
    assert.ok(isFileChunkMessage(message))
    const data = fromB64(message.data)
    assert.ok(data)
    receiver.accept(message.index, message.last, data.length)
    parts.push(data)
  }
  receiver.finish()
  return concat(...parts)
}

test('число частей: пустой файл это одна часть', () => {
  assert.equal(chunkCount(0), 1)
  assert.equal(chunkCount(1), 1)
  assert.equal(chunkCount(LIMITS.chunk), 1)
  assert.equal(chunkCount(LIMITS.chunk + 1), 2)
  assert.equal(chunkCount(50 * 1024 * 1024), 200, 'файл 50 МБ это 200 частей')
})

test('сборка совпадает с исходником: настоящий размер части и пустой файл', () => {
  const file = randomBytes(LIMITS.chunk * 3 + 12345)
  const messages = split(file)
  assert.equal(messages.length, 4)
  assert.deepEqual(join(file.length, messages), file)
  assert.deepEqual(join(0, split(new Uint8Array(0))), new Uint8Array(0))
})

test('потеря последней части обнаруживается', () => {
  const file = randomBytes(10_000)
  const messages = split(file, 1000)
  const receiver = new ChunkReceiver(file.length, messages.length, 1000)
  for (const m of messages.slice(0, -1)) receiver.accept(m.index, m.last, (fromB64(m.data) ?? new Uint8Array()).length)
  assert.equal(receiver.done, false)
  assert.throws(() => receiver.finish(), ChunkError)
  assert.throws(() => join(file.length, messages.slice(0, -1), 1000), ChunkError)
})

test('пропуск, повтор, неверная длина и ранний признак last отклоняются', () => {
  const file = randomBytes(5000)
  const messages = split(file, 1000)
  assert.throws(() => join(file.length, [messages[0], messages[2]], 1000), /Пришла часть 3, ждали 2/)
  assert.throws(() => join(file.length, [messages[0], messages[0]], 1000), ChunkError)
  const short = { ...messages[1], data: toB64(randomBytes(999)) }
  assert.throws(() => join(file.length, [messages[0], short], 1000), ChunkError)
  const early = { ...messages[1], last: true }
  assert.throws(() => join(file.length, [messages[0], early], 1000), /раньше времени/)
  const noLast = { ...messages[4], last: false }
  assert.throws(() => join(file.length, [...messages.slice(0, 4), noLast], 1000), /Нет признака/)
  assert.throws(() => new ChunkReceiver(5000, 4, 1000), ChunkError)
})

test('подтверждения: каждая 8-я часть и последняя, окно 8 частей', () => {
  assert.deepEqual(
    Array.from({ length: 20 }, (_, i) => needsAck(i, i === 19)).flatMap((v, i) => (v ? [i] : [])),
    [7, 15, 19]
  )
  assert.equal(canSend(7, -1), true)
  assert.equal(canSend(8, -1), false, 'без подтверждения ПК ждёт')
  assert.equal(canSend(15, 7), true)
  assert.equal(canSend(16, 7), false)
})

test('выгрузка на ПК: части, пришедшие подряд без ожидания, дают один конец и целый файл', async () => {
  const inbox = await mkdtemp(joinPath(tmpdir(), 'deepe-inbox-'))
  try {
    const file = randomBytes(LIMITS.chunk * 2 + 5)
    const upload = await Upload.create(inbox, 'журнал.txt', file.length, false)
    // мост разбирает кадры по очереди, но сам Upload не должен закрыть файл дважды при наложении частей
    const results = await Promise.all(split(file).map((m) => upload.chunk(m.index, m.last, m.data)))
    assert.deepEqual(results.map((r) => r.done), [false, false, true])
    assert.deepEqual(new Uint8Array(await readFile(upload.path)), file)
  } finally {
    await rm(inbox, { recursive: true, force: true })
  }
})
