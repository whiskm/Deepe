import { captureOf, type VoiceSettings } from '../../shared/voice'
import { icon } from './icons'
import { VoiceMeter } from './voice-meter'
import { Microphone } from './microphone'
import { onPhone } from './remote'
import { insertSpeech } from './voice-audio'
import './voice.css'

type Input = HTMLTextAreaElement | HTMLInputElement
interface Take {
  mic: Microphone
  phase: 'opening' | 'listening' | 'recognizing'
  settings?: VoiceSettings
  draft: string
}

function message(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'Разрешите доступ к микрофону в настройках конфиденциальности Windows.'
    if (err.name === 'NotFoundError') return 'Микрофон не найден. Подключите его и повторите запись.'
    if (err.name === 'NotReadableError') return 'Микрофон занят или отключён.'
  }
  return err instanceof Error ? err.message.replace(/^Error invoking remote method .*?: Error: /, '') : 'Не удалось записать речь'
}

/** Один экземпляр на окно. Панель пересоздаёт поле при переключении вкладок. */
export class VoiceComposer {
  private input?: Input
  private take?: Take
  private button = document.createElement('button')
  private strip = document.createElement('div')
  private label = document.createElement('span')
  private meter = new VoiceMeter()
  private readyTimer?: number
  private send?: () => Promise<void>
  private pointer?: { id: number; at: number }
  private pendingSend?: number
  /** в поле есть надиктованный текст: сообщение уйдёт модели с пометкой [голосом] */
  private voiced = false

  constructor(showChat?: () => void) {
    if (onPhone()) return
    const button = this.button
    button.type = 'button'
    this.strip.className = 'voice-strip'
    this.strip.hidden = true
    this.label.setAttribute('role', 'status')
    const copy = document.createElement('div')
    copy.className = 'voice-copy'
    copy.append(this.label, this.meter.clock)
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.title = 'Отменить (Esc)'
    cancel.setAttribute('aria-label', cancel.title)
    cancel.append(icon('x', 15))
    cancel.onclick = () => this.cancel()
    this.strip.append(this.meter.disc, copy, this.meter.wave, cancel)
    this.paint()

    button.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return
      e.preventDefault()
      if (!this.take) {
        this.pointer = { id: e.pointerId, at: e.timeStamp }
        button.setPointerCapture(e.pointerId)
      }
      this.toggle()
    }
    button.onpointerup = e => {
      if (this.pointer?.id !== e.pointerId) return
      const held = e.timeStamp - this.pointer.at > 300
      this.pointer = undefined
      if (held) this.stop()
    }
    button.onpointercancel = () => this.cancel()
    button.onlostpointercapture = () => { if (this.pointer) this.cancel() }
    button.onclick = e => { if (e.detail === 0) this.toggle() } // клавиатура
    window.deepe.onVoiceToggle(() => {
      showChat?.()
      this.toggle()
    })
    window.deepe.onVoiceCancel(() => this.cancel(false))
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !this.strip.hidden) {
        e.preventDefault()
        e.stopImmediatePropagation()
        this.cancel()
      }
    }, true)
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.cancel() })
    window.addEventListener('pagehide', () => this.cancel())
    window.addEventListener('blur', () => this.cancelPreview())
    window.deepe.onChatEvent(({ type }) => {
      if (type === 'session' || type === 'start') this.cancel()
    })
    window.deepe.onSettings(({ values }) => {
      if (!values['voice.enabled']) this.cancel()
      else if (!values['voice.autoSend']) this.cancelPreview()
    })
  }

  attach(input: Input, before: HTMLElement, send: () => Promise<void>): void {
    if (onPhone()) return
    this.input = input
    this.send = send
    this.button.className = (input instanceof HTMLInputElement ? 'ib' : 'icon-btn') + ' voice-mic'
    before.before(this.button)
    if (input instanceof HTMLTextAreaElement) input.after(this.strip)
    else input.parentElement!.before(this.strip)
    input.addEventListener('input', (e) => {
      this.cancelPreview()
      // пользователь стёр надиктованное и набирает своё: это уже не голос
      if (e.isTrusted && !input.value.trim()) this.voiced = false
    })
    this.voiced = false
  }

  /** Метка голосового ввода без сброса: надиктованное окно проверки не показывает. */
  isVoiced(): boolean {
    return this.voiced
  }

  /** Забрать метку голосового ввода для этого сообщения (после отправки метка сбрасывается). */
  consumeVoice(): boolean {
    const voiced = this.voiced
    this.voiced = false
    return voiced
  }

  canSend(): boolean {
    this.cancelPreview()
    return !this.take
  }

  private cancelPreview(): void {
    if (this.readyTimer !== undefined) {
      window.clearTimeout(this.readyTimer)
      this.readyTimer = undefined
      this.paint()
    }
    if (this.pendingSend !== undefined) {
      window.clearTimeout(this.pendingSend)
      this.pendingSend = undefined
      this.paint()
    }
  }

  cancel(notify = true): void {
    this.cancelPreview()
    this.pointer = undefined
    if (this.take) {
      this.take.mic.stop()
      this.take = undefined
      if (notify) window.deepe.voiceCancel()
    }
    this.paint()
  }

  private paint(status = '', ready = false): void {
    const phase = this.take?.phase
    this.strip.hidden = !status
    this.label.textContent = status
    this.strip.dataset.phase = phase ?? (ready ? 'ready' : 'error')
    this.meter.setMode(phase ?? (ready ? 'ready' : 'idle'))
    this.button.setAttribute('aria-pressed', String(!!phase))
    this.button.title = phase === 'recognizing' ? 'Отменить распознавание' : phase ? 'Остановить запись' : 'Голосовой ввод · Нажмите или удерживайте'
    this.button.setAttribute('aria-label', this.button.title)
    this.button.replaceChildren(icon(phase ? 'stop' : 'mic', 17))
  }

  private fail(take: Take, err: unknown): void {
    if (this.take !== take) return
    this.cancel()
    this.paint(message(err))
  }

  private toggle(): void {
    if (this.take) return this.stop()
    this.cancelPreview()
    if (!this.input?.isConnected) return
    if (this.input.disabled) return this.paint('Дождитесь завершения текущей задачи.')
    const take: Take = { mic: new Microphone(), phase: 'opening', draft: this.input.value }
    this.take = take
    this.paint('Подключаю микрофон…')
    void this.start(take).catch(err => this.fail(take, err))
  }

  private async start(take: Take): Promise<void> {
    const settings = await window.deepe.voiceBegin()
    if (this.take !== take) return
    if (!settings) return this.cancel(false)
    take.settings = settings
    let lastSent = 0
    await take.mic.start(captureOf(settings), settings.silenceMs,
      (level, seconds, silence) => {
        if (take.phase !== 'listening' || this.take !== take) return
        this.meter.update(level, seconds, settings.silenceStop && !this.pointer ? silence : 0)
        // Ограничиваем поток IPC независимо от частоты дисплея.
        if (seconds - lastSent >= .08) {
          window.deepe.voiceListening(level)
          lastSent = seconds
        }
      },
      () => { if (settings.silenceStop && !this.pointer) this.stop() },
      () => this.stop(),
      () => this.fail(take, Error('Микрофон отключён. Повторите запись.')))
    if (this.take !== take) return
    take.phase = 'listening'
    this.paint('Слушаю…')
    window.deepe.voiceListening(0)
  }

  private stop(): void {
    const take = this.take
    if (!take || take.phase !== 'listening') return this.cancel()
    take.mic.stop()
    take.phase = 'recognizing'
    this.paint('Распознаю…')
    void this.recognize(take).catch(err => this.fail(take, err))
  }

  private async recognize(take: Take): Promise<void> {
    const text = await window.deepe.voiceTranscribe(take.mic.wav())
    if (take !== this.take) return
    const input = this.input
    this.cancel(false)
    if (!input?.isConnected || input.disabled || !text.trim()) return
    const unchanged = input.value === take.draft
    const { value, caret } = insertSpeech(input.value, input.selectionEnd, text)
    input.value = value
    this.voiced = true
    input.focus()
    input.setSelectionRange(caret, caret)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    if (take.settings?.autoSend && unchanged && document.hasFocus()) {
      this.paint('Отправлю через 3 с · Esc или правка отменят отправку', true)
      this.pendingSend = window.setTimeout(() => {
        this.cancelPreview()
        if (input.isConnected && !input.disabled && document.hasFocus() && input.value === value) void this.send?.()
      }, 3000)
    } else {
      this.paint('Текст добавлен', true)
      this.readyTimer = window.setTimeout(() => this.cancelPreview(), 1350)
    }
  }
}
