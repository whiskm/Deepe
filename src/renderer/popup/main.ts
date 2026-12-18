import { VoiceComposer } from '../shared/voice'
import { askLongConfirm, longConfirmOpen } from '../shared/long-confirm'
import { longConfirmLimit, longConfirmNeeded } from '../../shared/longConfirm'
import type { ChatAttachmentInfo, Presence, SettingsBundle } from '../../shared/api'
import type { PluginsView } from '../../shared/plugins'
import { ChatLog } from '../shared/chat-log'
import { AttachmentTray, attachButton, wireFileInput } from '../shared/attachments'
import { ImmersionBar } from '../shared/immersion-bar'
import { ExtendedBar, extendedPluginOn } from '../shared/extended-ui'
import { PLUGIN_UI_CSS, renderPluginWidget } from '../shared/plugin-ui'
import { PLUGIN_VIEWS_CSS, renderPluginFrameBlock, viewKey } from '../shared/plugin-views'
import { applyTheme, characterName, recallLast } from '../shared/ui'
import { bindTourMark } from '../shared/tour-mark'
import { mountIcons } from '../shared/icons'
import { EffortChip, autosize } from '../shared/composer'
import { installSelectMenus } from '../shared/select-menu'
import { API_KEYS_URL } from '../../shared/keys'

{
  const style = document.createElement('style')
  style.textContent = PLUGIN_UI_CSS + PLUGIN_VIEWS_CSS
  document.head.append(style)
}
mountIcons(document.body)

// открытые списки <select> в стиле окна, а не системные
installSelectMenus()

const messagesEl = document.getElementById('messages') as HTMLDivElement
const input = document.getElementById('input') as HTMLTextAreaElement
const sendBtn = document.getElementById('sendBtn') as HTMLButtonElement
const stopBtn = document.getElementById('stopBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement
const newBtn = document.getElementById('newBtn') as HTMLButtonElement
const newTplBtn = document.getElementById('newTplBtn') as HTMLButtonElement
const pinBtn = document.getElementById('pinBtn') as HTMLButtonElement
const panelBtn = document.getElementById('panelBtn') as HTMLButtonElement
const eyeBtn = document.getElementById('eyeBtn') as HTMLButtonElement
const statusEl = document.getElementById('status') as HTMLDivElement
const nameEl = document.getElementById('name') as HTMLDivElement
const attachmentEl = document.getElementById('attachment') as HTMLDivElement
const attachmentDrop = document.getElementById('attachmentDrop') as HTMLButtonElement

let presence: Presence = 'awake'
let pilot = false
let pilotPaused = false
let waitingConfirm = false
let attached = false
let typing = false
let hasKey = true

const KEY_PLACEHOLDER = 'Вставь сюда API-ключ DeepSeek (sk-…)'

/** Тумблер «Погружение» и строка статуса задачи — сразу под полем ввода, только когда включён плагин deepe.immersion. */
let pluginsData: PluginsView | null = null
let immersion: ImmersionBar | null = null

function immersionPluginOn(): boolean {
  return Boolean(pluginsData?.installed.some((p) => p.id === 'deepe.immersion' && p.enabled && !p.error))
}

function syncImmersion(): void {
  const want = immersionPluginOn()
  if (want && !immersion) {
    immersion = new ImmersionBar()
    immersion.root.classList.add('popup-immersion')
    document.querySelector('.composer')?.after(immersion.root)
  } else if (!want && immersion) {
    immersion.root.remove()
    immersion = null
  }
}

/**
 * «Расширенные возможности»: строка над полем ввода (план, закреплённое, память, настройки чата),
 * кнопки 📌 и ▾ в шапке. Только когда включён плагин deepe.extended.
 */
let extended: ExtendedBar | null = null

function syncExtended(): void {
  const want = extendedPluginOn(pluginsData)
  if (want && !extended) {
    const wrap = messagesEl.parentElement as HTMLElement
    extended = new ExtendedBar({
      messages: messagesEl,
      cardHost: wrap,
      compact: true,
      openSession: () => void loadCurrent(),
      pinButton: pinBtn,
      newMenuButton: newTplBtn
    })
    extended.root.classList.add('popup-ext')
    wrap.after(extended.root)
    extended.setBusy(log.busy)
    extended.setSession(log.sessionId)
  } else if (!want && extended) {
    extended.destroy()
    extended = null
  }
}

window.deepe.onPluginsChanged((next) => {
  pluginsData = next
  syncImmersion()
  syncExtended()
  void renderWidgets()
})
void window.deepe.pluginsList().then((v) => {
  pluginsData = v
  syncImmersion()
  syncExtended()
  void renderWidgets()
})

/** Виджеты плагинов (host.ui.widget) под полем ввода. */
const widgetsSlot = document.createElement('div')
widgetsSlot.className = 'plugin-widgets'
document.querySelector('.composer')?.after(widgetsSlot)

let widgetRevision = 0
async function renderWidgets(): Promise<void> {
  const slot = widgetsSlot
  if (!slot?.isConnected) return
  const revision = ++widgetRevision
  const ui = await window.deepe.pluginsUi()
  if (revision !== widgetRevision || !slot.isConnected) return
  // HTML-окна слота composer пересоздаются только при смене набора: иначе окно теряет состояние
  const views = ui.views.filter((v) => v.slot === 'composer')
  const key = viewKey(views)
  let frames = slot.querySelector<HTMLDivElement>(':scope > .plugin-frames')
  if (!frames || frames.dataset['key'] !== key) {
    frames = document.createElement('div')
    frames.className = 'plugin-frames'
    frames.dataset['key'] = key
    frames.append(...views.map((v) => renderPluginFrameBlock(v, false)))
  }
  slot.replaceChildren(...ui.widgets.map(renderPluginWidget), frames)
}

window.deepe.onPluginsUiChanged(() => void renderWidgets())
void renderWidgets()

function statusText(): string {
  if (!hasKey) return 'Ждёт API-ключ'
  if (pilotPaused) return 'Пауза · ждёт «Продолжить»'
  if (waitingConfirm) return 'Ждёт разрешения…'
  if (pilot) return 'Управляет ПК · пауза по TAB'
  if (log.busy) return 'Думает…'
  if (presence === 'awake') return 'На экране'
  if (presence === 'hidden') return 'Скрыта'
  return 'Сплю'
}

/** Цвет точки у состояния: зелёная на экране, синяя за работой, жёлтая ждёт пользователя. */
function statusState(): string {
  if (!hasKey || pilotPaused || waitingConfirm) return 'wait'
  if (pilot || log.busy) return 'busy'
  return presence === 'awake' ? 'awake' : 'idle'
}

function refreshStatus(): void {
  statusEl.textContent = statusText()
  statusEl.dataset['state'] = statusState()
}

function emptyState(): HTMLElement {
  const empty = document.createElement('div')
  empty.className = 'chat-empty'
  if (!hasKey) {
    // без ключа: та же просьба, что в приветствии, со ссылкой на страницу ключей
    empty.append('Чтобы начать, вставь сюда API-ключ DeepSeek. Взять его: ')
    const link = document.createElement('a')
    link.href = API_KEYS_URL
    link.textContent = 'platform.deepseek.com/api_keys'
    empty.append(link)
    return empty
  }
  empty.textContent = 'Спроси что-нибудь — я рядом. Alt+Shift+S приложит снимок экрана.'
  return empty
}

const NEW_BUSY = 'Дипи выполняет задачу. Новый чат можно начать после ответа или после «Остановить»'

const log = new ChatLog({
  container: messagesEl,
  compact: true,
  emptyState,
  onBusy: (busy) => {
    immersion?.setBusy(busy)
    extended?.setBusy(busy)
    sendBtn.disabled = busy
    stopBtn.hidden = !busy
    input.disabled = busy
    eyeBtn.disabled = busy
    // пока идёт задача, новый чат не начать: оба окна держатся за её чат
    newBtn.disabled = busy
    newBtn.title = busy ? NEW_BUSY : 'Новый диалог'
    if (!busy) {
      waitingConfirm = false
      window.setTimeout(() => input.focus(), 0)
    }
    refreshStatus()
  },
  onSessionChange: () => void loadCurrent(),
  onConfirmPending: (pending) => {
    waitingConfirm = pending
    refreshStatus()
  },
  onPin: (ts) => void extended?.pinMessage(ts),
  onRender: () => extended?.decorate()
})

async function loadCurrent(): Promise<void> {
  try {
    const current = await window.deepe.chatCurrent()
    log.render(current.messages ?? [], Boolean(current.busy), current.meta?.id ?? null, current.changes)
    immersion?.setSession(current.meta?.id ?? null)
    extended?.setSession(current.meta?.id ?? null)
    // посреди задачи: её шаги с начала, как их видело окно, открытое всё это время
    for (const e of current.live ?? []) {
      immersion?.handle(e.type, e.payload)
      log.handle(e.type, e.payload)
    }
  } catch {
    log.render([], false, null)
  }
  refreshStatus()
}

function setTyping(value: boolean): void {
  if (typing === value) return
  typing = value
  window.deepe.typing(value)
}

const voiceInput = new VoiceComposer()
voiceInput.attach(input, sendBtn, send)

async function send(): Promise<void> {
  if (!voiceInput.canSend()) return
  if (log.busy) return
  // окно проверки длинного сообщения уже открыто: Enter и клик по отправке его не дублируют
  if (longConfirmOpen()) return
  let text = input.value.trim()
  if (!text && !attached) return
  if (text && !voiceInput.isVoiced() && longConfirmNeeded(text, values)) {
    const answer = await askLongConfirm(text, longConfirmLimit(values))
    // «Вернуть в поле» (или пустой текст): правки из окна возвращаются в поле, ничего не ушло
    if (!answer.send || !answer.text.trim() || log.busy) {
      input.value = answer.text
      autosize(input, 132)
      input.focus()
      input.setSelectionRange(answer.text.length, answer.text.length)
      return
    }
    text = answer.text.trim()
  }
  input.value = ''
  input.style.height = 'auto'
  setTyping(false)
  if (text) log.echoUser(text, attached)
  const result = await window.deepe.chatSend(text, voiceInput.consumeVoice())
  if (!result.ok) {
    log.cancelEcho()
    log.addError(result.error ?? 'Не удалось отправить')
    input.value = text
  }
  refreshStatus()
}

input.addEventListener('input', () => {
  autosize(input, 132)
  setTyping(input.value.trim().length > 0)
})

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  } else if (recallLast(e, input, log.lastUserText)) e.preventDefault()
})

input.addEventListener('blur', () => setTyping(false))

sendBtn.addEventListener('click', () => void send())
stopBtn.addEventListener('click', () => window.deepe.chatStop())
closeBtn.addEventListener('click', () => window.deepe.closePopup())
panelBtn.addEventListener('click', () => window.deepe.switchChatWindow('panel'))
newBtn.addEventListener('click', () => {
  if (log.busy) return
  // текущий чат и так пустой: main оставляет его, курсор сразу в поле ввода
  void window.deepe.chatNew()
    .then(() => loadCurrent())
    .then(() => input.focus())
})
eyeBtn.addEventListener('click', () => window.deepe.chatCaptureScreen())
attachmentDrop.addEventListener('click', () => window.deepe.chatClearAttachment())
// вложения: лоток с миниатюрами вместо строки «Снимок экрана приложен», 📎, перетаскивание и Ctrl+V
const tray = new AttachmentTray()
attachmentEl.replaceWith(tray.root)
eyeBtn.before(attachButton('icon-btn'))
// усилие размышления под рукой: те же настройки, что в разделе «Модель»
const effort = new EffortChip()
eyeBtn.after(effort.root)
wireFileInput(document.body, input)

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.closePopup()
})
document.addEventListener('pointerdown', () => window.deepe.activity())
document.addEventListener('input', () => window.deepe.activity())
document.addEventListener('keydown', () => window.deepe.activity())

window.deepe.onChatEvent((event) => {
  const payload = event.payload
  if (event.type === 'attachment') {
    attached = Boolean(payload.attached)
    const items = Array.isArray(payload.items) ? (payload.items as ChatAttachmentInfo[]) : []
    tray.update(items)
    if (attached) {
      const onlyShot = items.length === 1 && items[0].name === 'Снимок экрана'
      input.placeholder = onlyShot ? 'Спроси про снимок или отправь его так' : 'Что спросить про приложенное?'
    } else {
      input.placeholder = hasKey ? 'Спроси что-нибудь…' : KEY_PLACEHOLDER
    }
    return
  }
  immersion?.handle(event.type, payload)
  log.handle(event.type, payload)
  extended?.handle(event.type, payload)
  refreshStatus()
})

window.deepe.onPresence((p) => {
  presence = p
  refreshStatus()
})

window.deepe.onPilot((state) => {
  pilot = state.active
  pilotPaused = Boolean(state.paused)
  refreshStatus()
})

let values: Record<string, string | number | boolean> = {}

function applySettings(bundle: SettingsBundle): void {
  values = bundle.values
  applyTheme(bundle.values, 'popup')
  // в настройках ключ виден маской; пусто — ключа нет
  const keyNow = String(bundle.values['model.apiKey'] ?? '').length > 0
  if (keyNow !== hasKey) {
    hasKey = keyNow
    log.hasKey = keyNow
    if (!attached) input.placeholder = hasKey ? 'Спроси что-нибудь…' : KEY_PLACEHOLDER
    refreshStatus()
  }
  const name = characterName(bundle.values)
  nameEl.textContent = name
  effort.apply(bundle.values)
  document.title = name
}

void window.deepe.getSettings().then(applySettings)
window.deepe.onSettings(applySettings)

window.deepe.onPopupFocus(() => {
  // окно могли не открывать давно: подтягиваем текущий диалог (но не посреди задачи)
  if (!log.busy) void loadCurrent()
  window.setTimeout(() => input.focus(), 0)
})

void window.deepe.getStatus().then((status) => {
  presence = status.presence
  pilot = status.pilot
  pilotPaused = status.pilotPaused
  refreshStatus()
})

void loadCurrent()
input.focus()

// подсветка элемента на шаге обучения (src/main/welcome.ts)
bindTourMark()
