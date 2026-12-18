import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'
import type { VoiceSettings, VoiceStatus } from '../shared/voice'

type Model = VoiceSettings['model']
interface Asset { url: string; bytes: number; sha256: string }

// GitHub release asset digest и LFS SHA-256 многоязычных GGML (без суффикса .en).
const engine: Asset = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip',
  bytes: 8194445, sha256: '49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a'
}
const models: Record<Model, Asset> = {
  base: {
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
    bytes: 147951465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
  },
  small: {
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin',
    bytes: 487601967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b'
  }
}
const files = [
  'ggml-base.dll', 'ggml.dll', 'whisper-cli.exe', 'whisper.dll',
  ...['alderlake', 'cannonlake', 'cascadelake', 'haswell', 'icelake', 'sandybridge', 'skylakex', 'sse42', 'x64']
    .map(cpu => 'ggml-cpu-' + cpu + '.dll')
].sort()

async function verifyEngine(dir: string): Promise<void> {
  // Проверяем и распакованный комплект перед запуском, включая динамически загружаемые CPU-бэкенды.
  const names = await readdir(dir)
  if (names.length !== files.length || names.some(name => !files.includes(name))) throw Error('Неверный состав движка')
  const hash = createHash('sha256')
  for (const file of files) hash.update(await readFile(join(dir, file)))
  if (hash.digest('hex') !== 'e374c19076b19cab7bb6bad3833ba7721ec06ab09a77ffcc6c16482ae70eac7a') {
    throw Error('Повреждён движок Whisper. Скачайте его заново.')
  }
}

export async function download(asset: Asset, path: string, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
  const response = await fetch(asset.url, { signal })
  if (!response.ok || !response.body) throw Error('Не удалось скачать файл (HTTP ' + response.status + ')')
  const hash = createHash('sha256')
  const file = await open(path, 'wx')
  let size = 0
  try {
    const reader = response.body.getReader()
    try {
      while (true) {
        signal.throwIfAborted()
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > asset.bytes) throw Error('Превышен размер файла')
        hash.update(value)
        await file.writeFile(value)
        progress(size)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    if (size !== asset.bytes || hash.digest('hex') !== asset.sha256) throw Error('Не совпала контрольная сумма SHA-256')
  } finally {
    await file.close()
  }
}

export function validateWav(input: unknown): asserts input is ArrayBuffer {
  if (input instanceof ArrayBuffer && input.byteLength > 44 && input.byteLength <= 44 + 32000 * 300 && input.byteLength % 2 === 0) {
    const b = Buffer.from(input)
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.readUInt32LE(4) === b.length - 8 &&
        b.toString('latin1', 8, 16) === 'WAVEfmt ' && b.readUInt32LE(16) === 16 &&
        b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 && b.readUInt32LE(24) === 16000 &&
        b.readUInt32LE(28) === 32000 && b.readUInt16LE(32) === 2 && b.readUInt16LE(34) === 16 &&
        b.toString('latin1', 36, 40) === 'data' && b.readUInt32LE(40) === b.length - 44) return
  }
  throw Error('Ожидался WAV PCM 16 кГц, моно, 16 бит (до 5 минут)')
}

export function cleanTranscript(stdout: string): string {
  return stdout.replace(/\x1b\[[0-9;]*m/g, '').split(/[\r\n]+/)
    .map(line => line.trim().replace(/^\[\d\d:\d\d:\d\d[.,]\d+\s*-->\s*\d\d:\d\d:\d\d[.,]\d+\]\s*/, ''))
    .filter(line => !/^(?:whisper_\w+:|ggml_\w+:|system_info:|main: processing |load_backend:|read_audio_data:)/i.test(line))
    .join(' ').replace(/\[(?:BLANK_AUDIO|NO_SPEECH|MUSIC|SILENCE)\]/gi, ' ').replace(/\s+/g, ' ').trim()
}

function runCli(exe: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { cwd: dirname(exe), windowsHide: true, encoding: 'utf8', timeout: 180000 }, (err, stdout) => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) reject(signal.reason)
      else if (err) reject(Error(err.killed ? 'Превышено время распознавания' : 'Не удалось запустить Whisper или прочитать модель (код ' + err.code + ')'))
      else resolve(stdout)
    })
    // Ждём завершения процесса до удаления WAV: Windows может держать файл открытым.
    const cancel = (): void => { child.kill() }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export interface TranscribeOptions {
  /** точное распознавание: без неречевых токенов и без контекста прошлой фразы */
  accurate?: boolean
}

/** Аргументы whisper-cli: точный режим гасит неречевые пометки и не тянет контекст прошлой фразы. */
export function whisperArgs(model: string, path: string, language: VoiceSettings['language'], accurate = false): string[] {
  return ['-m', model, '-f', path, '-l', language, '--no-timestamps', '-np', ...(accurate ? ['-sns', '-mc', '0'] : [])]
}

export async function transcribe(wav: ArrayBuffer, exe: string, model: string, language: VoiceSettings['language'],
  signal: AbortSignal, run = runCli, temp = tmpdir(), options: TranscribeOptions = {}): Promise<string> {
  validateWav(wav)
  signal.throwIfAborted()
  const dir = await mkdtemp(join(temp, 'deepe-voice-'))
  try {
    const path = join(dir, 'input.wav')
    await writeFile(path, Buffer.from(wav), { mode: 0o600, signal })
    signal.throwIfAborted()
    const output = await run(exe, whisperArgs(model, path, language, options.accurate === true), signal)
    signal.throwIfAborted()
    const text = cleanTranscript(output)
    if (!text) throw Error('Не удалось разобрать речь. Попробуйте ещё раз.')
    return text
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

function size(path: string): number {
  try { return statSync(path).size } catch { return -1 }
}

export class VoiceEngine {
  private root: string
  private bin: string
  private installAbort?: AbortController
  private progress: number | null = null
  private error?: string
  private verified = new Map<Model, string>()
  private damaged = false

  constructor(root: string) {
    this.root = root
    this.bin = join(root, 'whisper-1.9.2')
  }

  private modelPath(model: Model): string { return join(this.root, 'ggml-' + model + '.bin') }

  status(model: Model): VoiceStatus {
    return {
      model, engineBytes: engine.bytes, modelBytes: models[model].bytes,
      engineReady: !this.damaged && files.every(file => size(join(this.bin, file)) > 0),
      modelReady: size(this.modelPath(model)) === models[model].bytes,
      progress: this.progress, error: this.error
    }
  }

  cancel(): void { this.installAbort?.abort() }

  async remove(model: Model): Promise<void> {
    if (this.installAbort) throw Error('Сначала отмените загрузку')
    await rm(this.modelPath(model), { force: true })
    this.verified.delete(model)
    this.error = undefined
  }

  async install(model: Model, notify: () => void): Promise<void> {
    if (this.installAbort) return
    const ctrl = this.installAbort = new AbortController()
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(30 * 60_000)])
    this.error = undefined
    this.progress = 0
    notify()
    let staging: string | undefined
    try {
      await mkdir(this.root, { recursive: true })
      staging = await mkdtemp(join(this.root, '.download-'))
      const { engineReady, modelReady } = this.status(model)
      const total = (engineReady ? 0 : engine.bytes) + (modelReady ? 0 : models[model].bytes)
      let received = 0
      const update = (bytes: number): void => {
        const percent = Math.min(99, Math.floor(100 * (received + bytes) / total))
        if (this.progress !== percent) {
          this.progress = percent
          notify()
        }
      }
      if (!engineReady) {
        const archive = join(staging, 'whisper.zip')
        await download(engine, archive, signal, update)
        const zip = await JSZip.loadAsync(await readFile(archive))
        const dir = join(staging, 'bin')
        await mkdir(dir)
        for (const name of files) {
          signal.throwIfAborted()
          const entry = zip.file('Release/' + name)
          if (!entry) throw Error('В архиве нет ' + name)
          await writeFile(join(dir, name), await entry.async('nodebuffer'))
        }
        await verifyEngine(dir)
        signal.throwIfAborted()
        await rm(this.bin, { recursive: true, force: true })
        await rename(dir, this.bin)
        this.damaged = false
        received += engine.bytes
      }
      if (!modelReady) {
        const path = join(staging, 'model.bin')
        await download(models[model], path, signal, update)
        signal.throwIfAborted()
        await rename(path, this.modelPath(model))
        this.verified.delete(model)
      }
    } catch (err) {
      if (!ctrl.signal.aborted) this.error = err instanceof Error ? err.message : 'Не удалось установить Whisper'
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true, maxRetries: 4 }).catch(() => { this.error = 'Не удалось удалить временные файлы загрузки' })
      this.installAbort = undefined
      this.progress = null
      notify()
    }
  }

  async recognize(wav: ArrayBuffer, { model, language, accurate }: VoiceSettings, signal: AbortSignal): Promise<string> {
    validateWav(wav)
    try { await verifyEngine(this.bin) } catch (err) {
      this.damaged = true
      throw err
    }
    const path = this.modelPath(model)
    const stat = statSync(path)
    const key = [stat.size, stat.ctimeMs, stat.mtimeMs].join(':')
    if (this.verified.get(model) !== key) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
      if (hash.digest('hex') !== models[model].sha256) throw Error('Модель повреждена. Удалите и скачайте её заново.')
      this.verified.set(model, key)
    }
    return transcribe(wav, join(this.bin, 'whisper-cli.exe'), path, language, signal, runCli, tmpdir(), { accurate: accurate !== false })
  }
}
