import { describeRule, formatTime, nextRunAt, ruleFromUnknown, week, type ScheduleDraft, type ScheduleResult, type ScheduleRule, type ScheduleRun, type ScheduleTask } from '../../shared/schedule'
import { onPhone } from '../shared/remote'

const api = window.deepe
const status = { ok: 'выполнено', skipped: 'пропущено', denied: 'отклонено', error: 'ошибка' }
const kinds = { once: 'Один раз', daily: 'Каждый день', weekly: 'По дням недели', monthly: 'Каждый месяц', interval: 'Интервал' }
const runText = (run: ScheduleRun): string => `${formatTime(run.at)} · ${status[run.status]}`

export const SCHEDULE_CSS = `
.schedule-card { display:grid; gap:7px; overflow-wrap:anywhere }
.schedule-card .pl-actions, .schedule-segments { display:flex; gap:6px; flex-wrap:wrap }
.schedule-card .pl-help { margin:0 }
.schedule-form input[type=time], .schedule-form input[type=datetime-local] {
  color:var(--pl-text); background:var(--pl-input); border:1px solid var(--pl-line);
  border-radius:8px; padding:7px 9px; font:inherit; min-width:0; width:100%; box-sizing:border-box }
.schedule-form .tool-btn[aria-pressed=true] { border-color:var(--pl-accent); background:rgba(var(--accent),.15); color:var(--pl-accent) }
.schedule-row { display:flex; gap:10px; flex-wrap:wrap }
.schedule-row .pl-field { flex:1; min-width:100px }
.schedule-form .pl-field { min-width:0 }
.schedule-form .pl-field [hidden], .schedule-form [hidden] { display:none }
.schedule-error { color:var(--bad-text); font-size:12px }
.schedule-error:empty { display:none }
.schedule-history { white-space:pre-wrap; overflow-wrap:anywhere }
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
function button(text: string, click: () => void): HTMLButtonElement {
  const b = el('button', 'tool-btn', text)
  b.type = 'button'
  b.onclick = click
  return b
}
function dialog(title: string) {
  const overlay = el('div', 'pl-overlay schedule-form')
  const box = el('div', 'pl-dialog pl-wide')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', title)
  const head = el('div', 'pl-dialog-head')
  const body = el('div', 'pl-dialog-body')
  const actions = el('div', 'pl-dialog-actions')
  function close(): void {
    document.removeEventListener('keydown', escape, true)
    overlay.remove()
  }
  function escape(e: KeyboardEvent): void {
    if (e.key === 'Escape') { e.stopPropagation(); close() }
  }
  document.addEventListener('keydown', escape, true)
  head.append(el('span', 'pl-name', title), button('Закрыть', close))
  box.append(head, body, actions)
  overlay.append(box)
  document.body.append(overlay)
  return { body, actions, close }
}

function field(label: string, input: HTMLElement): HTMLDivElement {
  const row = el('div', 'pl-field')
  input.setAttribute('aria-label', label)
  row.append(el('label', '', label), input, el('div', 'schedule-error'))
  return row
}
function error(row: HTMLElement, text: string): void {
  row.querySelector<HTMLElement>('.schedule-error')!.textContent = text
  row.scrollIntoView({ block: 'nearest' })
  row.querySelector<HTMLElement>('input,textarea,button')?.focus()
}
function input(type: string, value = ''): HTMLInputElement {
  const control = el('input')
  control.type = type
  control.value = value
  return control
}

function form(fallback: ScheduleDraft['catchUp'], task?: ScheduleTask): void {
  const d = dialog(task ? 'Изменить задачу' : 'Новая задача')
  const r = task?.rule
  const title = input('text', task?.title)
  title.maxLength = 120
  title.placeholder = 'Утренняя сводка'
  const prompt = el('textarea')
  prompt.maxLength = 16000
  prompt.value = task?.prompt ?? ''
  prompt.placeholder = 'Найди три главные новости про ИИ за сутки и дай ссылки на источники.'
  const titleRow = field('Название', title), promptRow = field('Текст задачи', prompt)
  const tabs = el('div', 'schedule-segments')
  const at = input('datetime-local', r?.kind === 'once' ? r.at : '')
  const time = input('time', r && 'time' in r ? r.time : '09:00')
  const day = input('number', r?.kind === 'monthly' ? String(r.day) : '1')
  day.min = '1'
  day.max = '31'
  const minutes = input('number', r?.kind === 'interval' ? String(r.minutes) : '120')
  minutes.min = '15'
  minutes.max = '10080'
  const from = input('time', r?.kind === 'interval' ? r.from : '')
  const to = input('time', r?.kind === 'interval' ? r.to : '')
  const days = new Set(r && 'days' in r && r.days ? r.days : [1, 2, 3, 4, 5])
  const chooseDays = el('div', 'schedule-segments')
  week.forEach((label, index) => {
    const n = index + 1
    const b = button(label, () => {
      if (days.has(n)) days.delete(n)
      else days.add(n)
      b.setAttribute('aria-pressed', String(days.has(n)))
    })
    b.setAttribute('aria-pressed', String(days.has(n)))
    chooseDays.append(b)
  })
  const options = el('div', 'schedule-row')
  const rows = {
    once: [field('Дата и время', at)],
    daily: [field('Время', time)],
    weekly: [field('Дни недели', chooseDays), field('Время', time)],
    monthly: [field('Число от 1 до 31', day), field('Время', time)],
    interval: [field('Минуты (15–10 080)', minutes), field('С (необязательно)', from), field('До', to)]
  }
  let kind: ScheduleRule['kind'] = r?.kind === 'daily' && r.days ? 'weekly' : r?.kind ?? 'daily'
  const hint = el('div', 'pl-help')
  function select(next: ScheduleRule['kind']): void {
    kind = next
    for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.kind === kind))
    options.replaceChildren(...rows[kind])
    if (kind !== 'once' && kind !== 'interval') rows[kind].at(-1)!.querySelector('label')!.after(time)
    hint.textContent = kind === 'monthly' ? 'В коротком месяце Дипи возьмёт последний день.' :
      kind === 'interval' ? 'Оставь обе границы пустыми для работы круглые сутки. Ночное окно может заканчиваться на следующий день.' : 'По часам этого компьютера.'
  }
  for (const key of Object.keys(kinds) as ScheduleRule['kind'][]) {
    const b = button(kinds[key], () => select(key))
    b.dataset.kind = key
    tabs.append(b)
  }
  select(kind)
  const catchUp = input('checkbox')
  catchUp.checked = (task?.catchUp ?? fallback) === 'once'
  const catchRow = el('label', 'pl-flag')
  catchRow.append(catchUp, 'После сна выполнить один пропущенный запуск за последние сутки')
  const newChat = input('checkbox')
  newChat.checked = task?.newChat === true
  const newChatRow = el('label', 'pl-flag')
  newChatRow.append(newChat, 'Каждый запуск в новом чате (иначе — всё время в одном чате задачи)')
  const profile = el('select')
  profile.append(new Option('Модель чата по умолчанию', ''))
  if (task?.profileId) profile.append(new Option(task.profileId, task.profileId, true, true))
  void api.immersionGet().then(cfg => {
    const selected = profile.value
    for (const p of cfg.profiles) {
      if (p.id === selected) profile.selectedOptions[0].text = p.name
      else profile.append(new Option(p.name, p.id))
    }
  })
  const dir = input('text', task?.projectDir)
  dir.placeholder = 'Полный путь к разрешённой папке'
  const profileRow = field('Модель Дипи из профиля «Погружения»', profile)
  const dirRow = field('Папка проекта (необязательно)', dir)
  d.body.append(titleRow, promptRow, tabs, options, hint, catchRow, newChatRow, profileRow, dirRow)
  title.focus()
  const save = button('Сохранить', () => void submit())
  d.actions.append(button('Отмена', d.close), save)
  async function submit(): Promise<void> {
    d.body.querySelectorAll('.schedule-error').forEach(e => { e.textContent = '' })
    if (!title.value.trim()) return error(titleRow, 'Введи название')
    if (!prompt.value.trim()) return error(promptRow, 'Напиши, что должна сделать Дипи')
    const rule = ruleFromUnknown({ kind, at: at.value, time: time.value, day: day.valueAsNumber,
      days: kind === 'weekly' ? [...days] : undefined, minutes: minutes.valueAsNumber, from: from.value || undefined, to: to.value || undefined })
    if (!rule) {
      if (kind === 'interval' && minutes.validity.valid && minutes.value) return error(rows.interval[1], 'Укажи обе границы окна. Они должны различаться.')
      const msg = { once: 'Укажи дату и время', weekly: 'Выбери дни и время', daily: 'Укажи время', monthly: 'Проверь число и время', interval: 'Введи от 15 до 10 080 минут' }
      return error(rows[kind][0], msg[kind])
    }
    save.disabled = true
    try {
      const result = await api.scheduleSave({ id: task?.id, title: title.value, prompt: prompt.value, rule,
        enabled: task?.enabled ?? true, catchUp: catchUp.checked ? 'once' : 'skip', newChat: newChat.checked,
        profileId: profile.value, projectDir: dir.value })
      if (result.ok) d.close()
      else error(result.field === 'projectDir' ? dirRow : result.field === 'profileId' ? profileRow : rows[kind][0], result.error)
    } catch (err) { error(titleRow, String(err)) }
    finally { save.disabled = false }
  }
}

export function buildScheduleSettings(defaultCatchUp: () => ScheduleDraft['catchUp']) {
  const root = el('div', 'section page-card schedule-settings')
  const toolbar = el('div', 'pl-toolbar')
  const message = el('span', 'pl-state grow')
  toolbar.append(message)
  if (!onPhone()) toolbar.append(button('+ Задача', () => form(defaultCatchUp())))
  const list = el('div', 'pl-grid')
  root.append(toolbar, list)
  root.style.marginBottom = '12px'
  async function op(action: Promise<ScheduleResult>, ok: string): Promise<void> {
    try {
      const result = await action
      message.textContent = result.ok ? ok : result.error
      if (!result.ok) update(await api.scheduleList())
    } catch (err) { message.textContent = String(err) }
  }
  function card(task: ScheduleTask): HTMLElement {
    const node = el('div', 'pl-card schedule-card')
    node.dataset.task = task.id
    const head = el('div', 'pl-head')
    head.append(el('span', 'pl-name', task.title))
    if (task.createdBy === 'agent') head.append(el('span', 'pl-ver', 'создала Дипи'))
    const toggle = el('label', 'pl-switch')
    const check = input('checkbox')
    check.checked = task.enabled
    check.disabled = onPhone()
    check.onchange = () => void op(api.scheduleSet(task.id, { enabled: check.checked }), check.checked ? 'Задача включена' : 'Задача выключена')
    toggle.append(check, 'Включена')
    head.append(toggle)
    const next = nextRunAt(task, new Date())
    node.append(head, el('div', '', describeRule(task.rule)),
      el('div', 'pl-help', `Ближайший запуск — ${next ? formatTime(next) : 'нет'}`),
      el('div', 'pl-help', `Последний запуск — ${task.lastRun ? runText(task.lastRun) : 'ещё не было'}`),
      el('div', 'pl-help', task.newChat ? 'Каждый запуск — в новом чате' : 'Все запуски — в одном чате задачи'))
    const actions = el('div', 'pl-actions')
    if (!onPhone()) actions.append(button('Запустить сейчас', () => void op(api.scheduleRun(task.id), 'Запуск принят')), button('Изменить', () => form(defaultCatchUp(), task)))
    actions.append(button('История', () => {
      const d = dialog(task.title)
      if (!task.history.length) d.body.append('Запусков ещё не было')
      for (const run of task.history) {
        const row = el('div', 'pl-card schedule-history', runText(run) + (run.note ? `\n${run.note}` : ''))
        if (run.sessionId) row.append(el('br'), button('Открыть чат', () => {
          d.close()
          void api.chatLoad(run.sessionId!).then(() => api.openPanel('chat'))
        }))
        d.body.append(row)
      }
    }))
    if (!onPhone()) actions.append(button('Удалить', () => {
      const d = dialog('Удалить задачу?')
      d.body.append(`«${task.title}». Чаты с ответами сохранятся.`)
      d.actions.append(button('Отмена', d.close), button('Удалить', () => {
        d.close()
        void op(api.scheduleRemove(task.id), 'Задача удалена')
      }))
    }))
    node.append(actions)
    return node
  }
  function update(tasks: ScheduleTask[]): void {
    list.replaceChildren(...tasks.map(card))
    if (!tasks.length) list.append(el('div', 'section-desc', 'Задач пока нет. Попроси Дипи, например, присылать сводку новостей по будням в 9:15.'))
  }
  void api.scheduleList().then(update).catch(err => { message.textContent = String(err) })
  return { root, update }
}
