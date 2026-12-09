/**
 * Мост панели на стороне ПК (разделы 7.6, 8 и 9): рукопожатие с телефоном, зашифрованные вызовы
 * каналов панели, события окон, файлы панели и окон плагинов, скачивание и выгрузка файлов.
 * Каждый телефон получает свой канал Channel. Ошибка расшифровки закрывает канал: телефон
 * проходит рукопожатие заново.
 */
import { join } from 'node:path'
import type { DeepeHost, JsonValue, RemotePanelBundle } from '../../../sdk'
import { fromUtf8, utf8, type Bytes } from '../shared/bytes.ts'
import { HandshakeError, answerHandshake, type Channel } from '../shared/crypto.ts'
import {
  FRAME_HANDSHAKE,
  FRAME_HEADER,
  FRAME_SEALED,
  LIMITS,
  isHs1,
  isPhoneMessage,
  packFrame,
  parseJson,
  type BinaryFrame,
  type PcMessage,
  type PhoneMessage,
  type PushSubscriptionData
} from '../shared/protocol.ts'
import { Sender, Upload, bytesSource, fileSource, type Source } from './files.ts'
import type { PcIdentity } from './keys.ts'
import type { JournalKind } from './state.ts'

type Remote = DeepeHost['remote']

export interface BridgeDeps {
  remote: Remote
  identity(): PcIdentity
  /** ключ подписи устройства из списка ПК или null */
  deviceSign(deviceId: string): string | null
  deviceName(deviceId: string): string
  sendBinary(bytes: Bytes): boolean
  maxUploadBytes(): Promise<number>
  /** открытый ключ VAPID для pushManager.subscribe или null, если ключа нет */
  vapidKey(): string | null
  /** телефон включил (подписка) или выключил (null) уведомления */
  pushSubscription(deviceId: string, subscription: PushSubscriptionData | null): void
  journal(kind: JournalKind, detail: string): void
  log(...args: unknown[]): void
}

interface Session {
  deviceId: string
  channel: Channel
  visible: boolean
  senders: Map<string, Sender>
  uploads: Map<string, Upload>
  /** Начало и части выгрузок разбираются строго по очереди: следующая часть ждёт запись предыдущей. */
  uploadQueue: Promise<void>
}

/** Ответ шифруется целиком: 16 байт тега GCM и заголовок кадра не должны вывести его за 512 КиБ. */
const MAX_PLAIN = LIMITS.binary - FRAME_HEADER - 16
/** Куски ответа Дипи копятся столько и уходят одним событием (раздел 9.7). */
const DELTA_MS = 100

interface Queued {
  channel: string
  args: JsonValue[]
}

export class Bridge {
  private readonly deps: BridgeDeps
  private readonly sessions = new Map<string, Session>()
  private bundle: RemotePanelBundle | null = null
  private queued: Queued[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private readonly onEvent = (channel: string, args: JsonValue[]): void => this.event(channel, args)

  constructor(deps: BridgeDeps) {
    this.deps = deps
    deps.remote.onEvent(this.onEvent)
  }

  stop(): void {
    this.deps.remote.offEvent(this.onEvent)
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    this.queued = []
    for (const id of [...this.sessions.keys()]) this.drop(id)
  }

  /** Устройства с открытым каналом. */
  connected(): string[] {
    return [...this.sessions.keys()]
  }

  /** Устройства с открытым сайтом: им уведомления не нужны (раздел 10). */
  visible(): string[] {
    return [...this.sessions.values()].filter((s) => s.visible).map((s) => s.deviceId)
  }

  /** Телефон ушёл из сети или отключён: канал и передачи закрываются. */
  drop(deviceId: string): void {
    const session = this.sessions.get(deviceId)
    if (!session) return
    this.sessions.delete(deviceId)
    session.channel.close()
    for (const sender of session.senders.values()) void sender.cancel()
    for (const upload of session.uploads.values()) void upload.abort()
  }

  /** Двоичный кадр от телефона: рукопожатие или зашифрованное сообщение. */
  async binary(frame: BinaryFrame): Promise<void> {
    if (frame.kind === FRAME_HANDSHAKE) return this.handshake(frame.deviceId, frame.payload)
    if (frame.kind !== FRAME_SEALED) return
    const session = this.sessions.get(frame.deviceId)
    if (!session) return
    let message: unknown
    try {
      message = await session.channel.open(frame.payload)
    } catch {
      this.deps.log('канал телефона сломался, ждём нового рукопожатия:', frame.deviceId)
      this.drop(frame.deviceId)
      return
    }
    if (!isPhoneMessage(message)) {
      this.deps.log('сообщение телефона не прошло проверку')
      return
    }
    await this.handle(session, message).catch((err: unknown) => this.deps.log('сообщение телефона:', message.type, err))
  }

  private async handshake(deviceId: string, payload: Bytes): Promise<void> {
    const hs1 = parseJson(fromUtf8(payload) ?? '')
    if (!isHs1(hs1) || hs1.deviceId !== deviceId) return
    try {
      const { hs2, channel } = await answerHandshake(hs1, this.deps.deviceSign(deviceId), this.deps.identity().signPrivate)
      this.drop(deviceId)
      const session: Session = { deviceId, channel, visible: true, senders: new Map(), uploads: new Map(), uploadQueue: Promise.resolve() }
      this.sessions.set(deviceId, session)
      this.deps.sendBinary(packFrame({ kind: FRAME_HANDSHAKE, deviceId, payload: utf8(JSON.stringify(hs2)) }))
      // ключ уведомлений первым сообщением канала: телефон подписывается или обновляет подписку
      const key = this.deps.vapidKey()
      if (key) await this.post(session, { type: 'vapid', key })
    } catch (err) {
      if (err instanceof HandshakeError) this.deps.journal('error', `Рукопожатие ${deviceId.slice(0, 8)}: ${err.message}`)
      else throw err
    }
  }

  /** Зашифровать и отправить. Сообщение больше кадра не уходит: счётчик канала не сбивается. */
  private async post(session: Session, message: PcMessage): Promise<boolean> {
    if (session.channel.closed || this.sessions.get(session.deviceId) !== session) return false
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_PLAIN) return false
    const payload = await session.channel.seal(message)
    return this.deps.sendBinary(packFrame({ kind: FRAME_SEALED, deviceId: session.deviceId, payload }))
  }

  private async reply(session: Session, seq: number, result: { value: JsonValue } | { error: string }): Promise<void> {
    if ('error' in result) {
      await this.post(session, { type: 'reply', seq, ok: false, error: result.error.slice(0, 1000) })
      return
    }
    const sent = await this.post(session, { type: 'reply', seq, ok: true, value: result.value })
    if (!sent && !session.channel.closed) {
      await this.post(session, { type: 'reply', seq, ok: false, error: 'Ответ ПК больше 512 КиБ и не помещается в кадр' })
    }
  }

  private async handle(session: Session, message: PhoneMessage): Promise<void> {
    const { remote } = this.deps
    const from = { deviceId: session.deviceId, name: this.deps.deviceName(session.deviceId) }
    switch (message.type) {
      case 'call': {
        if (message.channel === 'chat:send' && typeof message.args[0] === 'string') {
          this.deps.journal('task', `${from.name}: ${message.args[0].slice(0, 120)}`)
        }
        try {
          const value = await remote.invoke(message.channel, message.args, from)
          await this.reply(session, message.seq, { value })
        } catch (err) {
          await this.reply(session, message.seq, { error: err instanceof Error ? err.message : String(err) })
        }
        return
      }
      case 'send':
        await remote.send(message.channel, message.args, from).catch((err: unknown) => this.deps.log('send', message.channel, err))
        return
      case 'fileGet': {
        const path = await remote.filePath(message.ref)
        if (!path) return this.reply(session, message.seq, { error: 'Файла нет на ПК или срок ссылки истёк' })
        const source = await fileSource(path).catch(() => null)
        if (!source) return this.reply(session, message.seq, { error: 'Файл не открылся на ПК' })
        this.deps.journal('file', `${from.name}: ${source.name}`)
        return this.send(session, message.seq, source)
      }
      case 'fileAck':
        session.senders.get(message.fileId)?.ack(message.index)
        return
      case 'fileCancel':
        await session.senders.get(message.fileId)?.cancel()
        return
      case 'bundleGet': {
        this.bundle = await remote.bundle()
        const { version, files } = this.bundle
        if (!(await this.post(session, { type: 'bundle', seq: message.seq, version, files }))) {
          await this.reply(session, message.seq, { error: 'Список файлов панели не помещается в кадр' })
        }
        return
      }
      case 'bundleFile': {
        const bundle = this.bundle ?? (this.bundle = await remote.bundle())
        if (!bundle.files.includes(message.path)) return this.reply(session, message.seq, { error: 'Такого файла в панели нет' })
        const source = await fileSource(join(bundle.root, ...message.path.split('/'))).catch(() => null)
        if (!source) return this.reply(session, message.seq, { error: 'Файл панели не открылся' })
        return this.send(session, message.seq, source)
      }
      case 'pluginFile': {
        const file = await remote.pluginFile(message.pluginId, message.path)
        if (!file) return this.reply(session, message.seq, { error: 'Файла окна плагина нет' })
        const name = message.path.split('/').pop() ?? 'file'
        return this.send(session, message.seq, bytesSource(name, file.type, file.data))
      }
      case 'upload':
        return this.inOrder(session, () => this.uploadStart(session, message.uploadId, message.name, message.size, message.attach))
      case 'uploadChunk':
        return this.inOrder(session, () => this.uploadChunk(session, message.uploadId, message.index, message.last, message.data))
      case 'visible':
        session.visible = message.value
        return
      case 'pushSubscribe':
        this.deps.pushSubscription(session.deviceId, message.subscription)
        return
      case 'pushUnsubscribe':
        this.deps.pushSubscription(session.deviceId, null)
        return
    }
  }

  private async send(session: Session, seq: number, source: Source): Promise<void> {
    const sender = new Sender(source, (m) => this.post(session, m), () => session.senders.delete(sender.fileId))
    session.senders.set(sender.fileId, sender)
    await sender.start(seq)
  }

  /** Кадры расшифровываются по порядку, но обработчики async: без очереди часть файла обогнала бы создание файла. */
  private inOrder(session: Session, task: () => Promise<void>): Promise<void> {
    const run = session.uploadQueue.then(task)
    session.uploadQueue = run.catch(() => undefined)
    return run
  }

  private async uploadStart(session: Session, uploadId: string, name: string, size: number, attach: boolean): Promise<void> {
    const fail = (error: string): Promise<boolean> => this.post(session, { type: 'uploadError', uploadId, error })
    if (session.uploads.has(uploadId)) return void (await fail('Такая выгрузка уже идёт'))
    const max = await this.deps.maxUploadBytes()
    if (size > max) return void (await fail(`Файл больше ${Math.round(max / 1024 / 1024)} МБ: так задано в настройках Deepe на ПК`))
    try {
      const upload = await Upload.create(await this.deps.remote.inbox(), name, size, attach)
      session.uploads.set(uploadId, upload)
    } catch (err) {
      await fail(`Файл не создался на ПК: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async uploadChunk(session: Session, uploadId: string, index: number, last: boolean, data: string): Promise<void> {
    const upload = session.uploads.get(uploadId)
    if (!upload) {
      await this.post(session, { type: 'uploadError', uploadId, error: 'Выгрузка не найдена на ПК' })
      return
    }
    try {
      const { ack, done } = await upload.chunk(index, last, data)
      if (ack) await this.post(session, { type: 'uploadAck', uploadId, index })
      if (!done) return
      session.uploads.delete(uploadId)
      const name = upload.path.split(/[\\/]/).pop() ?? ''
      if (upload.attach) {
        const rejected = await this.deps.remote.attach([upload.path])
        if (rejected.length > 0) {
          await this.post(session, { type: 'uploadError', uploadId, error: `Файл не прикрепился: ${rejected.join(', ')}` })
          return
        }
      }
      this.deps.journal('upload', `${this.deps.deviceName(session.deviceId)}: ${name}`)
      await this.post(session, { type: 'uploadDone', uploadId, path: upload.path })
    } catch (err) {
      session.uploads.delete(uploadId)
      await upload.abort()
      await this.post(session, { type: 'uploadError', uploadId, error: err instanceof Error ? err.message : String(err) })
    }
  }

  // ─── события окон панели ───────────────────────────────────────────────────

  private event(channel: string, args: JsonValue[]): void {
    if (this.sessions.size === 0) return
    if (mergeable(channel, args)) {
      const last = this.queued[this.queued.length - 1]
      if (!(last && merge(last, args))) this.queued.push({ channel, args })
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), DELTA_MS)
      return
    }
    this.queued.push({ channel, args })
    this.flush()
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    const batch = this.queued
    this.queued = []
    for (const session of this.sessions.values()) {
      for (const item of batch) {
        void this.post(session, { type: 'event', channel: item.channel, args: item.args }).then((sent) => {
          if (!sent && !session.channel.closed) this.deps.log('событие не помещается в кадр:', item.channel)
        })
      }
    }
  }
}

type Payload = { [key: string]: JsonValue }

function chatEvent(args: JsonValue[]): { type: string; payload: Payload } | null {
  const event = args[0]
  if (args.length !== 1 || !event || typeof event !== 'object' || Array.isArray(event)) return null
  const payload = event.payload
  if (typeof event.type !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  return { type: event.type, payload }
}

/** Куски ответа и размышлений: их можно склеить. */
function mergeable(channel: string, args: JsonValue[]): boolean {
  if (channel !== 'chat:event') return false
  const event = chatEvent(args)
  return event !== null && (event.type === 'delta' || event.type === 'reasoning') && typeof event.payload.text === 'string'
}

/** Приклеить кусок к предыдущему событию того же вида и того же чата. */
function merge(last: Queued, args: JsonValue[]): boolean {
  if (!mergeable(last.channel, last.args)) return false
  const prev = chatEvent(last.args)
  const next = chatEvent(args)
  if (!prev || !next || prev.type !== next.type || prev.payload.sessionId !== next.payload.sessionId) return false
  const payload: Payload = { ...prev.payload, text: String(prev.payload.text) + String(next.payload.text) }
  last.args = [{ type: prev.type, payload }]
  return true
}
