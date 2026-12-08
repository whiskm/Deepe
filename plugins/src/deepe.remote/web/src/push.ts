/**
 * Уведомления на телефоне (docs/REMOTE_PLAN.md, раздел 10), сторона сайта.
 *
 * ПК присылает открытый ключ VAPID первым сообщением канала. Разрешение браузер просит только по нажатию
 * «Включить уведомления». Подписка (endpoint и ключи телефона) уходит на ПК по зашифрованному каналу,
 * сервер Cloudflare её не видит. Показывает уведомления service worker (web/src/sw.ts).
 */
import { b64, sameBytes, toB64 } from '../../shared/bytes.ts'
import { isPushSubscriptionData, type PhoneMessage, type PushSubscriptionData } from '../../shared/protocol.ts'
import { isIos } from './text.ts'
import { standalone } from './ui.ts'

/**
 * unsupported: браузер без Web Push; homescreen: iPhone во вкладке Safari, нужен экран Домой;
 * denied: разрешение запрещено в настройках браузера; off и on: можно включить или выключить.
 */
export type PushState = 'unsupported' | 'homescreen' | 'denied' | 'off' | 'on'

export class PushError extends Error {}

function supported(): boolean {
  return 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.ready
}

/** Подписка браузера в виде сообщения для ПК; null: сервис уведомлений не из списка раздела 10. */
function subscriptionData(subscription: PushSubscription): PushSubscriptionData | null {
  const p256dh = subscription.getKey('p256dh')
  const auth = subscription.getKey('auth')
  if (!p256dh || !auth) return null
  const data = { endpoint: subscription.endpoint, keys: { p256dh: toB64(new Uint8Array(p256dh)), auth: toB64(new Uint8Array(auth)) } }
  return isPushSubscriptionData(data) ? data : null
}

/** Подписка сделана другим ключом VAPID (ключ ПК сменился): её надо заменить. */
function otherKey(subscription: PushSubscription, vapid: string): boolean {
  const key = subscription.options?.applicationServerKey
  return key instanceof ArrayBuffer && !sameBytes(new Uint8Array(key), b64(vapid))
}

export class Push {
  private readonly post: (message: PhoneMessage) => Promise<boolean>
  private vapid: string | null = null

  constructor(post: (message: PhoneMessage) => Promise<boolean>) {
    this.post = post
  }

  async state(): Promise<PushState> {
    if (isIos(navigator.userAgent) && !standalone()) return 'homescreen'
    if (!supported()) return 'unsupported'
    if (Notification.permission === 'denied') return 'denied'
    if (Notification.permission !== 'granted') return 'off'
    const subscription = await (await registration()).pushManager.getSubscription()
    return subscription ? 'on' : 'off'
  }

  /** Ключ ПК после рукопожатия: уже включённая подписка обновляется на ПК, со сменой ключа переделывается. */
  async key(vapid: string): Promise<void> {
    this.vapid = vapid
    if (!supported() || Notification.permission !== 'granted') return
    const manager = (await registration()).pushManager
    let subscription = await manager.getSubscription()
    if (!subscription) return
    if (otherKey(subscription, vapid)) {
      await subscription.unsubscribe()
      subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(vapid) })
    }
    const data = subscriptionData(subscription)
    if (data) await this.post({ type: 'pushSubscribe', subscription: data })
  }

  /**
   * Запрос разрешения. Вызывать первой строкой обработчика нажатия, до любого await: Safari показывает
   * запрос только внутри самого нажатия. Ответ передаётся в enable.
   */
  static ask(): Promise<NotificationPermission> | null {
    if (!supported() || (isIos(navigator.userAgent) && !standalone())) return null
    return Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve(Notification.permission)
  }

  /** «Включить уведомления»: permission из Push.ask, вызванного в том же нажатии. */
  async enable(asked: Promise<NotificationPermission> | null): Promise<void> {
    const state = await this.state()
    if (state === 'homescreen') throw new PushError('На iPhone уведомления работают, когда Deepe открыт с экрана Домой: «Поделиться» → «На экран Домой».')
    if (state === 'unsupported' || !asked) throw new PushError('Этот браузер не умеет уведомления сайтов.')
    const permission = await asked
    if (!this.vapid) throw new PushError('Нет связи с ПК: включите уведомления, когда ПК будет в сети.')
    if (permission !== 'granted') throw new PushError('Уведомления запрещены. Разрешите их для этого сайта в настройках браузера.')
    const manager = (await registration()).pushManager
    const old = await manager.getSubscription()
    if (old && otherKey(old, this.vapid)) await old.unsubscribe()
    const subscription = (await manager.getSubscription()) ?? (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(this.vapid) }))
    const data = subscriptionData(subscription)
    if (!data) {
      await subscription.unsubscribe()
      throw new PushError('Сервис уведомлений этого браузера не поддерживается: подходят Safari, Chrome, Edge и Firefox.')
    }
    if (!(await this.post({ type: 'pushSubscribe', subscription: data }))) throw new PushError('Нет связи с ПК: подписка не дошла, попробуйте ещё раз.')
  }

  /** «Выключить уведомления» и выход: подписка браузера удаляется, ПК забывает её. */
  async disable(): Promise<void> {
    await this.post({ type: 'pushUnsubscribe' }).catch(() => false)
    if (!supported()) return
    const subscription = await (await registration()).pushManager.getSubscription()
    await subscription?.unsubscribe()
  }
}

/** Надпись пункта меню по состоянию. */
export function pushLabel(state: PushState): string {
  switch (state) {
    case 'on':
      return 'Выключить уведомления'
    case 'off':
      return 'Включить уведомления'
    case 'denied':
      return 'Уведомления запрещены в браузере'
    case 'homescreen':
      return 'Уведомления: только с экрана Домой'
    case 'unsupported':
      return 'Уведомления недоступны в этом браузере'
  }
}
