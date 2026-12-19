import { allFields, fieldByKey, SCHEMA, type FieldDef } from './schema'
import { clampSpan, parseSpan, secondsText, writeSpan } from './duration'

/**
 * Возможности Дипи: всё, что она умеет делать с собой и с приложением.
 *
 * Каждая возможность описана здесь один раз. Из этого списка собираются:
 * - инструмент app_control для модели (действия, параметры, описание);
 * - быстрые команды из чата без модели (поле phrases);
 * - пункты меню в трее (поле tray).
 * Обработчики подключает main (implementAbilities в main/index.ts): им нужны окна Electron. Здесь только описания и проверка аргументов, поэтому файл читают и main, и окна (подписи действий в чате).
 *
 * Уровни доступа:
 * - free: модель вызывает сразу;
 * - confirm: модель вызывает только после «Разрешить» в чате (как опасные инструменты);
 * - guarded: защитные настройки (командная строка, папки, подтверждения, лимиты, хоткеи, характер):
 *   красная карточка, спрашивает даже при «Не спрашивать», и запрещено в чате, где Дипи уже
 *   читала сайты, файлы или вывод команд (main/chat.ts → externalSources);
 * - API-ключ и адрес API модели недоступны совсем.
 *
 * Новая возможность = одна запись в ABILITIES + обработчик в implementAbilities (main/index.ts).
 * Новая настройка доступна модели, только если в схеме у поля стоит agent: 'ask' | 'guarded'.
 */

export type Tier = 'free' | 'confirm' | 'guarded'
export type Source = 'user' | 'agent' | 'tray'
export type Args = Record<string, unknown>

export interface ParamDef {
  type: 'string' | 'number' | 'boolean'
  description: string
  enum?: string[]
  minimum?: number
  maximum?: number
}

/** Куда идти или переместиться. */
export const TARGETS = [
  'left',
  'right',
  'left-edge',
  'right-edge',
  'center',
  'bottom-left',
  'bottom-right',
  'top-left',
  'top-right',
  'cursor',
  'home',
  'random',
  'point'
] as const
export type Target = (typeof TARGETS)[number]

export const PACES = ['walk', 'run'] as const
export type Pace = (typeof PACES)[number]

/** Настройки, которые модель может менять сама (поле agent в схеме). */
export function agentSettings(): FieldDef[] {
  return allFields().filter((f) => f.agent === 'ask' || f.agent === 'guarded')
}

export const DURATIONS = ['permanent', 'task', 'minutes', 'restart'] as const

/** Разделы для app_control. У «Погружения» отдельное хранилище, его полей нет в SCHEMA. */
export const SETTINGS_SECTIONS = [...SCHEMA.map(({ id, title }) => ({ id, title })), { id: 'immersion', title: 'Погружение' }]

/**
 * Параметры общие для всех действий: одно имя всегда значит одно и то же.
 * Так модель видит плоский список полей, а не вложенные схемы для каждого действия.
 */
export const PARAMS: Record<string, ParamDef> = {
  to: {
    type: 'string',
    enum: [...TARGETS],
    description:
      'walk/move: куда. left/right — на несколько шагов, left-edge/right-edge — к краю экрана, углы и center, cursor — к курсору мыши, home — на обычное место (правый нижний угол), random — куда-нибудь рядом, point — в точку x, y последнего снимка экрана (центром модельки)'
  },
  pace: { type: 'string', enum: [...PACES], description: 'walk: walk — шагом, run — бегом' },
  which: {
    type: 'string',
    enum: ['dialog', 'panel', 'all'],
    description: 'close_windows: dialog — маленький диалог, panel — большое окно, all — оба (по умолчанию)'
  },
  x: { type: 'number', description: 'walk/move с to=point: X точки в пикселях последнего снимка screen_capture' },
  y: { type: 'number', description: 'walk/move с to=point: Y точки в пикселях последнего снимка screen_capture' },
  minutes: {
    type: 'number',
    minimum: 1,
    maximum: 480,
    description: 'hide: через сколько минут вернуться (без него — пока не позовут); set_setting с duration=minutes: на сколько минут'
  },
  display: { type: 'number', minimum: 1, maximum: 8, description: 'move: номер монитора, 1 — основной' },
  section: {
    type: 'string',
    enum: SETTINGS_SECTIONS.map((s) => s.id),
    description: 'get_settings, open_settings: раздел настроек'
  },
  brief: { type: 'boolean', description: 'get_settings, status: false — полный ответ с пояснениями и вариантами (по умолчанию при включённой «Экономии» кратко)' },
  key: {
    type: 'string',
    description: 'set_setting, undo_settings: ключ настройки. Текущие значения и допустимые варианты — get_settings'
  },
  value: {
    type: 'string',
    description: 'set_setting: новое значение строкой. Для чисел можно «+0.1» или «-0.1» относительно текущего'
  },
  duration: {
    type: 'string',
    enum: [...DURATIONS],
    description:
      'set_setting: на сколько предлагаешь изменить. permanent — навсегда, task — до конца этой задачи, minutes — на minutes минут, restart — до перезапуска. Окончательно выбирает пользователь в карточке'
  },
  reason: { type: 'string', description: 'set_setting: зачем меняешь, одной фразой; пользователь увидит её в карточке' },
  tour: {
    type: 'string',
    enum: ['simple', 'full', 'setup'],
    description: 'tutorial: simple: подсказки по кнопкам (около минуты), full: обучение с заданиями (около 5 минут), setup: окно быстрой настройки'
  }
}

export interface Phrase {
  /** Совпадение с уже нормализованным текстом (нижний регистр, ё → е, без обращения и «пожалуйста»). */
  re: RegExp
  args?: (m: RegExpMatchArray) => Args
}

export interface AbilityDef {
  name: string
  group: 'presence' | 'windows' | 'motion' | 'settings' | 'chat' | 'info' | 'system' | 'pilot'
  /** Подпись в меню и в подтверждении: «Спрятаться». */
  title: string
  /** Для модели: что делает и когда звать. Пусто — действие не видно модели (только быстрые команды и трей). */
  description: string
  tier: Tier | ((args: Args) => Tier)
  params?: Array<keyof typeof PARAMS>
  phrases?: Phrase[]
  /** Пункт меню «Дипи» в трее с этими аргументами. */
  tray?: Args
  /** Текст вопроса «Разрешить …?» для уровня confirm. */
  confirmText?: (args: Args) => string
}

/* ------------------------------ разбор фраз ------------------------------ */

const NUM_WORDS: Record<string, number> = {
  одну: 1, одна: 1, один: 1, минуту: 1, две: 2, два: 2, пару: 2, три: 3, четыре: 4, пять: 5, десять: 10, пятнадцать: 15, двадцать: 20, тридцать: 30, сорок: 40
}

/** «10 минут», «полчаса», «час», «2 часа», «пару минут» → минуты. */
export function parseMinutes(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const text = raw.trim()
  if (/^полчаса$/.test(text)) return 30
  if (/^часок$|^час$/.test(text)) return 60
  const m = text.match(/^(\d+|[а-я]+)?\s*(минут[уы]?|мин|час(?:а|ов)?|ч)?$/)
  if (!m) return undefined
  const count = m[1] ? (/^\d+$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]]) : 1
  if (!count) return undefined
  const hours = m[2] ? /^ч/.test(m[2]) : false
  if (!m[2] && !/^\d+$/.test(m[1] ?? '') && m[1] !== 'минуту') return undefined
  return hours ? count * 60 : count
}

const DIRECTIONS: Record<string, Target> = {
  влево: 'left', налево: 'left', вправо: 'right', направо: 'right',
  сюда: 'cursor', 'ко мне': 'cursor', 'к курсору': 'cursor', 'к мышке': 'cursor',
  'в центр': 'center', 'на середину': 'center', 'в середину': 'center', 'в центр экрана': 'center',
  'на место': 'home', домой: 'home', 'на свое место': 'home', 'обратно': 'home',
  'к левому краю': 'left-edge', 'к правому краю': 'right-edge',
  'в левый угол': 'bottom-left', 'в правый угол': 'bottom-right',
  'в левый нижний угол': 'bottom-left', 'в правый нижний угол': 'bottom-right',
  'в левый верхний угол': 'top-left', 'в правый верхний угол': 'top-right'
}

const DIRECTION_RE = Object.keys(DIRECTIONS)
  .sort((a, b) => b.length - a.length)
  .map((d) => d.replace(/ /g, '\\s+'))
  .join('|')

const ORDINAL: Record<string, number> = { первый: 1, основной: 1, главный: 1, второй: 2, другой: 2, третий: 3, четвертый: 4 }

function paceOf(verb: string): Pace {
  return /бег|беж/.test(verb) ? 'run' : 'walk'
}

/* ------------------------------ список возможностей ------------------------------ */

export const ABILITIES: AbilityDef[] = [
  {
    name: 'hide',
    group: 'presence',
    title: 'Спрятаться',
    description: 'Спрятаться с экрана сразу (окно персонажа исчезает). С minutes вернётся сама через столько минут. «Спрячься», «исчезни на 10 минут».',
    tier: 'free',
    params: ['minutes'],
    tray: {},
    phrases: [
      {
        re: /^(?:спрячься|прячься|скройся|исчезни|пропади|уйди с экрана|спрячься с экрана)(?:\s+(?:на|минут на)\s+(.+?))?$/,
        args: (m) => {
          const minutes = parseMinutes(m[1])
          return minutes ? { minutes } : {}
        }
      }
    ]
  },
  {
    name: 'show',
    group: 'presence',
    title: 'Показаться',
    description: 'Появиться на экране и проснуться.',
    tier: 'free',
    phrases: [{ re: /^(?:покажись|появись|вылезай|выходи|вернись|возвращайся)$/ }]
  },
  {
    name: 'sleep',
    group: 'presence',
    title: 'Уснуть',
    description: 'Лечь спать на месте: персонаж спит на экране, через несколько минут прячется.',
    tier: 'free',
    tray: {},
    phrases: [{ re: /^(?:усни|засни|спи|спать|иди спать|ложись(?: спать)?|отдохни|поспи|sleep)$/ }]
  },
  {
    name: 'wake',
    group: 'presence',
    title: 'Проснуться',
    description: 'Проснуться.',
    tier: 'free',
    phrases: [{ re: /^(?:проснись|вставай|встань|просыпайся|wake(?: up)?)$/ }]
  },
  {
    name: 'walk',
    group: 'motion',
    title: 'Пройтись',
    description:
      'Пойти или побежать по экрану: окно персонажа перемещается с анимацией ходьбы. «Иди сюда» → to=cursor, «пробегись» → to=random, pace=run, «иди в левый угол» → to=bottom-left. ' +
      'Как часто и далеко гулять самой, скорость и выключатель ходьбы — настройки walk.*.',
    tier: 'free',
    params: ['to', 'pace', 'x', 'y'],
    tray: { to: 'random', pace: 'walk' },
    phrases: [
      { re: /^(?:погуляй|прогуляйся|походи|пройдись|гуляй|прогулка|walk)$/, args: () => ({ to: 'random', pace: 'walk' }) },
      { re: /^(?:побегай|пробегись|бегай|пробежись|run)$/, args: () => ({ to: 'random', pace: 'run' }) },
      {
        re: new RegExp(`^(иди|пойди|подойди|сходи|пройди(?:сь)?|отойди|шагай|двигайся|беги|побеги|подбеги|сбегай|прибеги|пробегись)\\s+(${DIRECTION_RE})$`),
        args: (m) => ({ to: DIRECTIONS[m[2].replace(/\s+/g, ' ')], pace: paceOf(m[1]) })
      }
    ]
  },
  {
    name: 'stop_walk',
    group: 'motion',
    title: 'Остановиться',
    description: 'Остановиться, если идёт или бежит.',
    tier: 'free',
    phrases: [{ re: /^(?:стой|остановись|замри|хватит ходить|хватит бегать|стоять)$/ }]
  },
  {
    name: 'move',
    group: 'motion',
    title: 'Переместиться',
    description: 'Мгновенно переместиться: в угол или центр экрана (to) или на другой монитор (display).',
    tier: 'free',
    params: ['to', 'display', 'x', 'y'],
    phrases: [
      {
        re: /^(?:переместись|перейди|перепрыгни|телепортируйся|переберись|прыгни)\s+(?:на|в)\s+(\d|[а-я]+)\s+(?:монитор|экран|дисплей)$/,
        args: (m) => ({ display: /^\d$/.test(m[1]) ? Number(m[1]) : (ORDINAL[m[1]] ?? 2) })
      },
      {
        re: new RegExp(`^(?:переместись|телепортируйся|перепрыгни|прыгни)\\s+(${DIRECTION_RE})$`),
        args: (m) => ({ to: DIRECTIONS[m[1].replace(/\s+/g, ' ')] })
      }
    ]
  },
  {
    name: 'open_settings',
    group: 'windows',
    title: 'Настройки',
    description: 'Открыть настройки Deepe, можно сразу нужный раздел (section).',
    tier: 'free',
    params: ['section']
  },
  {
    name: 'tutorial',
    group: 'windows',
    title: 'Обучение',
    description:
      'Показать обучение по Deepe или окно быстрой настройки (tour). Простое обучение подсвечивает кнопки по шагам, полное даёт задания: клик, вопрос, снимок, файл, плагины. ' +
      'Когда пользователь спрашивает, как тобой пользоваться, предложи обучение.',
    tier: 'free',
    params: ['tour'],
    phrases: [
      { re: /^(?:обучение|простое обучение|покажи обучение|начни обучение|пройти обучение|пройдем обучение)$/, args: () => ({ tour: 'simple' }) },
      { re: /^(?:полное обучение|покажи полное обучение|обучение с заданиями)$/, args: () => ({ tour: 'full' }) },
      { re: /^(?:быстрая настройка|мастер настройки|настрой себя|первая настройка)$/, args: () => ({ tour: 'setup' }) }
    ]
  },
  { name: 'open_stats', group: 'windows', title: 'Статистика', description: 'Открыть статистику расходов.', tier: 'free' },
  { name: 'open_mini', group: 'windows', title: 'Строка быстрого вопроса', description: 'Открыть строку быстрого вопроса рядом с персонажем.', tier: 'free' },
  { name: 'close_mini', group: 'windows', title: 'Закрыть строку быстрого вопроса', description: 'Закрыть строку быстрого вопроса, если она открыта.', tier: 'free' },
  { name: 'toggle_mini', group: 'windows', title: 'Строка быстрого вопроса: открыть или закрыть', description: 'Открыть строку быстрого вопроса, а если она открыта — закрыть.', tier: 'free' },
  { name: 'open_dialog', group: 'windows', title: 'Маленькое окно чата', description: 'Открыть маленькое окно чата рядом с персонажем.', tier: 'free' },
  { name: 'close_dialog', group: 'windows', title: 'Закрыть маленькое окно чата', description: 'Закрыть маленькое окно чата, если оно открыто.', tier: 'free' },
  { name: 'toggle_dialog', group: 'windows', title: 'Маленькое окно чата: открыть или закрыть', description: 'Открыть маленькое окно чата, а если оно открыто — закрыть.', tier: 'free' },
  { name: 'open_chat', group: 'windows', title: 'Большое окно у Дипи', description: 'Открыть большое окно чата с вкладками в окне у Дипи.', tier: 'free' },
  { name: 'close_chat', group: 'windows', title: 'Закрыть большое окно', description: 'Закрыть большое окно чата: у Дипи или окно приложения.', tier: 'free' },
  { name: 'toggle_chat', group: 'windows', title: 'Большое окно: открыть или закрыть', description: 'Открыть большое окно у Дипи, а если оно открыто — закрыть.', tier: 'free' },
  { name: 'open_app', group: 'windows', title: 'Окно приложения', description: 'Открыть большое окно чата как окно приложения (на весь экран).', tier: 'free' },
  { name: 'close_app', group: 'windows', title: 'Закрыть окно приложения', description: 'Закрыть большое окно чата: окно приложения или окно у Дипи.', tier: 'free' },
  { name: 'toggle_app', group: 'windows', title: 'Окно приложения: открыть или закрыть', description: 'Открыть окно приложения, а если оно открыто — закрыть.', tier: 'free' },
  {
    name: 'close_windows',
    group: 'windows',
    title: 'Закрыть окна',
    description:
      'Закрыть свои окна: маленький диалог, большое окно или оба (which). Персонаж остаётся. Закрытые во время задачи окна откроются снова, когда задача закончится.',
    tier: 'free',
    params: ['which'],
    phrases: [{ re: /^(?:закрой|убери|спрячь)\s+(?:все\s+)?(?:окна|панель|диалог|чат)$/ }]
  },
  {
    name: 'set_setting',
    group: 'settings',
    title: 'Изменить настройку',
    description:
      'Изменить любую свою настройку (внешний вид, прогулки, модель, память, интерфейс, а также защитные: командная строка, папки, подтверждения, лимиты, хоткеи, характер). ' +
      'Каждое изменение пользователь разрешает в карточке и выбирает: навсегда или на время. Предложи duration и объясни reason. ' +
      'Защитные настройки спросят красной карточкой и запрещены в чате, где ты читала сайты, файлы или вывод команд. API-ключ и адрес API тебе недоступны.',
    tier: (args) => (fieldByKey(String(args.key ?? ''))?.agent === 'guarded' ? 'guarded' : 'confirm'),
    params: ['key', 'value', 'duration', 'minutes', 'reason'],
    phrases: [
      { re: /^(?:стань|будь)\s+(?:побольше|больше|крупнее)$|^увеличься$|^подрасти$/, args: () => ({ key: 'character.scale', value: '+0.15' }) },
      { re: /^(?:стань|будь)\s+(?:поменьше|меньше|мельче)$|^уменьшись$/, args: () => ({ key: 'character.scale', value: '-0.15' }) },
      { re: /^(?:включи|сделай)\s+(?:светлую|светлая)\s+тему$|^светлая тема$/, args: () => ({ key: 'ui.theme', value: 'light' }) },
      { re: /^(?:включи|сделай)\s+(?:темную|темная)\s+тему$|^темная тема$/, args: () => ({ key: 'ui.theme', value: 'dark' }) },
      { re: /^(?:не гуляй(?: сама)?|хватит гулять|перестань гулять|не ходи сама|стой на месте|сиди на месте)$/, args: () => ({ key: 'walk.wander', value: 'false' }) },
      { re: /^(?:гуляй сама|гулять сама|ходи сама|ходить сама|гуляй когда хочешь)$/, args: () => ({ key: 'walk.wander', value: 'true' }) }
    ]
  },
  {
    name: 'get_settings',
    group: 'settings',
    title: 'Мои настройки',
    description:
      'Посмотреть все свои настройки: текущие значения и допустимые варианты, можно один раздел (section). Там же режим «Погружение» (section=immersion: тумблер, профили, участники, роли, пределы) и лимиты трат (section=limits). Что меняет только пользователь, помечено. Перед set_setting, если не уверена в ключе или значении. При включённой «Экономии» по умолчанию отвечает кратко (ключ = значение), полный ответ — brief: false.',
    tier: 'free',
    params: ['section', 'brief']
  },
  {
    name: 'undo_settings',
    group: 'settings',
    title: 'Вернуть настройки как было',
    description: 'Вернуть настройки, которые ты меняла, как было до тебя: все или одну (key). «Верни как было», «отмени изменения».',
    tier: 'free',
    params: ['key'],
    tray: {},
    phrases: [
      {
        re: /^(?:верни|вернуть|отмени|откати)(?:\s+(?:все|всё))?\s+(?:(?:мои|свои|твои)\s+)?(?:настройки|изменения(?:\s+настроек)?|как было|обратно)(?:\s+как было)?$/
      }
    ]
  },
  {
    name: 'settings_history',
    group: 'settings',
    title: 'Что я меняла',
    description: 'Список твоих изменений настроек: что, когда, на сколько, вернуто ли.',
    tier: 'free'
  },
  {
    name: 'new_chat',
    group: 'chat',
    title: 'Новый чат',
    description: 'Начать новый чат. Сработает после этого ответа: сначала договори.',
    tier: 'free',
    tray: {},
    phrases: [{ re: /^(?:(?:открой|создай|начни|начать|давай)\s+)?нов(?:ый|ую)\s+(?:чат|диалог|беседу)$|^начнем (?:с начала|сначала)$|^давай с чистого листа$/ }]
  },
  {
    name: 'status',
    group: 'info',
    title: 'Состояние',
    description: 'Узнать своё состояние: версия, монитор и место на экране, баланс DeepSeek, траты за сегодня и месяц, лимиты, обновления, размер памяти. При включённой «Экономии» по умолчанию кратко; полный ответ — brief: false.',
    tier: 'free',
    params: ['brief'],
    phrases: [{ re: /^(?:статус|твой статус|состояние|status)$/ }]
  },
  { name: 'version', group: 'info', title: 'Версия', description: '', tier: 'free', phrases: [{ re: /^(?:версия|version)$/ }] },
  {
    name: 'check_update',
    group: 'system',
    title: 'Проверить обновления',
    description: 'Проверить, вышла ли новая версия Deepe.',
    tier: 'free',
    tray: {},
    phrases: [{ re: /^(?:проверь|проверить|поищи)\s+обновлени[яе]$/ }]
  },
  {
    name: 'install_update',
    group: 'system',
    title: 'Установить обновление',
    description: 'Установить скачанное обновление: приложение перезапустится.',
    tier: 'confirm',
    confirmText: () => 'Разрешить: установить обновление и перезапустить Deepe?'
  },
  {
    name: 'restart',
    group: 'system',
    title: 'Перезапуститься',
    description: 'Перезапустить приложение Deepe.',
    tier: 'confirm',
    confirmText: () => 'Разрешить: перезапустить Deepe?'
  },
  {
    name: 'quit',
    group: 'system',
    title: 'Выйти',
    description: 'Закрыть приложение Deepe полностью. Только по прямой просьбе пользователя.',
    tier: 'confirm',
    confirmText: () => 'Разрешить: закрыть Deepe полностью?'
  },
  {
    name: 'pilot_start',
    group: 'pilot',
    title: 'Управление ПК',
    description: 'Включить режим управления компьютером: ввод пользователя блокируется, TAB возвращает управление. Обычно не нужно: ui_* включают его сами.',
    tier: 'confirm',
    confirmText: () => 'Разрешить управление компьютером? Мышь и клавиатура будут заблокированы, TAB вернёт управление.',
    phrases: [{ re: /^(?:включи|включить|возьми|взять|активируй|начни)\s.{0,24}(?:управлен|пилот|pilot)/ }]
  },
  {
    name: 'pilot_stop',
    group: 'pilot',
    title: 'Вернуть управление',
    description: 'Выключить режим управления компьютером и вернуть мышь и клавиатуру пользователю.',
    tier: 'free',
    phrases: [{ re: /^(?:выключи|выключить|верни|вернуть|отпусти|заверши|останови|стоп)\s.{0,24}(?:управлен|пилот|pilot)|^отпусти$/ }]
  }
]

/** Действия плагинов (host.app.register): видны модели и быстрым командам наравне со встроенными. */
const pluginAbilities: AbilityDef[] = []

export function registerPluginAbility(def: AbilityDef): boolean {
  if (abilityByName(def.name)) return false
  pluginAbilities.push(def)
  return true
}

export function unregisterPluginAbility(name: string): void {
  const i = pluginAbilities.findIndex((a) => a.name === name)
  if (i < 0) return
  pluginAbilities.splice(i, 1)
  handlers.delete(name)
}

function allAbilities(): AbilityDef[] {
  return [...ABILITIES, ...pluginAbilities]
}

/** Действия, видимые модели. */
export function agentAbilities(): AbilityDef[] {
  return allAbilities().filter((a) => a.description)
}

/** Все возможности для выбора в «Расширенных возможностях»: встроенные и плагинов. */
export interface AbilityInfo {
  name: string
  title: string
  group: AbilityDef['group']
  /** true — действие добавил плагин */
  plugin: boolean
  params: string[]
}

export function listAbilities(): AbilityInfo[] {
  return allAbilities().map((a) => ({
    name: a.name,
    title: a.title,
    group: a.group,
    plugin: pluginAbilities.includes(a),
    params: a.params ?? []
  }))
}

export function abilityByName(name: string): AbilityDef | undefined {
  return allAbilities().find((a) => a.name === name)
}

export function tierOf(name: string, args: Args = {}): Tier | null {
  const def = abilityByName(name)
  if (!def) return null
  return typeof def.tier === 'function' ? def.tier(args) : def.tier
}

/* ------------------------------ быстрые команды ------------------------------ */

export interface AbilityCall {
  name: string
  args: Args
}

/** Ищет возможность по фразе. text уже нормализован (см. parseAppCommand). */
export function matchAbility(text: string): AbilityCall | null {
  for (const def of allAbilities()) {
    for (const phrase of def.phrases ?? []) {
      const m = text.match(phrase.re)
      if (m) return { name: def.name, args: phrase.args ? phrase.args(m) : {} }
    }
  }
  return null
}

/* ------------------------------ схема для модели ------------------------------ */

/** Кто меняет настройку: три пометки для get_settings и системной инструкции. */
export function accessMark(f: FieldDef): string {
  if (f.agent === 'ask') return 'меняешь сама через карточку'
  if (f.agent === 'guarded') return 'защитная: меняешь через карточку, но не после чтения внешнего текста в этом чате'
  return 'только пользователь'
}

/**
 * Строка для get_settings: ключ, подпись, допустимые значения (у вариантов с подписями), пояснение и кто меняет.
 * «ключ (подпись): варианты; пояснение; кто меняет».
 */
export function settingLine(f: FieldDef): string {
  let range = ''
  if (f.type === 'boolean') range = 'true|false'
  else if (f.type === 'select') range = (f.options ?? []).map((o) => (o.label && o.label !== o.value ? `${o.value} («${o.label}»)` : o.value)).join(' | ')
  else if (f.type === 'color') range = '#RRGGBB'
  else if (f.type === 'number' || f.type === 'range') range = `${f.min ?? ''}…${f.max ?? ''}${f.unit ? ` ${f.unit}` : ''}`
  else if (f.type === 'duration') {
    range = `время от ${secondsText(f.min ?? 1)} до ${secondsText(f.max ?? 86400)} словами («30 с», «2 мин»)${f.range ? ' или диапазон («30 с…1 мин»)' : ''}${f.zeroLabel ? `, «${f.zeroLabel}»` : ''}`
  }
  else range = 'текст'
  const help = f.help ? `; ${f.help}` : ''
  return `${f.key} (${f.label}): ${range}${help}; ${accessMark(f)}`
}

/**
 * Оглавление настроек для системной инструкции: разделы с числом настроек и то, что меняет только пользователь.
 * Около 300 токенов; подробности (значения, варианты, пояснения) отдаёт get_settings.
 */
export function settingsIndex(): string {
  const sections = SCHEMA.map((sec) => `${sec.title} (${sec.id}, ${sec.fields.length})`).join('; ')
  const userOnly = allFields()
    .filter((f) => !f.agent)
    .map((f) => f.label)
    .join(', ')
  return (
    `Разделы твоих настроек: ${sections}; «Погружение» (immersion): профили, участники, пределы. ` +
    `Только пользователь меняет: ${userOnly}, а также лимиты трат, если на них стоит пароль. Остальное ты меняешь через карточку подтверждения (set_setting); защитные настройки нельзя менять после чтения внешнего текста в этом чате.`
  )
}

function usedParams(): string[] {
  const used = new Set<string>()
  for (const a of agentAbilities()) for (const p of a.params ?? []) used.add(p)
  return Object.keys(PARAMS).filter((p) => used.has(p))
}

/** JSON-схема параметров инструмента app_control. */
export function appControlParameters(): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    action: { type: 'string', enum: agentAbilities().map((a) => a.name), description: 'Что сделать' }
  }
  for (const p of usedParams()) {
    const def = PARAMS[p]
    const schema: Record<string, unknown> = { type: def.type, description: def.description }
    if (def.enum) schema.enum = def.enum
    if (p === 'key') schema.enum = agentSettings().map((f) => f.key)
    if (typeof def.minimum === 'number') schema.minimum = def.minimum
    if (typeof def.maximum === 'number') schema.maximum = def.maximum
    properties[p] = schema
  }
  return { type: 'object', properties, required: ['action'], additionalProperties: false }
}

/** «agent.*, limits.*, hotkeys.*, model.systemPrompt…»: раздел целиком, если защищён весь. */
function guardedSummary(): string {
  const out: string[] = []
  for (const sec of SCHEMA) {
    const guarded = sec.fields.filter((f) => f.agent === 'guarded')
    if (guarded.length === 0) continue
    if (guarded.length === sec.fields.length) out.push(`${sec.id}.*`)
    else out.push(...guarded.map((f) => f.key))
  }
  return out.join(', ')
}

/** Описание инструмента app_control: список действий и доступных настроек. */
export function appControlDescription(): string {
  const lines = agentAbilities().map((a) => {
    const params = a.params?.length ? `(${a.params.join(', ')})` : ''
    const confirm = tierOf(a.name) !== 'free' ? ' [спросит разрешение у пользователя]' : ''
    return `- ${a.name}${params}: ${a.description}${confirm}`
  })
  return [
    'Управление собой и приложением Deepe: где ты на экране, ходьба, сон, окна, свои настройки, состояние, обновления. ' +
      'Используй его, когда просят что-то сделать с тобой или с Deepe; не используй для этого shell_run.',
    ...lines,
    `Разделы настроек: ${SETTINGS_SECTIONS.map((sec) => `${sec.id} (${sec.title})`).join(', ')}. Защитные: ${guardedSummary()}.`
  ].join('\n')
}

/* ------------------------------ выполнение ------------------------------ */

export type AbilityHandler = (args: Args, source: Source) => string | Promise<string>

const handlers = new Map<string, AbilityHandler>()

/** main подключает обработчики. Возвращает имена возможностей без обработчика (для лога при запуске). */
export function implementAbilities(map: Record<string, AbilityHandler>): string[] {
  for (const [name, fn] of Object.entries(map)) handlers.set(name, fn)
  return ABILITIES.filter((a) => !handlers.has(a.name)).map((a) => a.name)
}

/** Подключить обработчик действия плагина (host.app.register). */
export function setAbilityHandler(name: string, handler: AbilityHandler): void {
  handlers.set(String(name), handler)
}

function checkParam(name: string, value: unknown): string | null {
  const def = PARAMS[name]
  if (!def || value === undefined || value === null || value === '') return null
  if (def.type === 'number') {
    const n = Number(value)
    if (!Number.isFinite(n)) return `${name}: нужно число`
    if (typeof def.minimum === 'number' && n < def.minimum) return `${name}: не меньше ${def.minimum}`
    if (typeof def.maximum === 'number' && n > def.maximum) return `${name}: не больше ${def.maximum}`
  } else if (def.enum && !def.enum.includes(String(value))) {
    return `${name}: одно из ${def.enum.join(', ')}`
  } else if (def.type === 'boolean' && typeof value !== 'boolean' && value !== 'true' && value !== 'false' && value !== 1 && value !== 0) {
    return `${name}: true или false`
  }
  return null
}

/** Аргументы только из списка параметров возможности, числа приведены к числам, флаги — к true/false. */
export function cleanArgs(def: AbilityDef, raw: Args): { args: Args; error?: string } {
  const args: Args = {}
  for (const p of def.params ?? []) {
    const value = raw[p]
    const error = checkParam(p, value)
    if (error) return { args, error }
    if (value === undefined || value === null || value === '') continue
    args[p] = PARAMS[p].type === 'number' ? Number(value) : PARAMS[p].type === 'boolean' ? value === true || value === 'true' || value === 1 : value
  }
  return { args }
}

export async function runAbility(name: string, rawArgs: Args, source: Source): Promise<string> {
  const def = abilityByName(name)
  if (!def) return `Не знаю такого действия: ${name}. Доступные: ${agentAbilities().map((a) => a.name).join(', ')}.`
  if (source === 'agent' && !def.description) return `Действие ${name} доступно только пользователю.`
  const { args, error } = cleanArgs(def, rawArgs)
  if (error) return `Неверный параметр: ${error}.`
  const handler = handlers.get(name)
  if (!handler) return `Действие «${def.title}» пока не подключено.`
  try {
    return await handler(args, source)
  } catch (err) {
    return `Не получилось: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** Разбор аргументов app_control из вызова модели. */
export function parseToolArgs(raw: string): { action: string; args: Args } {
  try {
    const parsed = raw.trim() ? (JSON.parse(raw) as unknown) : {}
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const { action, ...args } = parsed as Args
      return { action: String(action ?? ''), args }
    }
  } catch {
    /* ниже */
  }
  return { action: '', args: {} }
}

/** Уровень вызова app_control: free — сразу, confirm — карточка, guarded — красная карточка всегда. */
export function appControlTier(rawArgs: string): Tier | null {
  const { action, args } = parseToolArgs(rawArgs)
  return tierOf(action, args)
}

/** Вызов app_control требует подтверждения пользователя. */
export function appControlNeedsConfirm(rawArgs: string): boolean {
  const tier = appControlTier(rawArgs)
  return tier === 'confirm' || tier === 'guarded'
}

/** Текст вопроса для карточки подтверждения. */
export function appControlConfirmText(rawArgs: string): string | undefined {
  const { action, args } = parseToolArgs(rawArgs)
  const def = abilityByName(action)
  if (!def) return undefined
  if (def.confirmText) return def.confirmText(args)
  if (def.name === 'set_setting') {
    const field = fieldByKey(String(args.key ?? ''))
    return `Разрешить: изменить настройку «${field?.label ?? String(args.key)}» на «${String(args.value ?? '')}»?`
  }
  return `Разрешить: ${def.title.toLowerCase()}?`
}

/** Пункты меню «Дипи» в трее. */
export function trayAbilities(): Array<{ name: string; title: string; args: Args }> {
  return ABILITIES.filter((a) => a.tray).map((a) => ({ name: a.name, title: a.title, args: a.tray ?? {} }))
}

/** Значение для set_setting: строка модели → значение нужного типа. Ошибка — строка с объяснением. */
export function settingValue(field: FieldDef, raw: unknown, current: unknown): { value?: string | number | boolean; error?: string } {
  const text = String(raw ?? '').trim()
  switch (field.type) {
    case 'boolean': {
      if (typeof raw === 'boolean') return { value: raw }
      if (/^(true|1|да|вкл|включи(ть)?|on|yes)$/i.test(text)) return { value: true }
      if (/^(false|0|нет|выкл|выключи(ть)?|off|no)$/i.test(text)) return { value: false }
      return { error: 'нужно true или false' }
    }
    case 'number':
    case 'range': {
      const relative = /^[+-]/.test(text) && typeof current === 'number'
      let n = Number(text.replace(',', '.').replace(/%$/, ''))
      if (!Number.isFinite(n)) return { error: 'нужно число' }
      // множитель (×) в процентах: «120%» это 1.2, а не 120
      if (field.unit === '×' && /%$/.test(text)) n /= 100
      if (relative) n = Number(current) + n
      const step = field.step ?? 0
      if (step > 0) n = Math.round(n / step) * step
      n = Number(n.toFixed(4))
      if (typeof field.min === 'number' && n < field.min) n = field.min
      if (typeof field.max === 'number' && n > field.max) n = field.max
      return { value: n }
    }
    case 'duration': {
      // «30 с», «2 мин», «30 с…1 мин», «никогда»; число без единицы — секунды
      const span = parseSpan(text)
      if (!span) return { error: 'нужно время: «30 с», «2 мин», «1 ч» или диапазон «30 с…1 мин»' }
      if (span.max === 0 && !field.zeroLabel) return { error: 'время должно быть больше нуля' }
      if (span.min !== span.max && !field.range) return { error: 'здесь только точное время, без диапазона' }
      return { value: writeSpan(clampSpan(span, field.min ?? 1, field.max ?? 86400, Boolean(field.zeroLabel))) }
    }
    case 'select': {
      const option = field.options?.find((o) => o.value === text || o.label.toLowerCase() === text.toLowerCase())
      return option ? { value: option.value } : { error: `одно из: ${(field.options ?? []).map((o) => o.value).join(', ')}` }
    }
    case 'color': {
      const hex = text.startsWith('#') ? text : `#${text}`
      return /^#[0-9a-fA-F]{6}$/.test(hex) ? { value: hex.toUpperCase() } : { error: 'нужен цвет #RRGGBB' }
    }
    default: {
      if (!text && field.type !== 'textarea') return { error: 'пустое значение' }
      return { value: text.slice(0, field.type === 'textarea' ? 4000 : 200) }
    }
  }
}
