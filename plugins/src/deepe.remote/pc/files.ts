/**
 * Файлы по зашифрованному каналу (разделы 9.5 и 9.6).
 * С ПК на телефон: fileMeta, затем части по 256 КиБ, не больше 8 частей без подтверждения.
 * С телефона на ПК: части пишутся в папку входящих, подтверждение каждой 8-й и последней.
 */
import { mkdir, open, rm, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { fromB64, randomBytes, toB64, toHex } from '../shared/bytes.ts'
import { ChunkReceiver, canSend, chunkCount, chunkRange, needsAck } from '../shared/files.ts'
import { LIMITS, type FileMetaMessage, type PcMessage } from '../shared/protocol.ts'

/** Откуда читать: файл на диске или байты в памяти (файлы панели, окна плагинов). */
export interface Source {
  name: string
  mime: string
  size: number
  read(start: number, end: number): Promise<Uint8Array>
  close(): Promise<void>
}

export type Post = (message: PcMessage) => Promise<boolean>

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4'
}

export function mimeOf(name: string): string {
  return MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
}

/** Имя для показа: без управляющих символов, не длиннее 255. */
export function displayName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '').trim()
  return (clean || 'file').slice(0, 255)
}

export async function fileSource(path: string): Promise<Source> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error('Это не файл')
  const handle = await open(path, 'r')
  return {
    name: displayName(basename(path)),
    mime: mimeOf(path),
    size: info.size,
    async read(start, end) {
      const out = new Uint8Array(end - start)
      let done = 0
      while (done < out.length) {
        const { bytesRead } = await handle.read(out, done, out.length - done, start + done)
        if (bytesRead === 0) throw new Error('Файл стал короче во время передачи')
        done += bytesRead
      }
      return out
    },
    close: () => handle.close()
  }
}

export function bytesSource(name: string, mime: string, data: Uint8Array): Source {
  return {
    name: displayName(name),
    mime,
    size: data.length,
    read: async (start, end) => data.subarray(start, end),
    close: async () => undefined
  }
}

/** Новый id передачи: 16 случайных байт в hex. */
export function transferId(): string {
  return toHex(randomBytes(16))
}

/** Без подтверждения столько времени передача отменяется. */
const ACK_TIMEOUT = 60_000

/** Передача одного файла на телефон. */
export class Sender {
  readonly fileId = transferId()
  private readonly source: Source
  private readonly post: Post
  private readonly chunks: number
  private next = 0
  private acked = -1
  private pumping = false
  private finished = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly done: () => void

  constructor(source: Source, post: Post, done: () => void) {
    this.source = source
    this.post = post
    this.chunks = chunkCount(source.size)
    this.done = done
  }

  async start(seq: number): Promise<void> {
    const meta: FileMetaMessage = {
      type: 'fileMeta',
      seq,
      fileId: this.fileId,
      name: this.source.name,
      mime: this.source.mime,
      size: this.source.size,
      chunks: this.chunks
    }
    if (!(await this.post(meta))) return this.cancel()
    this.arm()
    await this.pump()
  }

  ack(index: number): void {
    if (this.finished || index < this.acked || index >= this.chunks) return
    this.acked = index
    if (this.acked === this.chunks - 1) {
      void this.cancel()
      return
    }
    this.arm()
    void this.pump()
  }

  async cancel(): Promise<void> {
    if (this.finished) return
    this.finished = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    await this.source.close().catch(() => undefined)
    this.done()
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.cancel(), ACK_TIMEOUT)
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (!this.finished && this.next < this.chunks && canSend(this.next, this.acked)) {
        const index = this.next++
        const [start, end] = chunkRange(this.source.size, index)
        const data = toB64(await this.source.read(start, end))
        const sent = await this.post({ type: 'fileChunk', fileId: this.fileId, index, last: index === this.chunks - 1, data })
        if (!sent) {
          await this.cancel()
          return
        }
      }
    } catch {
      await this.cancel()
    } finally {
      this.pumping = false
    }
  }
}

/** Выгрузка с телефона в папку входящих. */
export class Upload {
  readonly path: string
  readonly attach: boolean
  private readonly receiver: ChunkReceiver
  private handle: FileHandle | null = null
  private writing: Promise<void> = Promise.resolve()
  private failed = false

  private constructor(path: string, size: number, attach: boolean) {
    this.path = path
    this.attach = attach
    this.receiver = new ChunkReceiver(size, chunkCount(size))
  }

  /**
   * Новый файл во входящих: своя папка «время-4 случайных байта», внутри имя с телефона без опасных символов.
   * Так Дипи видит файл под его настоящим именем, а одинаковые имена не сталкиваются.
   */
  static async create(inbox: string, name: string, size: number, attach: boolean): Promise<Upload> {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    let safe = displayName(name).replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '_').slice(0, 120).replace(/[. ]+$/, '')
    // имена устройств Windows (CON, NUL, COM1…) открыли бы устройство вместо файла
    if (!safe || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe)) safe = '_' + safe
    const dir = join(inbox, `${stamp}-${toHex(randomBytes(4))}`)
    await mkdir(dir)
    const upload = new Upload(join(dir, safe), size, attach)
    upload.handle = await open(upload.path, 'wx')
    return upload
  }

  /** Принять часть. Ответ: подтверждать ли её. Ошибка порядка или размера бросает исключение. */
  async chunk(index: number, last: boolean, data: string): Promise<{ ack: boolean; done: boolean }> {
    if (this.failed || !this.handle) throw new Error('Выгрузка уже прервана')
    const bytes = fromB64(data)
    if (!bytes || bytes.length > LIMITS.chunk) throw new Error('Часть файла повреждена')
    try {
      this.receiver.accept(index, last, bytes.length)
    } catch (err) {
      await this.abort()
      throw err
    }
    const [start] = chunkRange(this.receiver.size, index)
    const handle = this.handle
    this.writing = this.writing.then(async () => {
      await handle.write(bytes, 0, bytes.length, start)
    })
    await this.writing
    // файл закрывает только последняя часть: receiver.done видят и части, чья запись ещё шла
    if (!last) return { ack: needsAck(index, last), done: false }
    this.receiver.finish()
    await handle.close()
    this.handle = null
    return { ack: true, done: true }
  }

  async abort(): Promise<void> {
    this.failed = true
    const handle = this.handle
    this.handle = null
    await handle?.close().catch(() => undefined)
    await rm(dirname(this.path), { recursive: true, force: true }).catch(() => undefined)
  }
}
