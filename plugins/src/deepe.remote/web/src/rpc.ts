/**
 * Сообщения телефона внутри канала (docs/REMOTE_PLAN.md, разделы 8, 9.5, 9.6 и 12): вызовы каналов
 * панели, события, файлы с ПК частями и выгрузка файлов на ПК. Канал закрылся: все ожидания
 * получают ошибку «Связь с ПК прервалась».
 */
import { fromB64, randomBytes, toB64, toHex, type Bytes } from '../../shared/bytes.ts'
import { ChunkError, ChunkReceiver, canSend, chunkCount, chunkRange, needsAck } from '../../shared/files.ts'
import {
  LIMITS,
  type BundleMessage,
  type FileMetaMessage,
  type FileRef,
  type JsonValue,
  type PcMessage,
  type PhoneMessage,
  type ReplyMessage
} from '../../shared/protocol.ts'
import type { Link } from './link.ts'

type Listener = (...args: JsonValue[]) => void
type SeqAnswer = ReplyMessage | BundleMessage | FileMetaMessage

interface Waiter {
  resolve(message: SeqAnswer): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface Download {
  meta: FileMetaMessage
  receiver: ChunkReceiver
  parts: Bytes[]
  progress?: (part: number) => void
  resolve(file: FileData): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface UploadState {
  acked: number
  wake: (() => void) | null
  failed: Error | null
  resolve(path: string): void
  reject(err: Error): void
}

export interface FileData {
  name: string
  mime: string
  blob: Blob
}

/** Запрос файла: файл панели, окна плагина или файл Дипи. */
export type FileRequest =
  | { type: 'bundleFile'; path: string }
  | { type: 'pluginFile'; pluginId: string; path: string }
  | { type: 'fileGet'; ref: FileRef }

/** Ответ ПК на вызов: столько ждём, потом считаем канал сломанным. */
const CALL_MS = 120_000
/** между частями файла */
const CHUNK_MS = 60_000

export class LinkLost extends Error {
  constructor() {
    super('Связь с ПК прервалась')
  }
}

export class Rpc {
  private readonly link: Link
  private seq = 0
  private readonly waiters = new Map<number, Waiter>()
  private readonly downloads = new Map<string, Download>()
  private readonly uploads = new Map<string, UploadState>()
  private readonly listeners = new Map<string, Set<Listener>>()
  /** ключ VAPID от ПК: первое сообщение канала (web/src/push.ts) */
  onVapid: (key: string) => void = () => undefined

  constructor(link: Link) {
    this.link = link
  }

  // ─── от ПК ─────────────────────────────────────────────────────────────────

  message(message: PcMessage): void {
    switch (message.type) {
      case 'reply':
      case 'bundle':
      case 'fileMeta': {
        const waiter = this.waiters.get(message.seq)
        if (!waiter) {
          // ответ на запрос, который уже не ждут: файл отменяется, чтобы ПК не слал части
          if (message.type === 'fileMeta') void this.link.post({ type: 'fileCancel', fileId: message.fileId })
          return
        }
        this.waiters.delete(message.seq)
        clearTimeout(waiter.timer)
        waiter.resolve(message)
        return
      }
      case 'fileChunk':
        return this.chunk(message.fileId, message.index, message.last, message.data)
      case 'event':
        for (const fn of [...(this.listeners.get(message.channel) ?? [])]) {
          try {
            fn(...message.args)
          } catch (err) {
            console.error('[deepe] обработчик события', message.channel, err)
          }
        }
        return
      case 'uploadAck': {
        const upload = this.uploads.get(message.uploadId)
        if (!upload) return
        upload.acked = Math.max(upload.acked, message.index)
        upload.wake?.()
        return
      }
      case 'uploadDone': {
        const upload = this.uploads.get(message.uploadId)
        if (!upload) return
        this.uploads.delete(message.uploadId)
        upload.resolve(message.path)
        return
      }
      case 'uploadError': {
        const upload = this.uploads.get(message.uploadId)
        if (!upload) return
        this.uploads.delete(message.uploadId)
        upload.failed = new Error(message.error)
        upload.wake?.()
        upload.reject(upload.failed)
        return
      }
      case 'vapid':
        this.onVapid(message.key)
        return
    }
  }

  /** Канал закрылся: всё, что ждало ответа ПК, получает ошибку. Подписки на события остаются. */
  reset(): void {
    const lost = new LinkLost()
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(lost)
    }
    this.waiters.clear()
    for (const download of this.downloads.values()) {
      clearTimeout(download.timer)
      download.reject(lost)
    }
    this.downloads.clear()
    for (const upload of this.uploads.values()) {
      upload.failed = lost
      upload.wake?.()
      upload.reject(lost)
    }
    this.uploads.clear()
  }

  /** Новая панель: подписки старой панели больше не нужны. */
  clearListeners(): void {
    this.listeners.clear()
  }

  // ─── вызовы ────────────────────────────────────────────────────────────────

  async call(channel: string, args: unknown[]): Promise<JsonValue | undefined> {
    const seq = this.nextSeq()
    const answer = await this.request(seq, { type: 'call', seq, channel, args: jsonArgs(args) })
    if (answer.type !== 'reply') throw new Error('ПК ответил не по протоколу')
    if (!answer.ok) throw new Error(answer.error ?? 'Ошибка на ПК')
    return answer.value
  }

  send(channel: string, args: unknown[]): void {
    void this.link.post({ type: 'send', channel, args: jsonArgs(args) })
  }

  on(channel: string, listener: Listener): void {
    let set = this.listeners.get(channel)
    if (!set) this.listeners.set(channel, (set = new Set()))
    set.add(listener)
  }

  async bundle(): Promise<BundleMessage> {
    const seq = this.nextSeq()
    const answer = await this.request(seq, { type: 'bundleGet', seq })
    if (answer.type === 'reply') throw new Error(answer.error ?? 'ПК не отдал список файлов панели')
    if (answer.type !== 'bundle') throw new Error('ПК ответил не по протоколу')
    return answer
  }

  // ─── файлы с ПК ────────────────────────────────────────────────────────────

  /** Файл с ПК: fileMeta, части по 256 КиБ, подтверждение каждой 8-й и последней. */
  async file(request: FileRequest, progress?: (done: number, total: number) => void): Promise<FileData> {
    const seq = this.nextSeq()
    const answer = await this.request(seq, { ...request, seq })
    if (answer.type === 'reply') throw new Error(answer.error ?? 'Файл не пришёл с ПК')
    if (answer.type !== 'fileMeta') throw new Error('ПК ответил не по протоколу')
    const meta = answer
    let receiver: ChunkReceiver
    try {
      receiver = new ChunkReceiver(meta.size, meta.chunks)
    } catch (err) {
      void this.link.post({ type: 'fileCancel', fileId: meta.fileId })
      throw err
    }
    return new Promise<FileData>((resolve, reject) => {
      const download: Download = {
        meta,
        receiver,
        parts: [],
        progress: progress ? (part) => progress(part, meta.chunks) : undefined,
        resolve,
        reject,
        timer: setTimeout(() => this.failDownload(meta.fileId, new Error('ПК перестал присылать файл')), CHUNK_MS)
      }
      this.downloads.set(meta.fileId, download)
    })
  }

  private chunk(fileId: string, index: number, last: boolean, data: string): void {
    const download = this.downloads.get(fileId)
    if (!download) return
    const bytes = fromB64(data)
    try {
      if (!bytes) throw new ChunkError('Часть файла повреждена')
      download.receiver.accept(index, last, bytes.length)
    } catch (err) {
      this.failDownload(fileId, err instanceof Error ? err : new Error(String(err)))
      return
    }
    download.parts.push(bytes)
    clearTimeout(download.timer)
    download.timer = setTimeout(() => this.failDownload(fileId, new Error('ПК перестал присылать файл')), CHUNK_MS)
    download.progress?.(index + 1)
    if (needsAck(index, last)) void this.link.post({ type: 'fileAck', fileId, index })
    if (!download.receiver.done) return
    this.downloads.delete(fileId)
    clearTimeout(download.timer)
    download.receiver.finish()
    const { name, mime } = download.meta
    download.resolve({ name, mime, blob: new Blob(download.parts, { type: mime }) })
  }

  private failDownload(fileId: string, err: Error): void {
    const download = this.downloads.get(fileId)
    if (!download) return
    this.downloads.delete(fileId)
    clearTimeout(download.timer)
    void this.link.post({ type: 'fileCancel', fileId })
    download.reject(err)
  }

  // ─── файлы на ПК ───────────────────────────────────────────────────────────

  /**
   * Выгрузить файл в папку входящих ПК. attach: приложить к следующему сообщению.
   * Ответ: путь на ПК (для settings:import и plugins:installFile).
   */
  async upload(file: File, attach: boolean, progress?: (sent: number, total: number) => void): Promise<string> {
    const uploadId = toHex(randomBytes(16))
    let resolveDone: (path: string) => void = () => undefined
    let rejectDone: (err: Error) => void = () => undefined
    const done = new Promise<string>((resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
    })
    // ошибку получает и цикл отправки, и ожидание конца: без обработчика она всплыла бы как необработанная
    done.catch(() => undefined)
    const state: UploadState = { acked: -1, wake: null, failed: null, resolve: resolveDone, reject: rejectDone }
    this.uploads.set(uploadId, state)
    const size = file.size
    if (!(await this.link.post({ type: 'upload', uploadId, name: fileName(file.name), size, attach }))) {
      this.uploads.delete(uploadId)
      throw new LinkLost()
    }
    const chunks = chunkCount(size)
    for (let index = 0; index < chunks; index++) {
      while (!state.failed && !canSend(index, state.acked)) {
        await new Promise<void>((wake) => {
          state.wake = wake
        })
        state.wake = null
      }
      if (state.failed) throw state.failed
      const [start, end] = chunkRange(size, index)
      const data = toB64(new Uint8Array(await file.slice(start, end).arrayBuffer()))
      if (state.failed) throw state.failed
      const sent = await this.link.post({ type: 'uploadChunk', uploadId, index, last: index === chunks - 1, data })
      if (!sent) {
        this.uploads.delete(uploadId)
        throw new LinkLost()
      }
      progress?.(end, size)
      // не копить в памяти браузера больше 8 частей, пока сокет их не отправил
      while (this.link.buffered > LIMITS.chunk * 4 && !state.failed) await new Promise((r) => setTimeout(r, 50))
    }
    return done
  }

  // ─── общее ─────────────────────────────────────────────────────────────────

  private nextSeq(): number {
    this.seq = (this.seq + 1) % 2 ** 31
    return this.seq
  }

  private request(seq: number, message: PhoneMessage): Promise<SeqAnswer> {
    return new Promise<SeqAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(seq)
        reject(new Error('ПК не ответил'))
        // ПК мог перезапуститься и забыть канал: рукопожатие заново
        this.link.rehandshake()
      }, CALL_MS)
      this.waiters.set(seq, { resolve, reject, timer })
      this.link.post(message).then(
        (sent) => {
          if (sent) return
          clearTimeout(timer)
          this.waiters.delete(seq)
          reject(new LinkLost())
        },
        (err: unknown) => {
          clearTimeout(timer)
          this.waiters.delete(seq)
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      )
    })
  }
}

/** Аргументы каналов уходят JSON: undefined становится null, функции и прочее отбрасываются. */
function jsonArgs(args: unknown[]): JsonValue[] {
  const text = JSON.stringify(args, (_key, value: unknown) => (value === undefined ? null : value))
  const parsed: unknown = JSON.parse(text)
  return Array.isArray(parsed) ? (parsed as JsonValue[]) : []
}

/** Имя файла для ПК: без управляющих символов, не длиннее 200 знаков. */
function fileName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '').trim().slice(0, 200)
  return clean || 'файл'
}
