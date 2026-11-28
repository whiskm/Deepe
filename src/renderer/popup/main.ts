import type { ChatSessionMeta, Presence, StoredChatMessage } from '../../shared/api'

const messagesEl = document.getElementById('messages') as HTMLDivElement
const input = document.getElementById('input') as HTMLTextAreaElement
const sendBtn = document.getElementById('sendBtn') as HTMLButtonElement
const stopBtn = document.getElementById('stopBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement
const statusEl = document.getElementById('status') as HTMLDivElement

let streamingBubble: HTMLDivElement | null = null
let streamingText = ''
let thinkingEl: HTMLElement | null = null
let busy = false
let presence: Presence = 'awake'
let localEcho: { text: string; at: number } | null = null
let sessionId: string | null = null

/* ------------------------------ стили текста ------------------------------ */

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function mdToHtml(text: string): string {
  const blocks: string[] = []
  const withPlaceholders = text.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, (_m, code: string) => {
    blocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`)
    return `\u0000${blocks.length - 1}\u0000`
  })
  const inline = (line: string): string => {
    let out = escapeHtml(line)
    out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>')
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    return out
  }
  const html: string[] = []
  let listOpen = false
  for (const rawLine of withPlaceholders.split('\n')) {
    const line = rawLine.trimEnd()
    if (/^\s*[-•]\s+/.test(line)) {
      if (!listOpen) {
        html.push('<ul>')
        listOpen = true
      }
      html.push(`<li>${inline(line.replace(/^\s*[-•]\s+/, ''))}</li>`)
      continue
    }
    if (listOpen) {
      html.push('</ul>')
      listOpen = false
    }
    if (!line.trim()) {
      html.push('<br>')
      continue
    }
    html.push(`${inline(line)}<br>`)
  }
  if (listOpen) html.push('</ul>')
  return html.join('').replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)] ?? '')
}

/* ------------------------------ сообщения ------------------------------ */

function scrollBottom(): void {
  messagesEl.scrollTop = messagesEl.scrollHeight
}

function clearEmpty(): void {
  messagesEl.querySelector('.empty')?.remove()
}

function addUser(text: string): void {
  clearEmpty()
  const row = document.createElement('div')
  row.className = 'msg msg-user'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-user'
  bubble.textContent = text
  row.append(bubble)
  messagesEl.append(row)
  scrollBottom()
}

function addAssistant(text: string): void {
  clearEmpty()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-assistant'
  bubble.innerHTML = mdToHtml(text)
  row.append(bubble)
  messagesEl.append(row)
  scrollBottom()
}

function addTool(name: string, args: string, status: 'start' | 'done' | 'denied'): void {
  clearEmpty()
  const chip = document.createElement('div')
  chip.className = `tool-chip ${status}`
  let pretty = args
  try {
    pretty = Object.values(JSON.parse(args) as Record<string, unknown>)
      .map((v) => String(v))
      .join(' ')
  } catch {
    /* keep raw */
  }
  if (pretty.length > 48) pretty = `${pretty.slice(0, 46)}…`
  const icon = status === 'start' ? '⚙' : status === 'denied' ? '✕' : '✓'
  chip.textContent = `${icon} ${name} ${pretty}`.trim()
  messagesEl.append(chip)
  scrollBottom()
}

function addNotice(text: string): void {
  clearEmpty()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-notice'
  bubble.textContent = text
  row.append(bubble)
  messagesEl.append(row)
  scrollBottom()
}

function addError(text: string): void {
  clearEmpty()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-error'
  bubble.textContent = text
  row.append(bubble)
  messagesEl.append(row)
  scrollBottom()
}

function showThinking(): void {
  if (thinkingEl) return
  clearEmpty()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-thinking'
  bubble.innerHTML = '<span></span><span></span><span></span>'
  row.append(bubble)
  messagesEl.append(row)
  thinkingEl = row
  scrollBottom()
}

function hideThinking(): void {
  thinkingEl?.remove()
  thinkingEl = null
}

function ensureStreaming(): HTMLDivElement {
  if (streamingBubble) return streamingBubble
  clearEmpty()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-assistant streaming'
  row.append(bubble)
  messagesEl.append(row)
  streamingBubble = bubble
  streamingText = ''
  scrollBottom()
  return bubble
}

function finalize(content: string, hasTools: boolean): void {
  if (!streamingBubble) {
    if (content.trim()) addAssistant(content)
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
  scrollBottom()
}

const shownConfirms = new Set<string>()

function addConfirmation(id: string, name: string, pilot: boolean): void {
  if (!id || shownConfirms.has(id)) return
  shownConfirms.add(id)
  clearEmpty()
  const card = document.createElement('div')
  card.className = 'confirm-card'
  const title = document.createElement('div')
  title.className = 'confirm-title'
  title.innerHTML = pilot
    ? `Разрешить управление компьютером? <code>${escapeHtml(name)}</code>`
    : `Разрешить <code>${escapeHtml(name)}</code>?`
  const actions = document.createElement('div')
  actions.className = 'confirm-actions'
  const yes = document.createElement('button')
  yes.className = 'confirm-yes'
  yes.textContent = 'Разрешить'
  const no = document.createElement('button')
  no.className = 'confirm-no'
  no.textContent = 'Отклонить'
  const finish = (approved: boolean): void => {
    window.deepe.chatConfirm(id, approved)
    card.classList.add('resolved', approved ? 'allowed' : 'denied')
    actions.remove()
    title.className = 'confirm-resolved-title'
    title.textContent = `${approved ? '✓' : '✕'} ${name} — ${approved ? 'разрешено' : 'отклонено'}`
    statusEl.textContent = busy ? 'Думает…' : statusText()
  }
  yes.addEventListener('click', () => finish(true))
  no.addEventListener('click', () => finish(false))
  actions.append(yes, no)
  card.append(title, actions)
  messagesEl.append(card)
  statusEl.textContent = 'Ждёт разрешения…'
  scrollBottom()
}

/* ------------------------------ история ------------------------------ */

function renderHistory(messages: StoredChatMessage[]): void {
  messagesEl.innerHTML = ''
  const visible = messages.filter((m) => m.role !== 'tool').slice(-24)
  if (visible.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = 'Спроси что-нибудь — я рядом.'
    messagesEl.append(empty)
    return
  }
  for (const message of visible) {
    if (message.role === 'user') addUser(message.content)
    else if (message.content.trim()) addAssistant(message.content)
  }
}

async function loadCurrent(): Promise<void> {
  try {
    const current = (await window.deepe.chatCurrent()) as { meta: ChatSessionMeta | null; messages: StoredChatMessage[] }
    sessionId = current.meta?.id ?? null
    renderHistory(current.messages ?? [])
  } catch {
    renderHistory([])
  }
}

/* ------------------------------ UI ------------------------------ */

function setBusy(value: boolean): void {
  busy = value
  sendBtn.disabled = value
  stopBtn.hidden = !value
  input.disabled = value
}

function statusText(): string {
  if (busy) return 'Думает…'
  if (presence === 'awake') return 'На экране'
  if (presence === 'hidden') return 'Скрыта'
  return 'Сплю'
}

async function send(): Promise<void> {
  if (busy) return
  const text = input.value.trim()
  if (!text) return
  input.value = ''
  input.style.height = 'auto'
  addUser(text)
  localEcho = { text, at: Date.now() }
  setBusy(true)
  const result = await window.deepe.chatSend(text)
  if (!result.ok) {
    localEcho = null
    setBusy(false)
    addError(result.error ?? 'Не удалось отправить')
    input.value = text
  }
  statusEl.textContent = statusText()
}

input.addEventListener('input', () => {
  input.style.height = 'auto'
  input.style.height = `${Math.min(88, input.scrollHeight)}px`
})

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    void send()
  }
})

sendBtn.addEventListener('click', () => void send())
stopBtn.addEventListener('click', () => window.deepe.chatStop())
closeBtn.addEventListener('click', () => window.deepe.closePopup())
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.closePopup()
})
document.addEventListener('mousemove', () => window.deepe.activity())
document.addEventListener('keydown', () => window.deepe.activity())

window.deepe.onChatEvent((event) => {
  const payload = event.payload
  switch (event.type) {
    case 'user': {
      const message = payload.message as StoredChatMessage | undefined
      if (!message?.content) break
      const incomingSession = String(payload.sessionId ?? '')
      if (incomingSession && sessionId && incomingSession !== sessionId) {
        sessionId = incomingSession
        const text = message.content
        void loadCurrent().then(() => addUser(text))
        break
      }
      const echoed = localEcho && localEcho.text === message.content && Date.now() - localEcho.at < 5000
      if (echoed) localEcho = null
      else addUser(message.content)
      break
    }
    case 'start':
      setBusy(true)
      statusEl.textContent = 'Думает…'
      break
    case 'reasoning':
      showThinking()
      break
    case 'delta': {
      hideThinking()
      streamingText += String(payload.text ?? '')
      ensureStreaming().textContent = streamingText
      scrollBottom()
      break
    }
    case 'assistant': {
      hideThinking()
      const message = payload.message as StoredChatMessage
      finalize(message.content ?? '', Boolean(message.tool_calls?.length))
      break
    }
    case 'tool': {
      hideThinking()
      if (streamingBubble) finalize('', false)
      const status = String(payload.status ?? 'start')
      const kind = status === 'done' ? 'done' : status === 'denied' ? 'denied' : 'start'
      addTool(String(payload.name ?? ''), String(payload.args ?? ''), kind)
      break
    }
    case 'confirm':
      addConfirmation(String(payload.id ?? ''), String(payload.name ?? ''), Boolean(payload.pilot))
      break
    case 'done': {
      hideThinking()
      setBusy(false)
      if (streamingBubble) finalize(streamingText, false)
      statusEl.textContent = statusText()
      break
    }
    case 'error': {
      hideThinking()
      setBusy(false)
      if (streamingBubble) finalize('', false)
      addError(String(payload.message ?? 'Ошибка'))
      statusEl.textContent = statusText()
      break
    }
    case 'notice':
      addNotice(String(payload.message ?? ''))
      break
    default:
      break
  }
})

window.deepe.onPresence((p) => {
  presence = p
  statusEl.textContent = statusText()
})

window.deepe.onPopupFocus(() => {
  input.focus()
})

void loadCurrent()
input.focus()
