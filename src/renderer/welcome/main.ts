import type { SettingsBundle } from '../../shared/api'
import type { FieldDef } from '../../shared/schema'
import { API_KEYS_URL } from '../../shared/keys'
import {
  ACCENT_CHOICES,
  SLEEP_CHOICES,
  TEXT_SIZES,
  TOUR_TITLE,
  USER_NAME_MAX,
  WEEK_LIMITS,
  type TourMode,
  type WelcomeView
} from '../../shared/welcome'
import { scaleKeyFor } from '../../shared/layout'
import { TEXT_SCALE_KEY, TEXT_SCALE_MIN, textScale } from '../../shared/text-size'
import { OrbMascot } from '../chibi/orb'
import { applyTheme } from '../shared/ui'

/**
 * Окно «Знакомства» (src/main/welcome.ts). Два вида:
 * - мастер первого запуска: вступление, 8 шагов настройки и выбор обучения. Каждый выбор сразу пишется
 *   в настройки (settings:set), поэтому Дипи на экране меняется вместе с ним;
 * - карточка шага обучения: текст, ожидание действия (полное обучение) и кнопки. Высоту карточки окно
 *   сообщает main, тот ставит карточку рядом с окном шага.
 */

type Value = string | number | boolean

const app = document.getElementById('app') as HTMLDivElement
const assetBase = window.location.protocol === 'file:' ? 'deepe://mascot/' : '../mascot/'

let values: Record<string, Value> = {}
/** Поля схемы из настроек: умолчание характера и пределы размера. */
let fields: Record<string, FieldDef> = {}
let view: WelcomeView | null = null

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className, label)
  b.type = 'button'
  b.addEventListener('click', onClick)
  return b
}

function str(key: string, fallback = ''): string {
  const v = values[key]
  return v === undefined ? fallback : String(v)
}

function num(key: string, fallback: number): number {
  const v = Number(values[key])
  return Number.isFinite(v) ? v : fallback
}

function flag(key: string, fallback: boolean): boolean {
  const v = values[key]
  return typeof v === 'boolean' ? v : fallback
}

/** Выбор в мастере: экран перерисовывается сразу, настройка уходит в main следом. */
function choose(key: string, value: Value): void {
  void set(key, value)
  render()
}

/** Настройка сразу уходит в main; локальная копия меняется заранее, чтобы экран не ждал ответа. */
async function set(key: string, value: Value): Promise<void> {
  values[key] = value
  try {
    const bundle = await window.deepe.setSetting(key, value)
    values = { ...bundle.values }
  } catch (err) {
    console.error('[welcome] setting failed', key, err)
  }
}

/* ------------------------------ мастер ------------------------------ */

/** Шаги мастера между вступлением и выбором обучения. */
const STEPS = ['key', 'look', 'text', 'name', 'character', 'autonomy', 'spend', 'screen'] as const
type StepId = 'intro' | (typeof STEPS)[number] | 'finish'
const ORDER: readonly StepId[] = ['intro', ...STEPS, 'finish']

let step = 0
let tourChoice: TourMode | 'none' = 'simple'
let keyText = ''
let keyNote: { text: string; tone: '' | 'ok' | 'bad' } = { text: '', tone: '' }
let keyBusy = false
let userName = ''
let nameSent = ''
let customLimit = ''
/** Текст характера, пока поле открыто: пишется в настройки при уходе с шага. */
let characterText: string | null = null
let orb: OrbMascot | null = null

function dropOrb(): void {
  orb?.destroy()
  orb = null
}

/** Превью облика: моделька картинкой позы, сфера живым плеером. */
function preview(pose: string): HTMLDivElement {
  const box = el('div', 'preview')
  const accent = str('character.accentColor', '#C4B5FD')
  const scale = Math.min(1.8, Math.max(0.3, num(scaleKeyFor(values['character.form']), 1)))
  // масштаб в превью мягче настоящего: окно превью маленькое
  const shown = 0.75 + (scale - 0.5) * 0.3
  const aura = el('div', 'preview-aura')
  aura.style.background = accent
  box.append(aura)
  if (str('character.form', 'chibi') === 'orb') {
    const holder = el('div', 'preview-orb')
    holder.style.transform = `scale(${shown})`
    box.append(holder)
    // плеер создаётся после вставки в документ: ему нужен размер
    requestAnimationFrame(() => {
      dropOrb()
      if (!holder.isConnected) return
      orb = new OrbMascot(holder, { initialState: 'idle', autoIdle: true, accent })
      orb.play(pose === 'greet' ? 'greet' : 'idle')
    })
  } else {
    const img = el('img', 'preview-img')
    img.src = `${assetBase}poses/${pose}.webp`
    img.alt = ''
    img.style.transform = `scale(${shown})`
    box.append(img)
  }
  return box
}

function choice(title: string, hint: string, active: boolean, onPick: () => void, emoji = ''): HTMLButtonElement {
  const b = el('button', active ? 'choice active' : 'choice')
  b.type = 'button'
  if (emoji) b.append(el('span', 'emoji', emoji))
  b.append(el('span', 'title', title))
  if (hint) b.append(el('span', 'hint', hint))
  b.addEventListener('click', onPick)
  return b
}

function pills<T extends string>(items: ReadonlyArray<{ value: T; label: string }>, current: string, onPick: (v: T) => void): HTMLDivElement {
  const row = el('div', 'pills')
  for (const item of items) {
    const b = button(item.label, item.value === current ? 'pill active' : 'pill', () => onPick(item.value))
    row.append(b)
  }
  return row
}

function toggle(label: string, hint: string, key: string, fallback: boolean): HTMLLabelElement {
  const row = el('label', 'toggle-row')
  const text = el('span', 'text', label)
  if (hint) text.append(el('span', 'hint', hint))
  const box = el('input')
  box.type = 'checkbox'
  box.checked = flag(key, fallback)
  box.addEventListener('change', () => void set(key, box.checked))
  row.append(text, box)
  return row
}

function label(text: string): HTMLLabelElement {
  return el('label', 'field-label', text)
}

function stepIntro(body: HTMLElement): void {
  const wrap = el('div', 'intro')
  wrap.append(preview('greet'))
  const text = el('div')
  text.append(el('h1', '', 'Привет! Я Дипи 👋'))
  text.append(el('p', 'lead', 'Настроим меня за пару минут: 8 коротких шагов. Любой шаг можно пропустить, всё меняется потом в настройках.'))
  const list = el('ul')
  for (const line of ['ключ DeepSeek, чтобы я могла отвечать', 'облик, размер текста, мой характер и как к тебе обращаться', 'самостоятельность и лимит расходов', 'а потом короткое обучение']) list.append(el('li', '', line))
  text.append(list)
  wrap.append(text)
  body.append(wrap)
}

async function checkKey(input: HTMLInputElement): Promise<void> {
  const key = input.value.trim()
  if (!key || keyBusy) return
  keyBusy = true
  keyNote = { text: 'Проверяю ключ…', tone: '' }
  render()
  try {
    const result = await window.deepe.welcomeKey(key)
    keyNote = { text: result.text, tone: result.ok ? 'ok' : 'bad' }
    if (result.saved) {
      keyText = ''
      if (view?.kind === 'setup') view = { ...view, hasKey: true }
    }
  } catch (err) {
    keyNote = { text: `Не вышло проверить: ${err instanceof Error ? err.message : String(err)}`, tone: 'bad' }
  } finally {
    keyBusy = false
    render()
  }
}

function stepKey(body: HTMLElement): void {
  const hasKey = view?.kind === 'setup' && view.hasKey
  body.append(el('h1', '', 'Ключ DeepSeek'))
  body.append(el('p', 'lead', 'Я думаю с помощью модели DeepSeek. Для этого нужен твой API-ключ: он хранится зашифрованным только на этом компьютере.'))
  const steps = el('div', 'note')
  const link = el('a', '', 'platform.deepseek.com/api_keys')
  link.href = '#'
  link.addEventListener('click', (e) => {
    e.preventDefault()
    window.deepe.openExternal(API_KEYS_URL)
  })
  steps.append('1. Открой ', link, ' и нажми «Create new API key». 2. Скопируй ключ (начинается с sk-) и вставь ниже. Баланс пополняется там же, вопрос обычно стоит меньше цента.')
  body.append(steps)
  body.append(label(hasKey ? 'Ключ сохранён. Можно вставить новый:' : 'API-ключ'))
  const row = el('div', 'row')
  const input = el('input', 'input')
  input.type = 'password'
  input.placeholder = 'sk-…'
  input.value = keyText
  input.autocomplete = 'off'
  input.spellcheck = false
  input.addEventListener('input', () => {
    keyText = input.value
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void checkKey(input)
  })
  const check = button(keyBusy ? 'Проверяю…' : 'Проверить', 'btn primary', () => void checkKey(input))
  check.disabled = keyBusy
  row.append(input, check)
  body.append(row)
  if (keyNote.text) body.append(el('p', `note ${keyNote.tone}`, keyNote.text))
  if (!hasKey) body.append(el('p', 'note', 'Нет ключа под рукой? Нажми «Дальше»: я попрошу его в чате после настройки.'))
  requestAnimationFrame(() => input.focus())
}

function stepLook(body: HTMLElement): void {
  body.append(el('h1', '', 'Облик'))
  body.append(el('p', 'lead', 'Как я буду выглядеть на экране. Изменения видно сразу.'))
  const wrap = el('div', 'look')
  wrap.append(preview('idle'))
  const side = el('div')
  const forms = el('div', 'choices two')
  const form = str('character.form', 'chibi')
  forms.append(
    choice('Дипи', 'Аниме-девочка с эмоциями и позами', form === 'chibi', () => choose('character.form', 'chibi')),
    choice('Сфера', 'Светящийся шар без модельки', form === 'orb', () => choose('character.form', 'orb'))
  )
  side.append(forms)
  // у сферы свой размер, он бывает меньше модельки
  const sizeKey = scaleKeyFor(form)
  const sizeName = form === 'orb' ? 'Размер сферы' : 'Размер'
  const sizeLabel = label(`${sizeName}: ${Math.round(num(sizeKey, 1) * 100)}%`)
  side.append(sizeLabel)
  const range = el('input')
  range.type = 'range'
  range.min = String(fields[sizeKey]?.min ?? 0.5)
  range.max = String(fields[sizeKey]?.max ?? 1.8)
  range.step = String(fields[sizeKey]?.step ?? 0.05)
  range.value = String(num(sizeKey, 1))
  range.addEventListener('input', () => {
    sizeLabel.textContent = `${sizeName}: ${Math.round(Number(range.value) * 100)}%`
  })
  range.addEventListener('change', () => choose(sizeKey, Number(range.value)))
  side.append(range)
  side.append(label('Цвет ауры и сферы'))
  const swatches = el('div', 'swatches')
  const accent = str('character.accentColor', '#C4B5FD').toUpperCase()
  for (const color of ACCENT_CHOICES) {
    const b = el('button', color === accent ? 'swatch active' : 'swatch')
    b.type = 'button'
    b.title = color
    b.style.background = color
    b.addEventListener('click', () => choose('character.accentColor', color))
    swatches.append(b)
  }
  side.append(swatches)
  wrap.append(side)
  body.append(wrap)
}

const TEXT_KEY = TEXT_SCALE_KEY

function stepText(body: HTMLElement): void {
  body.append(el('h1', '', 'Размер текста'))
  body.append(el('p', 'lead', 'Какими буквами писать в чате, настройках и меню. Это окно меняется сразу, чтобы было видно.'))
  const current = Number(values[TEXT_KEY] ?? 1)
  const shown = (v: number): string => `Размер: ×${v.toFixed(2)}`
  const pick = (scale: number): void => {
    choose(TEXT_KEY, scale)
    applyTheme(values, 'welcome')
  }
  body.append(pills(TEXT_SIZES, String(current), (v) => pick(Number(v))))
  const sizeLabel = label(shown(current))
  body.append(sizeLabel)
  // ниже 0.5 буквы не мельчают (итог не меньше 50%), поэтому здесь ползунок с 0.5
  const range = el('input')
  range.type = 'range'
  range.min = String(TEXT_SCALE_MIN)
  range.max = String(fields[TEXT_KEY]?.max ?? 2)
  range.step = String(fields[TEXT_KEY]?.step ?? 0.05)
  range.value = String(current)
  // пока ползунок тянут, меняются только буквы этого окна; в настройки уходит, когда отпустили
  range.addEventListener('input', () => {
    const v = Number(range.value)
    sizeLabel.textContent = shown(v)
    document.documentElement.style.setProperty('--font-scale', String(textScale({ ...values, [TEXT_KEY]: v }, 'welcome')))
  })
  range.addEventListener('change', () => pick(Number(range.value)))
  body.append(range)
  const sample = el('div', 'text-sample')
  sample.append(
    el('div', 'bubble mine', 'Дипи, что у меня на рабочем столе?'),
    el('div', 'bubble', 'Три папки и файл «отчёт.docx». Открыть его или разложить папки по местам?')
  )
  body.append(sample)
  body.append(el('p', 'note', 'Поменять позже: Настройки → Размер текста. Там общий множитель и свой размер у чата, настроек, статистики, плагинов и меню.'))
}

function stepName(body: HTMLElement): void {
  body.append(el('h1', '', 'Давай знакомиться'))
  body.append(el('p', 'lead', 'Как к тебе обращаться? Запомню это в памяти, её видно в Настройки → Память.'))
  body.append(label('Имя или как тебе удобно'))
  const input = el('input', 'input')
  input.maxLength = USER_NAME_MAX
  input.placeholder = 'Например: Саша'
  input.value = userName
  input.addEventListener('input', () => {
    userName = input.value
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go(step + 1)
  })
  body.append(input)
  body.append(label('На каком языке отвечать'))
  body.append(
    pills(
      [
        { value: 'ru', label: 'Русский' },
        { value: 'en', label: 'English' }
      ],
      str('ui.language', 'ru'),
      (v) => choose('ui.language', v)
    )
  )
  requestAnimationFrame(() => input.focus())
}

const CHARACTER_KEY = 'model.systemPrompt'

function stepCharacter(body: HTMLElement): void {
  body.append(el('h1', '', 'Мой характер'))
  body.append(el('p', 'lead', 'Это моя главная инструкция: кто я, каким тоном говорю и как отвечаю. Опиши своими словами, какой мне быть.'))
  const area = el('textarea', 'input character')
  area.rows = 7
  area.placeholder = 'Например: Ты Дипи, весёлая помощница. Объясняй простыми словами и шути к месту.'
  area.value = characterText ?? str(CHARACTER_KEY)
  area.addEventListener('input', () => {
    characterText = area.value
  })
  body.append(area)
  const row = el('div', 'row')
  const fallback = String(fields[CHARACTER_KEY]?.default ?? '')
  const reset = button('Вернуть стандартный', 'btn', () => {
    characterText = fallback
    area.value = fallback
    void set(CHARACTER_KEY, fallback)
  })
  reset.disabled = !fallback
  row.append(reset)
  body.append(row)
  body.append(el('p', 'note', 'Поменять позже: Настройки → Модель → «Характер». Умения, память и защитные настройки от характера не зависят.'))
  requestAnimationFrame(() => area.focus())
}

function stepAutonomy(body: HTMLElement): void {
  body.append(el('h1', '', 'Самостоятельность'))
  body.append(el('p', 'lead', 'Я умею читать файлы, запускать команды и управлять компьютером. Когда спрашивать разрешение?'))
  const current = str('agent.confirmations', 'dangerous')
  const list = el('div', 'choices')
  list.append(
    choice('Спрашивать всегда', 'Карточка с кнопками перед каждым действием с файлами, командами и мышью', current === 'always', () => choose('agent.confirmations', 'always'), '🛡️'),
    choice('Только опасное (рекомендуется)', 'Чтение и поиск без вопросов. Запись, удаление, команды и управление ПК с разрешения', current === 'dangerous', () => choose('agent.confirmations', 'dangerous'), '⚖️'),
    choice('Не спрашивать', 'Действую сама. Защитные настройки и папки всё равно ограничивают, что мне можно', current === 'never', () => choose('agent.confirmations', 'never'), '🚀')
  )
  body.append(list)
}

type SpendChoice = 'off' | 'custom' | `${number}`

function spendNow(): SpendChoice {
  if (!flag('limits.enabled', false) || !flag('limits.week.enabled', true)) return 'off'
  const usd = num('limits.week.usd', 1)
  return (WEEK_LIMITS as readonly number[]).includes(usd) ? (String(usd) as SpendChoice) : 'custom'
}

/** Недельный лимит: общий для обычного чата и «Погружения». Остальные лимиты мастер не включает. */
function setWeekLimit(usd: number | null, redraw = true): void {
  const patch: Array<[string, Value]> =
    usd === null
      ? [['limits.enabled', false]]
      : [['limits.chat.enabled', false], ['limits.week.enabled', true], ['limits.week.usd', usd], ['limits.enabled', true]]
  for (const [key, value] of patch) values[key] = value
  if (redraw) render()
  // по очереди: лимиты включаются последними, когда сумма уже стоит
  void (async () => {
    for (const [key, value] of patch) await set(key, value)
  })()
}

function stepSpend(body: HTMLElement): void {
  const locked = view?.kind === 'setup' && view.limitsLocked
  body.append(el('h1', '', 'Расходы'))
  body.append(el('p', 'lead', 'DeepSeek берёт плату за каждый ответ со счёта твоего ключа. Обычный вопрос стоит меньше цента. Лимит остановит меня, когда за неделю потрачено больше суммы.'))
  if (locked) {
    body.append(el('p', 'note bad', 'Лимиты закрыты паролем: поменять их можно в Настройки → Лимиты.'))
    return
  }
  const current = spendNow()
  const grid = el('div', 'choices two')
  grid.append(choice('Без лимита', 'Слежу за тратами только в статистике', current === 'off', () => setWeekLimit(null), '∞'))
  for (const usd of WEEK_LIMITS) {
    grid.append(choice(`$${usd} в неделю`, usd === 2 ? 'Хватает на сотни обычных вопросов' : 'С запасом на «Погружение» и длинные задачи', current === String(usd), () => setWeekLimit(usd), '💰'))
  }
  grid.append(
    choice('Своя сумма', 'Любая сумма в неделю', current === 'custom', () => {
      customLimit = customLimit || String(num('limits.week.usd', 1))
      setWeekLimit(Number(customLimit) || 1)
    }, '✏️')
  )
  body.append(grid)
  if (current === 'custom') {
    body.append(label('Сумма в неделю, $'))
    const input = el('input', 'input')
    input.type = 'number'
    input.min = '0.01'
    input.step = '0.5'
    input.value = customLimit || String(num('limits.week.usd', 1))
    input.addEventListener('change', () => {
      const usd = Math.max(0.01, Number(input.value) || 1)
      customLimit = String(usd)
      setWeekLimit(usd, false)
    })
    body.append(input)
  }
  body.append(el('p', 'note', 'Лимит обычного чата за несколько часов, лимит «Погружения» и пароль настраиваются в Настройки → Лимиты.'))
}

function stepScreen(body: HTMLElement): void {
  body.append(el('h1', '', 'На экране'))
  body.append(el('p', 'lead', 'Как я веду себя, пока ты занят своими делами.'))
  body.append(toggle('Гулять самой', 'Иногда прохаживаюсь вдоль экрана, когда ничего не делаю', 'walk.wander', true))
  body.append(toggle('Запускаться с Windows', 'Буду на месте сразу после включения компьютера', 'system.autostart', true))
  body.append(label('Засыпать без дела через'))
  body.append(pills(SLEEP_CHOICES, str('presence.sleepAfter', '420'), (v) => choose('presence.sleepAfter', v)))
  body.append(label('Тема окон'))
  body.append(
    pills(
      [
        { value: 'dark', label: 'Тёмная' },
        { value: 'light', label: 'Светлая' }
      ],
      str('ui.theme', 'dark'),
      (v) => void set('ui.theme', v).then(() => {
        applyTheme(values, 'welcome')
        render()
      })
    )
  )
}

function stepFinish(body: HTMLElement): void {
  body.append(el('h1', '', 'Готово! Покажу, что я умею?'))
  body.append(el('p', 'lead', 'Обучение идёт прямо в моих окнах: карточка рядом подсказывает, что нажать. Пройти его снова можно в Настройки → Система.'))
  const list = el('div', 'choices')
  list.append(
    choice('Простое обучение', 'Около минуты. Подсвечу главные кнопки, плагины и настройки, переход по «Дальше»', tourChoice === 'simple', () => {
      tourChoice = 'simple'
      render()
    }, '👀'),
    choice('Полное обучение', 'Около 5 минут. Задания: открыть чат, спросить, снять экран, бросить файл, найти плагины', tourChoice === 'full', () => {
      tourChoice = 'full'
      render()
    }, '🎯'),
    choice('Без обучения', 'Сразу к делу', tourChoice === 'none', () => {
      tourChoice = 'none'
      render()
    }, '⏭️')
  )
  body.append(list)
}

const RENDER: Record<StepId, (body: HTMLElement) => void> = {
  intro: stepIntro,
  key: stepKey,
  look: stepLook,
  text: stepText,
  name: stepName,
  character: stepCharacter,
  autonomy: stepAutonomy,
  spend: stepSpend,
  screen: stepScreen,
  finish: stepFinish
}

/** Уходим с шага: имя пишется в память один раз, когда поменялось; характер, если его правили. */
function leave(id: StepId): void {
  if (id === 'name' && userName.trim() !== nameSent) {
    nameSent = userName.trim()
    void window.deepe.welcomeName(nameSent)
  }
  if (id === 'character' && characterText !== null) {
    const text = characterText.trim()
    characterText = null
    // пустой характер не сохраняем: без него Дипи теряет имя и тон
    if (text && text !== str(CHARACTER_KEY).trim()) void set(CHARACTER_KEY, text)
  }
}

function go(next: number): void {
  leave(ORDER[step])
  step = Math.max(0, Math.min(ORDER.length - 1, next))
  render()
}

function finish(tour: TourMode | 'none'): void {
  leave(ORDER[step])
  dropOrb()
  window.deepe.welcomeFinish(tour)
}

function renderSetup(): void {
  dropOrb()
  const id = ORDER[step]
  const wizard = el('div', 'wizard')

  const bar = el('div', 'titlebar')
  bar.append(el('div', 'logo', 'D'), el('span', 'name', 'Знакомство с Дипи'))
  const index = STEPS.indexOf(id as (typeof STEPS)[number])
  bar.append(el('span', 'counter', index >= 0 ? `Шаг ${index + 1} из ${STEPS.length}` : ''))
  const close = button('✕', 'icon-btn', () => finish('none'))
  close.title = 'Пропустить настройку'
  bar.append(close)

  const progress = el('div', 'progress')
  const fill = el('div', 'progress-fill')
  fill.style.width = `${Math.round((step / (ORDER.length - 1)) * 100)}%`
  progress.append(fill)

  const body = el('div', 'body')
  RENDER[id](body)

  const foot = el('div', 'footer')
  if (id === 'intro') {
    foot.append(button('Пропустить настройку', 'btn link', () => finish('none')), el('span', 'spacer'), button('Начать', 'btn primary', () => go(1)))
  } else if (id === 'finish') {
    foot.append(button('Назад', 'btn', () => go(step - 1)), el('span', 'spacer'))
    foot.append(button(tourChoice === 'none' ? 'Готово' : 'Начать обучение', 'btn primary', () => finish(tourChoice)))
  } else {
    foot.append(button('Назад', 'btn', () => go(step - 1)), el('span', 'spacer'))
    const later = id === 'key' && !(view?.kind === 'setup' && view.hasKey)
    foot.append(button(later ? 'Позже' : 'Дальше', later ? 'btn' : 'btn primary', () => go(step + 1)))
  }

  wizard.append(bar, progress, body, foot)
  app.replaceChildren(wizard)
}

/* ------------------------------ карточка обучения ------------------------------ */

let sizeObserver: ResizeObserver | null = null

function renderCard(v: Extract<WelcomeView, { kind: 'tour' }>): void {
  document.body.classList.add('card-mode')
  const { step: s, mode, index, total, done, hasKey } = v
  const card = el('div', 'card')

  const head = el('div', 'card-head')
  head.append(el('span', 'dot'), el('span', '', `${TOUR_TITLE[mode]} · ${index + 1} из ${total}`))
  const close = button('✕', 'icon-btn', () => window.deepe.welcomeTour('end'))
  close.title = 'Закончить обучение'
  head.append(close)
  card.append(head)

  card.append(el('h2', '', s.title))
  card.append(el('div', 'text', s.text))

  const noKey = Boolean(s.needsKey && !hasKey)
  if (noKey) card.append(el('p', 'note bad', 'Без ключа DeepSeek я не отвечу: пропусти этот шаг. Ключ можно вставить в чат или в Настройки → Модель.'))

  const waiting = mode === 'full' && s.wait && !noKey
  if (waiting) {
    const wait = el('div', done ? 'wait done' : 'wait')
    wait.append(el('span', 'pulse'), el('span', '', done ? 'Получилось!' : `Жду: ${s.waitText ?? 'действие'}`))
    card.append(wait)
  }

  const foot = el('div', 'card-foot')
  if (s.action && !(s.action.run === 'ask-sample' && !hasKey)) {
    foot.append(button(s.action.label, 'btn', () => window.deepe.welcomeTour('action')))
  }
  foot.append(el('span', 'spacer'))
  if (index > 0) foot.append(button('Назад', 'btn link', () => window.deepe.welcomeTour('back')))
  const last = index >= total - 1
  const nextLabel = last ? 'Завершить' : waiting && !done ? 'Пропустить' : 'Дальше'
  const next = button(nextLabel, waiting && !done ? 'btn' : 'btn primary', () => window.deepe.welcomeTour(last ? 'end' : 'next'))
  foot.append(next)
  card.append(foot)

  const bar = el('div', 'steps-bar')
  for (let i = 0; i < total; i++) bar.append(el('span', i <= index ? 'on' : ''))
  card.append(bar)

  app.replaceChildren(card)
  if (!sizeObserver) {
    sizeObserver = new ResizeObserver(() => window.deepe.welcomeSize(Math.ceil(card.isConnected ? app.getBoundingClientRect().height : 0)))
    sizeObserver.observe(app)
  }
  window.deepe.welcomeSize(Math.ceil(app.getBoundingClientRect().height))
}

/* ------------------------------ запуск ------------------------------ */

function render(): void {
  if (!view) {
    app.replaceChildren()
    return
  }
  if (view.kind === 'setup') renderSetup()
  else renderCard(view)
}

function applyBundle(bundle: SettingsBundle): void {
  values = { ...bundle.values }
  fields = {}
  for (const section of bundle.sections) for (const field of section.fields) fields[field.key] = field
  applyTheme(values, 'welcome')
}

window.deepe.onSettings((bundle) => {
  applyBundle(bundle)
  // мастер не перерисовывается на каждую настройку: поле ввода потеряло бы фокус
  if (view?.kind === 'tour') render()
})

window.deepe.onWelcomeView((next) => {
  const firstSetup = next?.kind === 'setup' && view?.kind !== 'setup'
  view = next
  if (firstSetup && next?.kind === 'setup') userName = nameSent = next.userName
  render()
})

void Promise.all([window.deepe.getSettings(), window.deepe.welcomeGet()]).then(([bundle, initial]) => {
  applyBundle(bundle)
  if (!view) {
    view = initial
    if (initial?.kind === 'setup') userName = nameSent = initial.userName
  }
  render()
})
