import type { ChatAttachmentInfo, SettingDuration, SettingRequest, StoredChatMessage } from '../../shared/api'
import { fileTags } from './attachments'
import { bindLinks, confirmDetails, mdToHtml, toolLabel, toolSummary } from './ui'
import { maskApiKeyInText } from '../../shared/keys'

type ChipStatus = 'start' | 'done' | 'denied'

export interface ChatLogOptions {
  container: HTMLElement
  /** компактный диалог: короче подписи, меньше истории */
  compact: boolean
  emptyState: () => HTMLElement
  onBusy: (busy: boolean) => void
  /** пришло событие другого диалога: окну нужно перечитать текущий */
  onSessionChange: (sessionId: string | null) => void
  onConfirmPending?: (pending: boolean) => void
}

/**
 * Лента сообщений для панели и компактного диалога: одна логика событий агента
 * для обоих окон (раньше копии расходились: дубли чипов, пропавшие карточки и т.д.).
 */
export class ChatLog {
  sessionId: string | null = null
  busy = false
  private streamingBubble: HTMLDivElement | null = null
  private streamingText = ''
  private thinkingEl: HTMLElement | null = null
  private chips = new Map<string, HTMLElement>()
  private cards = new Map<string, { card: HTMLElement; resolve: (approved: boolean, reason?: string) => void }>()
  private localEcho: { text: string; at: number; row: HTMLDivElement } | null = null

  constructor(private readonly opts: ChatLogOptions) {
    bindLinks(opts.container)
  }

  private get el(): HTMLElement {
    return this.opts.container
  }

  private nearBottom(): boolean {
    return this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 80
  }

  private append(node: HTMLElement, force = false): void {
    const stick = force || this.nearBottom()
    this.el.querySelector('.chat-empty')?.remove()
    // индикатор «думает» всегда последний
    if (this.thinkingEl && this.thinkingEl.parentElement === this.el && node !== this.thinkingEl) {
      this.el.insertBefore(node, this.thinkingEl)
    } else {
      this.el.append(node)
    }
    if (stick) this.scrollToBottom()
  }

  scrollToBottom(): void {
    this.el.scrollTop = this.el.scrollHeight
  }

  private setBusy(value: boolean): void {
    if (this.busy === value) return
    this.busy = value
    this.opts.onBusy(value)
  }

  /* ----------------------------- элементы ----------------------------- */

  addUser(text: string, image = false, force = true, files: ChatAttachmentInfo[] = []): HTMLDivElement {
    const row = document.createElement('div')
    row.className = 'msg msg-user'
    const bubble = document.createElement('div')
    bubble.className = 'bubble-user'
    this.fillUser(bubble, text, image, files)
    row.append(bubble)
    this.append(row, force)
    return row
  }

  /** Текст пузыря и подписи вложений: файлы и фото миниатюрами, снимок по горячей клавише пометкой. */
  private fillUser(bubble: HTMLElement, text: string, image: boolean, files: ChatAttachmentInfo[]): void {
    bubble.textContent = text
    if (files.length > 0) bubble.append(fileTags(files))
    else if (image) {
      const tag = document.createElement('span')
      tag.className = 'image-tag'
      tag.textContent = '📷 снимок экрана'
      bubble.append(tag)
    }
  }

  /** Есть ли сохранённый ключ API: от этого зависит, как маскируется ключ, вставленный в чат. */
  hasKey = true

  /** Своё сообщение показываем сразу, повтор из main потом пропускаем. Вставленный ключ — только маской. */
  echoUser(text: string, image = false): void {
    const shown = maskApiKeyInText(text, this.hasKey)
    const row = this.addUser(shown, image)
    this.localEcho = { text: shown, at: Date.now(), row }
  }

  cancelEcho(): void {
    this.localEcho = null
  }

  private addAssistant(content: string): void {
    if (!content.trim()) return
    const row = document.createElement('div')
    row.className = 'msg msg-assistant'
    const bubble = document.createElement('div')
    bubble.className = 'bubble-assistant'
    bubble.innerHTML = mdToHtml(content)
    row.append(bubble)
    this.append(row)
  }

  private systemBubble(cls: string, text: string): void {
    const row = document.createElement('div')
    row.className = 'msg msg-system'
    const bubble = document.createElement('div')
    bubble.className = cls
    bubble.textContent = text
    row.append(bubble)
    this.append(row, true)
  }

  addNotice(text: string): void {
    this.systemBubble('bubble-notice', text)
  }

  addError(text: string): void {
    this.systemBubble('bubble-error', text)
  }

  private showThinking(): void {
    if (this.thinkingEl) return
    const row = document.createElement('div')
    row.className = 'msg msg-assistant thinking-row'
    const bubble = document.createElement('div')
    bubble.className = 'bubble-thinking'
    bubble.innerHTML = '<span></span><span></span><span></span>'
    row.append(bubble)
    this.thinkingEl = row
    this.append(row)
  }

  private hideThinking(): void {
    this.thinkingEl?.remove()
    this.thinkingEl = null
  }

  private chip(id: string, name: string, args: string, status: ChipStatus, output?: string): void {
    const text = `${status === 'start' ? '⚙' : status === 'denied' ? '✕' : '✓'} ${toolSummary(name, args, this.opts.compact ? 46 : 60)}`
    let chip = id ? this.chips.get(id) : undefined
    if (!chip) {
      chip = document.createElement('div')
      if (id) this.chips.set(id, chip)
      this.append(chip)
    }
    chip.className = `tool-chip ${status}`
    chip.textContent = text
    chip.title = output ? `${toolLabel(name)}\n\n${output}` : toolSummary(name, args, 400)
  }

  private ensureStreaming(): HTMLDivElement {
    if (this.streamingBubble) return this.streamingBubble
    const row = document.createElement('div')
    row.className = 'msg msg-assistant'
    const bubble = document.createElement('div')
    bubble.className = 'bubble-assistant streaming'
    row.append(bubble)
    this.streamingBubble = bubble
    this.streamingText = ''
    this.append(row)
    return bubble
  }

  private finalize(content: string, hasTools: boolean): void {
    if (!this.streamingBubble) {
      this.addAssistant(content)
      return
    }
    const bubble = this.streamingBubble
    this.streamingBubble = null
    const text = content.trim() ? content : this.streamingText
    this.streamingText = ''
    if (text.trim()) {
      bubble.innerHTML = mdToHtml(text)
      bubble.classList.remove('streaming')
    } else if (hasTools) {
      bubble.parentElement?.remove()
    } else {
      bubble.classList.remove('streaming')
    }
  }

  /**
   * «Дипи хочет изменить настройку»: было → станет, зачем, что она читала в этом чате.
   * Кнопки: навсегда, на время (выбор срока), нет. Защитные настройки — красная карточка.
   */
  private settingCard(id: string, req: SettingRequest): void {
    const card = document.createElement('div')
    card.className = `confirm-card setting${req.guarded ? ' guarded' : ''}`
    const title = document.createElement('div')
    title.className = 'confirm-title'
    title.textContent = req.guarded ? '⚠ Дипи хочет изменить защитную настройку' : 'Дипи хочет изменить настройку'
    card.append(title)

    const body = document.createElement('div')
    body.className = 'confirm-body'
    const rows: Array<[string, string]> = [
      ['настройка', req.label],
      ['сейчас', req.before],
      ['станет', req.after]
    ]
    if (req.reason) rows.push(['зачем', req.reason])
    for (const [key, value] of rows) {
      const row = document.createElement('div')
      row.className = 'confirm-row'
      const k = document.createElement('span')
      k.className = 'confirm-key'
      k.textContent = key
      const v = document.createElement('span')
      v.className = 'confirm-value'
      v.textContent = value
      row.append(k, v)
      body.append(row)
    }
    card.append(body)

    const warnings: string[] = []
    if (req.guarded) warnings.push('Эта настройка отвечает за защиту. Разрешай, только если это твоя просьба.')
    if (req.sources.length > 0) {
      warnings.push(`Просьба появилась после того, как я прочитала: ${req.sources.slice(0, 4).join(', ')}. Если это не твоя просьба, нажми «Нет».`)
    }
    for (const text of warnings) {
      const warn = document.createElement('div')
      warn.className = 'confirm-warn'
      warn.textContent = text
      card.append(warn)
    }

    // срок «на время»: что предложила Дипи стоит первым
    const select = document.createElement('select')
    select.className = 'confirm-select'
    const options: Array<[string, string]> = [
      ['task', 'до конца задачи'],
      ['minutes:10', 'на 10 минут'],
      ['minutes:60', 'на час'],
      ['restart', 'до перезапуска']
    ]
    if (req.duration === 'minutes' && req.minutes && ![10, 60].includes(req.minutes)) {
      options.splice(1, 0, [`minutes:${req.minutes}`, `на ${req.minutes} мин`])
    }
    for (const [value, label] of options) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = label
      select.append(option)
    }
    const proposed = req.duration === 'minutes' ? `minutes:${req.minutes ?? 10}` : req.duration
    if (options.some(([value]) => value === proposed)) select.value = proposed

    const actions = document.createElement('div')
    actions.className = 'confirm-actions'
    const forever = document.createElement('button')
    forever.className = 'confirm-yes'
    forever.textContent = 'Навсегда'
    const temp = document.createElement('button')
    temp.className = 'confirm-temp'
    temp.textContent = 'На время'
    const no = document.createElement('button')
    no.className = 'confirm-no'
    no.textContent = 'Нет'
    actions.append(forever, temp, select, no)
    card.append(actions)

    const resolve = (approved: boolean, reason?: string, how?: string): void => {
      if (card.classList.contains('resolved')) return
      card.classList.add('resolved', approved ? 'approved' : 'declined')
      card.replaceChildren()
      const line = document.createElement('div')
      line.className = 'confirm-resolved-title'
      const verdict = approved ? how ?? 'разрешено' : reason === 'timeout' ? 'нет ответа, отклонено' : reason === 'aborted' ? 'задача остановлена' : 'отклонено'
      line.textContent = `${approved ? '✓' : '✕'} ${req.label}: ${req.before} → ${req.after} — ${verdict}`
      card.append(line)
      this.opts.onConfirmPending?.(this.pendingConfirms() > 0)
    }
    forever.addEventListener('click', () => {
      window.deepe.chatConfirm(id, true, { duration: 'permanent' })
      resolve(true, undefined, 'навсегда')
    })
    temp.addEventListener('click', () => {
      const [kind, n] = select.value.split(':')
      const duration = (['task', 'minutes', 'restart'].includes(kind) ? kind : 'task') as SettingDuration
      window.deepe.chatConfirm(id, true, { duration, minutes: n ? Number(n) : undefined })
      resolve(true, undefined, select.selectedOptions[0]?.textContent ?? 'на время')
    })
    no.addEventListener('click', () => {
      window.deepe.chatConfirm(id, false)
      resolve(false)
    })
    this.cards.set(id, { card, resolve })
    this.hideThinking()
    this.append(card, true)
    this.opts.onConfirmPending?.(true)
  }

  private confirmCard(payload: Record<string, unknown>): void {
    const id = String(payload.id ?? '')
    if (!id) return
    if (this.cards.has(id)) return
    if (payload.kind === 'setting' && payload.setting && typeof payload.setting === 'object') {
      this.settingCard(id, payload.setting as SettingRequest)
      return
    }
    const name = String(payload.name ?? '')
    const args = String(payload.args ?? '')
    const budget = payload.kind === 'budget'
    const pilot = Boolean(payload.pilot)

    const card = document.createElement('div')
    card.className = `confirm-card${budget ? ' budget' : ''}`
    const title = document.createElement('div')
    title.className = 'confirm-title'
    if (budget) title.textContent = String(payload.message ?? 'Лимит исчерпан. Продолжить?')
    else if (pilot) title.innerHTML = `Разрешить <b>управление компьютером</b>: ${toolLabel(name)}?`
    // своё объяснение (выход, обновление, дорогая настройка) от app_control
    else if (typeof payload.message === 'string' && payload.message) title.textContent = payload.message
    else title.textContent = `Разрешить: ${toolLabel(name)}?`
    card.append(title)
    // почему спрашиваем (режим «только для опасных»): скачивание, запуск программы, удаление…
    if (!budget && typeof payload.reason === 'string' && payload.reason) {
      const why = document.createElement('div')
      why.className = 'confirm-warn'
      why.textContent = `Почему спрашиваю: ${payload.reason}.`
      card.append(why)
    }

    const details = confirmDetails(name, args)
    if (details.length > 0) {
      const body = document.createElement('div')
      body.className = 'confirm-body'
      for (const [key, value] of details) {
        const row = document.createElement('div')
        row.className = 'confirm-row'
        const k = document.createElement('span')
        k.className = 'confirm-key'
        k.textContent = key
        const v = document.createElement('span')
        v.className = 'confirm-value'
        v.textContent = value
        row.append(k, v)
        body.append(row)
      }
      card.append(body)
    }

    const actions = document.createElement('div')
    actions.className = 'confirm-actions'
    const yes = document.createElement('button')
    yes.className = 'confirm-yes'
    yes.textContent = budget ? 'Продолжить' : 'Разрешить'
    const no = document.createElement('button')
    no.className = 'confirm-no'
    no.textContent = budget ? 'Остановить' : 'Отклонить'
    actions.append(yes, no)
    card.append(actions)

    const resolve = (approved: boolean, reason?: string): void => {
      if (card.classList.contains('resolved')) return
      card.classList.add('resolved', approved ? 'approved' : 'declined')
      card.replaceChildren()
      const line = document.createElement('div')
      line.className = 'confirm-resolved-title'
      const label = budget ? 'превышение лимита' : toolLabel(name)
      const verdict = approved ? 'разрешено' : reason === 'timeout' ? 'нет ответа, отклонено' : reason === 'aborted' ? 'задача остановлена' : 'отклонено'
      line.textContent = `${approved ? '✓' : '✕'} ${label} — ${verdict}`
      card.append(line)
      this.opts.onConfirmPending?.(this.pendingConfirms() > 0)
    }
    yes.addEventListener('click', () => {
      window.deepe.chatConfirm(id, true)
      resolve(true)
    })
    no.addEventListener('click', () => {
      window.deepe.chatConfirm(id, false)
      resolve(false)
    })
    this.cards.set(id, { card, resolve })
    this.hideThinking()
    this.append(card, true)
    this.opts.onConfirmPending?.(true)
  }

  pendingConfirms(): number {
    let n = 0
    for (const { card } of this.cards.values()) if (!card.classList.contains('resolved')) n += 1
    return n
  }

  /* ----------------------------- история ----------------------------- */

  render(messages: StoredChatMessage[], busy: boolean, sessionId: string | null): void {
    this.el.innerHTML = ''
    this.chips.clear()
    this.cards.clear()
    this.streamingBubble = null
    this.streamingText = ''
    this.thinkingEl = null
    this.sessionId = sessionId
    this.setBusy(busy)

    const results = new Map<string, string>()
    for (const m of messages) if (m.role === 'tool' && m.tool_call_id) results.set(m.tool_call_id, m.content)

    let visible = messages.filter((m) => m.role !== 'tool')
    if (this.opts.compact) visible = visible.slice(-24)
    if (visible.length === 0) {
      this.el.append(this.opts.emptyState())
    }
    for (const m of visible) {
      if (m.notice) {
        this.systemBubble('bubble-notice', m.content)
        continue
      }
      if (m.role === 'user') this.addUser(m.content, Boolean(m.image), true, m.files ?? [])
      else if (m.role === 'assistant') {
        this.addAssistant(m.content)
        for (const call of m.tool_calls ?? []) {
          const result = results.get(call.id)
          const status: ChipStatus =
            result === undefined ? (busy ? 'start' : 'denied') : /^Пользователь (отклонил|вернул)|прервано/.test(result) ? 'denied' : 'done'
          this.chip(call.id, call.function.name, call.function.arguments, status, result?.slice(0, 600))
        }
      }
    }
    if (busy) this.showThinking()
    this.scrollToBottom()
  }

  /* ----------------------------- события ----------------------------- */

  handle(type: string, payload: Record<string, unknown>): void {
    const incoming = typeof payload.sessionId === 'string' ? payload.sessionId : null
    const foreign = Boolean(incoming && this.sessionId && incoming !== this.sessionId)

    switch (type) {
      case 'session':
        this.opts.onSessionChange((payload.sessionId as string | null) ?? null)
        return
      case 'start':
        this.setBusy(true)
        if (!foreign) this.showThinking()
        return
      case 'done':
        this.setBusy(false)
        if (foreign) return
        this.hideThinking()
        if (this.streamingBubble) this.finalize(this.streamingText, false)
        for (const { resolve } of this.cards.values()) resolve(false, 'aborted')
        return
      case 'error':
        this.setBusy(false)
        if (foreign) return
        this.hideThinking()
        if (this.streamingBubble) this.finalize(this.streamingText, false)
        this.addError(String(payload.message ?? 'Ошибка'))
        return
      case 'confirmResolved': {
        const entry = this.cards.get(String(payload.id ?? ''))
        entry?.resolve(Boolean(payload.approved), String(payload.reason ?? ''))
        if (this.busy && !foreign) this.showThinking()
        return
      }
      default:
        break
    }

    if (foreign) {
      // сообщение в другом диалоге (например, отправлено из второго окна): переключаемся на него
      if (type === 'user') this.opts.onSessionChange(incoming)
      return
    }

    switch (type) {
      case 'user': {
        const message = payload.message as StoredChatMessage | undefined
        if (!message?.content) break
        const echo = this.localEcho
        const echoed = echo && echo.text === message.content && Date.now() - echo.at < 8000
        if (echoed) {
          // своё сообщение уже в ленте: дорисовываем подписи вложений, которые знает только main
          const bubble = echo.row.querySelector<HTMLElement>('.bubble-user')
          if (bubble && (message.files?.length || message.image)) this.fillUser(bubble, echo.text, Boolean(message.image), message.files ?? [])
          this.localEcho = null
        } else this.addUser(message.content, Boolean(message.image), true, message.files ?? [])
        break
      }
      case 'reasoning':
        if (!this.streamingBubble) this.showThinking()
        break
      case 'delta': {
        this.hideThinking()
        const stick = this.nearBottom()
        // сначала пузырь (новый пузырь обнуляет текст), потом кусок: иначе первый кусок ответа терялся
        const bubble = this.ensureStreaming()
        this.streamingText += String(payload.text ?? '')
        bubble.textContent = this.streamingText
        if (stick) this.scrollToBottom()
        break
      }
      case 'assistant': {
        this.hideThinking()
        const message = payload.message as StoredChatMessage
        this.finalize(message.content ?? '', Boolean(message.tool_calls?.length))
        break
      }
      case 'tool': {
        this.hideThinking()
        if (this.streamingBubble) this.finalize(this.streamingText, false)
        const raw = String(payload.status ?? 'start')
        const status: ChipStatus = raw === 'done' ? 'done' : raw === 'denied' ? 'denied' : 'start'
        this.chip(String(payload.id ?? ''), String(payload.name ?? ''), String(payload.args ?? ''), status, String(payload.output ?? ''))
        if (status !== 'start' && this.busy) this.showThinking()
        break
      }
      case 'confirm':
        this.confirmCard(payload)
        break
      case 'notice':
        this.addNotice(String(payload.message ?? ''))
        break
      case 'discard':
        // «Погружение»: текст оказался промежуточным ходом с инструментами, в ленту он не попадает
        this.streamingBubble?.parentElement?.remove()
        this.streamingBubble = null
        this.streamingText = ''
        if (this.busy) this.showThinking()
        break
      default:
        break
    }
  }
}
