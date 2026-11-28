import type { ChatSessionMeta, PanelView, Presence, SettingsBundle, StoredChatMessage } from '../../shared/api'
import type { FieldDef, SectionDef } from '../../shared/schema'

const content = document.getElementById('content') as HTMLDivElement
const statusLine = document.getElementById('statusLine') as HTMLDivElement
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'))
const wakeBtn = document.getElementById('wakeBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement

let sections: SectionDef[] = []
let values: Record<string, string | number | boolean> = {}
let currentView: PanelView = 'chat'
let presence: Presence = 'asleep'

let sessions: ChatSessionMeta[] = []
let activeSessionId: string | null = null
let busy = false
let streamingBubble: HTMLDivElement | null = null
let streamingText = ''
let messagesEl: HTMLDivElement | null = null
let composerInput: HTMLTextAreaElement | null = null
let sendBtn: HTMLButtonElement | null = null
let stopBtn: HTMLButtonElement | null = null
let historyOverlay: HTMLDivElement | null = null
let renderToken = 0

const timers = new Map<string, number>()

/* ----------------------------- общее ----------------------------- */

function statusText(p: Presence): string {
  if (p === 'awake') return 'На экране'
  if (p === 'hidden') return 'Скрыта'
  return 'Сплю в углу'
}

function setPresence(p: Presence): void {
  presence = p
  statusLine.textContent = statusText(p)
  wakeBtn.title = p === 'awake' ? 'Усыпить' : 'Разбудить'
}

function formatValue(field: FieldDef, value: string | number | boolean): string {
  if (typeof value !== 'number') return String(value)
  const step = field.step ?? 1
  const decimals = step < 0.01 ? 3 : step < 1 ? 2 : 0
  return `${value.toFixed(decimals)}${field.unit ? ` ${field.unit}` : ''}`
}

function commit(key: string, value: string | number | boolean): void {
  const prev = timers.get(key)
  if (prev) window.clearTimeout(prev)
  timers.set(
    key,
    window.setTimeout(() => {
      void window.deepe.setSetting(key, value).then((bundle) => {
        values = bundle.values
      })
    }, 110)
  )
}

/* ------------------------------ поля ------------------------------ */

function makeControl(field: FieldDef, value: string | number | boolean): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'field-control'

  switch (field.type) {
    case 'range': {
      const input = document.createElement('input')
      input.type = 'range'
      input.min = String(field.min ?? 0)
      input.max = String(field.max ?? 1)
      input.step = String(field.step ?? 0.01)
      input.value = String(value)
      const out = document.createElement('span')
      out.className = 'val'
      out.textContent = formatValue(field, Number(value))
      input.addEventListener('input', () => {
        const v = Number(input.value)
        out.textContent = formatValue(field, v)
        commit(field.key, v)
      })
      wrap.append(input, out)
      break
    }
    case 'number': {
      const input = document.createElement('input')
      input.type = 'number'
      input.min = String(field.min ?? 0)
      input.max = String(field.max ?? 1000)
      input.step = String(field.step ?? 1)
      input.value = String(value)
      input.addEventListener('change', () => commit(field.key, Number(input.value)))
      wrap.append(input)
      break
    }
    case 'boolean': {
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = Boolean(value)
      input.addEventListener('change', () => commit(field.key, input.checked))
      wrap.append(input)
      break
    }
    case 'select': {
      const select = document.createElement('select')
      for (const opt of field.options ?? []) {
        const o = document.createElement('option')
        o.value = opt.value
        o.textContent = opt.label
        select.append(o)
      }
      select.value = String(value)
      select.addEventListener('change', () => commit(field.key, select.value))
      wrap.append(select)
      break
    }
    case 'color': {
      const color = document.createElement('input')
      color.type = 'color'
      color.value = String(value)
      const hex = document.createElement('span')
      hex.className = 'val'
      hex.textContent = String(value).toUpperCase()
      color.addEventListener('input', () => {
        hex.textContent = color.value.toUpperCase()
        commit(field.key, color.value)
      })
      wrap.append(color, hex)
      break
    }
    case 'textarea': {
      const area = document.createElement('textarea')
      area.value = String(value)
      area.rows = 3
      area.addEventListener('change', () => commit(field.key, area.value))
      wrap.append(area)
      break
    }
    case 'password': {
      const input = document.createElement('input')
      input.type = 'password'
      input.value = String(value ?? '')
      input.placeholder = 'sk-...'
      input.addEventListener('change', () => commit(field.key, input.value))
      wrap.append(input)
      break
    }
    default: {
      const input = document.createElement('input')
      input.type = 'text'
      input.value = String(value ?? '')
      input.addEventListener('change', () => commit(field.key, input.value))
      wrap.append(input)
    }
  }
  return wrap
}

function makeField(field: FieldDef): HTMLElement {
  const row = document.createElement('div')
  row.className = 'field'
  const label = document.createElement('div')
  label.className = 'field-label'
  label.textContent = field.label
  const value = values[field.key] ?? field.default
  row.append(label, makeControl(field, value))
  if (field.help) {
    const help = document.createElement('div')
    help.className = 'help'
    help.textContent = field.help
    row.append(help)
  }
  return row
}

/* ---------------------------- настройки ---------------------------- */

function renderSettings(): void {
  content.innerHTML = ''

  const search = document.createElement('input')
  search.className = 'search'
  search.placeholder = 'Поиск по настройкам…'
  content.append(search)

  const list = document.createElement('div')

  const rebuild = (query: string): void => {
    list.innerHTML = ''
    const q = query.trim().toLowerCase()
    let shown = 0
    for (const section of sections) {
      const fields = section.fields.filter(
        (f) => !q || f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q)
      )
      if (fields.length === 0) continue
      shown += fields.length

      const card = document.createElement('div')
      card.className = 'section'

      const head = document.createElement('div')
      head.className = 'section-head'
      const title = document.createElement('div')
      title.className = 'section-title'
      title.textContent = section.title
      head.append(title)
      if (section.badge) {
        const badge = document.createElement('div')
        badge.className = 'badge'
        badge.textContent = section.badge
        head.append(badge)
      }
      card.append(head)

      if (section.description) {
        const desc = document.createElement('div')
        desc.className = 'section-desc'
        desc.textContent = section.description
        card.append(desc)
      }

      for (const field of fields) card.append(makeField(field))
      list.append(card)
    }

    if (shown === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty-note'
      empty.textContent = 'Ничего не найдено.'
      list.append(empty)
    }

    const resetRow = document.createElement('div')
    resetRow.className = 'reset-row'
    const reset = document.createElement('button')
    reset.className = 'btn-secondary'
    reset.textContent = 'Сбросить все настройки'
    let armed = false
    const disarm = (): void => {
      armed = false
      reset.textContent = 'Сбросить все настройки'
    }
    reset.addEventListener('click', () => {
      if (!armed) {
        armed = true
        reset.textContent = 'Нажми ещё раз, чтобы сбросить'
        window.setTimeout(disarm, 3500)
        return
      }
      disarm()
      void window.deepe.resetSettings().then((bundle) => {
        values = bundle.values
        sections = bundle.sections
        renderSettings()
      })
    })
    resetRow.append(reset)
    list.append(resetRow)
  }

  search.addEventListener('input', () => rebuild(search.value))
  rebuild('')
  content.append(list)
}

/* ------------------------------- чат ------------------------------- */

function mdToHtml(text: string): string {
  const escape = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const blocks: string[] = []
  let work = text.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, (_m, code: string) => {
    blocks.push(`<pre><code>${escape(code.replace(/\n$/, ''))}</code></pre>`)
    return `\u0000${blocks.length - 1}\u0000`
  })
  work = escape(work)
  work = work.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  work = work.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  work = work.replace(/(^|\n)[-•]\s+(.+)/g, '$1<li>$2</li>')
  work = work.replace(/(<li>[\s\S]*?<\/li>)\n?(?=[^<]|$)/g, '$1')
  work = work.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)] ?? '')
  work = work.replace(/\n/g, '<br>')
  return work
}

function scrollToBottom(): void {
  if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight
}

function dropEmptyState(): void {
  messagesEl?.querySelector('.chat-empty')?.remove()
}

function addUserMessage(text: string): void {
  if (!messagesEl) return
  dropEmptyState()
  const row = document.createElement('div')
  row.className = 'msg msg-user'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-user'
  bubble.textContent = text
  row.append(bubble)
  messagesEl.append(row)
  scrollToBottom()
}

function ensureStreamingBubble(): HTMLDivElement {
  if (streamingBubble) return streamingBubble
  if (!messagesEl) throw new Error('no messages container')
  dropEmptyState()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-assistant streaming'
  row.append(bubble)
  messagesEl.append(row)
  streamingBubble = bubble
  streamingText = ''
  scrollToBottom()
  return bubble
}

function finalizeStreaming(content: string, hasTools: boolean): void {
  if (!streamingBubble) {
    if (content) {
      const bubble = ensureStreamingBubble()
      bubble.innerHTML = mdToHtml(content)
      bubble.classList.remove('streaming')
    }
    streamingBubble = null
    streamingText = ''
    return
  }
  if (content.trim()) {
    streamingBubble.innerHTML = mdToHtml(content)
    streamingBubble.classList.remove('streaming')
  } else if (hasTools) {
    streamingBubble.parentElement?.remove()
  } else {
    streamingBubble.classList.remove('streaming')
  }
  streamingBubble = null
  streamingText = ''
  scrollToBottom()
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function addConfirmationCard(id: string, name: string, args: string): void {
  if (!messagesEl) return
  dropEmptyState()

  const card = document.createElement('div')
  card.className = 'confirm-card'

  const title = document.createElement('div')
  title.className = 'confirm-title'
  title.innerHTML = `Deepe просит разрешение: <code>${esc(name)}</code>`

  const body = document.createElement('pre')
  body.className = 'confirm-body'
  try {
    body.textContent = JSON.stringify(JSON.parse(args), null, 2)
  } catch {
    body.textContent = args
  }

  const row = document.createElement('div')
  row.className = 'confirm-actions'
  const yes = document.createElement('button')
  yes.className = 'confirm-yes'
  yes.textContent = 'Разрешить'
  const no = document.createElement('button')
  no.className = 'confirm-no'
  no.textContent = 'Отклонить'

  const finish = (approved: boolean): void => {
    window.deepe.chatConfirm(id, approved)
    card.classList.add(approved ? 'approved' : 'declined')
    yes.disabled = true
    no.disabled = true
    const note = document.createElement('div')
    note.className = 'confirm-note'
    note.textContent = approved ? 'Разрешено' : 'Отклонено'
    card.append(note)
  }

  yes.addEventListener('click', () => finish(true))
  no.addEventListener('click', () => finish(false))
  row.append(yes, no)
  card.append(title, body, row)
  messagesEl.append(card)
  scrollToBottom()
}

function addToolChip(name: string, args: string, status: 'start' | 'done' | 'denied', output?: string): void {
  if (!messagesEl) return
  dropEmptyState()
  const chip = document.createElement('div')
  chip.className = `tool-chip ${status}`
  const icon = status === 'start' ? '⚙' : status === 'denied' ? '✕' : '✓'
  let parsed = args
  try {
    const obj = JSON.parse(args) as Record<string, unknown>
    parsed = Object.values(obj)
      .map((v) => String(v))
      .join(' ')
  } catch {
    /* keep raw */
  }
  chip.textContent = `${icon} ${name} ${parsed}`.trim()
  if (status === 'done' && output) chip.title = output
  messagesEl.append(chip)
  scrollToBottom()
}

function addError(message: string): void {
  if (!messagesEl) return
  const row = document.createElement('div')
  row.className = 'msg msg-system'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-error'
  bubble.textContent = message
  row.append(bubble)
  messagesEl.append(row)
  scrollToBottom()
}

function sessionChip(message: StoredChatMessage): void {
  if (message.role === 'user') {
    addUserMessage(message.content)
    return
  }
  if (message.role === 'assistant') {
    if (message.content.trim()) {
      const row = document.createElement('div')
      row.className = 'msg msg-assistant'
      const bubble = document.createElement('div')
      bubble.className = 'bubble-assistant'
      bubble.innerHTML = mdToHtml(message.content)
      row.append(bubble)
      messagesEl?.append(row)
    }
    for (const call of message.tool_calls ?? []) {
      addToolChip(call.function.name, call.function.arguments, 'start')
    }
  }
}

function renderChat(): void {
  content.innerHTML = ''
  const view = document.createElement('div')
  view.className = 'chat-view'

  const toolbar = document.createElement('div')
  toolbar.className = 'chat-toolbar'

  const newBtn = document.createElement('button')
  newBtn.className = 'tool-btn'
  newBtn.textContent = '＋ Новый'
  newBtn.addEventListener('click', () => {
    void window.deepe.chatNew().then((meta) => {
      activeSessionId = meta.id
      void refreshSessions().then(renderChat)
    })
  })

  const historyBtn = document.createElement('button')
  historyBtn.className = 'tool-btn'
  historyBtn.textContent = 'История'
  historyBtn.addEventListener('click', () => toggleHistory(historyBtn))

  const spacer = document.createElement('span')
  spacer.className = 'spacer'

  toolbar.append(newBtn, historyBtn, spacer)

  const msgs = document.createElement('div')
  msgs.className = 'messages'
  messagesEl = msgs
  const token = ++renderToken

  const composer = document.createElement('div')
  composer.className = 'composer active'

  const input = document.createElement('textarea')
  input.rows = 1
  input.placeholder = 'Сообщение для Deepe…'
  input.addEventListener('input', () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(110, input.scrollHeight)}px`
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void doSend()
    }
  })
  composerInput = input

  const send = document.createElement('button')
  send.className = 'send-btn'
  send.textContent = '↑'
  send.title = 'Отправить'
  send.addEventListener('click', () => void doSend())
  sendBtn = send

  const stop = document.createElement('button')
  stop.className = 'stop-btn'
  stop.textContent = '■'
  stop.title = 'Остановить'
  stop.hidden = true
  stop.addEventListener('click', () => window.deepe.chatStop())
  stopBtn = stop

  composer.append(input, stop, send)
  view.append(toolbar, msgs, composer)
  content.append(view)

  void loadHistoryInto(msgs, token)
}

async function refreshSessions(): Promise<void> {
  sessions = await window.deepe.chatList()
  if (!activeSessionId && sessions.length > 0) activeSessionId = sessions[0].id
}

async function loadHistoryInto(container: HTMLDivElement, token: number): Promise<void> {
  container.innerHTML = ''
  await refreshSessions()
  if (token !== renderToken) return

  if (!activeSessionId) {
    const empty = document.createElement('div')
    empty.className = 'chat-empty'
    const hasKey = String(values['model.apiKey'] ?? '').length > 0
    empty.innerHTML = hasKey
      ? '<div class="hello">Привет, я Deepe.</div><div class="hello-sub">Спроси что угодно — я умею читать файлы, смотреть время и заглядывать в интернет.</div>'
      : '<div class="hello">Привет, я Deepe.</div><div class="hello-sub">Чтобы я заговорила, вставь API-ключ DeepSeek в Настройках → Модель.</div>'
    const goSettings = document.createElement('button')
    goSettings.className = 'tool-btn'
    goSettings.textContent = hasKey ? 'Начать диалог' : 'Открыть настройки'
    goSettings.addEventListener('click', () => {
      if (hasKey) {
        composerInput?.focus()
        return
      }
      setView('settings')
    })
    empty.append(goSettings)
    container.append(empty)
    return
  }

  const { messages } = await window.deepe.chatLoad(activeSessionId)
  if (token !== renderToken) return
  container.innerHTML = ''
  if (messages.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'chat-empty'
    const hasKey = String(values['model.apiKey'] ?? '').length > 0
    empty.innerHTML = hasKey
      ? '<div class="hello">Новый диалог.</div><div class="hello-sub">Чем займёмся?</div>'
      : '<div class="hello">Ключ ещё не вставлен.</div><div class="hello-sub">Настройки → Модель → API-ключ.</div>'
    container.append(empty)
  }

  const toolResults = new Map<string, string>()
  for (const message of messages) {
    if (message.role === 'tool' && message.name) {
      const key = String((message as unknown as { tool_call_id?: string }).tool_call_id ?? '')
      toolResults.set(key, message.content)
    }
  }

  for (const message of messages) {
    if (message.role === 'tool') continue
    if (message.role === 'assistant' && message.tool_calls?.length) {
      for (const call of message.tool_calls) {
        addToolChip(call.function.name, call.function.arguments, 'done', toolResults.get(call.id) ?? '')
      }
    }
    sessionChip(message)
  }
  scrollToBottom()
}

function toggleHistory(anchor: HTMLElement): void {
  if (historyOverlay) {
    historyOverlay.remove()
    historyOverlay = null
    return
  }
  const overlay = document.createElement('div')
  overlay.className = 'history-overlay'
  for (const session of sessions) {
    const item = document.createElement('div')
    item.className = 'history-item'
    const title = document.createElement('div')
    title.className = 'history-title'
    title.textContent = session.title
    title.addEventListener('click', () => {
      activeSessionId = session.id
      overlay.remove()
      historyOverlay = null
      renderChat()
    })
    const del = document.createElement('button')
    del.className = 'history-del'
    del.textContent = '×'
    del.title = 'Удалить'
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      void window.deepe.chatDelete(session.id).then(() => {
        if (activeSessionId === session.id) activeSessionId = null
        overlay.remove()
        historyOverlay = null
        renderChat()
      })
    })
    item.append(title, del)
    overlay.append(item)
  }
  if (sessions.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'history-item'
    empty.textContent = 'Пока пусто'
    overlay.append(empty)
  }
  const rect = anchor.getBoundingClientRect()
  overlay.style.left = `${Math.max(8, rect.left)}px`
  overlay.style.top = `${rect.bottom + 6}px`
  document.body.append(overlay)
  historyOverlay = overlay
  window.setTimeout(() => {
    const close = (e: MouseEvent): void => {
      if (overlay.contains(e.target as Node)) return
      overlay.remove()
      historyOverlay = null
      document.removeEventListener('mousedown', close)
    }
    document.addEventListener('mousedown', close)
  }, 0)
}

function setBusyUi(value: boolean): void {
  busy = value
  if (sendBtn) sendBtn.disabled = value
  if (stopBtn) stopBtn.hidden = !value
  if (composerInput) composerInput.disabled = value
}

async function doSend(): Promise<void> {
  if (!composerInput || busy) return
  const text = composerInput.value.trim()
  if (!text) return
  composerInput.value = ''
  composerInput.style.height = 'auto'
  setBusyUi(true)
  const result = await window.deepe.chatSend(text)
  if (!result.ok && result.error) {
    addError(result.error)
    setBusyUi(false)
  }
}

/* ---------------------------- события чата ---------------------------- */

function handleChatEvent(type: string, payload: Record<string, unknown>): void {
  if (currentView !== 'chat') {
    if (type === 'done' || type === 'error') {
      setBusyUi(false)
      void refreshSessions()
    }
    return
  }

  switch (type) {
    case 'user': {
      const message = payload.message as StoredChatMessage | undefined
      if (message?.content) addUserMessage(message.content)
      break
    }
    case 'delta': {
      const text = String(payload.text ?? '')
      streamingText += text
      const bubble = ensureStreamingBubble()
      bubble.textContent = streamingText
      scrollToBottom()
      break
    }
    case 'assistant': {
      const message = payload.message as StoredChatMessage
      finalizeStreaming(message.content ?? '', Boolean(message.tool_calls?.length))
      break
    }
    case 'tool': {
      if (streamingBubble) finalizeStreaming('', false)
      const name = String(payload.name ?? '')
      const args = String(payload.args ?? '')
      const rawStatus = String(payload.status ?? 'start')
      const status: 'start' | 'done' | 'denied' =
        rawStatus === 'done' ? 'done' : rawStatus === 'denied' ? 'denied' : 'start'
      addToolChip(name, args, status, String(payload.output ?? ''))
      break
    }
    case 'confirm': {
      addConfirmationCard(String(payload.id ?? ''), String(payload.name ?? ''), String(payload.args ?? ''))
      break
    }
    case 'done': {
      setBusyUi(false)
      if (streamingBubble) finalizeStreaming(streamingText, false)
      void refreshSessions()
      break
    }
    case 'error': {
      setBusyUi(false)
      if (streamingBubble) finalizeStreaming(streamingText, false)
      addError(String(payload.message ?? 'Ошибка'))
      break
    }
    default:
      break
  }
}

/* ---------------------------- статистика ---------------------------- */

function renderStats(): void {
  content.innerHTML = ''
  const grid = document.createElement('div')
  grid.className = 'stat-grid'

  const cards: Array<[string, string]> = [
    ['Потрачено сегодня', '$0.00'],
    ['Запросов', '0'],
    ['Лимит в сутки', 'выключен'],
    ['Время на экране', '0 мин']
  ]
  for (const [k, v] of cards) {
    const card = document.createElement('div')
    card.className = 'stat-card'
    const key = document.createElement('div')
    key.className = 'k'
    key.textContent = k
    const val = document.createElement('div')
    val.className = 'v'
    val.textContent = v
    card.append(key, val)
    grid.append(card)
  }

  const note = document.createElement('div')
  note.className = 'empty-note'
  note.textContent =
    'Статистика начнёт собираться вместе с движком расходов (v0.4): траты по моделям, токены, ' +
    'ошибки API, время бодрствования и работа агента.'

  content.append(grid, note)
}

/* ------------------------------ каркас ------------------------------ */

function render(): void {
  if (currentView === 'settings') renderSettings()
  else if (currentView === 'stats') renderStats()
  else renderChat()
}

function setView(view: PanelView): void {
  currentView = view
  for (const tab of tabs) tab.classList.toggle('active', tab.dataset.view === view)
  render()
}

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    const view = tab.dataset.view as PanelView | undefined
    if (view) setView(view)
  })
}

wakeBtn.addEventListener('click', () => {
  if (presence === 'awake') window.deepe.sleep()
  else window.deepe.wake()
})

closeBtn.addEventListener('click', () => window.deepe.closePanel())

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.closePanel()
})

window.deepe.onPanelView((view) => setView(view))
window.deepe.onPresence((p) => setPresence(p))
window.deepe.onChatEvent((event) => handleChatEvent(event.type, event.payload))

void window.deepe.getSettings().then((bundle: SettingsBundle) => {
  sections = bundle.sections
  values = bundle.values
  if (currentView === 'settings') renderSettings()
})

void window.deepe.getStatus().then((status) => setPresence(status.presence))

setView('chat')

