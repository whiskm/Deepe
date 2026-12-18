import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanTranscript, download, transcribe, validateWav, VoiceEngine, whisperArgs } from '../../src/main/voice.ts'
import { encodeWav, insertSpeech, meterLevel, rms, SpeechPause, voiceGain } from '../../src/renderer/shared/voice-audio.ts'
import { fieldByKey, defaultsFromSchema } from '../../src/shared/schema.ts'

async function temporary(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'deepe-test-voice-'))
  try { await run(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

const wav = encodeWav([new Float32Array([-2, -0.5, 0]), new Float32Array([0.5, 2])])

test('voice defaults require preview and use the multilingual base model', () => {
  const values = defaultsFromSchema()
  assert.equal(values['voice.autoSend'], false)
  assert.equal(values['voice.silenceStop'], true)
  assert.equal(values['voice.model'], 'base')
  assert.equal(values['voice.hotkey'], 'Alt+V')
  assert.equal(values['voice.language'], 'auto')
})

test('WAV is signed PCM16 LE mono, 16 kHz, with saturated peaks', () => {
  validateWav(wav)
  const data = Buffer.from(wav)
  assert.equal(data.length, 54)
  assert.equal(data.readUInt32LE(24), 16000)
  assert.equal(data.readUInt16LE(22), 1)
  assert.equal(data.readUInt16LE(34), 16)
  assert.deepEqual([44, 46, 48, 50, 52].map(i => data.readInt16LE(i)), [-32768, -16384, 0, 16384, 32767])
  validateWav(encodeWav([new Float32Array(16000 * 300)]))
})

test('reject bad WAV header, wrong frame length, empty and oversized IPC buffers', () => {
  for (const i of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const copy = wav.slice(0)
    new Uint8Array(copy)[i] ^= 1
    assert.throws(() => validateWav(copy), /WAV/)
  }
  for (const value of [null, {}, new Uint8Array(wav), wav.slice(0, -1), encodeWav([]), new ArrayBuffer(46 + 32000 * 300)]) {
    assert.throws(() => validateWav(value), /WAV/)
  }
})

test('RMS and silence timer require speech, ignore a click, restart after speech resumes', () => {
  const vad = new SpeechPause()
  const quiet = new Float32Array(1600)
  const speech = quiet.slice().fill(0.5)
  assert.equal(rms(speech), 0.5)
  vad.update(speech.slice(0, 128), 1500)
  for (let i = 0; i < 30; i++) assert.equal(vad.update(quiet, 1500), false)
  vad.update(speech, 1500)
  for (let i = 0; i < 14; i++) assert.equal(vad.update(quiet, 1500), false)
  vad.update(speech, 1500)
  for (let i = 0; i < 14; i++) assert.equal(vad.update(quiet, 1500), false)
  assert.equal(vad.update(quiet, 1500), true)
})

test('insert into a draft without replacing existing text', () => {
  assert.deepEqual(insertSpeech('до после', 2, 'текст'), { value: 'до текст после', caret: 8 })
  assert.equal(insertSpeech('вопрос', null, 'ещё').value, 'вопрос ещё')
  assert.equal(insertSpeech('текст', 0, 'мой').value, 'мой текст')
  assert.equal(insertSpeech('Привет!', 6, 'Дипи').value, 'Привет Дипи!')
})

test('whisper stdout strips timestamps, diagnostics, ANSI and silence, keeps code and Cyrillic', () => {
  assert.equal(cleanTranscript('whisper_init: loading\r\n[00:00:00.000 --> 00:00:01.000]  Открой\n\x1b[32m[README]\x1b[0m\n [BLANK_AUDIO]'), 'Открой [README]')
  assert.equal(cleanTranscript('  [MUSIC]\r\n[NO_SPEECH]'), '')
})

test('CLI receives requested arguments and WAV, temp directory removed on success', () => temporary(async dir => {
  const text = await transcribe(wav, 'whisper-cli.exe', 'my model.bin', 'ru', new AbortController().signal,
    async (exe, args) => {
      assert.equal(exe, 'whisper-cli.exe')
      assert.deepEqual(args, ['-m', 'my model.bin', '-f', args[3], '-l', 'ru', '--no-timestamps', '-np'])
      assert.deepEqual(await readFile(args[3]), Buffer.from(wav))
      return '  Текст\nзадачи  '
    }, dir)
  assert.equal(text, 'Текст задачи')
  assert.deepEqual(await readdir(dir), [])
}))

test('CLI errors, no speech, spawn failure and cancellation never leave a WAV', () => temporary(async dir => {
  for (const mode of ['error', 'silence', 'abort', 'spawn', 'before']) {
    const ctrl = new AbortController()
    if (mode === 'before') ctrl.abort()
    await assert.rejects(transcribe(wav, join(dir, 'missing.exe'), 'm', 'auto', ctrl.signal,
      mode === 'spawn' ? undefined : async (_exe, args) => {
        assert.deepEqual(await readFile(args[3]), Buffer.from(wav))
        if (mode === 'abort') ctrl.abort()
        if (mode === 'error') throw Error('CLI failed')
        return mode === 'silence' ? '[BLANK_AUDIO]' : 'Не вставлять'
      }, dir), /aborted|CLI failed|разобрать речь|запустить Whisper/)
    assert.deepEqual(await readdir(dir), [])
  }
}))

test('download verifies SHA-256 and size, reports progress and supports abort', () => temporary(async dir => {
  const asset = { url: 'data:application/octet-stream,abc', bytes: 3, sha256: createHash('sha256').update('abc').digest('hex') }
  const ctrl = new AbortController()
  let size = 0
  await download(asset, join(dir, 'ok'), ctrl.signal, bytes => { size = bytes })
  assert.equal(size, 3)
  assert.equal(await readFile(join(dir, 'ok'), 'utf8'), 'abc')
  await assert.rejects(download({ ...asset, sha256: '' }, join(dir, 'bad'), ctrl.signal, () => {}), /SHA-256/)
  await assert.rejects(download({ ...asset, bytes: 2 }, join(dir, 'large'), ctrl.signal, () => {}), /размер/)
  ctrl.abort()
  await assert.rejects(download(asset, join(dir, 'abort'), ctrl.signal, () => {}), { name: 'AbortError' })
}))

test('cancelled and corrupted installation removes staging, does not publish incomplete files', async t => temporary(async dir => {
  const instance = new VoiceEngine(dir)
  const fake = t.mock.method(globalThis, 'fetch', async () => new Response('wrong'))
  await instance.install('base', () => {})
  assert.match(instance.status('base').error ?? '', /SHA-256/)
  assert.deepEqual(await readdir(dir), [])
  fake.mock.mockImplementation(async () => { instance.cancel(); return new Response('partial') })
  await instance.install('small', () => {})
  const state = instance.status('small')
  assert.equal(state.error, undefined)
  assert.equal(state.progress, null)
  assert.equal(state.engineReady || state.modelReady, false)
  assert.deepEqual(await readdir(dir), [])
}))

test('quiet speech below the old threshold starts the pause timer, sub-threshold noise does not', () => {
  const vad = new SpeechPause()
  const noise = new Float32Array(128).fill(.001)
  const quiet = new Float32Array(128).fill(.005)
  for (let i = 0; i < 300; i++) assert.equal(vad.update(noise, 1600), false)
  assert.equal(vad.heard, false)
  for (let i = 0; i < 12; i++) vad.update(quiet, 1600)
  assert.equal(vad.heard, true)
  for (let i = 0; i < 100; i++) vad.update(noise, 1600)
  assert.equal(vad.progress(1600), .5)
  vad.update(quiet, 1600)
  assert.equal(vad.progress(1600), 0)
  for (let i = 0; i < 199; i++) assert.equal(vad.update(noise, 1600), false)
  assert.equal(vad.update(noise, 1600), true)
})

test('a steady background after loud speech does not keep the microphone on', () => {
  const vad = new SpeechPause()
  const voice = new Float32Array(160).fill(.35)
  const hum = new Float32Array(160).fill(.012)
  for (let i = 0; i < 50; i++) vad.update(voice, 1800)
  for (let i = 0; i < 179; i++) assert.equal(vad.update(hum, 1800), false)
  assert.equal(vad.update(hum, 1800), true)
})

test('gain raises quiet PCM without clipping and the meter responds to whispers', () => {
  assert.equal(voiceGain(.9), 1)
  assert.equal(voiceGain(0), 1)
  assert.equal(voiceGain(.015), 6)
  const data = encodeWav([new Float32Array([.1, -.1])], voiceGain(.1))
  validateWav(data)
  assert.ok(Math.abs(new DataView(data).getInt16(44, true) / 32767 - .35) < .001)
  assert.equal(meterLevel(0), 0)
  assert.ok(meterLevel(.005) > 0 && meterLevel(.005) < meterLevel(.25))
  assert.equal(meterLevel(1), 1)
})

test('voice tuning defaults: system microphone, 100 % gain, noise filter on, exact mode on', () => {
  const v = defaultsFromSchema()
  assert.equal(v['voice.micId'], '')
  assert.equal(v['voice.gain'], 100)
  assert.equal(v['voice.noiseSuppression'], true)
  assert.equal(v['voice.echoCancellation'], false)
  assert.equal(v['voice.highpass'], true)
  assert.equal(v['voice.autoLevel'], true)
  assert.equal(v['voice.accurate'], true)
  // ни одну из настроек голоса Дипи не может предложить поменять: их меняет только пользователь
  for (const key of ['voice.micId', 'voice.gain', 'voice.noiseSuppression', 'voice.echoCancellation', 'voice.highpass', 'voice.autoLevel', 'voice.accurate']) {
    assert.notEqual(v[key], undefined, key)
    assert.equal(fieldByKey(key)?.agent, undefined, key)
  }
})

test('exact mode asks whisper to drop non-speech tokens and past context, plain mode keeps old args', () => {
  assert.deepEqual(whisperArgs('m.bin', 'in.wav', 'ru'), ['-m', 'm.bin', '-f', 'in.wav', '-l', 'ru', '--no-timestamps', '-np'])
  assert.deepEqual(whisperArgs('m.bin', 'in.wav', 'auto', true), ['-m', 'm.bin', '-f', 'in.wav', '-l', 'auto', '--no-timestamps', '-np', '-sns', '-mc', '0'])
})
