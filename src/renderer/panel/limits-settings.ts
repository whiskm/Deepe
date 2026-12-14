/**
 * Настройки → Лимиты: три лимита трат (обычный чат, общий недельный, «Погружение»), пароль и сброс.
 *
 * Значения — обычные ключи настроек limits.*: main проверяет каждое изменение. Если задан пароль,
 * поля заблокированы, пока пароль не введён (разблокировка на 10 минут), а main без разблокировки
 * изменение не применит. Сбросить можно один лимит или все сразу: траты до сброса в лимит больше
 * не входят, история в статистике остаётся.
 */
import {
  LIMIT_LABELS,
  LIMIT_MODE_LABELS,
  limitConfig,
  resetText,
  usd,
  type LimitId,
  type LimitInfo
} from '../../shared/limits'
import type { LimitState } from '../../shared/api'

type Value = string | number | boolean
type Values = Record<string, Value>

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function option(select: HTMLSelectElement, value: string, label: string): void {
  const o = el('option', undefined, label)
  o.value = value
  select.append(o)
}

const HINTS: Record<LimitId, string> = {
  chat: 'Обычные запросы к модели. Запросы «Погружения» сюда не входят.',
  week: 'Общий предел: обычный чат и «Погружение» вместе.',
  immersion: 'Только запросы «Погружения»: участники, Дипи-ведущая, описание снимка.'
}

const KIND_OPTIONS: Record<LimitId, Array<[string, string]>> = {
  chat: [
    ['session', 'С первого запроса'],
    ['rolling', 'Скользящее: последние N ч'],
    ['calendar', 'Календарное: от 00:00']
  ],
  week: [
    ['calendar', 'Календарное: с понедельника'],
    ['session', 'С первого запроса'],
    ['rolling', 'Скользящее: последние N дней']
  ],
  immersion: [
    ['session', 'С первого запроса'],
    ['rolling', 'Скользящее'],
    ['calendar', 'Календарное: от 00:00 / понедельника']
  ]
}

const KIND_HELP = {
  session: 'Окно открывает первый запрос и через заданное время обнуляется.',
  rolling: 'Считаются траты за последние N часов или дней на каждый момент.',
  calendar: 'Часы — от полуночи (окно 2 ч: 00–02, 02–04…), дни — с понедельника.'
}

/** Подписки на события main — одна на модуль: карточка пересоздаётся при каждом показе раздела. */
let current: ((state: LimitState) => void) | null = null
let wired = false
function wire(): void {
  if (wired) return
  wired = true
  window.deepe.onLimits((state) => current?.(state))
}

/**
 * Раздел «Лимиты». getValues — текущие значения панели, setValue — сохранить ключ (через commit панели),
 * onValues — main прислал новые значения (сброс, разблокировка).
 */
export function buildLimitsSettings(getValues: () => Values, setValue: (key: string, value: Value) => void, withHead = true): HTMLElement {
  // на странице раздела название уже в шапке страницы: своё название карточка показывает только в поиске
  const card = el('div', withHead ? 'section limits-settings' : 'section page-card limits-settings')
  card.dataset.section = 'limits'
  let state: LimitState | null = null
  let resetting: LimitId | 'all' | null = null
  let note: { text: string; error: boolean } | null = null
  let lockTimer = 0
  wire()

  const editable = (): boolean => !state || !state.hasPassword || state.unlockedUntil > Date.now()

  const field = (label: string, ...controls: HTMLElement[]): HTMLElement => {
    const box = el('label', 'lim-field')
    const row = el('div', 'lim-field-row')
    row.append(...controls)
    box.append(el('span', 'lim-field-label', label), row)
    return box
  }

  const numberInput = (key: string, min: number, max: number, step: number, width = 74): HTMLInputElement => {
    const input = el('input')
    input.type = 'number'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.style.width = `${width}px`
    input.value = String(getValues()[key] ?? '')
    input.disabled = !editable()
    input.addEventListener('change', () => {
      const n = Number(input.value.replace(',', '.'))
      // пустое поле не значит «минимум»: возвращаем сохранённое значение
      if (input.value.trim() === '' || !Number.isFinite(n)) {
        input.value = String(getValues()[key] ?? '')
        return
      }
      const v = Math.min(max, Math.max(min, n))
      input.value = String(v)
      setValue(key, v)
    })
    return input
  }

  const selectInput = (key: string, options: Array<[string, string]>): HTMLSelectElement => {
    const select = el('select')
    for (const [v, label] of options) option(select, v, label)
    select.value = String(getValues()[key] ?? options[0][0])
    select.disabled = !editable()
    select.addEventListener('change', () => {
      setValue(key, select.value)
      render()
    })
    return select
  }

  const checkbox = (key: string, label: string): HTMLElement => {
    const wrap = el('label', 'lim-switch')
    const input = el('input')
    input.type = 'checkbox'
    input.checked = getValues()[key] === true
    input.disabled = !editable()
    input.addEventListener('change', () => {
      setValue(key, input.checked)
      render()
    })
    wrap.append(input, el('span', undefined, label))
    return wrap
  }

  /** Строка остатка: «$0.04 из $0.10 · осталось 60% · обнулится в 14:30». */
  const usage = (info: LimitInfo): HTMLElement => {
    const box = el('div', 'lim-usage')
    const percent = Math.round(info.percent)
    const when =
      info.kind === 'rolling'
        ? `за последние ${info.windowText}`
        : info.idle
          ? 'окно откроет первый запрос'
          : info.resetsAt
            ? `обнулится ${resetText(info.resetsAt)}`
            : ''
    const top = el('div', 'lim-usage-top')
    top.append(
      el('span', undefined, `${usd(info.spent)} из ${usd(info.usd)}`),
      el('span', info.exceeded ? 'lim-left over' : 'lim-left', info.exceeded ? 'исчерпан' : `осталось ${percent}%`)
    )
    const bar = el('div', 'bar')
    const fill = el('div', 'bar-fill')
    fill.style.width = `${Math.max(0, Math.min(100, info.percent))}%`
    fill.style.background = info.percent < 10 ? 'rgb(var(--bad))' : info.percent < 30 ? 'rgb(var(--warn))' : 'var(--accent)'
    bar.append(fill)
    box.append(top, bar)
    if (when) box.append(el('div', 'lim-when', when))
    return box
  }

  /** Ввод пароля для сброса прямо в карточке (если лимиты не разблокированы). */
  const resetBox = (what: LimitId | 'all'): HTMLElement => {
    const box = el('div', 'lim-reset')
    const unlocked = Boolean(state && state.unlockedUntil > Date.now())
    const text =
      what === 'all'
        ? 'Сбросить все лимиты? Траты до сброса в лимиты больше не войдут, история в статистике останется.'
        : 'Сбросить этот лимит? Траты до сброса в него больше не войдут, история в статистике останется.'
    box.append(el('div', undefined, text))
    const row = el('div', 'pw-row')
    const input = el('input')
    input.type = 'password'
    input.placeholder = 'Пароль сброса'
    input.hidden = unlocked
    const go = el('button', 'tool-btn danger', 'Сбросить')
    const cancel = el('button', 'tool-btn', 'Отмена')
    const run = (): void => {
      go.disabled = true
      void window.deepe.limitsReset(input.value, what).then((res) => {
        go.disabled = false
        if (!res.ok) {
          note = { text: res.error ?? 'Не получилось', error: true }
          render()
          return
        }
        state = res.state
        resetting = null
        note = { text: what === 'all' ? 'Все лимиты сброшены.' : 'Лимит сброшен.', error: false }
        render()
      })
    }
    go.addEventListener('click', run)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run()
      if (e.key === 'Escape') {
        resetting = null
        render()
      }
    })
    cancel.addEventListener('click', () => {
      resetting = null
      render()
    })
    row.append(input, go, cancel)
    box.append(row)
    window.requestAnimationFrame(() => (unlocked ? cancel : input).focus())
    return box
  }

  const limitCard = (info: LimitInfo): HTMLElement => {
    const id = info.id
    const values = getValues()
    const cfg = limitConfig(id, values)
    const box = el('div', `lim-card${cfg.enabled ? '' : ' off'}`)
    box.dataset.limit = id
    const head = el('div', 'lim-head')
    head.append(checkbox(`limits.${id}.enabled`, LIMIT_LABELS[id]))
    if (cfg.enabled) head.append(el('span', 'lim-sum', `${usd(cfg.usd)} за ${info.windowText}`))
    box.append(head, el('div', 'help', HINTS[id]))
    if (!cfg.enabled) return box
    box.append(usage(info))

    const fields = el('div', 'lim-fields')
    fields.append(field('Сумма, $', numberInput(`limits.${id}.usd`, 0.01, id === 'chat' ? 1000 : 10000, 0.01)))
    if (id === 'chat') fields.append(field('Окно, часов', numberInput('limits.chat.hours', 1, 24, 1, 58)))
    else if (id === 'week') fields.append(field('Окно, дней', numberInput('limits.week.days', 1, 31, 1, 58)))
    else {
      const unit = selectInput('limits.immersion.unit', [
        ['hours', 'ч'],
        ['days', 'дн.']
      ])
      unit.classList.add('lim-unit')
      fields.append(field('Окно', numberInput('limits.immersion.period', 1, cfg.unit === 'days' ? 31 : 168, 1, 58), unit))
    }
    fields.append(field('Отсчёт окна', selectInput(`limits.${id}.window`, KIND_OPTIONS[id])))
    fields.append(
      field(
        'При исчерпании',
        selectInput(
          `limits.${id}.mode`,
          (['hard', 'soft', 'warn'] as const).map((m) => [m, LIMIT_MODE_LABELS[m]])
        )
      )
    )
    if (id === 'immersion') fields.append(field('На одну задачу, $ (0 — нет)', numberInput('limits.immersion.taskUsd', 0, 10000, 0.01)))
    box.append(fields, el('div', 'help', KIND_HELP[cfg.kind]))

    const actions = el('div', 'lim-actions')
    const reset = el('button', 'tool-btn', 'Сбросить')
    reset.disabled = !state?.hasPassword
    reset.title = state?.hasPassword ? 'Обнулить траты этого лимита (нужен пароль)' : 'Сначала задайте пароль сброса ниже'
    reset.addEventListener('click', () => {
      resetting = id
      note = null
      render()
    })
    actions.append(reset)
    box.append(actions)
    if (resetting === id) box.append(resetBox(id))
    return box
  }

  /** Замок: пароль задан — поля закрыты до ввода пароля. */
  const lockBar = (): HTMLElement | null => {
    if (!state?.hasPassword) return null
    const bar = el('div', 'lim-lock')
    if (state.unlockedUntil > Date.now()) {
      const until = new Date(state.unlockedUntil).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
      bar.classList.add('open')
      bar.append(el('span', 'lim-lock-text', `Разблокировано до ${until}. Потом лимиты снова закроются паролем.`))
      const lock = el('button', 'tool-btn', 'Заблокировать')
      lock.addEventListener('click', () => {
        void window.deepe.limitsUnlock(null).then((res) => {
          state = res.state
          render()
        })
      })
      bar.append(lock)
      return bar
    }
    bar.append(el('span', 'lim-lock-text', 'Лимиты защищены паролем. Чтобы изменить или сбросить их, введите пароль.'))
    const row = el('div', 'pw-row')
    const input = el('input')
    input.type = 'password'
    input.placeholder = 'Пароль'
    const open = el('button', 'tool-btn primary', 'Разблокировать')
    const run = (): void => {
      if (!input.value) return
      open.disabled = true
      void window.deepe.limitsUnlock(input.value).then((res) => {
        open.disabled = false
        state = res.state
        note = res.ok ? null : { text: res.error ?? 'Неверный пароль', error: true }
        render()
      })
    }
    open.addEventListener('click', run)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run()
    })
    row.append(input, open)
    bar.append(row)
    return bar
  }

  /** Пароль: задать (если нет) или сменить. */
  const passwordBlock = (): HTMLElement => {
    const box = el('div', 'lim-pw')
    const msg = el('div', 'pw-msg')
    if (!state?.hasPassword) {
      box.append(
        el(
          'div',
          'help',
          'Пароль не задан: лимиты может изменить любой, кто откроет настройки, а Дипи — с вашего разрешения. С паролем их меняете только вы, сброс тоже только с ним.'
        )
      )
      const row = el('div', 'pw-row')
      const input = el('input')
      input.type = 'password'
      input.placeholder = 'Новый пароль (мин. 4 символа)'
      const save = el('button', 'btn-secondary', 'Задать пароль')
      save.addEventListener('click', () => {
        void window.deepe.limitsSetPassword(input.value).then((res) => {
          msg.textContent = res.ok ? 'Пароль задан.' : (res.error ?? 'Ошибка')
          if (res.ok) void refresh()
        })
      })
      row.append(input, save)
      box.append(row, msg)
      return box
    }
    const toggle = el('button', 'link-btn', 'Сменить пароль')
    const row = el('div', 'pw-row')
    row.hidden = true
    const cur = el('input')
    cur.type = 'password'
    cur.placeholder = 'Текущий'
    const next = el('input')
    next.type = 'password'
    next.placeholder = 'Новый'
    const save = el('button', 'btn-secondary', 'Сохранить')
    save.addEventListener('click', () => {
      void window.deepe.limitsSetPassword(next.value, cur.value).then((res) => {
        msg.textContent = res.ok ? 'Пароль изменён.' : (res.error ?? 'Ошибка')
        if (res.ok) {
          cur.value = ''
          next.value = ''
          row.hidden = true
        }
      })
    })
    toggle.addEventListener('click', () => {
      row.hidden = !row.hidden
    })
    row.append(cur, next, save)
    const resetAll = el('button', 'tool-btn', 'Сбросить все лимиты')
    resetAll.addEventListener('click', () => {
      resetting = 'all'
      note = null
      render()
    })
    const line = el('div', 'lim-pw-line')
    line.append(resetAll, toggle)
    box.append(line, row)
    if (resetting === 'all') box.append(resetBox('all'))
    box.append(msg)
    return box
  }

  const render = (): void => {
    card.replaceChildren()
    const values = getValues()
    const on = values['limits.enabled'] === true
    const head = el('div', 'section-head')
    if (withHead) head.append(el('div', 'section-title', 'Лимиты'))
    if (state?.hasPassword) head.append(el('div', 'badge', editable() ? 'открыты' : 'под паролем'))
    if (head.childElementCount > 0) card.append(head)
    card.append(
      el(
        'div',
        'section-desc',
        'Обычный запрос проверяет лимит обычного чата и недельный. Лимит «Погружения» настраивается на карточке его плагина (Плагины → Погружение → Настройки). Стоимость считается по тарифу DeepSeek.'
      )
    )
    const lock = lockBar()
    if (lock) card.append(lock)
    const master = el('div', 'field')
    const ctl = el('div', 'field-control')
    const toggle = el('input')
    toggle.type = 'checkbox'
    toggle.checked = on
    toggle.disabled = !editable()
    toggle.addEventListener('change', () => {
      setValue('limits.enabled', toggle.checked)
      render()
    })
    ctl.append(toggle)
    master.append(el('div', 'field-label', 'Включить лимиты'), ctl)
    card.append(master)
    if (on && state) {
      const list = el('div', 'lim-list')
      for (const info of state.limits) {
        // лимит «Погружения» живёт на карточке его плагина, а не в общих настройках
        if (info.id === 'immersion') continue
        list.append(limitCard(info))
      }
      card.append(list)
    } else if (!on) {
      card.append(el('div', 'help lim-off', 'Лимиты выключены: траты только учитываются в статистике.'))
    }
    card.append(passwordBlock())
    if (note) {
      const n = el('div', note.error ? 'lim-note error' : 'lim-note', note.text)
      n.setAttribute('role', note.error ? 'alert' : 'status')
      card.append(n)
    }
    // разблокировка закончилась, пока раздел открыт: закрыть поля
    window.clearTimeout(lockTimer)
    if (state && state.hasPassword && state.unlockedUntil > Date.now()) {
      lockTimer = window.setTimeout(() => void refresh(), state.unlockedUntil - Date.now() + 200)
    }
  }

  const refresh = async (): Promise<void> => {
    state = await window.deepe.limitsState()
    render()
  }

  current = (next) => {
    if (!card.isConnected) return
    state = next
    // пока пользователь печатает в поле раздела, не перерисовываем: значение придёт после change
    if (card.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return
    render()
  }
  card.append(el('div', 'section-desc', 'Загружаю…'))
  void refresh()
  return card
}

export const LIMITS_SETTINGS_CSS = `
.limits-settings .lim-lock { margin: 0 12px 8px; padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(var(--warn), 0.35); background: rgba(var(--warn), 0.07); display: flex; flex-direction: column; gap: 6px; font-size: calc(11.5px * var(--font-scale, 1)); color: var(--warn-text); }
.limits-settings .lim-lock.open { flex-direction: row; align-items: center; justify-content: space-between; border-color: rgba(var(--ok), 0.35); background: rgba(var(--ok), 0.07); color: #a7f3d0; }
.limits-settings .lim-list { display: flex; flex-direction: column; gap: 8px; padding: 4px 12px 8px; }
.lim-card { display: flex; flex-direction: column; gap: 6px; padding: 9px 10px; border-radius: 10px; border: 1px solid rgba(var(--tint), 0.2); background: rgba(255, 255, 255, 0.03); }
.lim-card.off { opacity: 0.75; }
.lim-card .help { padding: 0; margin: 0; }
.lim-head { display: flex; align-items: center; gap: 8px; }
.lim-switch { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: calc(12.5px * var(--font-scale, 1)); color: var(--text); cursor: pointer; }
.lim-sum { margin-left: auto; font-size: calc(11px * var(--font-scale, 1)); color: var(--accent-soft); font-variant-numeric: tabular-nums; }
.lim-usage { display: flex; flex-direction: column; gap: 3px; }
.lim-usage-top { display: flex; justify-content: space-between; font-size: calc(11px * var(--font-scale, 1)); color: var(--text-1); font-variant-numeric: tabular-nums; }
.lim-left.over { color: var(--bad-text); font-weight: 700; }
.lim-when { font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); }
.lim-fields { display: flex; flex-wrap: wrap; gap: 6px 12px; }
.lim-field { display: flex; flex-direction: column; gap: 2px; }
.lim-field-label { font-size: calc(10px * var(--font-scale, 1)); color: var(--muted); }
.lim-field-row { display: flex; gap: 4px; align-items: center; }
.lim-field select { max-width: 220px; }
.lim-field select.lim-unit { width: 64px; }
.lim-actions { display: flex; gap: 6px; }
.lim-reset { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(var(--bad), 0.4); background: rgba(var(--bad), 0.08); font-size: calc(11.5px * var(--font-scale, 1)); color: #fecdd3; animation: limIn 0.16s ease-out; }
.lim-reset input[hidden] { display: none; }
.lim-pw { display: flex; flex-direction: column; gap: 6px; padding: 6px 12px 10px; border-top: 1px solid rgba(var(--tint), 0.12); }
.lim-pw .help { padding: 0; }
.lim-pw-line { display: flex; align-items: center; gap: 10px; }
.lim-note { margin: 0 12px 10px; font-size: calc(11px * var(--font-scale, 1)); color: var(--ok-text); }
.lim-note.error { color: var(--bad-text); }
.lim-off { padding: 0 12px 8px; }
.limits-settings .tool-btn.danger { border-color: rgba(var(--bad), 0.4); background: rgba(var(--bad), 0.1); color: var(--bad-text); }
.limits-settings .tool-btn.primary { background: linear-gradient(140deg, var(--accent), var(--accent-deep)); border-color: rgba(var(--tint-soft), 0.8); color: #fff; }
.limits-settings .tool-btn:disabled, .limits-settings input:disabled, .limits-settings select:disabled { opacity: 0.5; cursor: not-allowed; }
@keyframes limIn { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .lim-reset { animation: none; } }
:root[data-theme='light'] .lim-card { background: rgba(var(--tint-strong), 0.04); }
:root[data-theme='light'] .lim-switch { color: var(--text); }
:root[data-theme='light'] .lim-sum { color: var(--accent-deep); }
:root[data-theme='light'] .lim-usage-top { color: var(--text-2); }
:root[data-theme='light'] .limits-settings .lim-lock { color: var(--warn-text); }
:root[data-theme='light'] .limits-settings .lim-lock.open { color: #065f46; }
:root[data-theme='light'] .lim-reset { color: var(--bad-text); }
:root[data-theme='light'] .lim-note { color: var(--ok-text); }
:root[data-theme='light'] .lim-note.error, :root[data-theme='light'] .lim-left.over { color: #dc2626; }
:root[data-theme='light'] .limits-settings .tool-btn.danger { color: var(--bad-text); }
`

/**
 * Лимит «Погружения» как отдельная карточка — живёт на карточке плагина «Погружение»,
 * а не в общих настройках. Те же ключи limits.immersion.* и тот же пароль лимитов,
 * что и раньше: main не применит изменение без разблокировки.
 */
export function buildImmersionLimitCard(getValues: () => Values): HTMLElement {
  const card = el('div', 'lim-card immersion-limit-card')
  let state: LimitState | null = null
  let resetting = false
  let note: { text: string; error: boolean } | null = null

  const editable = (): boolean => !state || !state.hasPassword || state.unlockedUntil > Date.now()

  const num = (key: string, min: number, max: number, step: number, width = 74): HTMLInputElement => {
    const input = el('input')
    input.type = 'number'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.style.width = `${width}px`
    input.value = String(getValues()[key] ?? '')
    input.disabled = !editable()
    input.addEventListener('change', () => {
      const n = Number(input.value.replace(',', '.'))
      if (input.value.trim() === '' || !Number.isFinite(n)) {
        input.value = String(getValues()[key] ?? '')
        return
      }
      input.value = String(Math.min(max, Math.max(min, n)))
      void window.deepe.setSetting(key, Number(input.value)).then(() => refresh())
    })
    return input
  }

  const sel = (key: string, options: Array<[string, string]>, rerender: boolean): HTMLSelectElement => {
    const select = el('select')
    for (const [v, label] of options) option(select, v, label)
    select.value = String(getValues()[key] ?? options[0][0])
    select.disabled = !editable()
    select.addEventListener('change', () => {
      void window.deepe.setSetting(key, select.value).then(() => (rerender ? render() : refresh()))
    })
    return select
  }

  const field = (label: string, ...controls: HTMLElement[]): HTMLElement => {
    const box = el('label', 'lim-field')
    const row = el('div', 'lim-field-row')
    row.append(...controls)
    box.append(el('span', 'lim-field-label', label), row)
    return box
  }

  const render = (): void => {
    card.replaceChildren()
    const values = getValues()
    const cfg = limitConfig('immersion', values)
    const head = el('div', 'lim-head')
    const wrap = el('label', 'lim-switch')
    const check = el('input')
    check.type = 'checkbox'
    check.checked = cfg.enabled
    check.disabled = !editable()
    check.addEventListener('change', () => {
      void window.deepe.setSetting('limits.immersion.enabled', check.checked).then(() => refresh())
    })
    wrap.append(check, el('span', undefined, LIMIT_LABELS.immersion))
    head.append(wrap)
    if (cfg.enabled) head.append(el('span', 'lim-sum', `${usd(cfg.usd)} за ${windowLabel(cfg)}`))
    card.append(head, el('div', 'help', HINTS.immersion))
    if (!cfg.enabled) return
    if (state) {
      const info = state.limits.find((l) => l.id === 'immersion')
      if (info) card.append(usageBlock(info))
    }
    const fields = el('div', 'lim-fields')
    fields.append(field('Сумма, $', num('limits.immersion.usd', 0.01, 10000, 0.01)))
    const unit = sel('limits.immersion.unit', [['hours', 'ч'], ['days', 'дн.']], true)
    unit.classList.add('lim-unit')
    fields.append(field('Окно', num('limits.immersion.period', 1, cfg.unit === 'days' ? 31 : 168, 1, 58), unit))
    fields.append(field('Отсчёт окна', sel('limits.immersion.window', KIND_OPTIONS.immersion, false)))
    fields.append(field('При исчерпании', sel('limits.immersion.mode', (['hard', 'soft', 'warn'] as const).map((m) => [m, LIMIT_MODE_LABELS[m]]), false)))
    fields.append(field('На одну задачу, $ (0 — нет)', num('limits.immersion.taskUsd', 0, 10000, 0.01)))
    card.append(fields)
    const actions = el('div', 'lim-actions')
    const reset = el('button', 'tool-btn', 'Сбросить')
    reset.disabled = !state?.hasPassword
    reset.title = state?.hasPassword ? 'Обнулить траты лимита (нужен пароль)' : 'Сначала задайте пароль сброса в общих настройках лимитов'
    reset.addEventListener('click', () => {
      resetting = !resetting
      render()
    })
    actions.append(reset)
    card.append(actions)
    if (resetting) {
      const box = el('div', 'lim-reset')
      const input = el('input')
      input.type = 'password'
      input.placeholder = 'Пароль сброса лимитов'
      const go = el('button', 'tool-btn danger', 'Сбросить')
      const cancel = el('button', 'tool-btn', 'Отмена')
      const run = (): void => {
        go.disabled = true
        void window.deepe.limitsReset(input.value, 'immersion').then((res) => {
          go.disabled = false
          if (!res.ok) {
            note = { text: res.error ?? 'Не получилось', error: true }
            render()
            return
          }
          state = res.state
          resetting = false
          note = { text: 'Лимит сброшен.', error: false }
          render()
        })
      }
      go.addEventListener('click', run)
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') run()
        if (e.key === 'Escape') {
          resetting = false
          render()
        }
      })
      cancel.addEventListener('click', () => {
        resetting = false
        render()
      })
      box.append(input, go, cancel)
      card.append(box)
    }
    if (state?.hasPassword && state.unlockedUntil <= Date.now()) {
      const lock = el('div', 'lim-lock')
      lock.append(el('span', 'lim-lock-text', 'Лимиты под паролем. Поля откроются после ввода пароля в общих настройках лимитов или здесь.'))
      const unlock = el('button', 'tool-btn', 'Разблокировать')
      unlock.addEventListener('click', () => {
        const pw = window.prompt('Пароль сброса лимитов')
        if (!pw) return
        void window.deepe.limitsUnlock(pw).then((res) => {
          state = res.state
          render()
        })
      })
      lock.append(unlock)
      card.append(lock)
    }
    if (note) {
      const n = el('div', note.error ? 'lim-note error' : 'lim-note', note.text)
      n.setAttribute('role', note.error ? 'alert' : 'status')
      card.append(n)
    }
  }

  const usageBlock = (info: LimitInfo): HTMLElement => {
    const box = el('div', 'lim-usage')
    const percent = Math.round(info.percent)
    const when =
      info.kind === 'rolling'
        ? `за последние ${info.windowText}`
        : info.idle
          ? 'окно откроет первый запрос'
          : info.resetsAt
            ? `обнулится ${resetText(info.resetsAt)}`
            : ''
    const top = el('div', 'lim-usage-top')
    top.append(
      el('span', undefined, `${usd(info.spent)} из ${usd(info.usd)}`),
      el('span', info.exceeded ? 'lim-left over' : 'lim-left', info.exceeded ? 'исчерпан' : `осталось ${percent}%`)
    )
    const bar = el('div', 'bar')
    const fill = el('div', 'bar-fill')
    fill.style.width = `${Math.max(0, Math.min(100, info.percent))}%`
    fill.style.background = info.percent < 10 ? 'rgb(var(--bad))' : info.percent < 30 ? 'rgb(var(--warn))' : 'var(--accent)'
    bar.append(fill)
    box.append(top, bar)
    if (when) box.append(el('div', 'lim-when', when))
    return box
  }

  const windowLabel = (cfg: { amount: number; unit: 'hours' | 'days'; kind: string }): string => {
    if (cfg.kind === 'rolling') return cfg.unit === 'hours' ? `последние ${cfg.amount} ч` : `последние ${cfg.amount} дн.`
    return cfg.unit === 'hours' ? `окно ${cfg.amount} ч` : `окно ${cfg.amount} дн.`
  }

  const refresh = async (): Promise<void> => {
    state = await window.deepe.limitsState()
    render()
  }

  void refresh()
  return card
}
