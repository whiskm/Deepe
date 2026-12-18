/**
 * Настройки → «Расширенные возможности» → вкладка «Настройка кликов».
 *
 * Конструктор правил «триггер → цепочка действий»: клики по Дипи (1…10, с Ctrl / Alt / Shift) и
 * глобальные горячие клавиши; действия — возможности Дипи (включая действия плагинов) и анимации.
 * Здесь же перенесённая настройка «Клик по Дипи открывает», пауза серии и настройки счётчика.
 * Правила хранятся в настройке clicks.rules (JSON), каталог действий приходит из main.
 */
import {
  CLICK_MODS,
  CLICK_MOD_LABELS,
  MAX_CLICKS,
  acceleratorFromEvent,
  argsToText,
  describeClickTrigger,
  makeClickRuleId,
  parseArgsText,
  parseClickRules,
  serializeClickRules,
  type ClickMod,
  type ClickRule,
  type ClickRuleAction,
  type ClickTriggerClicks,
  type ClickTriggerHotkey,
  type ClicksCatalog
} from '../../shared/clicks'

type Value = string | number | boolean
type Values = Record<string, Value>

const EMPTY_CATALOG: ClicksCatalog = { abilities: [], animations: [] }

const GROUP_LABELS: Record<string, string> = {
  presence: 'Присутствие',
  windows: 'Окна и разделы',
  motion: 'Движение',
  settings: 'Настройки',
  chat: 'Чат',
  info: 'Справка',
  system: 'Система',
  pilot: 'Управление ПК'
}

const ACTION_KIND_LABELS: Array<[string, string]> = [
  ['ability', 'Действие Дипи'],
  ['animation', 'Анимация']
]

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function option(select: HTMLSelectElement, value: string, label: string): HTMLOptionElement {
  const o = el('option', undefined, label)
  o.value = value
  select.append(o)
  return o
}

/** Кнопка-крестик/стрелка с подписью для чтения с экрана. */
function iconButton(label: string, text: string, cls = 'ck-icon-btn'): HTMLButtonElement {
  const b = el('button', cls, text)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  return b
}

export function buildClicksSettings(
  getValues: () => Values,
  setValue: (key: string, value: Value) => void,
  withHead = true
): HTMLElement {
  const card = el('div', withHead ? 'section clicks-settings' : 'section page-card clicks-settings')
  card.dataset.section = 'clicks'

  if (withHead) {
    const head = el('div', 'section-head')
    head.append(el('div', 'section-title', 'Расширенные возможности'))
    card.append(head)
  }

  // вкладка внутри раздела (позже сюда можно добавить другие вкладки)
  const tabs = el('div', 'ck-tabs')
  tabs.setAttribute('role', 'tablist')
  const tab = el('button', 'ck-tab active', 'Настройка кликов')
  tab.type = 'button'
  tab.setAttribute('role', 'tab')
  tab.setAttribute('aria-selected', 'true')
  tabs.append(tab)
  card.append(tabs)

  card.append(
    el(
      'div',
      'section-desc',
      'Каждый клик по Дипи или горячая клавиша запускает свою цепочку действий. Без правил клик работает как раньше — открывает то, что выбрано ниже.'
    )
  )

  /* ---------------------------- основные настройки ---------------------------- */

  const basics = el('div', 'ck-card ck-basics')
  basics.append(el('div', 'ck-card-title', 'Основное'))

  const field = (labelText: string, control: HTMLElement, hint?: string): HTMLElement => {
    const box = el('label', 'ck-field')
    const text = el('span', 'ck-field-text')
    text.append(el('span', 'ck-field-label', labelText))
    if (hint) text.append(el('span', 'ck-field-hint', hint))
    box.append(text, control)
    return box
  }

  const selectClickOpens = el('select', 'ck-input')
  selectClickOpens.dataset.key = 'ui.clickOpens'
  for (const [value, label] of [
    ['mini', 'Строку быстрого вопроса'],
    ['popup', 'Маленькое окно чата'],
    ['panel', 'Большое окно']
  ]) {
    option(selectClickOpens, value, label)
  }
  selectClickOpens.value = String(getValues()['ui.clickOpens'] ?? 'mini')
  selectClickOpens.addEventListener('change', () => setValue('ui.clickOpens', selectClickOpens.value))
  basics.append(field('Клик по Дипи открывает', selectClickOpens, 'Работает, пока не задано ни одного правила кликов'))

  const numberInput = (key: string, min: number, max: number, step: number): HTMLInputElement => {
    const input = el('input', 'ck-input ck-number')
    input.type = 'number'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(getValues()[key] ?? '')
    input.addEventListener('change', () => {
      const n = Number(input.value.replace(',', '.'))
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

  const delayRow = field(
    'Пауза между кликами серии, мс',
    numberInput('clicks.delay', 200, 1500, 50),
    'После последнего клика серия ждёт эту паузу и выполняет правило'
  )
  basics.append(delayRow)

  const toggle = (key: string, labelText: string, hint?: string): HTMLElement => {
    const input = el('input')
    input.type = 'checkbox'
    input.checked = getValues()[key] !== false
    input.addEventListener('change', () => setValue(key, input.checked))
    const box = el('label', 'ck-toggle')
    const text = el('span', 'ck-field-text')
    text.append(el('span', 'ck-field-label', labelText))
    if (hint) text.append(el('span', 'ck-field-hint', hint))
    box.append(input, text)
    return box
  }

  basics.append(toggle('clicks.showCounter', 'Показывать счётчик кликов', 'Пузырёк над Дипи: сколько нажато и сколько нужно до правила'))
  const hideInput = numberInput('clicks.counterHideMs', 300, 5000, 100)
  basics.append(field('Счётчик гаснет через, мс', hideInput, 'Если действие не выполнено раньше'))
  basics.append(toggle('clicks.counterAfterAction', 'Скрывать счётчик сразу после действия'))
  card.append(basics)

  /* ---------------------------- правила ---------------------------- */

  const errors = el('div', 'hotkey-errors')
  errors.id = 'hotkeyErrors'
  errors.hidden = true
  card.append(errors)

  let rules: ClickRule[] = parseClickRules(getValues()['clicks.rules'])
  let catalog: ClicksCatalog = EMPTY_CATALOG
  let capturingId: string | null = null
  let captureListener: ((e: KeyboardEvent) => void) | null = null

  const rulesHead = el('div', 'ck-rules-head')
  rulesHead.append(el('div', 'ck-card-title', 'Правила'))
  rulesHead.append(el('div', 'ck-rules-count'))
  card.append(rulesHead)

  const rulesBox = el('div', 'ck-rules')
  card.append(rulesBox)

  const save = (): void => {
    setValue('clicks.rules', serializeClickRules(rules))
  }

  const updateCount = (): void => {
    const counter = rulesHead.querySelector('.ck-rules-count')
    if (counter) counter.textContent = rules.length ? `${rules.length} ${rules.length === 1 ? 'правило' : rules.length >= 2 && rules.length <= 4 ? 'правила' : 'правил'}` : ''
  }

  const stopCapture = (): void => {
    if (captureListener) window.removeEventListener('keydown', captureListener, true)
    captureListener = null
    capturingId = null
  }

  const renderRules = (): void => {
    stopCapture()
    rulesBox.innerHTML = ''
    updateCount()
    if (rules.length === 0) {
      const empty = el('div', 'ck-empty')
      empty.append(el('div', 'ck-empty-title', 'Правил пока нет'))
      empty.append(el('div', 'ck-empty-text', 'Добавьте правило: например, 2 клика — открыть маленький чат, или Ctrl+Alt+P — усыпить Дипи.'))
      rulesBox.append(empty)
    }
    for (const rule of rules) rulesBox.append(ruleCard(rule))
  }

  const ruleCard = (rule: ClickRule): HTMLElement => {
    const box = el('div', 'ck-rule' + (rule.enabled ? '' : ' off'))
    box.dataset.rule = rule.id

    /* шапка правила */
    const head = el('div', 'ck-rule-head')
    const badge = el('span', `ck-rule-badge ${rule.trigger.kind}`)
    badge.textContent = rule.trigger.kind === 'hotkey' ? '⌨' : '👆'
    const title = el('span', 'ck-rule-title', describeClickTrigger(rule.trigger))
    const on = el('label', 'ck-rule-enabled')
    const onInput = el('input')
    onInput.type = 'checkbox'
    onInput.checked = rule.enabled
    onInput.title = 'Правило включено'
    onInput.addEventListener('change', () => {
      rule.enabled = onInput.checked
      box.classList.toggle('off', !rule.enabled)
      save()
    })
    on.append(onInput, el('span', 'ck-switch'))
    const del = iconButton('Удалить правило', '✕', 'ck-icon-btn danger')
    del.addEventListener('click', () => {
      rules = rules.filter((r) => r.id !== rule.id)
      save()
      renderRules()
    })
    head.append(badge, title, el('span', 'ck-spacer'), on, del)
    box.append(head)

    /* триггер */
    const trigger = el('div', 'ck-trigger')
    if (rule.trigger.kind === 'clicks') {
      const t: ClickTriggerClicks = rule.trigger
      const countInput = el('input', 'ck-input ck-number')
      countInput.type = 'number'
      countInput.min = '1'
      countInput.max = String(MAX_CLICKS)
      countInput.step = '1'
      countInput.value = String(t.count)
      countInput.title = 'Сколько кликов подряд'
      countInput.addEventListener('change', () => {
        const n = Math.round(Number(countInput.value))
        t.count = Number.isFinite(n) ? Math.min(MAX_CLICKS, Math.max(1, n)) : 1
        countInput.value = String(t.count)
        title.textContent = describeClickTrigger(t)
        save()
      })
      const mods = el('div', 'ck-mods')
      for (const m of CLICK_MODS) {
        const chip = el('button', 'ck-mod-chip', CLICK_MOD_LABELS[m])
        chip.type = 'button'
        chip.setAttribute('aria-pressed', t.mods.includes(m) ? 'true' : 'false')
        chip.title = `Клик с зажатым ${CLICK_MOD_LABELS[m]}`
        chip.addEventListener('click', () => {
          if (t.mods.includes(m)) t.mods = t.mods.filter((x) => x !== m)
          else t.mods = [...t.mods, m]
          chip.setAttribute('aria-pressed', t.mods.includes(m) ? 'true' : 'false')
          title.textContent = describeClickTrigger(t)
          save()
        })
        mods.append(chip)
      }
      trigger.append(el('span', 'ck-trigger-label', 'Кликов подряд:'), countInput, el('span', 'ck-trigger-label', 'с клавишами:'), mods)
    } else {
      const t: ClickTriggerHotkey = rule.trigger
      const input = el('input', 'ck-input ck-hotkey-input')
      input.type = 'text'
      input.value = t.accelerator
      input.placeholder = 'Control+Alt+D'
      input.spellcheck = false
      input.addEventListener('change', () => {
        t.accelerator = input.value.trim() || t.accelerator
        input.value = t.accelerator
        title.textContent = describeClickTrigger(t)
        save()
      })
      const capture = el('button', 'ck-btn', 'Нажать')
      capture.type = 'button'
      capture.addEventListener('click', () => {
        if (capturingId === rule.id) {
          stopCapture()
          capture.textContent = 'Нажать'
          capture.classList.remove('active')
          return
        }
        stopCapture()
        capturingId = rule.id
        capture.textContent = 'Жду клавиши… (Esc — отмена)'
        capture.classList.add('active')
        captureListener = (e: KeyboardEvent) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            stopCapture()
            capture.textContent = 'Нажать'
            capture.classList.remove('active')
            return
          }
          const acc = acceleratorFromEvent(e)
          if (!acc) return
          e.preventDefault()
          e.stopPropagation()
          t.accelerator = acc
          input.value = acc
          title.textContent = describeClickTrigger(t)
          stopCapture()
          capture.textContent = 'Нажать'
          capture.classList.remove('active')
          save()
        }
        window.addEventListener('keydown', captureListener, true)
      })
      trigger.append(el('span', 'ck-trigger-label', 'Сочетание:'), input, capture)
    }
    box.append(trigger)

    /* цепочка действий */
    const chain = el('div', 'ck-chain')
    chain.append(el('div', 'ck-chain-title', 'Цепочка действий'))
    if (rule.actions.length === 0) chain.append(el('div', 'ck-field-hint', 'Добавьте хотя бы одно действие'))
    rule.actions.forEach((action, index) => chain.append(actionRow(rule, action, index)))
    const addAction = el('button', 'ck-add ck-add-action', '＋ Добавить действие')
    addAction.type = 'button'
    addAction.addEventListener('click', () => {
      const firstAbility = catalog.abilities.find((a) => a.name === 'open_dialog') ?? catalog.abilities[0]
      const firstAnim = catalog.animations.find((a) => a.name === 'happy') ?? catalog.animations[0]
      const action: ClickRuleAction = firstAbility
        ? { type: 'ability', name: firstAbility.name }
        : { type: 'animation', name: firstAnim?.name ?? 'happy' }
      rule.actions.push(action)
      save()
      renderRules()
    })
    chain.append(addAction)
    box.append(chain)
    return box
  }

  const actionRow = (rule: ClickRule, action: ClickRuleAction, index: number): HTMLElement => {
    const row = el('div', 'ck-action')

    const num = el('span', 'ck-action-step', String(index + 1))

    const kind = el('select', 'ck-input ck-action-kind')
    for (const [value, label] of ACTION_KIND_LABELS) option(kind, value, label)
    kind.value = action.type
    kind.title = 'Что сделать'

    const target = el('select', 'ck-input ck-action-name')
    const fillTargets = (): void => {
      target.innerHTML = ''
      if (action.type === 'ability') {
        const groups = new Map<string, typeof catalog.abilities>()
        for (const a of catalog.abilities) {
          const list = groups.get(a.group) ?? []
          list.push(a)
          groups.set(a.group, list)
        }
        if (groups.size === 0) option(target, action.name, action.name)
        for (const [group, list] of groups) {
          const og = document.createElement('optgroup')
          og.label = GROUP_LABELS[group] ?? group
          for (const a of list) {
            const o = el('option', undefined, a.plugin ? `${a.title} · плагин` : a.title)
            o.value = a.name
            og.append(o)
          }
          target.append(og)
        }
      } else {
        for (const a of catalog.animations) {
          option(target, a.name, `${a.name} — ${a.ru}`)
        }
      }
      // если сохранённого действия нет в каталоге (плагин выключен), оставляем его, чтобы не потерять
      if (![...target.options].some((o) => o.value === action.name)) option(target, action.name, `${action.name} (недоступно)`)
      target.value = action.name
    }
    fillTargets()

    const kindWrap = el('label', 'ck-action-field')
    kindWrap.append(el('span', 'ck-action-label', 'Тип'), kind)
    const nameWrap = el('label', 'ck-action-field grow')
    nameWrap.append(el('span', 'ck-action-label', 'Что сделать'), target)

    kind.addEventListener('change', () => {
      action.type = kind.value === 'animation' ? 'animation' : 'ability'
      delete action.args
      delete action.seconds
      action.name =
        action.type === 'animation'
          ? (catalog.animations.find((a) => a.name === 'happy') ?? catalog.animations[0])?.name ?? 'happy'
          : (catalog.abilities.find((a) => a.name === 'open_dialog') ?? catalog.abilities[0])?.name ?? 'open_chat'
      save()
      renderRules()
    })
    target.addEventListener('change', () => {
      action.name = target.value
      save()
    })

    const top = el('div', 'ck-action-top')
    top.append(num, kindWrap, nameWrap)

    const up = iconButton('Выше', '↑')
    up.disabled = index === 0
    up.addEventListener('click', () => {
      if (index === 0) return
      const list = rule.actions
      ;[list[index - 1], list[index]] = [list[index], list[index - 1]]
      save()
      renderRules()
    })
    const down = iconButton('Ниже', '↓')
    down.disabled = index === rule.actions.length - 1
    down.addEventListener('click', () => {
      if (index === rule.actions.length - 1) return
      const list = rule.actions
      ;[list[index + 1], list[index]] = [list[index], list[index + 1]]
      save()
      renderRules()
    })
    const remove = iconButton('Убрать действие', '✕', 'ck-icon-btn danger')
    remove.addEventListener('click', () => {
      rule.actions.splice(index, 1)
      save()
      renderRules()
    })
    const tools = el('div', 'ck-action-tools')
    tools.append(up, down, remove)
    top.append(tools)
    row.append(top)

    if (action.type === 'ability') {
      const info = catalog.abilities.find((a) => a.name === action.name)
      const paramsText = info?.params?.length ? `Параметры: ${info.params.join(', ')}. Формат: key=значение, через запятую` : 'Аргументы: key=значение, через запятую (обычно не нужны)'
      const args = el('input', 'ck-input ck-action-args')
      args.type = 'text'
      args.value = argsToText(action.args)
      args.placeholder = paramsText
      args.spellcheck = false
      args.addEventListener('change', () => {
        const parsed = parseArgsText(args.value)
        if (Object.keys(parsed).length === 0) delete action.args
        else action.args = parsed
        save()
      })
      row.append(args)
    } else {
      const seconds = el('input', 'ck-input ck-number ck-action-seconds')
      seconds.type = 'number'
      seconds.min = '1'
      seconds.max = '60'
      seconds.step = '1'
      seconds.placeholder = 'сек'
      seconds.value = action.seconds ? String(action.seconds) : ''
      seconds.title = 'Сколько секунд показывать анимацию (необязательно)'
      seconds.addEventListener('change', () => {
        const n = Number(seconds.value)
        if (Number.isFinite(n) && n > 0) action.seconds = Math.min(60, n)
        else delete action.seconds
        save()
      })
      const wrap = el('label', 'ck-action-field short')
      wrap.append(el('span', 'ck-action-label', 'Секунд'), seconds)
      row.append(wrap)
    }
    return row
  }

  /* кнопки добавления правил */
  const addRow = el('div', 'ck-add-row')
  const addClick = el('button', 'ck-add primary', '＋ Правило на клики')
  addClick.type = 'button'
  addClick.addEventListener('click', () => {
    const taken = new Set(
      rules.filter((r) => r.trigger.kind === 'clicks' && r.trigger.mods.length === 0).map((r) => (r.trigger as ClickTriggerClicks).count)
    )
    let count = 1
    while (count < MAX_CLICKS && taken.has(count)) count++
    const ability = catalog.abilities.find((a) => a.name === 'open_dialog') ?? catalog.abilities[0]
    rules.push({
      id: makeClickRuleId(),
      enabled: true,
      trigger: { kind: 'clicks', count, mods: [] },
      actions: [ability ? { type: 'ability', name: ability.name } : { type: 'animation', name: 'happy' }]
    })
    save()
    renderRules()
  })
  const addHotkey = el('button', 'ck-add', '＋ Правило на горячую клавишу')
  addHotkey.type = 'button'
  addHotkey.addEventListener('click', () => {
    const ability = catalog.abilities.find((a) => a.name === 'open_dialog') ?? catalog.abilities[0]
    rules.push({
      id: makeClickRuleId(),
      enabled: true,
      trigger: { kind: 'hotkey', accelerator: '' },
      actions: [ability ? { type: 'ability', name: ability.name } : { type: 'animation', name: 'happy' }]
    })
    save()
    renderRules()
  })
  addRow.append(addClick, addHotkey)
  card.append(addRow)

  renderRules()
  // каталог действий приходит из main: там же действия плагинов
  void window.deepe
    .clicksCatalog()
    .then((list) => {
      catalog = list && Array.isArray(list.abilities) && Array.isArray(list.animations) ? list : EMPTY_CATALOG
      renderRules()
    })
    .catch(() => {
      /* остаётся пустой каталог: уже сохранённые действия не потеряются */
    })

  return card
}

export const CLICKS_SETTINGS_CSS = `
/* «Расширенные возможности» → «Настройка кликов» */
.clicks-settings { display: flex; flex-direction: column; gap: 10px; }
.ck-tabs { display: flex; gap: 4px; padding: 4px; border-radius: 12px; background: rgba(var(--tint), 0.07); border: 1px solid var(--line-faint); align-self: flex-start; }
.ck-tab { height: 30px; padding: 0 14px; border: none; border-radius: 9px; background: transparent; color: var(--text-2); font-size: calc(12px * var(--font-scale, 1)); font-weight: 600; cursor: pointer; }
.ck-tab.active { color: var(--text-hi); background: var(--accent-grad); color: var(--on-accent); box-shadow: 0 3px 10px rgba(74, 141, 255, 0.35); }
.ck-card { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: 14px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--shadow-sm); }
.ck-card-title { font-size: calc(12.5px * var(--font-scale, 1)); font-weight: 650; color: var(--text-hi); }
.ck-field { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 5px 0; cursor: default; }
.ck-field-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ck-field-label { font-size: calc(12px * var(--font-scale, 1)); color: var(--text); }
.ck-field-hint { font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); line-height: 1.3; }
.ck-input { max-width: 100%; background: var(--field); border: 1px solid var(--line-strong); border-radius: 9px; padding: 5px 9px; color: var(--text); font: inherit; font-size: calc(11.5px * var(--font-scale, 1)); outline: none; transition: border-color 0.12s ease, box-shadow 0.12s ease; }
.ck-input:focus { border-color: rgba(var(--tint-strong), 0.75); box-shadow: 0 0 0 2px var(--focus); }
.ck-number { width: 84px; text-align: center; }
.ck-toggle { display: flex; align-items: center; gap: 10px; padding: 5px 0; cursor: pointer; }
.ck-toggle input { appearance: none; -webkit-appearance: none; width: 34px; height: 19px; flex: 0 0 auto; border-radius: 999px; background: rgba(var(--tint), 0.2); border: 1px solid var(--line-strong); position: relative; cursor: pointer; transition: background 0.15s ease, border-color 0.15s ease; }
.ck-toggle input::after { content: ''; position: absolute; left: 2px; top: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3); transition: transform 0.15s ease; }
.ck-toggle input:checked { background: var(--accent-grad); border-color: transparent; }
.ck-toggle input:checked::after { transform: translateX(15px); }

.ck-rules-head { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.ck-rules-count { font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); }
.ck-rules { display: flex; flex-direction: column; gap: 10px; }
.ck-rule { display: flex; flex-direction: column; gap: 10px; padding: 11px 12px 12px; border-radius: 14px; background: linear-gradient(165deg, rgba(var(--tint), 0.09), rgba(var(--tint), 0.04)); border: 1px solid var(--line); box-shadow: var(--shadow-sm); transition: opacity 0.15s ease, border-color 0.15s ease; }
.ck-rule:hover { border-color: rgba(var(--tint), 0.32); }
.ck-rule.off { opacity: 0.55; }
.ck-rule-head { display: flex; align-items: center; gap: 8px; }
.ck-rule-badge { width: 26px; height: 26px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 9px; background: var(--surface-active); font-size: 13px; }
.ck-rule-badge.hotkey { background: rgba(245, 180, 84, 0.18); }
.ck-rule-title { font-size: calc(12.5px * var(--font-scale, 1)); font-weight: 650; color: var(--text-hi); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ck-spacer { flex: 1 1 auto; }
.ck-rule-enabled { display: inline-flex; align-items: center; cursor: pointer; }
.ck-rule-enabled input { position: absolute; opacity: 0; pointer-events: none; }
.ck-switch { width: 32px; height: 18px; border-radius: 999px; background: rgba(var(--tint), 0.2); border: 1px solid var(--line-strong); position: relative; transition: background 0.15s ease, border-color 0.15s ease; }
.ck-switch::after { content: ''; position: absolute; left: 2px; top: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3); transition: transform 0.15s ease; }
.ck-rule-enabled input:checked + .ck-switch { background: var(--accent-grad); border-color: transparent; }
.ck-rule-enabled input:checked + .ck-switch::after { transform: translateX(14px); }
.ck-rule-enabled input:focus-visible + .ck-switch { box-shadow: 0 0 0 2px var(--focus); }
.ck-icon-btn { width: 26px; height: 26px; flex: 0 0 auto; display: inline-grid; place-items: center; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--text-2); font-size: 13px; line-height: 1; cursor: pointer; transition: background 0.12s ease, color 0.12s ease; }
.ck-icon-btn:hover:not(:disabled) { background: var(--surface-hover); color: var(--text-hi); }
.ck-icon-btn.danger:hover:not(:disabled) { background: rgba(var(--bad), 0.16); color: var(--bad-text); }
.ck-icon-btn:disabled { opacity: 0.3; cursor: default; }

.ck-trigger { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 10px; border-radius: 11px; background: rgba(var(--well), 0.35); border: 1px solid var(--line-faint); }
.ck-trigger-label { font-size: calc(11px * var(--font-scale, 1)); color: var(--text-2); }
.ck-mods { display: inline-flex; gap: 4px; }
.ck-mod-chip { height: 25px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--line-strong); background: transparent; color: var(--text-2); font-size: calc(10.5px * var(--font-scale, 1)); font-weight: 650; cursor: pointer; transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease; }
.ck-mod-chip:hover { background: var(--surface-hover); color: var(--text-hi); }
.ck-mod-chip[aria-pressed='true'] { background: var(--accent-grad); color: var(--on-accent); border-color: transparent; box-shadow: 0 2px 8px rgba(74, 141, 255, 0.35); }
.ck-hotkey-input { width: 170px; font-family: var(--mono); }
.ck-btn { height: 28px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--line-strong); background: var(--surface-2); color: var(--text); font-size: calc(11px * var(--font-scale, 1)); font-weight: 550; cursor: pointer; transition: background 0.12s ease; }
.ck-btn:hover { background: var(--surface-hover); }
.ck-btn.active { background: var(--accent-grad); color: var(--on-accent); border-color: transparent; }

.ck-chain { display: flex; flex-direction: column; gap: 7px; }
.ck-chain-title { font-size: calc(10.5px * var(--font-scale, 1)); font-weight: 650; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.ck-action { display: flex; flex-direction: column; gap: 6px; padding: 8px 9px; border-radius: 11px; background: rgba(var(--tint), 0.06); border: 1px solid var(--line-faint); }
.ck-action-top { display: flex; align-items: flex-end; gap: 6px; flex-wrap: wrap; }
.ck-action-step { width: 21px; height: 21px; flex: 0 0 auto; margin-bottom: 5px; display: grid; place-items: center; border-radius: 50%; background: var(--accent-grad); color: var(--on-accent); font-size: calc(10px * var(--font-scale, 1)); font-weight: 700; }
.ck-action-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ck-action-field.grow { flex: 1 1 150px; }
.ck-action-field.short { max-width: 90px; }
.ck-action-label { font-size: calc(9.5px * var(--font-scale, 1)); color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.ck-action-kind { min-width: 110px; }
.ck-action-name { width: 100%; }
.ck-action-tools { display: inline-flex; gap: 1px; margin-bottom: 2px; }
.ck-action-args { width: 100%; font-family: var(--mono); font-size: calc(10.5px * var(--font-scale, 1)); }
.ck-action-seconds { width: 78px; }

.ck-add { height: 30px; padding: 0 12px; border-radius: 9px; border: 1px dashed var(--line-strong); background: transparent; color: var(--text-2); font-size: calc(11.5px * var(--font-scale, 1)); font-weight: 550; cursor: pointer; transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease; }
.ck-add:hover { background: var(--surface-hover); color: var(--text-hi); border-color: rgba(var(--tint), 0.5); }
.ck-add.primary { border-style: solid; background: var(--surface-2); color: var(--text); }
.ck-add.primary:hover { background: var(--surface-active); }
.ck-add-action { align-self: flex-start; }
.ck-add-row { display: flex; flex-wrap: wrap; gap: 8px; }
.ck-empty { display: flex; flex-direction: column; gap: 3px; padding: 16px 14px; border-radius: 14px; border: 1px dashed var(--line-strong); background: rgba(var(--tint), 0.03); text-align: center; }
.ck-empty-title { font-size: calc(12px * var(--font-scale, 1)); font-weight: 650; color: var(--text-hi); }
.ck-empty-text { font-size: calc(11px * var(--font-scale, 1)); color: var(--muted); line-height: 1.4; }

:root[data-theme='light'] .ck-tab.active { box-shadow: var(--shadow-sm); }
:root[data-theme='light'] .ck-rule { background: var(--surface); }
`
