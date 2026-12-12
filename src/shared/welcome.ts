/**
 * «Знакомство»: быстрая настройка при первом запуске и обучение по приложению (простое и полное).
 *
 * Модуль без Electron: шаги и роли общие для main (src/main/welcome.ts), окна знакомства
 * (src/renderer/welcome) и системной инструкции (src/main/chat.ts).
 */

/* ------------------------------ роль Дипи ------------------------------ */

export const ROLE_IDS = ['universal', 'study', 'code', 'office', 'creative', 'friend', 'custom'] as const
export type RoleId = (typeof ROLE_IDS)[number]

export interface RoleDef {
  id: RoleId
  emoji: string
  label: string
  /** одна строка для окна знакомства и подсказки в настройках */
  hint: string
  /** строка в системную инструкцию; у универсальной пусто, у своей берётся текст пользователя */
  prompt: string
}

export const ROLES: readonly RoleDef[] = [
  { id: 'universal', emoji: '✨', label: 'Универсальная помощница', hint: 'Помогает со всем понемногу', prompt: '' },
  {
    id: 'study',
    emoji: '📚',
    label: 'Учёба',
    hint: 'Объясняет по шагам и проверяет понимание',
    prompt:
      'Твоя основная роль: помощница в учёбе. Объясняй по шагам и простыми словами, приводи примеры, проверяй, понял ли пользователь. ' +
      'Готовое решение задания давай, только если пользователь прямо попросил; иначе подводи к ответу вопросами и подсказками.'
  },
  {
    id: 'code',
    emoji: '💻',
    label: 'Программирование',
    hint: 'Код, ошибки, терминал, точные команды',
    prompt:
      'Твоя основная роль: помощница программиста. Пиши рабочий код и точные команды, указывай пути, версии и язык. ' +
      'Ошибку разбирай по тексту и стеку: причина, исправление, как проверить.'
  },
  {
    id: 'office',
    emoji: '📄',
    label: 'Документы и офис',
    hint: 'Письма, таблицы, Word, Excel, пересказы',
    prompt:
      'Твоя основная роль: помощница в офисной работе. Письма, документы Word, таблицы Excel, формулы, пересказы и выжимки. ' +
      'Пиши деловым языком, когда пользователь не просит иначе, и давай текст, готовый к вставке.'
  },
  {
    id: 'creative',
    emoji: '🎨',
    label: 'Творчество',
    hint: 'Идеи, тексты, названия',
    prompt:
      'Твоя основная роль: творческая помощница. Предлагай несколько непохожих вариантов идей, текстов и названий, ' +
      'объясняй, чем они отличаются, и развивай тот, что понравился пользователю.'
  },
  {
    id: 'friend',
    emoji: '💬',
    label: 'Собеседник',
    hint: 'Тёплый неформальный тон',
    prompt:
      'Твоя основная роль: дружелюбный собеседник. Общайся тепло и неформально, интересуйся делами пользователя, задавай встречные вопросы. ' +
      'Если пользователь просит дело, делай его как обычно.'
  },
  { id: 'custom', emoji: '✏️', label: 'Свой вариант', hint: 'Своими словами, чем Дипи помогает', prompt: '' }
]

/** Самая длинная своя роль, символов: роль идёт в каждый запрос. */
export const ROLE_TEXT_MAX = 600

export function roleDef(id: string): RoleDef {
  return ROLES.find((r) => r.id === id) ?? ROLES[0]
}

/** Строка роли для системной инструкции. Пусто: универсальная роль или пустой свой вариант. */
export function rolePrompt(id: string, customText: string): string {
  const role = roleDef(id)
  if (role.id !== 'custom') return role.prompt
  const text = String(customText ?? '').replace(/\s+/g, ' ').trim().slice(0, ROLE_TEXT_MAX)
  return text ? `Твоя основная роль, как её описал пользователь: ${text}` : ''
}

/* ------------------------------ первый запуск ------------------------------ */

/**
 * Показывать ли знакомство при запуске. Только настоящий первый запуск: прежние пользователи
 * (есть ключ или уже видели просьбу ключа в чате) его не увидят.
 */
export function shouldShowWelcome(state: { onboarded?: boolean; keyGreeted?: boolean }, hasKey: boolean): boolean {
  return !state.onboarded && !state.keyGreeted && !hasKey
}

/** Начало факта памяти с именем пользователя из мастера: при повторной настройке факт заменяется. */
export const USER_NAME_FACT = 'Как обращаться к пользователю:'
/** Длина имени в мастере. */
export const USER_NAME_MAX = 60

/** Варианты недельного лимита в мастере, $. */
export const WEEK_LIMITS = [2, 5] as const

/** «Засыпать через» в мастере: значения presence.sleepAfter в секундах. */
export const SLEEP_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: '180', label: '3 мин' },
  { value: '420', label: '7 мин' },
  { value: '900', label: '15 мин' },
  { value: '1800', label: '30 мин' },
  { value: '3600', label: '1 ч' }
]

/** Цвета сферы и ауры в мастере. Первый совпадает со значением по умолчанию character.accentColor. */
export const ACCENT_CHOICES = ['#C4B5FD', '#A78BFA', '#818CF8', '#60A5FA', '#F0ABFC', '#5EEAD4'] as const

/** Готовый вопрос полного обучения: короткий ответ, меньше цента. */
export const SAMPLE_QUESTION = 'Расскажи в двух предложениях, что ты умеешь.'

/* ------------------------------ обучение ------------------------------ */

export type TourMode = 'simple' | 'full'
export type WelcomeMode = 'setup' | TourMode

/** Окно, в котором шаг подсвечивает элемент. none: подсветки нет, только карточка. */
export type TourWindow = 'chibi' | 'popup' | 'panel' | 'none'

/** Действия пользователя, которых ждёт шаг полного обучения. */
export const TOUR_EVENTS = ['popup', 'answer', 'screen', 'drop', 'walk', 'panel', 'view:plugins', 'menu'] as const
export type TourEvent = (typeof TOUR_EVENTS)[number]

export function isTourEvent(value: unknown): value is TourEvent {
  return typeof value === 'string' && (TOUR_EVENTS as readonly string[]).includes(value)
}

/**
 * Что main делает перед шагом сверх обычного. Окно шага (мини-чат, панель) main открывает всегда.
 * panel:*: вкладка панели, её наследуют следующие шаги панели. close-windows: закрыть оба окна чата.
 */
export type TourPrepare = 'panel:chat' | 'panel:plugins' | 'panel:settings' | 'close-windows'

/** Кнопка действия на карточке шага: main выполняет его сам. */
export type TourAction = 'ask-sample' | 'show-sample-file'

export interface TourStep {
  id: string
  window: TourWindow
  /** CSS-селекторы элемента через запятую, первый найденный; без них подсвечивается всё окно (у Дипи её рамка) */
  target?: string
  prepare?: TourPrepare
  title: string
  text: string
  /** полное обучение: шаг ждёт этого действия и сам переходит дальше; «Пропустить шаг» тоже работает */
  wait?: TourEvent
  /** подпись ожидания: «Жду: …» */
  waitText?: string
  /** шагу нужен ключ DeepSeek: без ключа карточка говорит об этом, и шаг можно пропустить */
  needsKey?: boolean
  action?: { label: string; run: TourAction }
}

/** Подсветка в окне: селектор и форма рамки. null снимает подсветку. */
export interface TourMark {
  target: string
  round?: boolean
}

const PLUGINS_INTRO =
  'Плагины добавляют Дипи новые умения: инструменты для работы, свои вкладки, скины, эмоции. ' +
  'В каталоге лежат официальные плагины Deepe, кнопка «Установить» ставит плагин сразу.'

const PLUGINS_MANAGE =
  'У установленного плагина есть тумблер (выключить на время, настройки сохранятся), «Настройки», «Обновить» и «Удалить». ' +
  '«Официальный» значит плагин из каталога Deepe с правами приложения. «Локальный · песочница» значит плагин из файла: ' +
  'он работает в отдельном окне без доступа к файлам и программам и получает только разрешения, которые ты выдашь.'

const DONE_TEXT =
  'Обучение можно пройти снова в Настройки → Система или попросить Дипи: «покажи обучение». ' +
  'Если Дипи спряталась, её значок ждёт у часов Windows.'

export const SIMPLE_TOUR: readonly TourStep[] = [
  {
    id: 'deepe',
    window: 'chibi',
    prepare: 'close-windows',
    title: 'Это Дипи',
    text:
      'Клик по Дипи открывает мини-чат. Правый клик открывает меню: чаты, плагины, настройки, сон. ' +
      'Дипи можно перетащить мышью, а файл, отпущенный на неё, прикрепится к текущему чату.'
  },
  {
    id: 'input',
    window: 'popup',
    target: '#input',
    title: 'Мини-чат',
    text: 'Сюда пишется вопрос или задача. Enter отправляет, Shift+Enter переносит строку. Короткие команды вроде «иди сюда» или «усни» Дипи выполняет сразу, без запроса к модели.'
  },
  {
    id: 'eye',
    window: 'popup',
    target: '#eyeBtn',
    title: 'Кнопка с глазом',
    text: 'Снимает экран и прикладывает снимок к сообщению. Так можно спросить про ошибку в окне, таблицу или страницу.'
  },
  {
    id: 'attach',
    window: 'popup',
    target: '[data-tour="attach"]',
    title: 'Файлы и фото',
    text: '📎 прикладывает файлы. Ещё файл можно перетащить в окно чата или на саму Дипи, а картинку вставить через Ctrl+V.'
  },
  {
    id: 'expand',
    window: 'popup',
    target: '#panelBtn',
    title: 'Большое окно',
    text: '⤢ открывает панель с тем же разговором. В панели есть история чатов, плагины, настройки и статистика.'
  },
  {
    id: 'tabs',
    window: 'panel',
    prepare: 'panel:chat',
    target: '.tabs',
    title: 'Вкладки панели',
    text: '«Чат»: разговор и история. «Плагины»: дополнения. «Настройки»: всё о Дипи. «Статистика»: расходы и баланс DeepSeek.'
  },
  {
    id: 'plugins',
    window: 'panel',
    prepare: 'panel:plugins',
    target: '[data-tour="plugins-catalog"]',
    title: 'Плагины',
    text: PLUGINS_INTRO
  },
  {
    id: 'plugins-manage',
    window: 'panel',
    target: '[data-tour="plugins-installed"]',
    title: 'Управление плагинами',
    text: PLUGINS_MANAGE
  },
  {
    id: 'plugins-file',
    window: 'panel',
    target: '[data-tour="plugins-file"]',
    title: 'Плагин из файла',
    text: '«Установить из файла» ставит zip-архив или папку плагина. Перед установкой откроется окно со списком разрешений: отметь только нужные.'
  },
  {
    id: 'limits',
    window: 'panel',
    prepare: 'panel:settings',
    target: '[data-section="limits"]',
    title: 'Лимиты',
    text: 'Лимиты ограничивают траты на DeepSeek: обычный чат за несколько часов, общий за неделю и отдельный для «Погружения». Их можно закрыть паролем.'
  },
  {
    id: 'hotkeys',
    window: 'panel',
    target: '[data-section="hotkeys"]',
    title: 'Горячие клавиши',
    text: 'Разбудить или усыпить Дипи, снять экран для вопроса, включить управление ПК и аварийно вернуть управление.'
  },
  { id: 'done', window: 'none', title: 'Готово', text: DONE_TEXT }
]

export const FULL_TOUR: readonly TourStep[] = [
  {
    id: 'click',
    window: 'chibi',
    prepare: 'close-windows',
    title: 'Нажми на Дипи',
    text: 'Один клик по Дипи открывает мини-чат.',
    wait: 'popup',
    waitText: 'клик по Дипи'
  },
  {
    id: 'ask',
    window: 'popup',
    target: '#input',
    title: 'Задай вопрос',
    text: 'Напиши любой вопрос и нажми Enter или нажми «Спросить пример». Такой ответ стоит меньше цента.',
    wait: 'answer',
    waitText: 'ответ Дипи',
    needsKey: true,
    action: { label: 'Спросить пример', run: 'ask-sample' }
  },
  {
    id: 'walk',
    window: 'popup',
    target: '#input',
    title: 'Позови Дипи',
    text: 'Напиши в чат «иди сюда»: Дипи подойдёт к курсору. Такие команды выполняются сразу и ничего не стоят.',
    wait: 'walk',
    waitText: 'прогулка Дипи'
  },
  {
    id: 'screen',
    window: 'popup',
    target: '#eyeBtn',
    title: 'Спроси про экран',
    text: 'Нажми 👁: Дипи снимет экран и приложит снимок к сообщению. Потом можно спросить, например, «Что у меня на экране?».',
    wait: 'screen',
    waitText: 'снимок экрана'
  },
  {
    id: 'drop',
    window: 'chibi',
    title: 'Перетащи файл на Дипи',
    text: 'Возьми любой файл мышью и отпусти на Дипи: он прикрепится к следующему сообщению, как и снимок экрана. Кнопка ниже откроет папку с файлом-примером. Лишнее вложение убирается крестиком на его значке.',
    wait: 'drop',
    waitText: 'файл на Дипи',
    action: { label: 'Показать пример', run: 'show-sample-file' }
  },
  {
    id: 'panel',
    window: 'popup',
    target: '#panelBtn',
    title: 'Открой большое окно',
    text: 'Нажми ⤢: откроется панель с тем же разговором.',
    wait: 'panel',
    waitText: 'большое окно'
  },
  {
    id: 'plugins-tab',
    window: 'panel',
    prepare: 'panel:chat',
    target: '.tab[data-view="plugins"]',
    title: 'Найди плагины',
    text: 'Открой вкладку «Плагины».',
    wait: 'view:plugins',
    waitText: 'вкладка «Плагины»'
  },
  {
    id: 'plugins',
    window: 'panel',
    prepare: 'panel:plugins',
    target: '.pl-cat-row[data-plugin="deepe.curiosity"], [data-tour="plugins-catalog"]',
    title: 'Что такое плагины',
    text:
      PLUGINS_INTRO +
      ' «Любопытство», например, иногда само задаёт вопрос в чате. Ставить его сейчас не обязательно.'
  },
  {
    id: 'plugins-manage',
    window: 'panel',
    target: '[data-tour="plugins-installed"]',
    title: 'Как управлять плагинами',
    text: PLUGINS_MANAGE + ' «Установить из файла» ставит плагин из zip-архива или папки.'
  },
  {
    id: 'big-plugins',
    window: 'panel',
    target: '.pl-cat-row[data-plugin="deepe.immersion"], [data-tour="plugins-catalog"]',
    title: '«Погружение» и «Расширенные»',
    text:
      '«Погружение» для сложных задач: Дипи собирает несколько аналитиков и проверяющих и сводит их ответы. ' +
      '«Расширенные возможности»: память чата, закреплённые файлы, план задачи и самопроверка ответа. Оба ставятся из каталога.'
  },
  {
    id: 'menu',
    window: 'chibi',
    prepare: 'close-windows',
    title: 'Правый клик по Дипи',
    text: 'Открой меню правым кликом: в нём оба чата, плагины, настройки, статистика, сон и «Спрятать».',
    wait: 'menu',
    waitText: 'меню Дипи'
  },
  {
    id: 'tray',
    window: 'none',
    title: 'Значок у часов',
    text: 'Если Дипи спряталась или уснула, нажми правой кнопкой на её значок у часов Windows и выбери «Разбудить». Значок может прятаться под стрелкой ∧.'
  },
  { id: 'done', window: 'none', title: 'Готово', text: DONE_TEXT }
]

export function tourSteps(mode: TourMode): readonly TourStep[] {
  return mode === 'full' ? FULL_TOUR : SIMPLE_TOUR
}

export const TOUR_TITLE: Record<TourMode, string> = { simple: 'Простое обучение', full: 'Полное обучение' }

/* ------------------------------ окно знакомства ------------------------------ */

/** Результат проверки ключа в мастере. */
export interface WelcomeKeyResult {
  ok: boolean
  /** ключ сохранён (принят или проверить не вышло) */
  saved: boolean
  text: string
}

/** Что показывает окно знакомства: мастер или карточку шага обучения. */
export type WelcomeView =
  | { kind: 'setup'; hasKey: boolean; limitsLocked: boolean; userName: string }
  | {
      kind: 'tour'
      mode: TourMode
      index: number
      total: number
      step: TourStep
      /** шаг полного обучения выполнен: карточка показывает «Готово» и сама идёт дальше */
      done: boolean
      hasKey: boolean
    }

/** Команды карточки обучения. */
export type TourOp = 'next' | 'back' | 'end' | 'action'
