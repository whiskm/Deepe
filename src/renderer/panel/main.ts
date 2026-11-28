import type { PanelView, Presence, SettingsBundle } from '../../shared/api'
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

const timers = new Map<string, number>()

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

/* ------------------------------- поля ------------------------------- */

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

/* ------------------------------ настройки ------------------------------ */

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

function renderChat(): void {
  content.innerHTML = ''
  const view = document.createElement('div')
  view.className = 'chat-view'

  const bubble = document.createElement('div')
  bubble.className = 'bubble'
  bubble.innerHTML =
    '<b>Привет!</b> Я Deepe. Пока я умею жить на экране: дышу, моргаю, слежу взглядом за курсором, ' +
    'прячусь в точку и просыпаюсь по клику. Мозг и руки подключаются на следующем шаге.'

  const note = document.createElement('div')
  note.className = 'chat-note'
  note.textContent =
    'Чат появится, когда подключим DeepSeek API: ключ вставляется в Настройках → Модель. ' +
    'Настройки уже работают и применяются сразу.'

  const composer = document.createElement('div')
  composer.className = 'composer'
  const input = document.createElement('input')
  input.placeholder = 'Сообщение для Deepe…'
  input.disabled = true
  const send = document.createElement('button')
  send.textContent = '↑'
  send.disabled = true
  composer.append(input, send)

  view.append(bubble, note, composer)
  content.append(view)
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

void window.deepe.getSettings().then((bundle: SettingsBundle) => {
  sections = bundle.sections
  values = bundle.values
  if (currentView === 'settings') renderSettings()
  else render()
})

void window.deepe.getStatus().then((status) => setPresence(status.presence))

setView('chat')
