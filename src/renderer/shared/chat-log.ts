import type {
  ChangesState, ChatAttachmentInfo, OutFileInfo, SandboxTransferCard, SandboxTransferResolved, SandboxTransferState, SettingDuration, SettingRequest,
  StoredChatMessage, TurnSpent
} from '../../shared/api'
import type { ChatExperienceCardRef, ChatExperienceMeta, ExperienceUserFeedbackRating } from '../../shared/experienceUi'
import { ensureAttachmentStyles, fileTags } from './attachments'
import { icon, setIcon, type IconName } from './icons'
import { bindLinks, confirmDetails, mdToHtml, toolLabel, toolSummary } from './ui'
import { onPhone } from './remote'
import { wireChartTips } from './chart'
import { maskApiKeyInText } from '../../shared/keys'
import { plural } from '../../shared/plural'

/** Сколько последних сообщений большое окно показывает сразу. */
const PAGE = 200

type ChipStatus = 'start' | 'done' | 'denied'
type ChipCall = { status: ChipStatus; args: string; output?: string }

/** Знак вызова в подсказке плашки: идёт, готов, отклонён. */
const STATUS_MARK: Record<ChipStatus, string> = { start: '…', done: '✓', denied: '✕' }

/** Общее состояние вызовов: идёт хотя бы один, все отклонены или готово. */
function groupStatus(calls: ChipCall[]): ChipStatus {
  if (calls.some((c) => c.status === 'start')) return 'start'
  return calls.every((c) => c.status === 'denied') ? 'denied' : 'done'
}

/** Значок состояния: крутится, пока вызов идёт. */
function statusIcon(status: ChipStatus, size: number): SVGSVGElement {
  const svg = icon(status === 'start' ? 'loader' : status === 'denied' ? 'x' : 'check', size)
  if (status === 'start') svg.classList.add('spin')
  return svg
}

/** Первая буква заглавной: «читаю файл» в начале строки. */
function capital(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text
}

const OUT_ICONS: Record<OutFileInfo['kind'], IconName> = { image: 'image', text: 'file', binary: 'folder' }

/** Размер файла словами: «512 Б», «12 КБ», «1,5 МБ». */
function sizeText(size: number): string {
  const bytes = Math.max(0, Math.round(Number(size) || 0))
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

const groupNumber = new Intl.NumberFormat('ru-RU')

/** «$0.0004»: мелкие суммы с пятью знаками, чтобы не превращались в $0.000 */
export function costText(usd: number): string {
  return usd >= 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(5)}`
}

/** «12 400 → 310 ток. · кэш 86% · $0.0004 · 3 запроса» */
export function spentText(spent: TurnSpent): string {
  const parts = [`${groupNumber.format(spent.tokensIn)} → ${groupNumber.format(spent.tokensOut)} ток.`]
  if (spent.tokensIn > 0) parts.push(`кэш ${Math.round((spent.cacheHit / spent.tokensIn) * 100)}%`)
  parts.push(costText(spent.costUsd))
  if (spent.calls > 1) parts.push(plural(spent.calls, 'запрос', 'запроса', 'запросов'))
  return parts.join(' · ')
}

/** Сумма расходов: ответы хода хранят свой расход, чат складывает их. */
function addSpent(total: TurnSpent, spent: TurnSpent | undefined): TurnSpent {
  if (!spent || spent.calls < 1) return total
  return {
    tokensIn: total.tokensIn + spent.tokensIn,
    tokensOut: total.tokensOut + spent.tokensOut,
    cacheHit: total.cacheHit + spent.cacheHit,
    costUsd: total.costUsd + spent.costUsd,
    calls: total.calls + spent.calls
  }
}

const NO_SPENT: TurnSpent = { tokensIn: 0, tokensOut: 0, cacheHit: 0, costUsd: 0, calls: 0 }

/**
 * Обновить пузырь новой разметкой, не трогая блоки, которые не изменились. Во время потока меняется
 * только последний абзац: ссылки выше остаются теми же элементами и нажимаются, пока Дипи пишет.
 */
function patchHtml(target: HTMLElement, html: string): void {
  const next = document.createElement('div')
  next.innerHTML = html
  const fresh = [...next.childNodes]
  const old = [...target.childNodes]
  let same = 0
  while (same < fresh.length && same < old.length && old[same].isEqualNode(fresh[same])) same += 1
  for (const node of old.slice(same)) node.remove()
  target.append(...fresh.slice(same))
}

export interface ChatLogOptions {
  container: HTMLElement
  /** компактный диалог: короче подписи, меньше истории */
  compact: boolean
  emptyState: () => HTMLElement
  onBusy: (busy: boolean) => void
  /** пришло событие другого диалога: окну нужно перечитать текущий */
  onSessionChange: (sessionId: string | null) => void
  onConfirmPending?: (pending: boolean) => void
  /** расход всего открытого чата изменился: после загрузки и после каждого ответа */
  onSpent?: (total: TurnSpent) => void
  /**
   * Кнопка 📌 у сообщения (плагин «Расширенные возможности»): закрепить или открепить его в чате.
   * Кнопка видна, только когда у <html> есть класс ext-pins.
   */
  onPin?: (ts: number) => void
  /** лента перерисована (открыт чат, показаны ранние сообщения): окно заново помечает строки */
  onRender?: () => void
}

const CHECK_MARK: Record<'ok' | 'fixed', { text: string; title: string }> = {
  ok: { text: '✓ проверено', title: 'Перед отправкой вторая модель сверила ответ с вопросом, памятью чата и результатами инструментов. Ошибок не нашла.' },
  fixed: { text: '✎ исправлено после проверки', title: 'Самопроверка нашла ошибку или пропуск, и Дипи исправила ответ перед отправкой.' }
}

/** Пометка самопроверки внизу ответа. */
function markCheck(bubble: HTMLElement, check: 'ok' | 'fixed' | undefined): void {
  if (!check || bubble.querySelector('.msg-check')) return
  const mark = document.createElement('span')
  mark.className = `msg-check ${check}`
  mark.textContent = CHECK_MARK[check].text
  mark.title = CHECK_MARK[check].title
  bubble.append(mark)
}

/** Источник сообщения под текстом в ленте. */
function markOrigin(bubble: HTMLElement, origin: 'phone' | 'schedule'): void {
  if (bubble.querySelector('.msg-origin')) return
  const mark = document.createElement('span')
  mark.className = 'msg-origin'
  mark.textContent = origin === 'schedule' ? '⏰ по расписанию' : '📱 с телефона'
  mark.title = origin === 'schedule' ? 'Автоматический запуск задачи' : 'Сообщение отправлено с телефона через удалённое подключение'
  bubble.append(mark)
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
  /** файлы Дипи из события file: рисуются под итоговым сообщением (или отдельно, если ответа не было) */
  private pendingFiles: OutFileInfo[] = []
  /** id уже нарисованных карточек: событие file и само сообщение не дублируют друг друга */
  private shownFiles = new Set<string>()
  /** точки отката открытого чата: пометки «Изменено N файлов · Откатить» под ответами */
  private changeStates: Record<string, ChangesState> = {}
  /** карточки переноса из изолированной копии, ждущие ответа: planId → карточка (этап 6) */
  private transferWaiting = new Map<string, SandboxTransferCard>()
  private transferEls = new Map<string, HTMLElement>()
  /** состояния журналов переноса открытого чата: строки «Перенесено N файлов · Откатить перенос» */
  private transferStates: Record<string, SandboxTransferState | null> = {}

  constructor(private readonly opts: ChatLogOptions) {
    ensureAttachmentStyles()
    bindLinks(opts.container)
    // графики в ответах: подсказка со значениями и перекрестие у линий
    wireChartTips(opts.container)
    opts.container.addEventListener('click', (e) => this.onCopyClick(e))
    opts.container.addEventListener('click', (e) => this.onPinClick(e))
    this.jump.type = 'button'
    this.jump.className = 'chat-jump'
    this.jump.title = 'К последнему сообщению'
    this.jump.hidden = true
    this.jump.addEventListener('click', () => this.el.scrollTo({ top: this.el.scrollHeight, behavior: 'smooth' }))
    opts.container.addEventListener('scroll', () => this.scheduleJump(), { passive: true })
    // карточку переноса главный процесс шлёт только этому окну ПК; на телефоне событий нет
    window.deepe.onSandboxTransfer?.(card => this.addTransferCard(card))
    window.deepe.onSandboxTransferResolved?.(r => this.resolveTransfer(r))
  }

  /** Кнопка «вниз»: видна, когда лента прокручена вверх; число показывает новые сообщения ниже. */
  private readonly jump = document.createElement('button')
  private unseen = 0
  private jumpFrame = 0

  private scheduleJump(): void {
    if (this.jumpFrame) return
    this.jumpFrame = requestAnimationFrame(() => {
      this.jumpFrame = 0
      this.updateJump()
    })
  }

  private updateJump(): void {
    // окно кладёт ленту в .messages-wrap; кнопка встаёт туда, когда лента уже в документе
    const host = this.el.parentElement
    if (host?.classList.contains('messages-wrap') && this.jump.parentElement !== host) host.append(this.jump)
    const away = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight > 160
    if (!away) this.unseen = 0
    this.jump.hidden = !away
    const count = this.unseen > 0 ? String(this.unseen) : ''
    if (this.jump.dataset['count'] !== count || !this.jump.firstChild) {
      this.jump.dataset['count'] = count
      this.jump.replaceChildren(icon('arrow-down', 15))
      if (count) this.jump.append(count)
    }
    this.jump.classList.toggle('fresh', this.unseen > 0)
    this.jump.title = this.unseen > 0 ? `Новых сообщений ниже: ${this.unseen}` : 'К последнему сообщению'
  }

  private get el(): HTMLElement {
    return this.opts.container
  }

  private nearBottom(): boolean {
    return this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 80
  }

  /** Идёт render(): узлы добавляются без чтения раскладки, прокрутка один раз в конце. */
  private bulk = false

  private append(node: HTMLElement, force = false): void {
    if (this.bulk) {
      // чтение scrollHeight на каждом сообщении пересчитывало раскладку всего чата: 600 сообщений открывались 5 с
      this.el.append(node)
      return
    }
    const stick = force || this.nearBottom()
    this.el.querySelector('.chat-empty')?.remove()
    // новое в ленте проявляется плавно; при открытии чата (bulk) без анимации
    node.classList.add('chat-enter')
    node.addEventListener('animationend', () => node.classList.remove('chat-enter'), { once: true })
    // индикатор «думает» всегда последний
    if (this.thinkingEl && this.thinkingEl.parentElement === this.el && node !== this.thinkingEl) {
      this.el.insertBefore(node, this.thinkingEl)
    } else {
      this.el.append(node)
    }
    if (stick) this.scrollToBottom()
    else if (node.classList.contains('msg') && node !== this.thinkingEl) this.unseen += 1
    this.scheduleJump()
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

  /** Текст последнего сообщения пользователя: стрелка вверх в пустом поле ввода возвращает его. */
  lastUserText = ''

  /** Расход открытого чата: сумма строк расхода под ответами, включая ранние, ещё не показанные. */
  spent: TurnSpent = NO_SPENT

  addUser(text: string, image = false, force = true, files: ChatAttachmentInfo[] = [], origin?: 'phone' | 'schedule', ts = 0): HTMLDivElement {
    if (text.trim()) this.lastUserText = text
    const row = document.createElement('div')
    row.className = 'msg msg-user'
    const bubble = document.createElement('div')
    bubble.className = 'bubble-user'
    this.fillUser(bubble, text, image, files)
    if (origin) markOrigin(bubble, origin)
    row.append(bubble)
    this.stamp(row, ts)
    this.append(row, force)
    return row
  }

  /** Время сообщения в строке ленты: по нему окно находит сообщение (закрепить, черта памяти). */
  private stamp(row: HTMLDivElement | null, ts: number | undefined): void {
    if (!row || !ts) return
    row.dataset['ts'] = String(ts)
    const bubble = row.querySelector<HTMLElement>('.bubble-user, .bubble-assistant')
    if (!this.opts.onPin || !bubble || bubble.querySelector(':scope > .msg-pin')) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'msg-pin'
    button.title = 'Закрепить: Дипи будет помнить это сообщение весь чат'
    button.setAttribute('aria-label', 'Закрепить сообщение')
    button.append(icon('pin', 13))
    bubble.append(button)
  }

  private onPinClick(e: MouseEvent): void {
    const button = (e.target as HTMLElement | null)?.closest('.msg-pin') as HTMLElement | null
    if (!button) return
    e.preventDefault()
    const ts = Number(button.closest<HTMLElement>('.msg')?.dataset['ts'] ?? 0)
    if (ts > 0) this.opts.onPin?.(ts)
  }

  /** Текст пузыря и подписи вложений: файлы и фото миниатюрами, снимок по горячей клавише пометкой. */
  private fillUser(bubble: HTMLElement, text: string, image: boolean, files: ChatAttachmentInfo[]): void {
    bubble.textContent = text
    if (files.length > 0) bubble.append(fileTags(files))
    else if (image) {
      const tag = document.createElement('span')
      tag.className = text.trim() ? 'image-tag' : 'image-tag only'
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

  private addAssistant(content: string, ts = 0): HTMLDivElement | null {
    if (!content.trim()) return null
    const row = document.createElement('div')
    row.className = 'msg msg-assistant'
    const bubble = document.createElement('div')
    bubble.className = 'bubble-assistant'
    bubble.innerHTML = mdToHtml(content)
    row.append(bubble)
    this.addCopy(row, bubble, content)
    this.stamp(row, ts)
    this.append(row)
    return row
  }

  /** Исходный markdown ответов: «Копировать» отдаёт его, а не текст пузыря без разметки. */
  private sourceText = new WeakMap<HTMLElement, string>()

  private addCopy(row: HTMLDivElement, bubble: HTMLElement, text: string): void {
    this.sourceText.set(row, text)
    if (bubble.querySelector(':scope > .msg-copy')) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'msg-copy'
    button.title = 'Копировать ответ'
    button.setAttribute('aria-label', 'Копировать ответ')
    button.append(icon('copy', 13))
    bubble.append(button)
  }

  private onCopyClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null
    const code = target?.closest('.code-copy') as HTMLElement | null
    const whole = target?.closest('.msg-copy') as HTMLElement | null
    const button = code ?? whole
    if (!button) return
    e.preventDefault()
    const row = button.closest('.msg') as HTMLElement | null
    const text = code ? (code.parentElement?.querySelector('code')?.textContent ?? '') : row ? (this.sourceText.get(row) ?? '') : ''
    if (!text) return
    window.deepe.copyText(text)
    button.classList.add('copied')
    setIcon(button, 'check', 13)
    window.setTimeout(() => {
      button.classList.remove('copied')
      setIcon(button, 'copy', 13)
    }, 1200)
  }

  /** Строка расхода под итоговым ответом: токены, доля кэша, стоимость, запросы (скрыта при tokens.showUsage = false). */
  private attachSpent(row: HTMLDivElement | null, spent: TurnSpent | undefined): void {
    // API не прислал расход (ответ оборван или прокси без usage): строка «0 → 0 ток. · $0.00000» ничего не говорит
    if (!row || !spent || spent.calls < 1 || (spent.tokensIn === 0 && spent.tokensOut === 0 && spent.costUsd === 0)) return
    // строка приходит после ответа: лента у низа докручивается и под неё (крупные буквы переносят её на две строки)
    const stick = !this.bulk && this.nearBottom()
    row.querySelector('.msg-usage')?.remove()
    const line = document.createElement('div')
    line.className = 'msg-usage'
    line.textContent = spentText(spent)
    line.title = 'Токены запроса → токены ответа. Кэш: какая часть запроса взята из кэша DeepSeek и стоила в 50 раз дешевле.'
    row.classList.add('msg-with-usage')
    row.append(line)
    if (stick) this.scrollToBottom()
  }

  /* --------------------- индикатор опыта под ответом --------------------- */

  /** Компактная пометка под ответом Дипи, когда подбирались карточки опыта (без текста карточек в истории). */
  private attachExperience(row: HTMLDivElement | null, exp: ChatExperienceMeta | undefined): void {
    if (!row || !exp) return
    const existing = row.querySelector<HTMLDivElement>('.msg-exp')
    if (!exp.cards || exp.cards.length === 0) {
      existing?.remove()
      return
    }
    if (existing) {
      this.renderExperienceNode(existing, exp)
      return
    }
    const wrap = document.createElement('div')
    wrap.className = 'msg-exp'
    wrap.dataset.turnId = exp.turnId
    this.renderExperienceNode(wrap, exp)
    // вставляем перед расходом, чтобы расход оставался последней строкой
    const usage = row.querySelector('.msg-usage')
    if (usage) row.insertBefore(wrap, usage)
    else row.append(wrap)
  }

  private experienceLabel(exp: ChatExperienceMeta): string {
    const suggested = exp.cards.length
    if (exp.status === 'pending') {
      return `Подобрано знаний: ${suggested} · оценка…`
    }
    const confirmed = exp.cards.filter(c => c.state === 'helped' || c.state === 'failed').length
    return confirmed > 0
      ? `Подобрано знаний: ${suggested} · Подтверждено применений: ${confirmed}`
      : `Подобрано знаний: ${suggested}`
  }

  private experienceStateText(state: ChatExperienceCardRef['state']): string {
    switch (state) {
      case 'helped': return 'Помогло'
      case 'failed': return 'Не помогло'
      case 'uncertain': return 'Неопределённо'
      case 'applied': return 'Применено'
      default: return 'Подобрано'
    }
  }

  private renderExperienceNode(wrap: HTMLDivElement, exp: ChatExperienceMeta): void {
    const wasOpen = wrap.dataset.open === '1'
    wrap.dataset.meta = JSON.stringify(exp)
    wrap.replaceChildren()

    const phone = onPhone()
    const pill = document.createElement('button')
    pill.type = 'button'
    pill.className = 'msg-exp-pill'
    pill.append(icon('sparkles', 12))
    const span = document.createElement('span')
    span.textContent = this.experienceLabel(exp)
    pill.append(span)
    pill.title = 'Нажмите, чтобы посмотреть подобранные записи опыта и оценить их полезность'

    const popover = document.createElement('div')
    popover.className = 'msg-exp-popover'
    popover.hidden = !wasOpen

    const loadPopover = async (): Promise<void> => {
      popover.replaceChildren()
      const loading = document.createElement('div')
      loading.className = 'msg-exp-note'
      loading.textContent = 'Загрузка списка записей…'
      popover.append(loading)

      const metaAtStart = wrap.dataset.meta || JSON.stringify(exp)
      const startExp = JSON.parse(metaAtStart) as ChatExperienceMeta
      const ids = (Array.isArray(startExp.cards) ? startExp.cards : exp.cards ?? []).map(c => c.id)
      let summaries: Record<string, { title: string } | null> = {}
      try {
        summaries = await window.deepe.experienceSummaries(ids)
      } catch {
        // Если база недоступна, показываем базовую информацию без падения.
      }
      if (wrap.dataset.open !== '1' || wrap.dataset.meta !== metaAtStart) return
      popover.replaceChildren()

      const curExp = JSON.parse(wrap.dataset.meta || '{}') as ChatExperienceMeta
      const list = Array.isArray(curExp.cards) ? curExp.cards : (exp.cards ?? [])

      for (const ref of list) {
        const sum = summaries[ref.id] ?? null
        const item = document.createElement('div')
        item.className = 'msg-exp-item'

        const top = document.createElement('div')
        top.className = 'msg-exp-item-head'
        const title = document.createElement('span')
        title.className = 'msg-exp-item-title'
        title.textContent = sum ? sum.title : 'Запись удалена или недоступна'
        const badge = document.createElement('span')
        badge.className = `msg-exp-state state-${ref.state}`
        badge.textContent = this.experienceStateText(ref.state)
        top.append(title, badge)
        item.append(top)

        const controls = document.createElement('div')
        controls.className = 'msg-exp-controls'

        if (sum && !phone) {
          const itemNote = document.createElement('div')
          itemNote.className = 'msg-exp-note'

          const commentInput = document.createElement('input')
          commentInput.type = 'text'
          commentInput.className = 'msg-exp-comment'
          commentInput.placeholder = 'Короткий комментарий (необязательно)'
          commentInput.maxLength = 240

          let sending = false
          const sendRating = async (rating: ExperienceUserFeedbackRating): Promise<void> => {
            if (sending) return
            const nextRating: ExperienceUserFeedbackRating | null = ref.userRating === rating ? null : rating
            const sid = this.sessionId || ''
            if (!sid) {
              itemNote.textContent = 'Не удалось определить чат для отзыва.'
              itemNote.classList.add('error')
              return
            }
            sending = true
            try {
              const res = await window.deepe.experienceFeedback({
                cardId: ref.id,
                cardRevision: ref.revision,
                sessionId: sid,
                turnId: curExp.turnId || exp.turnId,
                rating: nextRating,
                comment: commentInput.value.trim() || undefined
              })
              if (res.ok) {
                // Пока шёл запрос, могла прийти автоматическая оценка или смениться чат.
                if (pill.isConnected && wrap.dataset.meta === metaAtStart) {
                  ref.userRating = nextRating
                  wrap.dataset.meta = JSON.stringify(curExp)
                  void loadPopover()
                }
              } else {
                itemNote.textContent = res.error || 'Не удалось сохранить оценку.'
                itemNote.classList.add('error')
              }
            } catch {
              itemNote.textContent = 'Не удалось сохранить оценку.'
              itemNote.classList.add('error')
            } finally {
              sending = false
            }
          }

          for (const [rKey, rLabel] of [
            ['helped', 'Помогло'],
            ['not_helped', 'Не помогло'],
            ['irrelevant', 'Не относится']
          ] as const) {
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = `msg-exp-rate${ref.userRating === rKey ? ' active' : ''}`
            btn.textContent = rLabel
            btn.title = ref.userRating === rKey ? 'Нажмите ещё раз, чтобы снять оценку' : rLabel
            btn.addEventListener('click', () => void sendRating(rKey))
            controls.append(btn)
          }

          const openBtn = document.createElement('button')
          openBtn.type = 'button'
          openBtn.className = 'msg-exp-open'
          openBtn.textContent = 'Открыть в «Опыте»'
          openBtn.addEventListener('click', () => {
            window.deepe.openSettings(`experience:card:${ref.id}`)
          })
          controls.append(openBtn)
          item.append(controls, commentInput, itemNote)
        } else {
          item.append(controls)
        }

        popover.append(item)
      }
      if (phone && list.some(ref => summaries[ref.id])) {
        const note = document.createElement('div')
        note.className = 'msg-exp-note'
        note.textContent = 'Оценка и раздел «Опыт» доступны только на ПК.'
        popover.append(note)
      }
    }

    pill.addEventListener('click', () => {
      const nextOpen = wrap.dataset.open !== '1'
      wrap.dataset.open = nextOpen ? '1' : '0'
      popover.hidden = !nextOpen
      if (nextOpen) void loadPopover()
    })

    wrap.append(pill, popover)
    if (wasOpen) void loadPopover()
  }

  private updateExperienceInPlace(turnId: string, exp: ChatExperienceMeta): void {
    const node = this.el.querySelector<HTMLDivElement>(`.msg-exp[data-turn-id="${CSS.escape(turnId)}"]`)
    if (!node) return
    // Обновляем только индикатор на месте — без перезагрузки ленты и без прыжка скролла.
    this.renderExperienceNode(node, exp)
  }

  /* ------------------------- откат правок файлов ------------------------- */

  /** Пометка под ответом, в котором Дипи меняла файлы: сколько путей и кнопка «Откатить». */
  private attachChanges(row: HTMLDivElement | null, changes: StoredChatMessage['changes']): void {
    if (!row || !changes || changes.files < 1) return
    const stick = !this.bulk && this.nearBottom()
    row.querySelector('.msg-changes')?.remove()
    const line = document.createElement('div')
    line.className = 'msg-changes'
    line.dataset.checkpoint = changes.checkpoint
    line.dataset.files = String(changes.files)
    this.fillChanges(line)
    // строка расхода остаётся последней
    const usage = row.querySelector('.msg-usage')
    if (usage) row.insertBefore(line, usage)
    else row.append(line)
    if (stick) this.scrollToBottom()
  }

  private refreshChanges(): void {
    for (const line of this.el.querySelectorAll<HTMLElement>('.msg-changes')) this.fillChanges(line)
  }

  /** Строка по состоянию точки: «Откатить», «Откачено · Вернуть» или без кнопки, если копий уже нет. */
  private fillChanges(line: HTMLElement, note?: { text: string; error: boolean }): void {
    const id = line.dataset.checkpoint ?? ''
    const files = Number(line.dataset.files) || 0
    const state = this.changeStates[id]
    line.replaceChildren()
    line.classList.toggle('restored', Boolean(state?.restored))
    const label = document.createElement('span')
    label.className = 'msg-changes-label'
    label.append(icon(state?.restored ? 'undo' : 'file', 13))
    const text = document.createElement('span')
    line.append(label)
    label.append(text)
    if (!state) {
      text.textContent = `Изменено: ${plural(files, 'файл', 'файла', 'файлов')}`
      line.title = 'Копии прежних версий уже удалены (хранятся 40 последних точек чата): откатить эти правки нельзя.'
    } else if (!state.restored) {
      text.textContent = `Изменено: ${plural(files, 'файл', 'файла', 'файлов')}`
      line.title = 'Прежние версии этих файлов сохранены. «Откатить» вернёт их; текущие версии Deepe тоже сохранит, откат можно отменить.'
      line.append(this.changesButton('Откатить', () => this.askRestore(line, id, files, state.later, false)))
    } else {
      text.textContent = 'Правки откачены'
      line.title = state.undoId ? '«Вернуть» поставит правки обратно.' : 'Правки откачены. Вернуть их отсюда уже нельзя.'
      const undoId = state.undoId
      if (undoId) line.append(this.changesButton('Вернуть', () => this.askRestore(line, undoId, files, this.changeStates[undoId]?.later ?? 0, true)))
    }
    if (note) {
      const out = document.createElement('span')
      out.className = `msg-changes-note${note.error ? ' error' : ''}`
      out.textContent = note.text
      out.title = note.text
      line.append(out)
    }
  }

  private changesButton(text: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'msg-changes-btn'
    button.textContent = text
    button.addEventListener('click', onClick)
    return button
  }

  /** Подтверждение в той же строке: что именно вернётся и что откатится вместе с этим. */
  private askRestore(line: HTMLElement, id: string, files: number, later: number, redo: boolean): void {
    line.replaceChildren()
    const question = document.createElement('span')
    question.className = 'msg-changes-question'
    const what = redo ? 'Вернуть правки этого ответа?' : `Откатить ${plural(files, 'файл', 'файла', 'файлов')} к виду до этого ответа?`
    const tail = later > 0 ? ` Откатятся и правки ${plural(later, 'более позднего ответа', 'более поздних ответов', 'более поздних ответов')}.` : ''
    question.textContent = what + tail
    const yes = this.changesButton(redo ? 'Вернуть' : 'Откатить', () => void this.runRestore(line, id))
    yes.classList.add('primary')
    const no = this.changesButton('Отмена', () => this.fillChanges(line))
    line.append(question, yes, no)
    yes.focus()
  }

  private async runRestore(line: HTMLElement, id: string): Promise<void> {
    for (const b of line.querySelectorAll('button')) b.disabled = true
    line.classList.add('pending')
    try {
      const result = await window.deepe.chatRestoreChanges(id)
      line.classList.remove('pending')
      // состояния всех точек приходят событием changes; строка с ошибкой показывает причину
      this.fillChanges(line, result.error ? { text: result.error, error: true } : undefined)
    } catch (err) {
      line.classList.remove('pending')
      this.fillChanges(line, { text: err instanceof Error ? err.message : String(err), error: true })
    }
  }

  /* ------------------- перенос из изолированной копии (этап 6) ------------------- */

  /**
   * Карточка подтверждения: команда, итог проверки, каждый файл с полным diff, артефакты и начало digest.
   * Ответ уходит только по нажатию кнопки, с planId и полным digest.
   */
  private addTransferCard(card: SandboxTransferCard): void {
    if (!card || typeof card.planId !== 'string' || this.transferEls.has(card.planId)) return
    this.transferWaiting.set(card.planId, card)
    if (card.sessionId !== this.sessionId) return
    const el = document.createElement('div')
    el.className = 'confirm-card transfer-card guarded'
    const title = document.createElement('div')
    title.className = 'confirm-title'
    title.textContent = `Перенести проверенные правки в проект: ${plural(card.files.length, 'файл', 'файла', 'файлов')}?`
    el.append(title)
    const body = document.createElement('div')
    body.className = 'confirm-body'
    const row = (key: string, value: string): void => {
      const r = document.createElement('div')
      r.className = 'confirm-row'
      const k = document.createElement('span')
      k.className = 'confirm-key'
      k.textContent = key
      const v = document.createElement('span')
      v.className = 'confirm-value'
      v.textContent = value
      r.append(k, v)
      body.append(r)
    }
    row('Команда', card.command)
    row('Проверка', card.verdict)
    row('План', card.digest.slice(0, 8))
    el.append(body)
    const kinds = { created: 'новый', modified: 'изменён', deleted: 'удаляется' } as const
    for (const f of card.files) {
      const details = document.createElement('details')
      details.className = 'transfer-file'
      details.open = card.files.length <= 3
      const summary = document.createElement('summary')
      summary.textContent = `${kinds[f.kind]}: ${f.path}${f.kind === 'deleted' && f.before ? ` (${f.before.size} байт)` : ''}`
      details.append(summary)
      if (f.diff) {
        const pre = document.createElement('pre')
        pre.className = 'transfer-diff'
        for (const line of f.diff.split('\n')) {
          const span = document.createElement('span')
          span.className = line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : ''
          span.textContent = line + '\n'
          pre.append(span)
        }
        details.append(pre)
      }
      el.append(details)
    }
    if (card.artifacts.length) {
      const note = document.createElement('div')
      note.className = 'transfer-note'
      note.textContent = `Созданы тестами и не переносятся: ${card.artifacts.slice(0, 20).join(', ')}${card.artifacts.length > 20 ? ', …' : ''}`
      el.append(note)
    }
    const warn = document.createElement('div')
    warn.className = 'confirm-warn'
    warn.textContent = 'Файлы проекта будут заменены этими версиями. Прежние версии сохранятся: под ответом появится «Откатить перенос».'
    el.append(warn)
    const actions = document.createElement('div')
    actions.className = 'confirm-actions'
    const yes = document.createElement('button')
    yes.className = 'confirm-yes'
    yes.textContent = 'Перенести'
    const no = document.createElement('button')
    no.className = 'confirm-no'
    no.textContent = 'Не переносить'
    actions.append(yes, no)
    el.append(actions)
    const answer = (approved: boolean): void => {
      yes.disabled = true
      no.disabled = true
      window.deepe.sandboxTransferAnswer(card.planId, card.digest, approved)
    }
    yes.addEventListener('click', () => answer(true))
    no.addEventListener('click', () => answer(false))
    this.transferEls.set(card.planId, el)
    this.hideThinking()
    this.append(el, true)
  }

  private resolveTransfer(r: SandboxTransferResolved): void {
    if (!r || typeof r.planId !== 'string') return
    this.transferWaiting.delete(r.planId)
    const el = this.transferEls.get(r.planId)
    if (!el) return
    this.transferEls.delete(r.planId)
    const text: Record<SandboxTransferResolved['outcome'], string> = {
      approved: '✓ перенос подтверждён',
      declined: '✕ перенос отклонён',
      timeout: '✕ нет ответа, перенос отменён',
      aborted: '✕ задача остановлена, перенос отменён',
      closed: '✕ окно закрыто, перенос отменён',
      project_changed: '✕ папка проекта сменилась, перенос отменён',
      mismatch: '✕ подтверждение не совпало с планом, перенос отменён',
      unavailable: '✕ перенос недоступен'
    }
    el.classList.add('resolved', r.outcome === 'approved' ? 'approved' : 'declined')
    el.replaceChildren()
    const line = document.createElement('div')
    line.className = 'confirm-resolved-title'
    line.textContent = text[r.outcome] ?? '✕ перенос отменён'
    el.append(line)
  }

  /** После перерисовки ленты: заново показать ждущие карточки этого чата (и после перезагрузки окна). */
  private async restoreTransferCards(): Promise<void> {
    const session = this.sessionId
    let cards: SandboxTransferCard[] = []
    try {
      cards = (await window.deepe.sandboxTransferPending?.()) ?? []
    } catch {
      return
    }
    if (session !== this.sessionId) return
    const live = new Set(cards.map(c => c.planId))
    for (const id of [...this.transferWaiting.keys()]) if (!live.has(id)) this.transferWaiting.delete(id)
    for (const card of cards) this.addTransferCard(card)
  }

  /** Строка под ответом с переносом: «Перенесено N файлов · Откатить перенос». */
  private attachTransfers(row: HTMLDivElement | null, transfers: StoredChatMessage['transfers']): void {
    if (!row || !transfers?.length || onPhone()) return
    row.querySelectorAll('.msg-transfer').forEach(n => n.remove())
    const usage = row.querySelector('.msg-usage')
    for (const t of transfers) {
      if (typeof t?.id !== 'string') continue
      const line = document.createElement('div')
      line.className = 'msg-changes msg-transfer'
      line.dataset.transfer = t.id
      line.dataset.files = String(t.files)
      this.fillTransfer(line)
      if (usage) row.insertBefore(line, usage)
      else row.append(line)
    }
    const ids = transfers.map(t => t.id).filter(id => !(id in this.transferStates))
    if (ids.length) void this.loadTransferStates(ids)
  }

  private async loadTransferStates(ids: string[]): Promise<void> {
    try {
      Object.assign(this.transferStates, await window.deepe.sandboxTransferStates(ids))
    } catch {
      return
    }
    for (const line of this.el.querySelectorAll<HTMLElement>('.msg-transfer')) {
      if (ids.includes(line.dataset.transfer ?? '')) this.fillTransfer(line)
    }
  }

  private fillTransfer(line: HTMLElement, note?: { text: string; error: boolean }): void {
    const id = line.dataset.transfer ?? ''
    const files = Number(line.dataset.files) || 0
    const state = this.transferStates[id]
    line.replaceChildren()
    const rolled = state?.state === 'rolled_back' || state?.state === 'rolled_back_partial'
    line.classList.toggle('restored', rolled)
    const label = document.createElement('span')
    label.className = 'msg-changes-label'
    label.append(icon(rolled ? 'undo' : 'file', 13))
    const text = document.createElement('span')
    label.append(text)
    line.append(label)
    if (state === undefined) {
      text.textContent = `Перенесено из проверки: ${plural(files, 'файл', 'файла', 'файлов')}`
    } else if (state === null) {
      text.textContent = `Перенесено из проверки: ${plural(files, 'файл', 'файла', 'файлов')}`
      line.title = 'Журнал переноса удалён (хранится 7 дней): откатить отсюда нельзя.'
    } else if (state.state === 'committed') {
      text.textContent = `Перенесено из проверки: ${plural(files, 'файл', 'файла', 'файлов')}`
      line.title = 'Прежние версии сохранены в журнале переноса. Файлы, которые после переноса правили вручную, откат не тронет.'
      line.append(this.changesButton('Откатить перенос', () => this.askTransferRollback(line, id, files)))
    } else if (rolled) {
      text.textContent = state.kept.length ? `Перенос откачен частично, оставлены: ${state.kept.join(', ')}` : 'Перенос откачен'
      line.title = state.kept.length ? 'Эти файлы правили после переноса: откат оставил их как есть.' : ''
    } else {
      text.textContent = 'Перенос не завершён: откат повторится при следующем запуске Deepe'
    }
    if (note) {
      const out = document.createElement('span')
      out.className = `msg-changes-note${note.error ? ' error' : ''}`
      out.textContent = note.text
      out.title = note.text
      line.append(out)
    }
  }

  private askTransferRollback(line: HTMLElement, id: string, files: number): void {
    line.replaceChildren()
    const question = document.createElement('span')
    question.className = 'msg-changes-question'
    question.textContent = `Вернуть ${plural(files, 'файл', 'файла', 'файлов')} к виду до переноса? Файлы, изменённые после переноса, останутся как есть.`
    const yes = this.changesButton('Откатить', () => void this.runTransferRollback(line, id))
    yes.classList.add('primary')
    const no = this.changesButton('Отмена', () => this.fillTransfer(line))
    line.append(question, yes, no)
    yes.focus()
  }

  private async runTransferRollback(line: HTMLElement, id: string): Promise<void> {
    for (const b of line.querySelectorAll('button')) b.disabled = true
    line.classList.add('pending')
    let note: { text: string; error: boolean } | undefined
    try {
      const r = await window.deepe.sandboxTransferRollback(id)
      if (!r.ok) note = { text: r.error, error: true }
      Object.assign(this.transferStates, await window.deepe.sandboxTransferStates([id]))
    } catch (err) {
      note = { text: err instanceof Error ? err.message : String(err), error: true }
    }
    line.classList.remove('pending')
    this.fillTransfer(line, note)
  }

  /* ------------------------- файлы от Дипи (send_file) ------------------------- */

  /** Одна карточка: иконка по виду, имя, размер и кнопки «Сохранить» / «Показать в папке». */
  private outCard(file: OutFileInfo): HTMLElement {
    const card = document.createElement('div')
    card.className = 'out-file'
    card.dataset.fileId = file.id

    const badge = document.createElement('span')
    badge.className = 'out-file-icon'
    badge.append(icon(OUT_ICONS[file.kind] ?? 'file', 17))

    const text = document.createElement('div')
    text.className = 'out-file-text'
    const name = document.createElement('span')
    name.className = 'out-file-name'
    name.textContent = file.name
    name.title = file.name
    const size = document.createElement('span')
    size.className = 'out-file-size'
    size.textContent = sizeText(file.size)
    text.append(name, size)

    const actions = document.createElement('div')
    actions.className = 'out-file-actions'
    const save = document.createElement('button')
    save.className = 'out-file-save'
    save.textContent = 'Сохранить'
    save.title = 'Сохранить файл'
    save.addEventListener('click', () => void this.saveFile(file))
    const show = document.createElement('button')
    show.className = 'out-file-show'
    show.textContent = 'Показать в папке'
    show.title = 'Открыть папку с копией файла'
    show.addEventListener('click', () => void this.showFile(file))
    actions.append(save, show)

    card.append(badge, text, actions)
    return card
  }

  /** Карточки ещё не показанных файлов; null — все уже нарисованы. */
  private outCards(files: OutFileInfo[]): HTMLElement | null {
    const fresh = files.filter((file) => file && file.id && !this.shownFiles.has(file.id))
    if (fresh.length === 0) return null
    const box = document.createElement('div')
    box.className = 'out-files'
    for (const file of fresh) {
      this.shownFiles.add(file.id)
      box.append(this.outCard(file))
    }
    return box
  }

  /** Карточки под сообщением Дипи; если пузыря нет — отдельной строкой. */
  private attachOut(row: HTMLElement | null, files: OutFileInfo[] | null): void {
    if (!files || files.length === 0) return
    const box = this.outCards(files)
    if (!box) return
    if (row) {
      // файлы — снизу сообщения, на всю ширину, а не сбоку от пузыря
      row.classList.add('msg-with-files')
      row.append(box)
    } else {
      this.append(box)
    }
  }

  /** Ход закончился раньше итогового ответа: файлы не теряются, показываем отдельной строкой. */
  private flushPendingFiles(): void {
    if (this.pendingFiles.length === 0) return
    const files = this.pendingFiles
    this.pendingFiles = []
    const box = this.outCards(files)
    if (box) this.append(box)
  }

  private async saveFile(file: OutFileInfo): Promise<void> {
    try {
      const result = await window.deepe.chatSaveFile(file.id)
      // отмена диалога — тихо; ошибку копирования показываем в ленте
      if (!result.ok) this.addError(result.error ?? 'Не удалось сохранить файл.')
    } catch (err) {
      this.addError(`Не удалось сохранить файл: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async showFile(file: OutFileInfo): Promise<void> {
    try {
      const result = await window.deepe.chatShowFile(file.id)
      if (!result.ok) this.addError(result.error ?? 'Не удалось открыть папку с файлом.')
    } catch (err) {
      this.addError(`Не удалось открыть папку с файлом: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private systemBubble(cls: string, text: string): HTMLDivElement {
    const row = document.createElement('div')
    row.className = 'msg msg-system'
    const bubble = document.createElement('div')
    bubble.className = cls
    bubble.textContent = text
    row.append(bubble)
    this.append(row, true)
    return row
  }

  addNotice(text: string, transfers?: StoredChatMessage['transfers']): void {
    this.attachTransfers(this.systemBubble('bubble-notice', text), transfers)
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

  /** Вызовы в плашке: подряд идущие вызовы одного инструмента собираются в одну («время ×12»). */
  private chipCalls = new WeakMap<HTMLElement, { name: string; calls: Map<string, ChipCall> }>()

  /**
   * Шаги одного отрезка работы: все вызовы инструментов между текстами Дипи лежат в одной группе.
   * Свёрнутая группа показывает строку-итог, раскрытая показывает плашки вызовов.
   */
  private chip(id: string, name: string, args: string, status: ChipStatus, output?: string): void {
    const stick = !this.bulk && this.nearBottom()
    let chip = id ? this.chips.get(id) : undefined
    if (!chip) {
      const body = this.stepsBody()
      // последняя плашка группы того же инструмента принимает и этот вызов
      const last = body.lastElementChild as HTMLElement | null
      const group = last ? this.chipCalls.get(last) : undefined
      if (last && group?.name === name) chip = last
      else {
        chip = document.createElement('div')
        this.chipCalls.set(chip, { name, calls: new Map() })
        body.append(chip)
      }
      if (id) this.chips.set(id, chip)
    }
    const group = this.chipCalls.get(chip)
    if (!group) return
    group.calls.set(id || `#${group.calls.size}`, { status, args, output })
    this.paintChip(chip, group.name, [...group.calls.values()])
    const steps = chip.closest<HTMLElement>('.steps')
    if (steps) this.paintSteps(steps)
    if (stick) this.scrollToBottom()
  }

  /** Тело последней группы шагов в ленте; если последним идёт не группа, создаётся новая. */
  private stepsBody(): HTMLElement {
    let last = this.el.lastElementChild as HTMLElement | null
    if (last && last === this.thinkingEl) last = last.previousElementSibling as HTMLElement | null
    const current = last?.classList.contains('steps') ? last.querySelector<HTMLElement>(':scope > .steps-body') : null
    if (current) return current
    const steps = document.createElement('div')
    steps.className = 'steps'
    const head = document.createElement('button')
    head.type = 'button'
    head.className = 'steps-head'
    head.setAttribute('aria-expanded', 'false')
    head.title = 'Показать шаги'
    const status = icon('check', 14)
    status.classList.add('steps-status')
    const title = document.createElement('span')
    title.className = 'steps-title'
    const count = document.createElement('span')
    count.className = 'steps-count'
    const chevron = icon('chevron-right', 13)
    chevron.classList.add('steps-chevron')
    head.append(status, title, count, chevron)
    const body = document.createElement('div')
    body.className = 'steps-body'
    steps.append(head, body)
    head.addEventListener('click', () => {
      const stick = this.nearBottom()
      const open = steps.classList.toggle('open')
      head.setAttribute('aria-expanded', String(open))
      head.title = open ? 'Скрыть шаги' : 'Показать шаги'
      if (open && stick && steps === this.lastFeedNode()) this.scrollToBottom()
    })
    this.append(steps)
    return body
  }

  /** Последний узел ленты без индикатора «думает». */
  private lastFeedNode(): HTMLElement | null {
    let last = this.el.lastElementChild as HTMLElement | null
    if (last && last === this.thinkingEl) last = last.previousElementSibling as HTMLElement | null
    return last
  }

  private paintChip(chip: HTMLElement, name: string, calls: ChipCall[]): void {
    const status = groupStatus(calls)
    const last = calls[calls.length - 1]
    const max = this.opts.compact ? 46 : 60
    chip.className = `tool-chip ${status}`
    const text = document.createElement('span')
    text.className = 'chip-text'
    if (calls.length === 1) {
      text.textContent = toolSummary(name, last.args, max)
      chip.title = last.output ? `${toolLabel(name)}\n\n${last.output}` : toolSummary(name, last.args, 400)
    } else {
      // «читаю файл ×3 · notes.txt»: число вызовов и последний из них
      const label = toolLabel(name)
      const summary = toolSummary(name, last.args, 400)
      const rest = summary.startsWith(label) ? summary.slice(label.length).replace(/^[:\s]+/, '') : summary
      const line = `${label} ×${calls.length}${rest ? ` · ${rest}` : ''}`
      text.textContent = line.length > max + 4 ? `${line.slice(0, max + 3)}…` : line
      const lines = calls.slice(-30).map((c) => `${STATUS_MARK[c.status]} ${toolSummary(name, c.args, 120)}`)
      if (calls.length > 30) lines.unshift(`… и ещё ${calls.length - 30} раньше`)
      chip.title = `${label}: ${plural(calls.length, 'вызов', 'вызова', 'вызовов')} подряд\n\n${lines.join('\n')}${last.output ? `\n\nПоследний ответ:\n${last.output}` : ''}`
    }
    chip.replaceChildren(statusIcon(status, 13), text)
  }

  /** Строка-итог группы: идёт шаг, сколько шагов и какие инструменты. */
  private paintSteps(steps: HTMLElement): void {
    const groups: Array<{ name: string; calls: ChipCall[] }> = []
    for (const chip of steps.querySelectorAll<HTMLElement>(':scope > .steps-body > .tool-chip')) {
      const group = this.chipCalls.get(chip)
      if (group) groups.push({ name: group.name, calls: [...group.calls.values()] })
    }
    const all = groups.flatMap((g) => g.calls)
    if (all.length === 0) return
    const status = groupStatus(all)
    steps.classList.toggle('running', status === 'start')
    steps.classList.toggle('denied', status === 'denied')
    const head = steps.querySelector<HTMLElement>(':scope > .steps-head')
    const title = head?.querySelector<HTMLElement>('.steps-title')
    const count = head?.querySelector<HTMLElement>('.steps-count')
    const mark = head?.querySelector<SVGElement>('svg.steps-status')
    if (!head || !title || !count || !mark) return
    const fresh = statusIcon(status, 14)
    fresh.classList.add('steps-status')
    mark.replaceWith(fresh)
    const max = this.opts.compact ? 52 : 80
    if (status === 'start') {
      // идёт работа: строка показывает текущий вызов
      let current: { name: string; call: ChipCall } | null = null
      for (const g of groups) for (const c of g.calls) if (c.status === 'start') current = { name: g.name, call: c }
      title.textContent = current ? `${capital(toolSummary(current.name, current.call.args, max))}…` : 'Работаю…'
      count.textContent = all.length > 1 ? `· шаг ${all.length}` : ''
      return
    }
    if (all.length === 1) {
      const only = groups[0]
      title.textContent = capital(toolSummary(only.name, only.calls[0].args, max))
      count.textContent = ''
      return
    }
    const labels = [...new Set(groups.map((g) => toolLabel(g.name)))]
    const shown = labels.slice(0, 3).join(', ') + (labels.length > 3 ? ` и ещё ${labels.length - 3}` : '')
    title.textContent = capital(shown)
    const denied = all.filter((c) => c.status === 'denied').length
    count.textContent = `· ${plural(all.length, 'шаг', 'шага', 'шагов')}${denied > 0 && denied < all.length ? `, отклонено ${denied}` : ''}`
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

  /** Отрисовка потока не чаще раза в кадр: на длинном ответе markdown на каждый кусок грузил процессор. */
  private streamFrame = 0
  private streamStick = false

  private scheduleStreamRender(stick: boolean): void {
    this.streamStick = this.streamStick || stick
    if (this.streamFrame) return
    this.streamFrame = requestAnimationFrame(() => {
      this.streamFrame = 0
      const bubble = this.streamingBubble
      if (bubble) patchHtml(bubble, mdToHtml(this.streamingText))
      if (this.streamStick) this.scrollToBottom()
      this.streamStick = false
    })
  }

  private finalize(content: string, hasTools: boolean): HTMLDivElement | null {
    if (this.streamFrame) {
      cancelAnimationFrame(this.streamFrame)
      this.streamFrame = 0
    }
    if (!this.streamingBubble) return this.addAssistant(content)
    const bubble = this.streamingBubble
    this.streamingBubble = null
    const text = content.trim() ? content : this.streamingText
    this.streamingText = ''
    const row = bubble.parentElement as HTMLDivElement | null
    if (text.trim()) {
      patchHtml(bubble, mdToHtml(text))
      bubble.classList.remove('streaming')
      if (row) this.addCopy(row, bubble, text)
      return row
    }
    if (hasTools) {
      // промежуточный шаг с инструментами: пустой пузырь в ленте не нужен
      row?.remove()
      return null
    }
    bubble.classList.remove('streaming')
    return row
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

  /** Пауза по TAB (src/main/chat.ts): задача ждёт, пока пользователь не вернёт управление Дипи или не остановит его. */
  private pauseCard(id: string): void {
    const card = document.createElement('div')
    card.className = 'confirm-card pause'
    const title = document.createElement('div')
    title.className = 'confirm-title'
    title.innerHTML = '<b>Пауза</b>: управление ПК у тебя'
    const note = document.createElement('div')
    note.className = 'confirm-note'
    note.textContent = 'Задача ждёт. «Продолжить» отдаст мышь и клавиатуру Дипи, она сначала посмотрит на экран. Хоткей управления ПК тоже продолжает. Без ответа 10 минут управление закончится.'
    const actions = document.createElement('div')
    actions.className = 'confirm-actions'
    const yes = document.createElement('button')
    yes.className = 'confirm-yes'
    yes.textContent = 'Продолжить'
    const no = document.createElement('button')
    no.className = 'confirm-no'
    no.textContent = 'Остановить управление'
    actions.append(yes, no)
    card.append(title, note, actions)

    const resolve = (approved: boolean, reason?: string): void => {
      if (card.classList.contains('resolved')) return
      card.classList.add('resolved', approved ? 'approved' : 'declined')
      const line = document.createElement('div')
      line.className = 'confirm-resolved-title'
      const verdict = approved
        ? 'продолжено'
        : reason === 'timeout'
          ? 'нет ответа 10 минут, управление закончено'
          : reason === 'aborted'
            ? 'задача закончилась'
            : 'управление остановлено'
      line.textContent = `${approved ? '▶' : '■'} пауза управления ПК: ${verdict}`
      card.replaceChildren(line)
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
    if (payload.kind === 'pause') {
      this.pauseCard(id)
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

    if (name === 'schedule') {
      title.style.whiteSpace = 'pre-wrap'
      title.style.overflowWrap = 'anywhere'
    }
    const details = name === 'schedule' ? [] : confirmDetails(name, args)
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

  render(messages: StoredChatMessage[], busy: boolean, sessionId: string | null, changes?: Record<string, ChangesState>): void {
    this.changeStates = changes ?? {}
    this.el.innerHTML = ''
    this.lastUserText = ''
    this.chips.clear()
    this.cards.clear()
    this.transferEls.clear()
    this.transferStates = {}
    this.shownFiles.clear()
    this.pendingFiles = []
    this.streamingBubble = null
    this.streamingText = ''
    this.thinkingEl = null
    this.sessionId = sessionId
    this.setBusy(busy)

    const results = new Map<string, string>()
    for (const m of messages) if (m.role === 'tool' && m.tool_call_id) results.set(m.tool_call_id, m.content)
    this.spent = messages.reduce((total, m) => (m.role === 'assistant' ? addSpent(total, m.spent) : total), NO_SPENT)
    this.opts.onSpent?.(this.spent)

    let visible = messages.filter((m) => m.role !== 'tool')
    if (this.opts.compact) visible = visible.slice(-24)
    // длинный чат: последние PAGE сообщений, ранние по кнопке (3000 сообщений: 21 000 узлов и 280 МБ окна)
    this.earlier = visible.length > PAGE ? visible.slice(0, -PAGE) : []
    this.earlierResults = results
    if (this.earlier.length > 0) visible = visible.slice(-PAGE)
    if (visible.length === 0) {
      this.el.append(this.opts.emptyState())
    }
    this.renderEarlierButton()
    this.bulk = true
    try {
      this.renderMessages(visible, results, busy)
    } finally {
      this.bulk = false
    }
    if (busy) this.showThinking()
    // карточки переноса этого чата, ждущие ответа, рисуются заново (смена чата, перезагрузка окна)
    if (busy || this.transferWaiting.size) void this.restoreTransferCards()
    this.opts.onRender?.()
    this.scrollToBottom()
    this.unseen = 0
    this.scheduleJump()
  }

  /** Сообщения выше показанных: открываются кнопкой порциями по PAGE. */
  private earlier: StoredChatMessage[] = []
  private earlierResults = new Map<string, string>()
  private earlierButton: HTMLButtonElement | null = null

  private renderEarlierButton(): void {
    this.earlierButton?.remove()
    this.earlierButton = null
    if (this.earlier.length === 0) return
    const button = document.createElement('button')
    button.className = 'chat-earlier'
    button.textContent = `Показать ранние сообщения (${this.earlier.length})`
    button.addEventListener('click', () => this.showEarlier())
    this.el.prepend(button)
    this.earlierButton = button
  }

  private showEarlier(): void {
    const button = this.earlierButton
    if (!button || this.earlier.length === 0) return
    const batch = this.earlier.slice(-PAGE)
    this.earlier = this.earlier.slice(0, -PAGE)
    const count = this.el.children.length
    const height = this.el.scrollHeight
    const top = this.el.scrollTop
    this.bulk = true
    try {
      this.renderMessages(batch, this.earlierResults, false)
    } finally {
      this.bulk = false
    }
    // новые узлы встали в конец: переносим их под кнопку, экран остаётся на том же сообщении
    const added = [...this.el.children].slice(count)
    const anchor = button.nextSibling
    for (const node of added) this.el.insertBefore(node, anchor)
    if (this.earlier.length > 0) button.textContent = `Показать ранние сообщения (${this.earlier.length})`
    else {
      button.remove()
      this.earlierButton = null
    }
    this.opts.onRender?.()
    this.el.scrollTop = top + (this.el.scrollHeight - height)
  }

  private renderMessages(visible: StoredChatMessage[], results: Map<string, string>, busy: boolean): void {
    for (const m of visible) {
      if (m.notice) {
        this.addNotice(m.content, m.transfers)
        continue
      }
      if (m.role === 'user') this.addUser(m.content, Boolean(m.image), true, m.files ?? [], m.origin, m.ts)
      else if (m.role === 'assistant') {
        const row = this.addAssistant(m.content, m.ts)
        const bubble = row?.querySelector<HTMLElement>('.bubble-assistant')
        if (bubble) markCheck(bubble, m.check)
        for (const call of m.tool_calls ?? []) {
          const result = results.get(call.id)
          const status: ChipStatus =
            result === undefined ? (busy ? 'start' : 'denied') : /^Пользователь (отклонил|вернул)|прервано/.test(result) ? 'denied' : 'done'
          this.chip(call.id, call.function.name, call.function.arguments, status, result?.slice(0, 600))
        }
        this.attachOut(row, m.out ?? null)
        this.attachChanges(row, m.changes)
        this.attachTransfers(row, m.transfers)
        this.attachExperience(row, m.experience)
        this.attachSpent(row, m.spent)
      }
    }
  }

  /* ----------------------------- события ----------------------------- */

  handle(type: string, payload: Record<string, unknown>): void {
    const incoming = typeof payload.sessionId === 'string' ? payload.sessionId : null
    const foreign = Boolean(incoming && this.sessionId && incoming !== this.sessionId)

    switch (type) {
      case 'session':
        this.opts.onSessionChange((payload.sessionId as string | null) ?? null)
        return
      case 'changes':
        if (foreign) return
        this.changeStates = (payload.states as Record<string, ChangesState> | undefined) ?? {}
        this.refreshChanges()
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
        this.flushPendingFiles()
        for (const { resolve } of this.cards.values()) resolve(false, 'aborted')
        return
      case 'error':
        this.setBusy(false)
        if (foreign) return
        this.hideThinking()
        if (this.streamingBubble) this.finalize(this.streamingText, false)
        this.flushPendingFiles()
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
        // снимок без текста тоже сообщение: пузырь с пометкой «снимок экрана»
        if (!message || (!message.content && !message.image && !message.files?.length)) break
        const echo = this.localEcho
        const echoed = echo && echo.text === message.content && Date.now() - echo.at < 8000
        if (echoed) {
          // своё сообщение уже в ленте: дорисовываем подписи вложений, которые знает только main
          const bubble = echo.row.querySelector<HTMLElement>('.bubble-user')
          if (bubble && (message.files?.length || message.image)) this.fillUser(bubble, echo.text, Boolean(message.image), message.files ?? [])
          if (bubble && message.origin) markOrigin(bubble, message.origin)
          this.stamp(echo.row, message.ts)
          this.localEcho = null
        } else this.addUser(message.content, Boolean(message.image), true, message.files ?? [], message.origin, message.ts)
        break
      }
      case 'reasoning':
        if (!this.streamingBubble) this.showThinking()
        break
      case 'delta': {
        this.hideThinking()
        const stick = this.nearBottom()
        // сначала пузырь (новый пузырь обнуляет текст), потом кусок: иначе первый кусок ответа терялся
        this.ensureStreaming()
        this.streamingText += String(payload.text ?? '')
        this.scheduleStreamRender(stick)
        break
      }
      case 'assistant': {
        const message = payload.message as StoredChatMessage
        // служебная заметка (плагин выключен, правки откачены): та же плашка, что после перезагрузки ленты
        if (message.notice) {
          this.addNotice(message.content ?? '', message.transfers)
          break
        }
        if (!message.tool_calls?.length || message.content?.trim()) this.hideThinking()
        const row = this.finalize(message.content ?? '', Boolean(message.tool_calls?.length))
        if (row && message.content?.trim()) {
          this.stamp(row, message.ts)
          const bubble = row.querySelector<HTMLElement>('.bubble-assistant')
          if (bubble) markCheck(bubble, message.check)
        }
        // файлы — у итогового ответа; если событие file пришло раньше, карточка встанет под ним
        const files = message.role === 'assistant' ? message.out ?? null : null
        this.attachOut(row, files)
        if (files && files.length > 0) this.pendingFiles = []
        if (message.role === 'assistant' && message.changes) {
          // свежая точка хода: откатывается одна, более поздних ещё нет
          this.changeStates[message.changes.checkpoint] ??= { restored: false, later: 0 }
          this.attachChanges(row, message.changes)
        }
        if (message.role === 'assistant' && message.transfers) this.attachTransfers(row, message.transfers)
        if (message.role === 'assistant' && message.experience) {
          this.attachExperience(row, message.experience)
        }
        this.attachSpent(row, message.spent)
        if (message.role === 'assistant' && message.spent && message.spent.calls > 0) {
          this.spent = addSpent(this.spent, message.spent)
          this.opts.onSpent?.(this.spent)
        }
        break
      }
      case 'experience': {
        if (foreign) break
        const turnId = typeof payload.turnId === 'string' ? payload.turnId : ''
        const exp = payload.experience as ChatExperienceMeta | undefined
        if (turnId && exp) this.updateExperienceInPlace(turnId, exp)
        break
      }
      case 'file': {
        const file = payload.file as OutFileInfo | undefined
        if (file && file.id) this.pendingFiles.push(file)
        break
      }
      case 'tool': {
        // Сохраняем высоту ленты между шагами. Чипы вставляются перед индикатором.
        if (this.busy) this.showThinking()
        if (this.streamingBubble) this.finalize(this.streamingText, false)
        const raw = String(payload.status ?? 'start')
        const status: ChipStatus = raw === 'done' ? 'done' : raw === 'denied' ? 'denied' : 'start'
        const id = String(payload.id ?? '')
        this.chip(id, String(payload.name ?? ''), String(payload.args ?? ''), status, String(payload.output ?? ''))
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
