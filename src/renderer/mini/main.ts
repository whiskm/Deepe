import { VoiceComposer } from '../shared/voice'
import type { ChatAttachmentInfo, ChatEvent, SettingRequest, SettingsBundle, StoredChatMessage } from '../../shared/api'
import { AttachmentTray, attachButton, wireFileInput } from '../shared/attachments'
import { icon, mountIcons } from '../shared/icons'
import { applyTheme, characterName, confirmDetails, toolLabel, toolSummary } from '../shared/ui'
import { plainAnswer } from './plain'

/**
 * Строка быстрого вопроса над Дипи (окно main: createMini в src/main/index.ts). Вопрос уходит в текущий чат,
 * ответ виден в карточке над строкой: первые 4 строки текста, полный ответ в маленьком окне («Продолжить в чате»).
 * Разрешения на рискованные шаги отвечаются прямо здесь. Высоту окна строка сообщает main сама (miniResize).
 */

mountIcons(document.body)

const root = document.getElementById('mini') as HTMLDivElement
const card = document.getElementById('card') as HTMLElement
const nameEl = document.getElementById('name') as HTMLSpanElement
const stepEl = document.getElementById('step') as HTMLSpanElement
const stepText = document.getElementById('stepText') as HTMLSpanElement
const openChat = document.getElementById('openChat') as HTMLButtonElement
const openChatText = document.getElementById('openChatText') as HTMLSpanElement
const answerEl = document.getElementById('answer') as HTMLParagraphElement
const outNote = document.getElementById('outNote') as HTMLDivElement
const askEl = document.getElementById('ask') as HTMLDivElement
const barWrap = document.getElementById('barWrap') as HTMLDivElement
const input = document.getElementById('input') as HTMLInputElement
const eyeBtn = document.getElementById('eyeBtn') as HTMLButtonElement
const sendBtn = document.getElementById('sendBtn') as HTMLButtonElement
const stopBtn = document.getElementById('stopBtn') as HTMLButtonElement
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement

/** Прозрачные поля окна вокруг строки: место под тень. Main ставит окно по силуэту Дипи с учётом их. */
const PAD = 10
/** Ответ, закрытый кликом мимо, ещё виден при повторном открытии столько мс. */
const KEEP_ANSWER_MS = 90_000
const PLACEHOLDER = 'Быстрый вопрос…'

let busy = false
/** Карточка показывает ход задачи: после своего вопроса или когда задача идёт из другого окна. */
let following = false
let raw = ''
/** Текст до вызова инструмента был промежуточным: следующий кусок ответа начинает его заново. */
let segmentClosed = false
let errorText = ''
let quiet = false
let doneAt = 0
let lastAsked = ''
let step = ''
/** Шаги, которые идут сейчас (id → подпись): чтения одного ответа идут одновременно. */
const running = new Map<string, string>()
let pilot = false
let attached = false
let typing = false
let askId: string | null = null
let outFiles: string[] = []

/* ----------------------------- ответ ----------------------------- */

function render(): void {
  const showCard = following || askId !== null
  card.hidden = !showCard
  stepEl.hidden = !busy
  stepText.textContent = askId ? 'ждёт разрешения' : pilot ? 'управляет ПК' : step || 'думает…'
  openChatText.textContent = busy ? 'Открыть в чате' : 'Продолжить в чате'
  const text = errorText || plainAnswer(raw)
  answerEl.textContent = text
  answerEl.hidden = !text
  answerEl.classList.toggle('error', Boolean(errorText))
  answerEl.classList.toggle('quiet', !errorText && quiet)
  outNote.hidden = outFiles.length === 0
  outNote.replaceChildren()
  if (outFiles.length > 0) {
    outNote.append(icon('file', 13), document.createTextNode(outFiles.length === 1 ? `Готов файл: ${outFiles[0]}` : `Готово файлов: ${outFiles.length}`))
  }
  askEl.hidden = askId === null
  sendBtn.hidden = busy
  stopBtn.hidden = !busy
  input.disabled = busy
  eyeBtn.disabled = busy
  input.placeholder = busy ? lastAsked || 'Дипи работает…' : attached ? 'Что спросить про приложенное?' : following && doneAt ? 'Ещё вопрос…' : PLACEHOLDER
  // длинный ответ обрезан: ссылка на чат подсвечивается
  requestAnimationFrame(() => openChat.classList.toggle('more', answerEl.scrollHeight > answerEl.clientHeight + 1))
}

function reset(): void {
  following = false
  raw = ''
  errorText = ''
  quiet = false
  doneAt = 0
  step = ''
  segmentClosed = false
  outFiles = []
}

/* ----------------------------- разрешения ----------------------------- */

function button(text: string, primary: boolean, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = primary ? 'ask-btn primary' : 'ask-btn'
  b.textContent = text
  b.addEventListener('click', onClick)
  return b
}

function answerAsk(id: string, approved: boolean): void {
  window.deepe.chatConfirm(id, approved)
  if (askId === id) askId = null
  step = approved ? 'продолжает…' : 'думает…'
  render()
  input.focus()
}

/** Вопрос main перед рискованным шагом: те же варианты, что в карточке чата, только короче. */
function showAsk(payload: Record<string, unknown>): void {
  const id = String(payload.id ?? '')
  if (!id) return
  askId = id
  following = true
  askEl.replaceChildren()
  const title = document.createElement('div')
  title.className = 'ask-title'
  title.append(icon('shield', 15))
  const titleText = document.createElement('span')
  title.append(titleText)
  const body = document.createElement('div')
  body.className = 'ask-body'
  const actions = document.createElement('div')
  actions.className = 'ask-actions'
  const row = (key: string, value: string): void => {
    const line = document.createElement('div')
    line.className = 'ask-row'
    const k = document.createElement('span')
    k.className = 'ask-key'
    k.textContent = key
    const v = document.createElement('code')
    v.textContent = value
    line.append(k, v)
    body.append(line)
  }

  if (payload.kind === 'setting' && payload.setting && typeof payload.setting === 'object') {
    // у настройки выбор срока (до конца задачи, на время, навсегда): он в карточке чата
    const s = payload.setting as SettingRequest
    titleText.textContent = `Изменить настройку «${s.label}»?`
    row('было', s.before)
    row('станет', s.after)
    actions.append(button('Ответить в чате', true, () => window.deepe.expandMini()))
  } else if (payload.kind === 'pause') {
    titleText.textContent = 'Управление ПК на паузе'
    const note = document.createElement('div')
    note.className = 'ask-note'
    note.textContent = '«Продолжить» отдаст мышь и клавиатуру Дипи.'
    body.append(note)
    actions.append(button('Продолжить', true, () => answerAsk(id, true)), button('Остановить управление', false, () => answerAsk(id, false)))
  } else {
    const name = String(payload.name ?? '')
    const budget = payload.kind === 'budget'
    if (budget) titleText.textContent = String(payload.message ?? 'Лимит исчерпан. Продолжить?')
    else if (payload.pilot) titleText.textContent = `Управление компьютером: ${toolLabel(name)}?`
    else if (typeof payload.message === 'string' && payload.message) titleText.textContent = payload.message
    else titleText.textContent = `Разрешить: ${toolLabel(name)}?`
    if (!budget && typeof payload.reason === 'string' && payload.reason) {
      const why = document.createElement('div')
      why.className = 'ask-note'
      why.textContent = `Почему спрашиваю: ${payload.reason}.`
      body.append(why)
    }
    for (const [key, value] of confirmDetails(name, String(payload.args ?? '')).slice(0, 3)) row(key, value)
    actions.append(
      button(budget ? 'Продолжить' : 'Разрешить', true, () => answerAsk(id, true)),
      button(budget ? 'Остановить' : 'Отклонить', false, () => answerAsk(id, false))
    )
  }
  askEl.append(title)
  if (body.childElementCount > 0) askEl.append(body)
  askEl.append(actions)
  render()
}

/* ----------------------------- события чата ----------------------------- */

function handle(type: string, payload: Record<string, unknown>): void {
  switch (type) {
    case 'attachment': {
      attached = Boolean(payload.attached)
      tray.update(Array.isArray(payload.items) ? (payload.items as ChatAttachmentInfo[]) : [])
      break
    }
    case 'session':
      // новый чат из другого окна: старый ответ к нему не относится
      if (!busy) reset()
      break
    case 'start':
      busy = true
      following = true
      raw = ''
      errorText = ''
      quiet = false
      doneAt = 0
      step = ''
      running.clear()
      segmentClosed = false
      outFiles = []
      break
    case 'reasoning':
      step = 'размышляет…'
      break
    case 'delta':
      if (!following) break
      if (segmentClosed) {
        raw = ''
        segmentClosed = false
      }
      raw += String(payload.text ?? '')
      step = 'отвечает…'
      break
    case 'discard':
      raw = ''
      break
    case 'tool': {
      segmentClosed = true
      const status = String(payload.status ?? 'start')
      const id = String(payload.id ?? '')
      if (status === 'start') running.set(id, toolSummary(String(payload.name ?? ''), String(payload.args ?? ''), 34))
      else running.delete(id)
      // последний начатый шаг и сколько ещё идёт рядом с ним
      const labels = [...running.values()]
      step = labels.length > 0 ? `${labels[labels.length - 1]}${labels.length > 1 ? ` +${labels.length - 1}` : ''}` : 'думает…'
      break
    }
    case 'assistant': {
      if (!following) break
      const message = payload.message as StoredChatMessage | undefined
      if (!message || message.role !== 'assistant') break
      if (message.content?.trim()) {
        raw = message.content
        quiet = false
      }
      segmentClosed = Boolean(message.tool_calls?.length)
      for (const f of message.out ?? []) if (!outFiles.includes(f.name)) outFiles.push(f.name)
      break
    }
    case 'file': {
      const file = payload.file as { name?: unknown } | undefined
      const name = typeof file?.name === 'string' ? file.name : ''
      if (following && name && !outFiles.includes(name)) outFiles.push(name)
      break
    }
    case 'confirm':
      showAsk(payload)
      return
    case 'confirmResolved':
      if (askId === String(payload.id ?? '')) askId = null
      break
    case 'error':
      busy = false
      following = true
      errorText = String(payload.message ?? 'Ошибка')
      doneAt = Date.now()
      askId = null
      break
    case 'done':
      busy = false
      askId = null
      doneAt = Date.now()
      if (following && !errorText && !plainAnswer(raw)) {
        raw = outFiles.length > 0 ? '' : 'Готово. Подробности в чате.'
        quiet = true
      }
      break
    default:
      return
  }
  render()
}

async function syncCurrent(): Promise<void> {
  try {
    const current = await window.deepe.chatCurrent()
    if (current.busy && !busy) {
      // задача уже идёт (из другого окна): её шаги с начала
      const live: ChatEvent[] = current.live ?? []
      if (!live.some((e) => e.type === 'start')) handle('start', {})
      for (const e of live) handle(e.type, e.payload)
    } else if (!current.busy && busy) {
      busy = false
      doneAt = Date.now()
    }
  } catch {
    // окно без связи с main: строка остаётся пустой
  }
  render()
}

/* ----------------------------- ввод ----------------------------- */

function setTyping(value: boolean): void {
  if (typing === value) return
  typing = value
  window.deepe.typing(value)
}

const voiceInput = new VoiceComposer()
voiceInput.attach(input, sendBtn, send)

async function send(): Promise<void> {
  if (!voiceInput.canSend()) return
  if (busy) return
  const text = input.value.trim()
  if (!text && !attached) return
  input.value = ''
  setTyping(false)
  if (text) lastAsked = text
  reset()
  // быстрые команды отвечают сразу, без «start»: карточка уже ждёт их ответ
  following = true
  step = ''
  render()
  const result = await window.deepe.chatSend(text, voiceInput.consumeVoice())
  if (!result.ok) {
    errorText = result.error ?? 'Не удалось отправить'
    doneAt = Date.now()
    input.value = text
  } else if (result.quiet) {
    // снимок без вопроса: ответа не будет, Дипи посмотрит его вместе со следующим вопросом
    raw = 'Снимок в чате. Спроси про него следующим вопросом.'
    quiet = true
    doneAt = Date.now()
  }
  render()
}

input.addEventListener('input', () => setTyping(input.value.trim().length > 0))
input.addEventListener('blur', () => setTyping(false))
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    void send()
  } else if (e.key === 'ArrowUp' && !input.value && lastAsked) {
    // как в окнах чата: стрелка вверх в пустом поле возвращает прошлый вопрос
    e.preventDefault()
    input.value = lastAsked
    input.setSelectionRange(lastAsked.length, lastAsked.length)
  }
})

sendBtn.addEventListener('click', () => void send())
stopBtn.addEventListener('click', () => window.deepe.chatStop())
closeBtn.addEventListener('click', () => window.deepe.closeMini())
eyeBtn.addEventListener('click', () => window.deepe.chatCaptureScreen())
openChat.addEventListener('click', () => window.deepe.expandMini())
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.closeMini()
})
document.addEventListener('pointerdown', () => window.deepe.activity())
document.addEventListener('keydown', () => window.deepe.activity())

// вложения: лоток над полем, 📎, перетаскивание файла на строку и Ctrl+V картинки
const tray = new AttachmentTray()
;(document.getElementById('tray') as HTMLDivElement).replaceWith(tray.root)
eyeBtn.before(attachButton('ib'))
wireFileInput(barWrap, input)

window.deepe.onChatEvent((event) => handle(event.type, event.payload))
window.deepe.onPilot((state) => {
  pilot = state.active
  render()
})
window.deepe.onMiniSide((side) => {
  root.dataset['side'] = side
})
window.deepe.onMiniOpen(() => {
  // свежая строка, если прошлый ответ давно прочитан; идущая задача и вопрос остаются
  if (!busy && askId === null && Date.now() - doneAt > KEEP_ANSWER_MS) reset()
  render()
  void syncCurrent()
  window.setTimeout(() => {
    input.focus()
    input.select()
  }, 0)
})

function applySettings(bundle: SettingsBundle): void {
  applyTheme(bundle.values, 'mini')
  nameEl.textContent = characterName(bundle.values)
}
void window.deepe.getSettings().then(applySettings)
window.deepe.onSettings(applySettings)

// окно подстраивается под строку и карточку: main ставит его над Дипи по этой высоте
new ResizeObserver(() => {
  window.deepe.miniResize(Math.ceil(root.getBoundingClientRect().height) + PAD * 2)
}).observe(root)

void syncCurrent()
input.focus()
