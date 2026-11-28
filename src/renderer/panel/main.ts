import type { ChatSessionMeta, PanelView, Presence, SettingsBundle, StoredChatMessage, UpdateState } from '../../shared/api'
import type { FieldDef, SectionDef } from '../../shared/schema'

const content = document.getElementById('content') as HTMLDivElement
const statusLine = document.getElementById('statusLine') as HTMLDivElement
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'))
const wakeBtn = document.getElementById('wakeBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement

let updateRenderer: ((state: UpdateState) => void) | null = null
window.deepe.onUpdate((state) => updateRenderer?.(state))

function updateStatusText(state: UpdateState): string {
  switch (state.status) {
    case 'checking':
      return 'Проверяю обновления…'
    case 'available':
      return `Доступна версия ${state.version ?? ''}`
    case 'downloading':
      return `Скачиваю обновление… ${state.percent ?? 0}%`
    case 'downloaded':
      return `Версия ${state.version ?? ''} готова к установке`
    case 'none':
      return `Установлена последняя версия (v${state.currentVersion})`
    case 'error':
      return `Ошибка: ${state.message ?? 'не удалось проверить'}`
    case 'disabled':
      return state.message ?? 'Обновления доступны в установленной версии'
    default:
      return `Текущая версия v${state.currentVersion}`
  }
}

function buildUpdateBlock(): HTMLElement {
  const card = document.createElement('div')
  card.className = 'section update-card'

  const head = document.createElement('div')
  head.className = 'section-head'
  const title = document.createElement('div')
  title.className = 'section-title'
  title.textContent = 'Обновления'
  const badge = document.createElement('div')
  badge.className = 'badge update-version'
  badge.textContent = 'v…'
  head.append(title, badge)

  const body = document.createElement('div')
  body.className = 'update-body'

  const status = document.createElement('div')
  status.className = 'update-status'

  if (String(values['system.updateToken'] ?? '').length === 0) {
    const hint = document.createElement('div')
    hint.className = 'update-hint'
    hint.textContent =
      'Репозиторий приватный: добавь «GitHub-токен для обновлений» в разделе «Система» ниже.'
    body.append(hint)
  }

  body.append(status)

  const progress = document.createElement('div')
  progress.className = 'bar update-progress'
  const fill = document.createElement('div')
  fill.className = 'bar-fill update-progress-fill'
  progress.append(fill)
  progress.style.display = 'none'

  const actions = document.createElement('div')
  actions.className = 'update-actions'
  const checkBtn = document.createElement('button')
  checkBtn.className = 'tool-btn'
  checkBtn.textContent = 'Проверить'
  const downloadBtn = document.createElement('button')
  downloadBtn.className = 'tool-btn'
  downloadBtn.textContent = 'Скачать'
  const installBtn = document.createElement('button')
  installBtn.className = 'tool-btn update-install'
  installBtn.textContent = 'Перезапустить и обновить'

  checkBtn.addEventListener('click', () => {
    status.textContent = 'Проверяю обновления…'
    void window.deepe.updateCheck()
  })
  downloadBtn.addEventListener('click', () => void window.deepe.updateDownload())
  installBtn.addEventListener('click', () => window.deepe.updateInstall())

  actions.append(checkBtn, downloadBtn, installBtn)
  body.append(status, progress, actions)
  card.append(head, body)

  const render = (state: UpdateState): void => {
    badge.textContent = `v${state.currentVersion}`
    status.textContent = updateStatusText(state)
    downloadBtn.style.display = state.status === 'available' ? '' : 'none'
    installBtn.style.display = state.status === 'downloaded' ? '' : 'none'
    checkBtn.disabled = state.status === 'checking' || state.status === 'downloading'
    const showProgress = state.status === 'downloading'
    progress.style.display = showProgress ? '' : 'none'
    if (showProgress) fill.style.width = `${Math.max(2, state.percent ?? 0)}%`
  }

  updateRenderer = render
  void window.deepe.updateState().then(render)
  return card
}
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
  if (pilotActive) return 'Управляет ПК · TAB'
  if (p === 'awake') return 'На экране'
  if (p === 'hidden') return 'Скрыта'
  return 'Сплю в углу'
}

let pilotActive = false

function setPilot(active: boolean): void {
  pilotActive = active
  statusLine.textContent = statusText(presence)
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

  const presetRow = document.createElement('div')
  presetRow.className = 'preset-row'
  const presetLabel = document.createElement('span')
  presetLabel.className = 'preset-label'
  presetLabel.textContent = 'Пресеты:'
  presetRow.append(presetLabel)
  const presets: Array<[string, string]> = [
    ['safe', 'Безопасно'],
    ['balanced', 'Баланс'],
    ['max', 'Максимум']
  ]
  for (const [id, label] of presets) {
    const button = document.createElement('button')
    button.className = 'tool-btn'
    button.textContent = label
    button.addEventListener('click', () => {
      void window.deepe.applyPreset(id).then((bundle) => {
        values = bundle.values
        sections = bundle.sections
        renderSettings()
        const notice = document.createElement('div')
        notice.className = 'preset-notice'
        notice.textContent = `Применён пресет «${label}»`
        content.prepend(notice)
        window.setTimeout(() => notice.remove(), 2600)
      })
    })
    presetRow.append(button)
  }
  content.append(presetRow)
  const updateCard = buildUpdateBlock()
  content.append(updateCard)

  const list = document.createElement('div')

  const rebuild = (query: string): void => {
    list.innerHTML = ''
    const q = query.trim().toLowerCase()
    updateCard.style.display = q.length > 0 ? 'none' : ''
    let shown = 0
    for (const section of sections) {
      const sectionMatches =
        !q ||
        section.title.toLowerCase().includes(q) ||
        (section.description ?? '').toLowerCase().includes(q)
      const fields = sectionMatches
        ? section.fields
        : section.fields.filter((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q))
      if (fields.length === 0 && !sectionMatches) continue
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
    const exportBtn = document.createElement('button')
    exportBtn.className = 'tool-btn'
    exportBtn.textContent = 'Экспорт настроек'
    exportBtn.addEventListener('click', () => {
      void window.deepe.settingsExport().then((res) => {
        if (res.ok && res.path) window.deepe.showItem(res.path)
      })
    })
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
    resetRow.append(exportBtn, reset)
    list.append(resetRow)
  }

  search.addEventListener('input', () => rebuild(search.value))
  rebuild('')
  content.append(list)
}

/* ------------------------------- чат ------------------------------- */

function mdToHtml(text: string): string {
  const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const blocks: string[] = []
  const withPlaceholders = text.replace(/```[a-zA-Z]*\n?([\s\S]*?)```/g, (_m, code: string) => {
    blocks.push(`<pre><code>${escape(code.replace(/\n$/, ''))}</code></pre>`)
    return `\u0000${blocks.length - 1}\u0000`
  })

  const inline = (line: string): string => {
    let out = escape(line)
    out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>')
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    return out
  }

  const lines = withPlaceholders.split('\n')
  const html: string[] = []
  let listOpen = false
  for (const rawLine of lines) {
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
    if (line.trim().length === 0) {
      html.push('<br>')
      continue
    }
    html.push(`${inline(line)}<br>`)
  }
  if (listOpen) html.push('</ul>')

  return html.join('').replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)] ?? '')
}

function scrollToBottom(): void {
  if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight
}

let thinkingEl: HTMLDivElement | null = null

function showThinking(): void {
  if (thinkingEl || !messagesEl) return
  dropEmptyState()
  const row = document.createElement('div')
  row.className = 'msg msg-assistant'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-thinking'
  bubble.innerHTML = '<span></span><span></span><span></span>'
  row.append(bubble)
  messagesEl.append(row)
  thinkingEl = row
  scrollToBottom()
}

function hideThinking(): void {
  if (thinkingEl) {
    thinkingEl.remove()
    thinkingEl = null
  }
}

let localEcho: { text: string; at: number } | null = null

function pushUserBubble(text: string): void {
  addUserMessage(text)
  localEcho = { text, at: Date.now() }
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

function addConfirmationCard(id: string, name: string, args: string, pilot = false): void {
  if (!messagesEl) return
  dropEmptyState()

  const card = document.createElement('div')
  card.className = 'confirm-card'

  const title = document.createElement('div')
  title.className = 'confirm-title'
  title.innerHTML = pilot
    ? `Deepe просит разрешение на <b>управление компьютером</b> — <code>${esc(name)}</code>`
    : `Deepe просит разрешение: <code>${esc(name)}</code>`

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
    card.classList.add('resolved')
    row.remove()
    body.remove()
    title.className = 'confirm-resolved-title'
    title.textContent = `${approved ? '✓' : '✕'} ${name} — ${approved ? 'разрешено' : 'отклонено'}`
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
  if (parsed.length > 56) parsed = `${parsed.slice(0, 54)}…`
  chip.textContent = `${icon} ${name} ${parsed}`.trim()
  if (status === 'done' && output) chip.title = output
  messagesEl.append(chip)
  scrollToBottom()
}

function addNotice(message: string): void {
  if (!messagesEl) return
  const row = document.createElement('div')
  row.className = 'msg msg-system'
  const bubble = document.createElement('div')
  bubble.className = 'bubble-notice'
  bubble.textContent = message
  row.append(bubble)
  messagesEl.append(row)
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
  const overlayHead = document.createElement('div')
  overlayHead.className = 'history-head'
  overlayHead.textContent = 'История диалогов'
  overlay.append(overlayHead)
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
  pushUserBubble(text)
  setBusyUi(true)
  const result = await window.deepe.chatSend(text)
  if (!result.ok) {
    localEcho = null
    setBusyUi(false)
    addError(result.error ?? 'Не удалось отправить сообщение')
    if (composerInput) composerInput.value = text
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
      if (message?.content) {
        const echoed = localEcho && localEcho.text === message.content && Date.now() - localEcho.at < 5000
        if (echoed) {
          localEcho = null
        } else {
          addUserMessage(message.content)
        }
      }
      break
    }
    case 'delta': {
      hideThinking()
      const text = String(payload.text ?? '')
      streamingText += text
      const bubble = ensureStreamingBubble()
      bubble.textContent = streamingText
      scrollToBottom()
      break
    }
    case 'reasoning': {
      showThinking()
      break
    }
    case 'assistant': {
      hideThinking()
      const message = payload.message as StoredChatMessage
      finalizeStreaming(message.content ?? '', Boolean(message.tool_calls?.length))
      break
    }
    case 'tool': {
      hideThinking()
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
      addConfirmationCard(
        String(payload.id ?? ''),
        String(payload.name ?? ''),
        String(payload.args ?? ''),
        Boolean(payload.pilot)
      )
      break
    }
    case 'done': {
      setBusyUi(false)
      hideThinking()
      if (streamingBubble) finalizeStreaming(streamingText, false)
      void refreshSessions()
      break
    }
    case 'error': {
      setBusyUi(false)
      hideThinking()
      if (streamingBubble) finalizeStreaming(streamingText, false)
      addError(String(payload.message ?? 'Ошибка'))
      break
    }
    case 'notice': {
      addNotice(String(payload.message ?? ''))
      break
    }
    default:
      break
  }
}

/* ---------------------------- статистика ---------------------------- */

function statCard(label: string, value: string, hint?: string): HTMLElement {
  const card = document.createElement('div')
  card.className = 'stat-card'
  const k = document.createElement('div')
  k.className = 'k'
  k.textContent = label
  const v = document.createElement('div')
  v.className = 'v'
  v.textContent = value
  card.append(k, v)
  if (hint) {
    const h = document.createElement('div')
    h.className = 'stat-hint'
    h.textContent = hint
    card.append(h)
  }
  return card
}

function formatUsd(cost: number): string {
  if (cost === 0) return '$0.00'
  return cost >= 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(6)}`
}

function limitRow(label: string, percent: number, spent: number, limit: number): HTMLElement {
  const row = document.createElement('div')
  row.className = 'limit-row'
  const top = document.createElement('div')
  top.className = 'limit-top'
  const name = document.createElement('span')
  name.textContent = label
  const value = document.createElement('span')
  value.textContent = `${formatUsd(spent)} из $${limit.toFixed(2)} · осталось ${Math.round(percent)}%`
  top.append(name, value)
  const bar = document.createElement('div')
  bar.className = 'bar'
  const fill = document.createElement('div')
  fill.className = 'bar-fill'
  const color = percent < 10 ? '#f87171' : percent < 30 ? '#fbbf24' : '#a78bfa'
  fill.style.width = `${Math.max(0, Math.min(100, percent))}%`
  fill.style.background = color
  bar.append(fill)
  row.append(top, bar)
  return row
}

async function renderStats(): Promise<void> {
  content.innerHTML = ''

  const [data, balance, activity] = await Promise.all([
    window.deepe.statsSummary(),
    window.deepe.getBalance(),
    window.deepe.statsActivity()
  ])

  const grid = document.createElement('div')
  grid.className = 'stat-grid'
  const minutes = (ms: number): string => {
    if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} с`
    return `${Math.round(ms / 60000)} мин`
  }
  grid.append(
    statCard('Потрачено сегодня', formatUsd(data.today.cost), `${data.today.requests} запросов`),
    statCard('За неделю', formatUsd(data.week.cost)),
    statCard('За месяц', formatUsd(data.month.cost)),
    statCard(
      'Баланс DeepSeek',
      balance.ok ? `${balance.total} ${balance.currency}` : '—',
      balance.ok ? (balance.available ? 'доступен' : 'недостаточно средств') : 'ключ или сеть'
    ),
    statCard('На экране сегодня', minutes(activity.awakeMs), `${activity.wakeups} пробуждений`),
    statCard('В управлении ПК', minutes(activity.pilotMs))
  )
  content.append(grid)

  const daily = await window.deepe.statsDaily(14)
  const chartCard = document.createElement('div')
  chartCard.className = 'section'
  const chartHead = document.createElement('div')
  chartHead.className = 'section-head'
  const chartTitle = document.createElement('div')
  chartTitle.className = 'section-title'
  chartTitle.textContent = 'Траты за 14 дней'
  const exportStatus = document.createElement('div')
  exportStatus.className = 'pw-msg'
  const exportBtn = document.createElement('button')
  exportBtn.className = 'tool-btn'
  exportBtn.textContent = 'Экспорт CSV'
  exportBtn.addEventListener('click', () => {
    void window.deepe.statsExport().then((res) => {
      if (res.ok && res.path) {
        exportStatus.textContent = `Сохранено ${res.rows ?? 0} записей — открываю папку`
        window.deepe.showItem(res.path)
      } else {
        exportStatus.textContent = res.error ?? 'Не удалось экспортировать'
      }
    })
  })
  chartHead.append(chartTitle, exportBtn)

  const chart = document.createElement('div')
  chart.className = 'chart'
  const maxCost = Math.max(0.0000001, ...daily.map((d) => d.cost))
  for (const day of daily) {
    const col = document.createElement('div')
    col.className = 'chart-col'
    const bar = document.createElement('div')
    bar.className = 'chart-bar'
    const height = Math.max(3, Math.round((day.cost / maxCost) * 78))
    bar.style.height = `${height}px`
    bar.title = `${day.date}: $${day.cost.toFixed(6)} · ${day.requests} запр.`
    col.append(bar)
    chart.append(col)
  }

  const labels = document.createElement('div')
  labels.className = 'chart-labels'
  const first = document.createElement('span')
  first.textContent = daily[0]?.date ?? ''
  const last = document.createElement('span')
  last.textContent = daily[daily.length - 1]?.date ?? ''
  labels.append(first, last)

  chartCard.append(chartHead, chart, labels, exportStatus)
  content.append(chartCard)

  const limitsCard = document.createElement('div')
  limitsCard.className = 'section'
  const head = document.createElement('div')
  head.className = 'section-head'
  const title = document.createElement('div')
  title.className = 'section-title'
  title.textContent = 'Лимиты'
  head.append(title)
  if (data.limits.enabled) {
    const badge = document.createElement('div')
    badge.className = 'badge'
    badge.textContent = data.limits.exceeded ? 'исчерпан' : 'включены'
    head.append(badge)
  }
  limitsCard.append(head)

  if (!data.limits.enabled) {
    const note = document.createElement('div')
    note.className = 'section-desc'
    note.textContent = 'Лимиты выключены. Включаются в Настройках → Лимиты.'
    limitsCard.append(note)
  } else {
    const body = document.createElement('div')
    body.className = 'limits-body'
    if (data.limits.percentDay !== null && data.limits.dayLimit !== null) {
      body.append(limitRow('День', data.limits.percentDay, data.limits.spentToday, data.limits.dayLimit))
    }
    if (data.limits.percentWeek !== null && data.limits.weekLimit !== null) {
      body.append(limitRow('Неделя', data.limits.percentWeek, data.limits.spentWeek, data.limits.weekLimit))
    }
    if (body.childElementCount === 0) {
      const note = document.createElement('div')
      note.className = 'section-desc'
      note.textContent = 'Лимиты включены, но бюджеты не заданы.'
      body.append(note)
    }
    limitsCard.append(body)

    const pwRow = document.createElement('div')
    pwRow.className = 'pw-row'
    const input = document.createElement('input')
    input.type = 'password'
    input.placeholder = data.limits.hasPassword ? 'Пароль сброса' : 'Новый пароль (мин. 4 символа)'
    const btn = document.createElement('button')
    btn.className = 'btn-secondary'
    btn.textContent = data.limits.hasPassword ? 'Сбросить счётчики' : 'Задать пароль'
    const msg = document.createElement('div')
    msg.className = 'pw-msg'

    btn.addEventListener('click', () => {
      const password = input.value
      if (!password) {
        msg.textContent = 'Введи пароль.'
        return
      }
      if (data.limits.hasPassword) {
        void window.deepe.limitsReset(password).then((res) => {
          msg.textContent = res.ok ? 'Счётчики сброшены.' : (res.error ?? 'Ошибка')
          if (res.ok) {
            input.value = ''
            void renderStats()
          }
        })
      } else {
        void window.deepe.limitsSetPassword(password).then((res) => {
          msg.textContent = res.ok ? 'Пароль задан.' : (res.error ?? 'Ошибка')
          if (res.ok) void renderStats()
        })
      }
    })

    pwRow.append(input, btn)
    limitsCard.append(pwRow, msg)
  }
  content.append(limitsCard)

  if (data.byModel.length > 0) {
    const models = document.createElement('div')
    models.className = 'section'
    const head2 = document.createElement('div')
    head2.className = 'section-head'
    const t2 = document.createElement('div')
    t2.className = 'section-title'
    t2.textContent = 'Расход по моделям за месяц'
    head2.append(t2)
    models.append(head2)
    for (const row of data.byModel) {
      const line = document.createElement('div')
      line.className = 'model-row'
      const name = document.createElement('span')
      name.textContent = row.model
      const value = document.createElement('span')
      value.textContent = `$${row.cost.toFixed(4)} · ${row.requests} запр.`
      line.append(name, value)
      models.append(line)
    }
    content.append(models)
  }

  const note = document.createElement('div')
  note.className = 'empty-note'
  note.textContent =
    'Траты считаются по фактическим токенам из ответов API и локальной таблице цен. ' +
    'История хранится 365 дней и не стирается при сбросе лимитов.'
  content.append(note)
}

/* ------------------------------ каркас ------------------------------ */

function render(): void {
  if (currentView === 'settings') renderSettings()
  else {
    updateRenderer = null
    if (currentView === 'stats') {
      void renderStats().catch((err) => console.error('[panel] stats failed', err))
    } else {
      renderChat()
    }
  }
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
window.deepe.onPilot((state) => setPilot(state.active))
window.deepe.onChatEvent((event) => handleChatEvent(event.type, event.payload))

void window.deepe.getSettings().then((bundle: SettingsBundle) => {
  sections = bundle.sections
  values = bundle.values
  if (currentView === 'settings') renderSettings()
})

void window.deepe.getStatus().then((status) => setPresence(status.presence))

setView('chat')

