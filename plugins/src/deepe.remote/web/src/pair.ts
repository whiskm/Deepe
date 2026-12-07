/**
 * Экран привязки телефона (docs/REMOTE_PLAN.md, раздел 7.4).
 *
 * Открытые ключи ПК, пароль и имя устройства, пароль шифруется открытым ECDH-ключом ПК.
 * Пароль верный: телефон показывает 6-значный код, его вводят на ПК. ПК сверил код и подписал
 * сертификат: телефон проверяет подпись ключом ПК и запоминает ключи ПК.
 */
import { checkCert, pairingCode, sealPassword } from '../../shared/crypto.ts'
import { LIMITS, PROTOCOL_VERSION, type PairStatusResponse, type PcKeys, type SignedCert } from '../../shared/protocol.ts'
import { ApiError, pairInfo, pairStart, pairStatus } from './api.ts'
import { savePaired, savePending, pending as storedPending, type DeviceKeys, type Paired } from './store.ts'
import { deviceName, isIos } from './text.ts'
import { button, h, standalone } from './ui.ts'

/** Запрос привязки живёт на сервере 5 минут. */
const PAIRING_TTL = 5 * 60_000
const POLL_MS = 1000

export interface PairOptions {
  device: DeviceKeys
  screen: HTMLElement
  /** почему телефон снова на экране привязки (устройство отключено на ПК) */
  note: string | null
  done(paired: Paired): void
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class Pairing {
  private readonly o: PairOptions
  private poll: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private skipHint = false

  constructor(options: PairOptions) {
    this.o = options
  }

  async start(): Promise<void> {
    const pending = await storedPending()
    if (pending && Date.now() - pending.at < PAIRING_TTL) return this.wait(pending.pairingId, pending.pc)
    await savePending(null)
    await this.form(null, false)
  }

  stop(): void {
    this.stopped = true
    if (this.poll) clearTimeout(this.poll)
    this.poll = null
  }

  private render(...children: (Node | string | null | false)[]): void {
    if (this.stopped) return
    this.o.screen.replaceChildren(h('section', { class: 'card pair' }, h('h1', {}, 'Deepe на телефоне'), ...children))
    this.o.screen.hidden = false
  }

  /** iPhone во вкладке Safari: сначала инструкция «На экран Домой» (данные вкладки Safari стирает через 7 дней). */
  private hint(): boolean {
    if (this.skipHint || standalone() || !isIos(navigator.userAgent)) return false
    this.render(
      this.o.note ? h('p', { class: 'note' }, this.o.note) : null,
      h('p', {}, 'Добавьте сайт на главный экран: так iPhone не сотрёт ключи привязки, а уведомления смогут приходить.'),
      h('ol', { class: 'steps' }, h('li', {}, 'Нажмите «Поделиться» внизу Safari.'), h('li', {}, 'Выберите «На экран Домой».'), h('li', {}, 'Откройте Deepe с главного экрана и привяжите телефон там.')),
      h('div', { class: 'row' }, button('Продолжить в Safari', () => {
        this.skipHint = true
        void this.form(null, false)
      }, 'secondary'))
    )
    return true
  }

  private async form(error: string | null, keepHint: boolean): Promise<void> {
    if (!keepHint && error === null && this.hint()) return
    this.render(h('p', { class: 'muted' }, 'Проверяю сервер…'))
    let pc: PcKeys
    let pcOnline: boolean
    try {
      const info = await pairInfo()
      if (info.protocol !== PROTOCOL_VERSION) throw new Error('Версия сервера не подходит к сайту. Обновите сервер в настройках плагина на ПК')
      pc = info.pc
      pcOnline = info.pcOnline
    } catch (err) {
      const text = err instanceof ApiError && err.code === 'not_configured' ? 'Сервер ещё не настроен на ПК.' : errorText(err)
      this.render(h('p', { class: 'error' }, text), h('div', { class: 'row' }, button('Повторить', () => void this.form(error, true))))
      return
    }
    const password = h('input', {
      type: 'password',
      id: 'password',
      autocomplete: 'current-password',
      minlength: String(LIMITS.password.min),
      maxlength: String(LIMITS.password.max),
      required: ''
    })
    const name = h('input', { type: 'text', id: 'name', maxlength: String(LIMITS.name), autocomplete: 'off', required: '' })
    name.value = deviceName(navigator.userAgent)
    const submit = h('button', { type: 'submit', class: 'primary' }, 'Привязать')
    const message = h('p', { class: 'error', role: 'alert' }, error ?? '')
    const form = h(
      'form',
      { class: 'col' },
      h('label', {}, 'Пароль удалённого подключения', password),
      h('label', {}, 'Имя этого устройства', name),
      message,
      h('div', { class: 'row' }, submit)
    )
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const value = password.value
      const label = name.value.trim()
      if (value.length < LIMITS.password.min) return void (message.textContent = `Пароль не короче ${LIMITS.password.min} символов`)
      if (!label || /[\u0000-\u001f\u007f\u2028\u2029]/.test(label)) return void (message.textContent = 'Введите имя устройства')
      submit.disabled = true
      message.textContent = ''
      this.send(pc, value, label).catch((err: unknown) => {
        submit.disabled = false
        message.textContent = errorText(err)
      })
    })
    this.render(
      this.o.note && error === null ? h('p', { class: 'note' }, this.o.note) : null,
      h('p', {}, 'Пароль задаётся в Deepe на ПК: Плагины → «Удалённое подключение» → Настройки.'),
      pcOnline ? null : h('p', { class: 'warn' }, 'ПК не в сети. Включите Deepe на ПК и повторите.'),
      form
    )
    if (!this.stopped) password.focus()
  }

  private async send(pc: PcKeys, password: string, name: string): Promise<void> {
    const { device } = this.o
    const sealed = await sealPassword(password, pc.ecdh, device.signKey, device.ecdhKey)
    const pairingId = await pairStart({ sign: device.signKey, ecdh: device.ecdhKey, name, password: sealed })
    await savePending({ pairingId, pc, at: Date.now() })
    await this.wait(pairingId, pc)
  }

  /** Ждать решения ПК. Код считается здесь из своих ключей и ключей ПК, сервер его не знает. */
  private async wait(pairingId: string, pc: PcKeys): Promise<void> {
    const { device } = this.o
    const code = await pairingCode({ phoneSign: device.signKey, phoneEcdh: device.ecdhKey, pcSign: pc.sign, pcEcdh: pc.ecdh, pairingId })
    let shown = ''
    const again = (text: string): void => {
      void savePending(null)
      void this.form(text, true)
    }
    const tick = async (): Promise<void> => {
      this.poll = null
      if (this.stopped) return
      let status: PairStatusResponse
      try {
        status = await pairStatus(pairingId)
      } catch (err) {
        if (err instanceof ApiError && err.code === 'not_found') return again('Привязка не найдена на сервере. Начните заново')
        this.poll = setTimeout(() => void tick(), POLL_MS * 3)
        return
      }
      switch (status.status) {
        case 'pending':
          if (shown !== 'pending') this.render(h('p', {}, 'Проверяю пароль на ПК…'))
          shown = 'pending'
          break
        case 'code':
          if (shown !== 'code') {
            this.render(
              h('p', {}, 'Пароль верный. Введите этот код на ПК в окне «Новое устройство»:'),
              h('div', { class: 'code', id: 'pairCode' }, `${code.slice(0, 3)} ${code.slice(3)}`),
              h('p', { class: 'muted' }, 'Код совпадёт, только если телефон и ПК видят ключи друг друга без подмены.'),
              h('div', { class: 'row' }, button('Отменить', () => again(''), 'secondary'))
            )
          }
          shown = 'code'
          break
        case 'accepted':
          return this.accepted(pc, status.cert)
        case 'wrong_password':
          return again('Неверный пароль')
        case 'closed':
          return again('ПК сейчас не принимает новые устройства. Включите «Принимать новые устройства» в настройках плагина на ПК')
        case 'rejected':
          return again('ПК отклонил привязку')
        case 'expired':
          return again('Время на привязку вышло. Начните заново')
      }
      this.poll = setTimeout(() => void tick(), POLL_MS)
    }
    await tick()
  }

  private async accepted(pc: PcKeys, cert: SignedCert | undefined): Promise<void> {
    const { device } = this.o
    const valid =
      cert !== undefined &&
      cert.cert.deviceId === device.id &&
      cert.cert.signKey === device.signKey &&
      cert.cert.ecdhKey === device.ecdhKey &&
      (await checkCert(pc.sign, cert))
    if (!valid || !cert) {
      await savePending(null)
      return this.form('Ответ ПК не прошёл проверку подписи. Начните заново', true)
    }
    const paired: Paired = { pc, cert }
    await savePaired(paired)
    // без этого браузер может стереть ключи при нехватке места
    await navigator.storage?.persist?.().catch(() => false)
    if (!this.stopped) this.o.done(paired)
  }
}
