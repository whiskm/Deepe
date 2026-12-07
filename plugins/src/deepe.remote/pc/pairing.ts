/**
 * Привязка нового устройства на стороне ПК (раздел 7.4): пароль, код, сертификат.
 * Пароль проверяется без окна. Верный пароль открывает окно «Новое устройство», где человек
 * вводит 6 цифр с экрана телефона. Совпавший код даёт подписанный сертификат устройства.
 */
import { b64, sameBytes } from '../shared/bytes.ts'
import { checkPassword, idOf, openPassword, pairingCode, signCert } from '../shared/crypto.ts'
import type { PairDecisionFrame, PairRequestFrame, SignedCert } from '../shared/protocol.ts'
import type { PcIdentity } from './keys.ts'
import type { StoredPassword } from './state.ts'

/** Запрос, прошедший проверку пароля: ждёт кода в окне. */
export interface PendingPair {
  pairingId: string
  deviceId: string
  name: string
  country: string
  at: number
  /** неверных кодов подряд */
  misses: number
}

export interface PairingDeps {
  identity(): PcIdentity
  password(): StoredPassword | null
  acceptDevices(): boolean
  /** устройств уже привязано */
  deviceCount(): number
  send(frame: PairDecisionFrame): boolean
  /** неверный пароль: вернуть true, если пора выключить приём (5 за час) */
  wrongPassword(name: string): Promise<boolean>
  added(cert: SignedCert): Promise<void>
  /** окно «Новое устройство»: показать текущий запрос или закрыть (null) */
  show(pending: PendingPair | null): void
  journal(kind: 'pair' | 'pair_refused', detail: string): void
}

/** Запрос привязки живёт на сервере 5 минут. */
export const PAIR_TTL = 5 * 60 * 1000
/** После трёх неверных кодов запрос отклоняется: код подбирают с чужого телефона. */
const MAX_MISSES = 3
const MAX_DEVICES = 20

export class Pairing {
  private readonly deps: PairingDeps
  private readonly pending = new Map<string, { request: PairRequestFrame; info: PendingPair }>()
  /** pairingId, на которые ПК уже ответил: сервер повторяет запросы после переподключения */
  private readonly answered = new Map<string, number>()
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(deps: PairingDeps) {
    this.deps = deps
    this.sweepTimer = setInterval(() => this.sweep(Date.now()), 15_000)
  }

  stop(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
    this.pending.clear()
    this.deps.show(null)
  }

  /** Самый старый запрос, который ждёт кода. */
  current(): PendingPair | null {
    this.sweep(Date.now())
    const first = this.pending.values().next()
    return first.done ? null : first.value.info
  }

  async request(frame: PairRequestFrame): Promise<void> {
    const now = Date.now()
    this.sweep(now)
    if (this.answered.has(frame.pairingId) || this.pending.has(frame.pairingId)) return
    if (now - frame.at > PAIR_TTL) return
    this.answered.set(frame.pairingId, now)
    const refuse = (status: 'closed' | 'wrong_password', why: string): void => {
      this.deps.send({ type: 'pairDecision', pairingId: frame.pairingId, status })
      this.deps.journal('pair_refused', `${frame.name}: ${why}`)
    }
    const stored = this.deps.password()
    if (!this.deps.acceptDevices()) return refuse('closed', 'приём новых устройств выключен')
    if (!stored) return refuse('closed', 'пароль не задан')
    if (this.deps.deviceCount() >= MAX_DEVICES) return refuse('closed', `уже привязано ${MAX_DEVICES} устройств`)
    if ((await idOf(frame.sign)) !== frame.deviceId) return refuse('closed', 'id не совпал с ключом')
    const identity = this.deps.identity()
    const password = await openPassword(frame.password, identity.ecdhPrivate, frame.sign, frame.ecdh)
    const right = password !== null && (await checkPassword(password, b64(stored.salt), b64(stored.hash), stored.iterations))
    if (!right) {
      refuse('wrong_password', 'неверный пароль')
      await this.deps.wrongPassword(frame.name)
      return
    }
    this.deps.send({ type: 'pairDecision', pairingId: frame.pairingId, status: 'code' })
    const info: PendingPair = { pairingId: frame.pairingId, deviceId: frame.deviceId, name: frame.name, country: frame.country, at: frame.at, misses: 0 }
    this.pending.set(frame.pairingId, { request: frame, info })
    this.deps.journal('pair', `${frame.name}: пароль верный, ждём код`)
    this.deps.show(this.current())
  }

  /** Ответ человека в окне. accept: код с телефона; отказ: code не нужен. */
  async decide(pairingId: string, accept: boolean, code: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.pending.get(pairingId)
    if (!entry) return { ok: false, error: 'Запрос уже закрыт: истёк срок или ответ дан' }
    const { request, info } = entry
    if (!accept) {
      this.finish(pairingId, 'rejected')
      this.deps.journal('pair_refused', `${info.name}: отклонено на ПК`)
      return { ok: true }
    }
    const identity = this.deps.identity()
    const expected = await pairingCode({
      phoneSign: request.sign,
      phoneEcdh: request.ecdh,
      pcSign: identity.keys.sign,
      pcEcdh: identity.keys.ecdh,
      pairingId
    })
    const typed = code.replace(/\D/g, '')
    if (typed.length !== 6 || !sameBytes(new TextEncoder().encode(typed), new TextEncoder().encode(expected))) {
      info.misses++
      if (info.misses >= MAX_MISSES) {
        this.finish(pairingId, 'rejected')
        this.deps.journal('pair_refused', `${info.name}: ${MAX_MISSES} раза неверный код`)
        return { ok: false, error: `Код ${MAX_MISSES} раза не совпал, запрос отклонён. На телефоне начните привязку заново` }
      }
      return { ok: false, error: 'Код не совпал. Проверьте цифры на экране телефона' }
    }
    const cert = await signCert(identity.signPrivate, {
      deviceId: request.deviceId,
      name: request.name,
      signKey: request.sign,
      ecdhKey: request.ecdh,
      addedAt: Date.now()
    })
    await this.deps.added(cert)
    this.finish(pairingId, 'accepted', cert)
    return { ok: true }
  }

  private finish(pairingId: string, status: 'accepted' | 'rejected', cert?: SignedCert): void {
    this.pending.delete(pairingId)
    this.deps.send(cert ? { type: 'pairDecision', pairingId, status, cert } : { type: 'pairDecision', pairingId, status })
    this.deps.show(this.current())
  }

  private sweep(now: number): void {
    let changed = false
    for (const [id, entry] of this.pending) {
      if (now - entry.info.at > PAIR_TTL) {
        this.pending.delete(id)
        changed = true
      }
    }
    for (const [id, at] of this.answered) if (now - at > PAIR_TTL * 2) this.answered.delete(id)
    if (changed) this.deps.show(this.current())
  }
}
