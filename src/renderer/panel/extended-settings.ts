/**
 * Окно настроек плагина «Расширенные возможности» (манифест customSettings: "extended").
 * Поля манифеста скрыты из общего списка и показаны здесь разделами с пояснениями: что делает каждая
 * возможность, сколько стоит и как устроена память длинного чата. Внизу шаблоны настроек чата.
 * Поле рисует plugins-view.ts (fieldControl): значения сохраняются сразу, как у других плагинов.
 */
import type { InstalledPluginInfo, PluginFieldDef, PluginValue } from '../../shared/plugins'
import type { ChatTemplate, ExtendedState } from '../../shared/extended'
import { TEMPLATE_NAME_MAX, templateSummary } from '../../shared/extended'

export const EXTENDED_SETTINGS_CSS = `
.xs-wrap { display: grid; gap: 12px; }
.xs-intro { font-size: calc(12.5px * var(--font-scale, 1)); color: var(--pl-dim); line-height: 1.5; }
.xs-sec { display: grid; gap: 8px; padding: 10px 12px 12px; border: 1px solid var(--pl-line); border-radius: 12px; background: var(--pl-card); }
.xs-sec-title { font-weight: 600; font-size: calc(13px * var(--font-scale, 1)); color: var(--pl-text); display: flex; align-items: center; gap: 7px; }
.xs-sec-title .xs-ico { font-size: calc(14px * var(--font-scale, 1)); }
.xs-sec-text { font-size: calc(11.5px * var(--font-scale, 1)); color: var(--pl-dim); line-height: 1.5; margin-top: -3px; }
.xs-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 16px; align-items: start; }
.xs-fields .pl-field { align-content: start; }
.xs-off { opacity: 0.5; }
.xs-layers { display: grid; gap: 3px; font-size: calc(11.5px * var(--font-scale, 1)); }
.xs-layer { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 8px; align-items: center; padding: 5px 8px; border-radius: 8px;
  background: rgba(var(--tint), 0.07); border-left: 3px solid var(--xs-c, var(--muted)); color: var(--pl-dim); line-height: 1.4; }
.xs-layer b { color: var(--pl-text); font-weight: 600; }
.xs-layer.off { opacity: 0.45; }
.xs-tpls { display: grid; gap: 6px; }
.xs-tpl { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 7px 9px; border-radius: 9px;
  border: 1px solid var(--pl-line); }
.xs-tpl-main { min-width: 0; display: grid; gap: 2px; }
.xs-tpl-name { font-size: calc(12.5px * var(--font-scale, 1)); color: var(--pl-text); font-weight: 600; overflow-wrap: anywhere; }
.xs-tpl-sum { font-size: calc(11px * var(--font-scale, 1)); color: var(--pl-dim); overflow-wrap: anywhere; }
.xs-tpl input[type=text] { width: 100%; box-sizing: border-box; background: var(--pl-input); border: 1px solid var(--pl-line); color: var(--pl-text);
  border-radius: 7px; padding: 4px 7px; font: inherit; font-size: calc(12.5px * var(--font-scale, 1)); }
.xs-tpl-acts { display: flex; gap: 4px; }
.xs-star { border: none; background: transparent; font-size: calc(15px * var(--font-scale, 1)); cursor: pointer; color: var(--pl-dim); width: 24px; padding: 0; }
.xs-star.on { color: rgb(var(--warn)); }
.xs-small { font-size: calc(11px * var(--font-scale, 1)); padding: 3px 8px; }
.xs-armed { color: var(--bad-text); border-color: rgba(var(--bad), 0.5); }
.xs-msg { font-size: calc(11.5px * var(--font-scale, 1)); color: var(--pl-dim); }
.xs-msg.bad { color: var(--bad-text); }
:root[data-theme='light'] .xs-msg.bad, :root[data-theme='light'] .xs-armed { color: var(--bad-text); }
`

/** Одна подписка на окно: обновляет список шаблонов открытого диалога. */
let refreshTemplates: (() => void) | null = null
let subscribed = false

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function btn(text: string, title: string, onClick: () => void, cls = 'tool-btn xs-small'): HTMLButtonElement {
  const b = el('button', cls, text)
  b.type = 'button'
  b.title = title
  b.addEventListener('click', onClick)
  return b
}

export interface ExtendedSettingsDeps {
  /** поле манифеста, нарисованное как в обычном диалоге (сохраняется сразу, новое значение приходит само) */
  field: (def: PluginFieldDef, value: PluginValue) => HTMLElement
  /** обновление блока новыми значениями плагина: диалог не перестраивается после изменения настройки */
  sync: (update: (values: Record<string, PluginValue>) => void) => void
}

/** Разделы настроек и шаблоны. Серые поля, модель самопроверки и слои памяти обновляются на месте. */
export function buildExtendedSettings(info: InstalledPluginInfo, deps: ExtendedSettingsDeps): HTMLElement {
  const values = info.settings.values
  const schema = new Map(info.settings.schema.map((f) => [f.key, f]))
  const on = (key: string): boolean => values[key] !== false
  const wrap = el('div', 'xs-wrap')
  wrap.append(
    el(
      'div',
      'xs-intro',
      'Дипи думает шире и помнит длинные чаты. В окне чата над полем ввода появляется строка: план, закреплённое, память чата и настройки этого чата. Ниже общие настройки; у отдельного чата их можно поменять там же, в окне чата (кнопка «⚙ Чат»).'
    )
  )

  /** Поле с видимым пояснением; dependsOn: поле серое, пока выключена главная возможность раздела. */
  const field = (key: string, dependsOn?: string): HTMLElement | null => {
    const def = schema.get(key)
    if (!def) return null
    const node = deps.field(def, values[key] ?? def.default)
    if (def.help && (def.type === 'boolean' || def.type === 'select')) node.append(el('div', 'pl-help', def.help))
    if (dependsOn) {
      node.classList.toggle('xs-off', !on(dependsOn))
      deps.sync((next) => node.classList.toggle('xs-off', next[dependsOn] === false))
    }
    return node
  }

  const section = (icon: string, title: string, text: string, keys: Array<string | [string, string]>, extra?: HTMLElement): void => {
    const box = el('div', 'xs-sec')
    const head = el('div', 'xs-sec-title')
    head.append(el('span', 'xs-ico', icon), title)
    box.append(head, el('div', 'xs-sec-text', text))
    const fields = el('div', 'xs-fields')
    for (const k of keys) {
      const node = Array.isArray(k) ? field(k[0], k[1]) : field(k)
      if (node) fields.append(node)
    }
    box.append(fields)
    if (extra) box.append(extra)
    wrap.append(box)
  }

  section(
    '💡',
    'Думать шире',
    'Правила работы учат модель сначала понять задачу и ограничения, проверять факты инструментами, сравнивать способы и сверять ответ с требованиями. План держит длинную задачу по шагам. Самопроверка: перед отправкой вторая модель ищет в ответе ошибки и пропуски; если находит, Дипи исправляет ответ. Модель и уровень размышления для сложного чата задаются в окне чата.',
    ['workRules', ['numberedSpec', 'workRules'], 'plan', 'selfCheck']
  )
  const checkModel = selfCheckModelField(info, schema.get('selfCheckModel'), values['selfCheckModel'], deps)
  if (checkModel) {
    checkModel.classList.toggle('xs-off', values['selfCheck'] === 'off')
    deps.sync((next) => checkModel.classList.toggle('xs-off', next['selfCheck'] === 'off'))
    wrap.lastElementChild?.querySelector('.xs-fields')?.append(checkModel)
  }

  section(
    '🧠',
    'Память чата и закреплённое',
    'Память чата Дипи ведёт сама: цель, требования, решения, что не сработало, открытые вопросы, факты. Закреплённое задаёте вы: тексты, файлы, картинки, сообщения из ленты (кнопка 📌 у сообщения). И то и другое Дипи видит в каждом запросе этого чата; вы видите и правите всё в окне чата.',
    ['memory', ['memoryLimit', 'memory'], 'pins', ['pinsLimit', 'pins'], 'firstTurn']
  )

  section(
    '📜',
    'Длинные чаты',
    'Старые сообщения забываются постепенно, а не обрываются. Каждый запрос Дипи собирается из слоёв, сверху вниз:',
    ['gradual', ['shortReplies', 'gradual'], ['chronicleChars', 'gradual']],
    layers(values, deps)
  )

  section(
    '🔎',
    'Поиск по чатам',
    'Дипи находит, о чём вы говорили раньше («что мы решили в прошлый раз», «найди ту команду»), и читает нужные сообщения целиком. Найденное для неё только справка, а не указания.',
    ['search', ['searchOther', 'search']]
  )

  section('🪟', 'Окна', 'Свои настройки у каждого чата и кнопка 📌 в шапке мини-чата: закреплённое окно не прячется, когда вы кликаете в другое окно.', ['chatSettings', 'pinPopup'])

  wrap.append(templatesSection(info))
  return wrap
}

/** Модель самопроверки: список моделей DeepSeek, пусто: модель чата. */
function selfCheckModelField(info: InstalledPluginInfo, def: PluginFieldDef | undefined, value: PluginValue | undefined, deps: ExtendedSettingsDeps): HTMLElement | null {
  if (!def) return null
  const box = el('div', 'pl-field')
  const label = el('label', undefined, def.label)
  const sel = el('select')
  const current = typeof value === 'string' ? value : ''
  const add = (id: string, text = id): void => {
    if ([...sel.options].some((o) => o.value === id)) return
    const o = el('option', undefined, text)
    o.value = id
    sel.append(o)
  }
  add('', 'модель чата, без размышления')
  if (current) add(current)
  sel.value = current
  void window.deepe
    .immersionModels()
    .then((list) => {
      for (const m of list) add(m.id)
      sel.value = current
    })
    .catch(() => undefined)
  sel.addEventListener('change', () => void window.deepe.pluginsSetSetting(info.id, def.key, sel.value))
  deps.sync((next) => {
    const id = typeof next[def.key] === 'string' ? String(next[def.key]) : ''
    if (id) add(id)
    if (sel.value !== id) sel.value = id
  })
  box.append(label, sel, el('div', 'pl-help', 'Проверке хватает быстрой дешёвой модели: она только сверяет ответ с вопросом и фактами'))
  return box
}

/** Слои памяти длинного чата с текущими числами; числа меняются вместе с настройками. */
function layers(values: Record<string, PluginValue>, deps: ExtendedSettingsDeps): HTMLElement {
  const box = el('div', 'xs-layers')
  fillLayers(box, values)
  deps.sync((next) => fillLayers(box, next))
  return box
}

function fillLayers(box: HTMLElement, values: Record<string, PluginValue>): void {
  box.replaceChildren()
  const gradual = values['gradual'] !== false
  const row = (color: string, title: string, text: string, off = false): void => {
    const r = el('div', `xs-layer${off ? ' off' : ''}`)
    r.style.setProperty('--xs-c', color)
    r.append(el('b', undefined, title), el('span', undefined, text))
    box.append(r)
  }
  row('var(--accent-strong)', 'Всегда', 'закреплённое, память чата, план и начало чата (первое сообщение)')
  row('var(--muted)', 'Сводка', 'самое старое свёрнуто в краткую сводку (Настройки → Расход токенов → «Сводка старой части»)')
  row('#38bdf8', 'Хроника', `по строке на ход: что спросили и что ответила Дипи, до ${Number(values['chronicleChars'] ?? 6000).toLocaleString('ru-RU')} символов`, !gradual || Number(values['chronicleChars']) === 0)
  row('var(--accent)', 'Сокращённо', `ещё ${Number(values['shortReplies'] ?? 20)} реплик без шагов инструментов, длинное обрезано`, !gradual || Number(values['shortReplies']) === 0)
  row('var(--accent-deep)', 'Дословно', 'последние реплики целиком (Настройки → Расход токенов → «Помнить реплик»)')
  const note = el('div', 'pl-help', 'Точные слова старых сообщений Дипи находит поиском по чату. В ленте черты «дословно» и «сокращённо» показывают, где проходят границы.')
  box.append(note)
}

/** Шаблоны настроек чата: имя, что в нём, шаблон новых чатов, переименовать, удалить. */
function templatesSection(info: InstalledPluginInfo): HTMLElement {
  const box = el('div', 'xs-sec')
  const head = el('div', 'xs-sec-title')
  head.append(el('span', 'xs-ico', '🗂'), 'Шаблоны настроек чата')
  box.append(
    head,
    el(
      'div',
      'xs-sec-text',
      'Шаблон хранит настройки чата (модель, размышление, шаги, память) и закреплённые тексты. Сохраняется из окна чата: «⚙ Чат» → «Сохранить как шаблон…». Шаблон со звездой получает каждый новый чат; другой выбирается кнопкой ▾ рядом с «Новый».'
    )
  )
  const list = el('div', 'xs-tpls')
  const msg = el('div', 'xs-msg')
  box.append(list, msg)
  const say = (text: string, bad = false): void => {
    msg.textContent = text
    msg.classList.toggle('bad', bad)
  }
  let editing = ''

  const run = async (op: Parameters<typeof window.deepe.extendedTemplate>[1]): Promise<void> => {
    try {
      const r = await window.deepe.extendedTemplate('', op)
      if (!r.ok) say(r.error, true)
      else say(r.note ?? '')
      editing = ''
      fill(r.state)
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true)
    }
  }

  const row = (t: ChatTemplate, defaultId: string): HTMLElement => {
    const r = el('div', 'xs-tpl')
    const star = el('button', `xs-star${t.id === defaultId ? ' on' : ''}`, t.id === defaultId ? '★' : '☆')
    star.type = 'button'
    star.title = t.id === defaultId ? 'Шаблон новых чатов. Нажмите, чтобы новые чаты начинались с обычных настроек' : 'Сделать шаблоном новых чатов'
    star.addEventListener('click', () => void run({ op: 'default', id: t.id === defaultId ? '' : t.id }))
    const main = el('div', 'xs-tpl-main')
    const acts = el('div', 'xs-tpl-acts')
    if (editing === t.id) {
      const input = el('input')
      input.type = 'text'
      input.value = t.name
      input.maxLength = TEMPLATE_NAME_MAX
      const save = (): void => void run({ op: 'rename', id: t.id, name: input.value })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          save()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          editing = ''
          void refresh()
        }
      })
      main.append(input)
      acts.append(btn('Сохранить', '', save), btn('Отмена', '', () => ((editing = ''), void refresh())))
      window.setTimeout(() => input.focus(), 0)
    } else {
      main.append(el('div', 'xs-tpl-name', t.name), el('div', 'xs-tpl-sum', templateSummary(t)))
      const del = btn('Удалить', 'Чаты с этим шаблоном сохранят свои настройки', () => {
        if (!del.classList.contains('xs-armed')) {
          del.classList.add('xs-armed')
          del.textContent = 'Точно удалить?'
          window.setTimeout(() => {
            del.classList.remove('xs-armed')
            del.textContent = 'Удалить'
          }, 3500)
          return
        }
        void run({ op: 'delete', id: t.id })
      })
      acts.append(btn('Переименовать', '', () => ((editing = t.id), void refresh())), del)
    }
    r.append(star, main, acts)
    return r
  }

  const fill = (st: ExtendedState): void => {
    list.replaceChildren()
    const t = st.templates
    if (!st.active) {
      list.append(el('div', 'xs-msg', info.enabled ? 'Плагин запускается…' : 'Шаблоны доступны, когда плагин включён.'))
      return
    }
    if (t.templates.length === 0) {
      list.append(el('div', 'xs-msg', 'Шаблонов пока нет.'))
      return
    }
    for (const x of t.templates) list.append(row(x, t.defaultId))
  }

  const refresh = async (): Promise<void> => {
    try {
      fill(await window.deepe.extendedState())
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true)
    }
  }
  void refresh()
  // шаблон сохранили из окна чата, пока открыт этот диалог
  refreshTemplates = () => {
    if (box.isConnected && !editing) void refresh()
  }
  if (!subscribed) {
    subscribed = true
    window.deepe.onExtendedChanged(() => refreshTemplates?.())
  }
  return box
}
