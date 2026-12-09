/**
 * «Удалённое подключение» на ПК: связывает ключи, сервер, привязку, мост панели, питание и окна.
 * Окно настроек (views/main) и окно «Новое устройство» (views/pair) вызывают методы через host.ui.handle.
 */
import { app, clipboard, safeStorage, shell } from 'electron'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DeepeHost, JsonValue } from '../../../sdk'
import { b64, randomBytes, toB64 } from '../shared/bytes.ts'
import { PASSWORD_ITERATIONS, checkPassword, hashPassword } from '../shared/crypto.ts'
import { LIMITS, bool, lit, opt, shape, str, type AuditEntry, type PushSubscriptionData, type ServerFrame, type SignedCert } from '../shared/protocol.ts'
import { Bridge } from './bridge.ts'
import { CloudflareError, Cloudflare, RebindNeeded, TOKEN_TEMPLATE_URL, deploy, removeServer, serverVersion, validSubdomain, type DeployStep } from './deploy.ts'
import { KeysError, createIdentity, createVapid, loadIdentity, loadVapid, type PcIdentity } from './keys.ts'
import { Link, type LinkState } from './link.ts'
import { Pairing, type PendingPair } from './pairing.ts'
import { Power } from './power.ts'
import { Notifier, type VapidKey } from './push.ts'
import type { PendingView, RemoteView, ViewMessage } from './view.ts'
import { JOURNAL_MAX, emptyState, parseState, serializeState, type JournalKind, type RemoteState, type Sealer } from './state.ts'

/** Строка системного промпта, пока плагин включён (раздел 9.2). Постоянная: кэш запросов не сбрасывается. */
export const PROMPT =
  'Сообщения с пометкой [с телефона] пользователь пишет с телефона через удалённое подключение. ' +
  'Он не за компьютером: видит только этот чат и не видит экран, окна и не слышит звук. ' +
  'Файл для него отправляй инструментом send_file, он скачает его на телефон. Снимок экрана тоже можно отправить через send_file.'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
/** Устройство, которое не заходило столько, ПК удаляет сам (раздел 7.7). */
const DEVICE_TTL = 30 * DAY
const WRONG_LIMIT = 5

/** Ссылки, которые окно настроек может открыть в браузере. */
const LINKS = {
  signup: 'https://dash.cloudflare.com/sign-up',
  token: TOKEN_TEMPLATE_URL,
  tokens: 'https://dash.cloudflare.com/profile/api-tokens',
  guide: 'https://github.com/whiskm/deepe/blob/main/docs/guide/remote.md'
} as const

/** safeStorage Windows (DPAPI). Без него (Linux без хранилища ключей) запись идёт открытой с пометкой plain. */
export const electronSealer: Sealer = {
  seal(text) {
    if (safeStorage.isEncryptionAvailable()) return 'safe:' + safeStorage.encryptString(text).toString('base64')
    return 'plain:' + Buffer.from(text, 'utf8').toString('base64')
  },
  open(text) {
    try {
      if (text.startsWith('safe:')) return safeStorage.decryptString(Buffer.from(text.slice(5), 'base64'))
      if (text.startsWith('plain:')) return Buffer.from(text.slice(6), 'base64').toString('utf8')
    } catch {
      return null
    }
    return null
  }
}

/** Сравнение версий a.b.c: отрицательное, если a старше b. */
function compareVersions(a: string, b: string): number {
  const x = a.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0)
  const y = b.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ─── входные данные окон ─────────────────────────────────────────────────────

const isToken = str(400, 20)
const isAccountId = str(64, 1)
const isTokenCheck = shape<{ token: string }>({ token: isToken })
const isDeployRequest = shape<{ token: string; accountId: string; subdomain: string; remember: boolean; rebind: boolean }>({
  token: isToken,
  accountId: isAccountId,
  subdomain: str(63),
  remember: bool,
  rebind: bool
})
const isTokenOptional = shape<{ token?: string; rebind?: boolean }>({ token: opt(isToken), rebind: opt(bool) })
const isPasswordChange = shape<{ old: string; next: string }>({
  old: str(LIMITS.password.max),
  next: str(LIMITS.password.max, LIMITS.password.min)
})
const isDeviceRef = shape<{ deviceId: string }>({ deviceId: str(32, 32) })
const isLink = shape<{ to: keyof typeof LINKS }>({ to: lit('signup', 'token', 'tokens', 'guide') })
const isCopy = shape<{ text: string }>({ text: str(500, 1) })
const isFolderIds = shape<{ ids: Array<'desktop' | 'documents' | 'downloads'> }>({
  ids: (v): v is Array<'desktop' | 'documents' | 'downloads'> => Array.isArray(v) && v.length <= 3 && v.every((x) => x === 'desktop' || x === 'documents' || x === 'downloads')
})
const isDecision = shape<{ pairingId: string; accept: boolean; code: string }>({ pairingId: str(32, 32), accept: bool, code: str(20) })

export class RemotePlugin {
  private readonly host: DeepeHost
  private readonly sealer: Sealer
  private readonly version: string
  private readonly workerFile: string
  private readonly manualUrl: string
  private readonly pushStub: string
  private state: RemoteState = emptyState()
  private identity: PcIdentity | null = null
  private vapid: VapidKey | null = null
  private notifier: Notifier | null = null
  private readonly onRemoteEvent = (channel: string, args: JsonValue[]): void => void this.notifier?.event(channel, args)
  private keysError = ''
  private link: Link | null = null
  private bridge: Bridge | null = null
  private pairing: Pairing | null = null
  private power: Power | null = null
  private online = new Set<string>()
  private serverAudit: AuditEntry[] = []
  private serverVersion = ''
  private locked = false
  private asleep = false
  private busy: string | null = null
  private updateTried = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> = Promise.resolve()
  private timers: Array<ReturnType<typeof setInterval>> = []
  private postTimer: ReturnType<typeof setTimeout> | null = null

  constructor(host: DeepeHost, options: { dir: string; version: string; sealer: Sealer; manualUrl: string; pushStub?: string }) {
    this.host = host
    this.sealer = options.sealer
    this.version = options.version
    this.workerFile = join(options.dir, 'server', 'worker.js')
    this.manualUrl = options.manualUrl.replace(/\/+$/, '')
    this.pushStub = options.pushStub ?? ''
  }

  // ─── запуск и остановка ────────────────────────────────────────────────────

  async start(): Promise<void> {
    const host = this.host
    const stored = await host.storage.get<string>('state')
    const parsed = stored === undefined ? emptyState() : parseState(stored)
    if (!parsed) host.log('состояние повреждено, плагин начинает с чистого листа')
    this.state = parsed ?? emptyState()
    await this.openKeys()
    this.pairing = new Pairing({
      identity: () => this.need(),
      password: () => this.state.password,
      acceptDevices: () => host.settings.get<boolean>('acceptDevices') !== false,
      deviceCount: () => this.state.devices.length,
      send: (frame) => this.link?.send(frame) ?? false,
      wrongPassword: (name) => this.wrongPassword(name),
      added: (cert) => this.added(cert),
      show: (pending) => this.showPair(pending),
      journal: (kind, detail) => this.journal(kind, detail)
    })
    this.power = new Power({
      suspend: () => this.sleep(),
      resume: () => this.wake(),
      lock: (locked) => this.lock(locked),
      keepAwake: () => host.settings.get<boolean>('keepAwake') === true
    })
    host.events.on('plugin:settings', (payload) => {
      if (payload.id !== host.id) return
      this.power?.refresh()
      this.changed()
    })
    this.notifier = new Notifier({
      subscriptions: () => this.state.devices.flatMap((d) => (d.push ? [{ deviceId: d.cert.cert.deviceId, subscription: d.push }] : [])),
      visible: () => this.bridge?.visible() ?? [],
      pushText: () => host.settings.get<boolean>('pushText') !== false,
      sender: () => {
        const url = this.url()
        if (!this.vapid || !url) return null
        return { vapid: this.vapid, subject: url, fetch: (...args) => fetch(...args), ...(this.pushStub ? { stub: this.pushStub } : {}) }
      },
      gone: (deviceId, endpoint) => this.pushGone(deviceId, endpoint),
      log: (...args) => host.log(...args)
    })
    host.remote.onEvent(this.onRemoteEvent)
    await host.prompt.set(PROMPT)
    this.handlers()
    this.prune()
    void this.cleanInbox()
    this.timers.push(setInterval(() => void this.cleanInbox(), HOUR))
    this.timers.push(setInterval(() => this.prune(), DAY))
    this.connect()
  }

  async stop(): Promise<void> {
    this.host.remote.offEvent(this.onRemoteEvent)
    this.notifier = null
    for (const timer of this.timers) clearInterval(timer)
    this.timers = []
    this.link?.stop('quit')
    this.link = null
    this.bridge?.stop()
    this.bridge = null
    this.pairing?.stop()
    this.pairing = null
    this.power?.stop()
    this.power = null
    if (this.postTimer) clearTimeout(this.postTimer)
    await this.flush()
  }

  private async openKeys(): Promise<void> {
    try {
      if (this.state.keys) {
        this.identity = await loadIdentity(this.state.keys, this.sealer)
      } else {
        const created = await createIdentity(this.sealer)
        this.identity = created.identity
        this.state.keys = created.stored
        await this.save()
      }
      this.keysError = ''
    } catch (err) {
      this.identity = null
      this.keysError = err instanceof KeysError ? err.message : `Ключи ПК не загрузились: ${message(err)}`
      this.host.log(this.keysError)
    }
    await this.openVapid()
  }

  /**
   * Ключ уведомлений. Не открылся (другой пользователь Windows, повреждение): создаётся новый.
   * Телефон получит новый ключ после рукопожатия и подпишется заново сам.
   */
  private async openVapid(): Promise<void> {
    try {
      if (this.state.vapid) {
        this.vapid = await loadVapid(this.state.vapid, this.sealer)
        return
      }
    } catch (err) {
      this.host.log('ключ уведомлений:', message(err))
    }
    try {
      const created = await createVapid(this.sealer)
      this.vapid = created.key
      this.state.vapid = created.stored
      for (const device of this.state.devices) delete device.push
      await this.save()
    } catch (err) {
      this.vapid = null
      this.host.log('ключ уведомлений не создан:', message(err))
    }
  }

  /** Телефон включил или выключил уведомления. */
  private setPush(deviceId: string, subscription: PushSubscriptionData | null): void {
    const device = this.state.devices.find((d) => d.cert.cert.deviceId === deviceId)
    if (!device) return
    const name = device.cert.cert.name
    if (subscription) {
      const changed = device.push?.endpoint !== subscription.endpoint
      device.push = subscription
      if (changed) this.journal('push', `${name}: включены`)
    } else if (device.push) {
      delete device.push
      this.journal('push', `${name}: выключены`)
    }
    this.later()
  }

  /** Сервис уведомлений не знает подписку (404, 410): телефон отписался или сменил браузер. */
  private pushGone(deviceId: string, endpoint: string): void {
    const device = this.state.devices.find((d) => d.cert.cert.deviceId === deviceId)
    if (!device || device.push?.endpoint !== endpoint) return
    delete device.push
    this.journal('push', `${device.cert.cert.name}: подписка больше не действует`)
  }

  private need(): PcIdentity {
    if (!this.identity) throw new Error(this.keysError || 'Ключи ПК не загружены')
    return this.identity
  }

  private url(): string {
    return this.manualUrl || this.state.server?.url || ''
  }

  /** Подключиться к серверу, если он настроен и ключи открылись. */
  private connect(): void {
    this.link?.stop()
    this.bridge?.stop()
    this.link = null
    this.bridge = null
    this.online.clear()
    const identity = this.identity
    const url = this.url()
    if (!identity || !url || this.asleep) return this.changed()
    const link = new Link(identity, {
      hello: () => ({ type: 'hello', version: this.version, devices: this.state.devices.map((d) => d.cert.cert.deviceId) }),
      frame: (frame) => void this.frame(frame).catch((err: unknown) => this.host.log('кадр сервера:', err)),
      binary: (frame) => void this.bridge?.binary(frame).catch((err: unknown) => this.host.log('кадр телефона:', err)),
      state: () => this.changed(),
      log: (...args) => this.host.log(...args)
    })
    this.bridge = new Bridge({
      remote: this.host.remote,
      identity: () => this.need(),
      deviceSign: (id) => this.state.devices.find((d) => d.cert.cert.deviceId === id)?.cert.cert.signKey ?? null,
      deviceName: (id) => this.state.devices.find((d) => d.cert.cert.deviceId === id)?.cert.cert.name ?? 'Телефон',
      sendBinary: (bytes) => link.sendBinary(bytes),
      maxUploadBytes: async () => {
        const mb = Number(await this.host.app.getSetting('files.maxFileMb').catch(() => 20))
        return (Number.isFinite(mb) && mb > 0 ? mb : 20) * 1024 * 1024
      },
      vapidKey: () => this.vapid?.publicKey ?? null,
      pushSubscription: (deviceId, subscription) => this.setPush(deviceId, subscription),
      journal: (kind, detail) => this.journal(kind, detail),
      log: (...args) => this.host.log(...args)
    })
    this.link = link
    link.start(url)
  }

  private async frame(frame: ServerFrame): Promise<void> {
    const now = Date.now()
    switch (frame.type) {
      case 'ready':
        this.online = new Set(frame.devices)
        for (const id of frame.devices) this.touch(id, now)
        if (this.locked) this.link?.send({ type: 'pcState', state: 'locked' })
        void this.checkServer()
        break
      case 'pairRequest':
        await this.pairing?.request(frame)
        break
      case 'deviceOnline':
        this.online.add(frame.deviceId)
        this.touch(frame.deviceId, now)
        break
      case 'deviceOffline':
        this.online.delete(frame.deviceId)
        this.touch(frame.deviceId, now)
        this.bridge?.drop(frame.deviceId)
        break
      case 'audit':
        this.serverAudit = frame.entries
        break
      case 'error':
        if (frame.code === 'device_offline' && frame.deviceId) {
          this.online.delete(frame.deviceId)
          this.bridge?.drop(frame.deviceId)
        } else {
          this.host.log('сервер:', frame.code, frame.message)
        }
        break
      case 'pcStatus':
        break
    }
    this.changed()
  }

  // ─── питание ───────────────────────────────────────────────────────────────

  private sleep(): void {
    this.asleep = true
    this.link?.stop('sleep')
    this.bridge?.stop()
    this.link = null
    this.bridge = null
    this.changed()
  }

  private wake(): void {
    if (!this.asleep) return
    this.asleep = false
    this.connect()
  }

  private lock(locked: boolean): void {
    this.locked = locked
    this.link?.send({ type: 'pcState', state: locked ? 'locked' : 'online' })
  }

  // ─── сервер ────────────────────────────────────────────────────────────────

  /** После входа: версия сервера. Старый сервер и сохранённый токен: обновить сам (раздел 6). */
  private async checkServer(): Promise<void> {
    const url = this.url()
    const version = url ? await serverVersion(url) : null
    this.serverVersion = version ?? ''
    this.changed()
    if (this.manualUrl || !version || !this.state.server || !this.state.token || this.updateTried) return
    if (compareVersions(version, this.version) >= 0) return
    this.updateTried = true
    const token = this.sealer.open(this.state.token)
    if (!token) return
    try {
      await this.runDeploy(token, this.state.server.accountId, '', false)
      this.journal('server', `Сервер обновлён до ${this.version}`)
    } catch (err) {
      this.journal('error', `Сервер не обновился: ${message(err)}`)
    }
  }

  private async worker(): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.workerFile))
  }

  private async runDeploy(token: string, accountId: string, subdomain: string, rebind: boolean): Promise<{ ready: boolean }> {
    const identity = this.need()
    const progress = (step: DeployStep, done: boolean): void => void this.post({ type: 'deploy', step, done }, 'main')
    const result = await deploy(
      { token, accountId, newSubdomain: subdomain, keys: identity.keys, version: this.version, worker: await this.worker(), rebind, signal: this.host.signal },
      progress
    )
    const changedServer = this.state.server?.url !== result.url
    this.state.server = { url: result.url, accountId, subdomain: result.subdomain, version: this.version, deployedAt: Date.now() }
    if (rebind) {
      // сервер забыл телефоны прошлого ПК, а этот ПК тоже начинает список заново
      this.state.devices = []
    }
    await this.save()
    if (changedServer || rebind || !this.link) this.connect()
    else this.link.reconnect()
    return { ready: result.ready }
  }

  // ─── устройства и привязка ─────────────────────────────────────────────────

  private touch(deviceId: string, now: number): void {
    const device = this.state.devices.find((d) => d.cert.cert.deviceId === deviceId)
    if (!device) return
    device.lastSeen = now
    this.later()
  }

  private prune(): void {
    const now = Date.now()
    const stale = this.state.devices.filter((d) => now - Math.max(d.lastSeen, d.cert.cert.addedAt) > DEVICE_TTL)
    for (const device of stale) this.revoke(device.cert.cert.deviceId, 'не заходило 30 дней')
  }

  private revoke(deviceId: string, why: string): void {
    const device = this.state.devices.find((d) => d.cert.cert.deviceId === deviceId)
    if (!device) return
    this.state.devices = this.state.devices.filter((d) => d !== device)
    this.link?.send({ type: 'revoke', deviceId })
    this.bridge?.drop(deviceId)
    this.online.delete(deviceId)
    this.journal('revoked', `${device.cert.cert.name}: ${why}`)
    void this.save()
    this.changed()
  }

  private async added(cert: SignedCert): Promise<void> {
    this.state.devices = this.state.devices.filter((d) => d.cert.cert.deviceId !== cert.cert.deviceId)
    this.state.devices.push({ cert, lastSeen: 0 })
    this.journal('pair', `${cert.cert.name}: привязано`)
    await this.save()
    this.changed()
  }

  private async wrongPassword(name: string): Promise<boolean> {
    const now = Date.now()
    this.state.failures = [...this.state.failures.filter((t) => now - t < HOUR), now].slice(-WRONG_LIMIT * 2)
    this.journal('password', `${name}: неверный пароль`)
    const tooMany = this.state.failures.length >= WRONG_LIMIT
    if (tooMany) {
      this.state.failures = []
      await this.host.settings.set('acceptDevices', false)
      await this.host.notify('Кто-то 5 раз ввёл неверный пароль удалённого подключения. Приём новых устройств выключен.')
    }
    await this.save()
    return tooMany
  }

  private showPair(pending: PendingPair | null): void {
    if (pending) {
      void this.host.ui.openWindow('pair', { width: 380, height: 380, onTop: true })
      void this.post({ type: 'pair', pending: pendingView(pending) }, 'pair')
    } else {
      void this.host.ui.closeWindow('pair')
    }
  }

  // ─── входящие ──────────────────────────────────────────────────────────────

  /** Файлы с телефона старше суток удаляются (раздел 9.6). */
  private async cleanInbox(): Promise<void> {
    try {
      const dir = await this.host.remote.inbox()
      const now = Date.now()
      // у каждого файла своя папка (pc/files.ts); файлы прошлых версий лежат прямо во входящих
      for (const name of await readdir(dir)) {
        const entry = join(dir, name)
        const info = await stat(entry).catch(() => null)
        if (info && now - info.mtimeMs > DAY) await rm(entry, { recursive: true, force: true })
      }
    } catch (err) {
      this.host.log('очистка входящих:', err)
    }
  }

  // ─── журнал и сохранение ───────────────────────────────────────────────────

  private journal(kind: JournalKind, detail: string): void {
    this.state.journal = [{ ts: Date.now(), kind, detail: detail.slice(0, 300) }, ...this.state.journal].slice(0, JOURNAL_MAX)
    this.later()
    this.changed()
  }

  /** Сохранить через секунду: журнал и «был в сети» меняются часто. */
  private later(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => void this.save(), 1000)
  }

  private save(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    const text = serializeState(this.state)
    this.saving = this.saving.then(() => this.host.storage.set('state', text)).catch((err: unknown) => this.host.log('состояние не сохранилось:', err))
    return this.saving
  }

  private async flush(): Promise<void> {
    if (this.saveTimer) await this.save()
    await this.saving
  }

  // ─── окна ──────────────────────────────────────────────────────────────────

  private post(message: ViewMessage, view: 'main' | 'pair'): Promise<void> {
    return this.host.ui.post(message, view)
  }

  /** Окна узнают об изменениях не чаще раза в 200 мс. */
  private changed(): void {
    if (this.postTimer) return
    this.postTimer = setTimeout(() => {
      this.postTimer = null
      void this.post({ type: 'state', state: this.view() }, 'main')
    }, 200)
  }

  private linkText(state: LinkState): string {
    if (this.keysError) return this.keysError
    if (this.asleep) return 'ПК уснул'
    if (!this.url()) return 'Сервер не настроен'
    switch (state.state) {
      case 'off':
        return 'Выключено'
      case 'connecting':
        return 'Подключение…'
      case 'online':
        return this.online.size > 0 ? `Подключено, телефонов в сети: ${this.online.size}` : 'Подключено'
      case 'offline':
        return `Нет связи: ${state.error}`
    }
  }

  private view(): RemoteView {
    const server = this.state.server
    const linkState = this.link?.state ?? { state: 'off' as const }
    const outdated = Boolean(this.serverVersion && compareVersions(this.serverVersion, this.version) < 0)
    return {
      version: this.version,
      url: this.url(),
      manual: Boolean(this.manualUrl),
      configured: Boolean(this.url()),
      keysError: this.keysError,
      link: linkState.state,
      linkText: this.linkText(linkState),
      server: server ? { subdomain: server.subdomain, accountId: server.accountId, deployedAt: server.deployedAt } : null,
      serverVersion: this.serverVersion,
      outdated,
      tokenSaved: this.state.token !== null,
      passwordSet: this.state.password !== null,
      acceptDevices: this.host.settings.get<boolean>('acceptDevices') !== false,
      busy: this.busy,
      devices: this.state.devices.map((d) => ({
        id: d.cert.cert.deviceId,
        name: d.cert.cert.name,
        addedAt: d.cert.cert.addedAt,
        lastSeen: d.lastSeen,
        online: this.online.has(d.cert.cert.deviceId)
      })),
      journal: this.state.journal.map((e) => ({ ts: e.ts, kind: e.kind, detail: e.detail })),
      serverAudit: this.serverAudit.map((e) => ({ ts: e.ts, kind: e.kind, detail: e.detail }))
    }
  }

  /** Одна долгая операция за раз: развёртывание, обновление, удаление. */
  private async exclusive(name: string, run: () => Promise<JsonValue>): Promise<JsonValue> {
    if (this.busy) return { ok: false, error: `Сейчас идёт: ${this.busy}` }
    this.busy = name
    this.changed()
    try {
      return await run()
    } catch (err) {
      if (err instanceof RebindNeeded) return { ok: false, rebind: true, error: err.message }
      return { ok: false, error: message(err), problem: err instanceof CloudflareError ? err.problem : 'other' }
    } finally {
      this.busy = null
      this.changed()
    }
  }

  private savedToken(given: string | undefined): string {
    const token = given ?? (this.state.token ? this.sealer.open(this.state.token) : null)
    if (!token) throw new CloudflareError('token', 'Нужен токен Cloudflare: он не сохранён на этом ПК')
    return token
  }

  private handlers(): void {
    const ui = this.host.ui
    ui.handle('state', () => this.view())
    ui.handle('open', (data) => {
      if (!isLink(data)) return { ok: false }
      void shell.openExternal(LINKS[data.to])
      return { ok: true }
    })
    ui.handle('copy', (data) => {
      if (!isCopy(data)) return { ok: false }
      clipboard.writeText(data.text)
      return { ok: true }
    })
    ui.handle('checkToken', (data) =>
      this.exclusive('проверка токена', async (): Promise<JsonValue> => {
        if (!isTokenCheck(data)) return { ok: false, error: 'Вставьте токен целиком' }
        const cf = new Cloudflare(data.token)
        await cf.verify()
        const accounts = await cf.accounts()
        const subdomains: { [id: string]: string } = {}
        for (const account of accounts.slice(0, 5)) subdomains[account.id] = (await cf.subdomain(account.id)) ?? ''
        return { ok: true, accounts: accounts.map((a) => ({ id: a.id, name: a.name })), subdomains }
      })
    )
    ui.handle('deploy', (data) =>
      this.exclusive('развёртывание', async (): Promise<JsonValue> => {
        if (!isDeployRequest(data)) return { ok: false, error: 'Неверные данные формы' }
        if (data.subdomain && !validSubdomain(data.subdomain)) return { ok: false, error: 'Имя поддомена: латиница, цифры и дефис' }
        if (!this.state.password) return { ok: false, error: 'Сначала задайте пароль' }
        const result = await this.runDeploy(data.token, data.accountId, data.subdomain, data.rebind)
        this.state.token = data.remember ? this.sealer.seal(data.token) : null
        await this.save()
        this.journal('server', `Сервер загружен: ${this.url()}`)
        return { ok: true, ready: result.ready, url: this.url() }
      })
    )
    ui.handle('updateServer', (data) =>
      this.exclusive('обновление сервера', async (): Promise<JsonValue> => {
        if (!isTokenOptional(data) || !this.state.server) return { ok: false, error: 'Сервер не настроен' }
        const result = await this.runDeploy(this.savedToken(data.token), this.state.server.accountId, '', data.rebind === true)
        this.updateTried = true
        this.journal('server', `Сервер обновлён до ${this.version}`)
        return { ok: true, ready: result.ready }
      })
    )
    ui.handle('removeServer', (data) =>
      this.exclusive('удаление сервера', async (): Promise<JsonValue> => {
        if (!isTokenOptional(data) || !this.state.server) return { ok: false, error: 'Сервер не настроен' }
        const identity = this.need()
        await removeServer(this.savedToken(data.token), this.state.server.accountId, identity.keys, this.version, await this.worker())
        this.link?.stop('quit')
        this.state.server = null
        this.state.token = null
        this.state.devices = []
        await this.save()
        this.journal('server', 'Сервер удалён')
        this.connect()
        return { ok: true }
      })
    )
    ui.handle('forgetToken', async () => {
      this.state.token = null
      await this.save()
      this.changed()
      return { ok: true }
    })
    ui.handle('setPassword', async (data): Promise<JsonValue> => {
      if (!isPasswordChange(data)) return { ok: false, error: `Пароль: от ${LIMITS.password.min} до ${LIMITS.password.max} символов` }
      const old = this.state.password
      if (old && !(await checkPassword(data.old, b64(old.salt), b64(old.hash), old.iterations))) return { ok: false, error: 'Старый пароль не подошёл' }
      const salt = randomBytes(16)
      const hash = await hashPassword(data.next, salt, PASSWORD_ITERATIONS)
      this.state.password = { salt: toB64(salt), hash: toB64(hash), iterations: PASSWORD_ITERATIONS }
      this.journal('password', old ? 'Пароль изменён' : 'Пароль задан')
      await this.save()
      return { ok: true }
    })
    ui.handle('folders', async () => {
      const current = String((await this.host.app.getSetting('agent.allowedDirs').catch(() => '')) ?? '')
      const lines = current.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const options = (['desktop', 'documents', 'downloads'] as const).map((id) => {
        const path = app.getPath(id)
        return { id, path, on: lines.some((l) => l.toLowerCase() === path.toLowerCase()) }
      })
      return { options, asked: this.state.foldersAsked }
    })
    ui.handle('setFolders', async (data) => {
      if (!isFolderIds(data)) return { ok: false }
      const current = String((await this.host.app.getSetting('agent.allowedDirs').catch(() => '')) ?? '')
      const lines = current.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const known = (['desktop', 'documents', 'downloads'] as const).map((id) => ({ id, path: app.getPath(id) }))
      const keep = lines.filter((l) => !known.some((k) => k.path.toLowerCase() === l.toLowerCase()))
      const add = known.filter((k) => data.ids.includes(k.id)).map((k) => k.path)
      await this.host.app.setSetting('agent.allowedDirs', [...keep, ...add].join('\n'))
      this.state.foldersAsked = true
      await this.save()
      return { ok: true }
    })
    ui.handle('revoke', (data) => {
      if (!isDeviceRef(data)) return { ok: false }
      this.revoke(data.deviceId, 'отключено на ПК')
      return { ok: true }
    })
    ui.handle('audit', () => {
      this.link?.send({ type: 'auditGet' })
      return { ok: true }
    })
    ui.handle('resetKeys', async (): Promise<JsonValue> => {
      if (this.identity) return { ok: false, error: 'Ключи в порядке' }
      this.state.keys = null
      this.state.devices = []
      await this.openKeys()
      this.connect()
      return this.identity ? { ok: true } : { ok: false, error: this.keysError }
    })
    ui.handle('reconnect', () => {
      if (this.link) this.link.reconnect()
      else this.connect()
      return { ok: true }
    })
    ui.handle('pairCurrent', () => {
      const pending = this.pairing?.current() ?? null
      return pending ? pendingView(pending) : null
    })
    ui.handle('pairDecide', async (data) => {
      if (!isDecision(data) || !this.pairing) return { ok: false, error: 'Неверный ответ окна' }
      return this.pairing.decide(data.pairingId, data.accept, data.code)
    })
  }
}

function pendingView(pending: PendingPair): PendingView {
  return { pairingId: pending.pairingId, name: pending.name, country: pending.country, at: pending.at, misses: pending.misses }
}
