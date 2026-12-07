/**
 * Сон, блокировка и «Не давать ПК уснуть» (раздел 11).
 * suspend: ПК прощается с сервером словом sleep. resume: подключается сразу.
 * lock-screen и unlock-screen: состояние ПК для телефона.
 * keepAwake: powerSaveBlocker, пока ПК на зарядке. На батарее блокировка снимается.
 */
import { powerMonitor, powerSaveBlocker } from 'electron'

export interface PowerHandlers {
  suspend(): void
  resume(): void
  lock(locked: boolean): void
  keepAwake(): boolean
}

export class Power {
  private readonly on: PowerHandlers
  private blocker: number | null = null
  private readonly onSuspend = (): void => this.on.suspend()
  private readonly onResume = (): void => this.on.resume()
  private readonly onLock = (): void => this.on.lock(true)
  private readonly onUnlock = (): void => this.on.lock(false)
  private readonly onPower = (): void => this.refresh()

  constructor(handlers: PowerHandlers) {
    this.on = handlers
    powerMonitor.on('suspend', this.onSuspend)
    powerMonitor.on('resume', this.onResume)
    powerMonitor.on('lock-screen', this.onLock)
    powerMonitor.on('unlock-screen', this.onUnlock)
    powerMonitor.on('on-ac', this.onPower)
    powerMonitor.on('on-battery', this.onPower)
    this.refresh()
  }

  /** Включить или снять блокировку сна по настройке и питанию. */
  refresh(): void {
    const want = this.on.keepAwake() && !powerMonitor.isOnBatteryPower()
    if (want && this.blocker === null) this.blocker = powerSaveBlocker.start('prevent-app-suspension')
    if (!want && this.blocker !== null) {
      powerSaveBlocker.stop(this.blocker)
      this.blocker = null
    }
  }

  get blocking(): boolean {
    return this.blocker !== null
  }

  stop(): void {
    powerMonitor.removeListener('suspend', this.onSuspend)
    powerMonitor.removeListener('resume', this.onResume)
    powerMonitor.removeListener('lock-screen', this.onLock)
    powerMonitor.removeListener('unlock-screen', this.onUnlock)
    powerMonitor.removeListener('on-ac', this.onPower)
    powerMonitor.removeListener('on-battery', this.onPower)
    if (this.blocker !== null) powerSaveBlocker.stop(this.blocker)
    this.blocker = null
  }
}
