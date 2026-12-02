export type FieldType =
  | 'text'
  | 'textarea'
  | 'password'
  | 'number'
  | 'range'
  | 'boolean'
  | 'select'
  | 'color'
  /** время: число с единицей (с, мин, ч) или диапазон «от … до»; хранится строкой в секундах (src/shared/duration.ts) */
  | 'duration'

/** Вопросы «Любопытства» по умолчанию: их правят пользователь и Дипи (инструмент curiosity). */
const DEFAULT_QUESTIONS = [
  'Как дела?',
  'Чем сейчас занимаешься?',
  'Как прошёл день?',
  'Что интересного было сегодня?',
  'Не устал? Может, сделать перерыв?',
  'Над чем сейчас работаешь?',
  'Что слушаешь или смотришь в последнее время?',
  'Есть что-нибудь, с чем я могу помочь?',
  'Что планируешь на вечер?',
  'Ты сегодня пил воду?'
].join('\n')

export interface FieldDef {
  key: string
  label: string
  type: FieldType
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: Array<{ value: string; label: string }>
  help?: string
  /** duration: можно задать диапазон «от … до» (каждый раз случайное значение) */
  range?: boolean
  /** duration: подпись для 0 («никогда»); без неё 0 не допускается */
  zeroLabel?: string
  default: string | number | boolean
  /**
   * Может ли Дипи предложить изменить это поле (инструмент app_control → set_setting).
   * ask — карточка «Навсегда / На время / Нет»;
   * guarded — защитная настройка: красная карточка, спрашивает даже при «Не спрашивать»,
   *   и запрещена в чате, где Дипи уже читала сайты, файлы или вывод команд.
   * Без поля меняет только пользователь в Настройках (API-ключ, адрес API, токен, текст памяти).
   */
  agent?: 'ask' | 'guarded'
}

export interface SectionDef {
  id: string
  title: string
  description?: string
  badge?: string
  fields: FieldDef[]
}

export const SCHEMA: SectionDef[] = [
  {
    id: 'character',
    title: 'Персонаж',
    description: 'Размер и живость. Арт не перекрашивается и не искажается. Площадь виджета ограничена 5% экрана.',
    fields: [
      { key: 'character.name', label: 'Имя', type: 'text', default: 'Deepe', help: 'Показывается в заголовках окон', agent: 'ask' },
      { key: 'character.scale', label: 'Общий размер', type: 'range', min: 0.5, max: 1.8, step: 0.05, default: 1, help: 'Ограничивается автоматически, чтобы не занимать больше 5% экрана', agent: 'ask' },
      { key: 'character.opacity', label: 'Непрозрачность', type: 'range', min: 0.3, max: 1, step: 0.05, default: 1, agent: 'ask' },
      { key: 'character.accentColor', label: 'Акцентный цвет', type: 'color', default: '#C4B5FD', help: 'Аура и индикатор лимита', agent: 'ask' },
      { key: 'character.breathSpeed', label: 'Скорость анимаций', type: 'range', min: 0.5, max: 2, step: 0.05, default: 1, help: 'Дыхание, хвост, переходы между позами', agent: 'ask' },
      { key: 'character.blinkMin', label: 'Моргание: пауза мин, с', type: 'range', min: 1, max: 8, step: 0.1, default: 2.4, agent: 'ask' },
      { key: 'character.blinkMax', label: 'Моргание: пауза макс, с', type: 'range', min: 2, max: 15, step: 0.1, default: 7, agent: 'ask' },
      { key: 'character.emotionIntensity', label: 'Интенсивность эмоций', type: 'range', min: 0, max: 100, step: 1, default: 80, unit: '%', help: '0 — без реакций, до 30 — без эффектов (искры, капли), выше — всё', agent: 'ask' },
      { key: 'character.followCursor', label: 'Следить взглядом за курсором', type: 'boolean', default: true, agent: 'ask' },
      { key: 'character.reactToMessages', label: 'Реагировать на сообщения', type: 'boolean', default: true, help: 'Модель сама выбирает эмоцию: на обычные вопросы реакции нет, на обиду плачет, на испуг пугается. Стоит ~10 токенов на ответ', agent: 'ask' },
      { key: 'character.reactToClicks', label: 'Радоваться клику', type: 'boolean', default: true, help: 'Диалог по клику открывается в любом случае', agent: 'ask' },
      { key: 'character.shadow', label: 'Тень под персонажем', type: 'boolean', default: false, agent: 'ask' }
    ]
  },
  {
    id: 'presence',
    title: 'Присутствие и сон',
    description: 'Когда Дипи засыпает и когда скрывается. Разбудить её можно кликом, из меню значка в трее или по правому клику.',
    fields: [
      { key: 'presence.sleepAfter', label: 'Засыпать через', type: 'duration', min: 10, max: 4 * 3600, default: '420', range: true, help: 'Сколько ждать без дела перед сном. Можно диапазон: каждый раз случайное время из него', agent: 'ask' },
      { key: 'presence.vanishAfter', label: 'Прятаться после сна через', type: 'duration', min: 10, max: 24 * 3600, default: '240', range: true, zeroLabel: 'никогда', help: 'Сколько Дипи спит на виду, прежде чем скрыться. «Никогда»: спит на экране, пока не разбудят', agent: 'ask' },
      { key: 'presence.startAsleep', label: 'Запускаться спящей', type: 'boolean', default: false, agent: 'ask' }
    ]
  },
  {
    id: 'walk',
    title: 'Прогулки',
    description: 'Как Дипи ходит и бегает по экрану. По просьбе («иди сюда», «пробегись») и сама, когда скучает.',
    fields: [
      { key: 'walk.enabled', label: 'Ходить по экрану', type: 'boolean', default: true, help: 'Выключено: Дипи стоит на месте и не ходит даже по просьбе. Перепрыгнуть в угол или на другой монитор можно всегда', agent: 'ask' },
      { key: 'walk.wander', label: 'Гулять самой', type: 'boolean', default: true, help: 'Иногда прохаживается вдоль экрана, когда ничего не делает и диалог закрыт', agent: 'ask' },
      { key: 'walk.wanderEvery', label: 'Гулять примерно раз в', type: 'duration', min: 10, max: 2 * 3600, default: '180-420', range: true, help: 'Каждый раз случайное время из диапазона, чтобы прогулки не шли по часам', agent: 'ask' },
      { key: 'walk.distance', label: 'Как далеко уходить', type: 'select', default: 'medium', options: [
        { value: 'near', label: 'Рядом: пара шагов' },
        { value: 'medium', label: 'Средне' },
        { value: 'far', label: 'Далеко: через полэкрана' }
      ], help: 'Для прогулок самой и «погуляй»', agent: 'ask' },
      { key: 'walk.runChance', label: 'Бегом вместо шага', type: 'range', min: 0, max: 100, step: 5, default: 15, unit: '%', help: 'Как часто сама прогулка будет пробежкой', agent: 'ask' },
      { key: 'walk.speed', label: 'Скорость', type: 'range', min: 0.5, max: 2, step: 0.05, default: 1, help: 'И для шага, и для бега', agent: 'ask' },
      { key: 'walk.avoidWindows', label: 'Выходить из-за окон', type: 'boolean', default: true, help: 'Большое окно и диалог закрывают Дипи. Если окно закрывает её дольше 5 с, она выходит на видное место. С выключенной ходьбой перепрыгивает', agent: 'ask' },
      { key: 'walk.keepAway', label: 'Не мешать работе', type: 'boolean', default: false, help: 'Если Дипи перекрывает активное окно другой программы, она отходит на свободное место рядом. Если места нет, встаёт сбоку с отступом от края экрана. Остаётся видна поверх всех окон и сама в это окно не гуляет', agent: 'ask' },
      { key: 'walk.keepAwayDelay', label: 'Отходить через', type: 'duration', min: 1, max: 600, default: '3-10', range: true, help: 'Сколько ждать после перехода в другое окно, чтобы не бегать на каждый Alt+Tab', agent: 'ask' }
    ]
  },
  {
    id: 'hotkeys',
    title: 'Горячие клавиши',
    description: 'Формат: Control+Alt+D, Alt+Shift+S, F9. Пустое поле — без хоткея.',
    fields: [
      { key: 'hotkeys.toggle', label: 'Разбудить / усыпить', type: 'text', default: 'Control+Alt+D', agent: 'guarded' },
      { key: 'hotkeys.pilot', label: 'Вкл / выкл управление ПК', type: 'text', default: 'Control+Alt+P', agent: 'guarded' },
      { key: 'hotkeys.screenshot', label: 'Снимок экрана для Deepe', type: 'text', default: 'Alt+Shift+S', help: 'Снимает экран и прикладывает к следующему сообщению в диалоге', agent: 'guarded' },
      { key: 'hotkeys.panic', label: 'Аварийный возврат управления', type: 'text', default: 'Control+Alt+Q', help: 'Останавливает задачу и снимает блокировку ввода, работает и во время управления ПК', agent: 'guarded' }
    ]
  },
  {
    id: 'model',
    title: 'Модель',
    description: 'Подключение к DeepSeek API.',
    fields: [
      { key: 'model.apiKey', label: 'API-ключ', type: 'password', default: '' },
      { key: 'model.baseUrl', label: 'Base URL', type: 'text', default: 'https://api.deepseek.com' },
      { key: 'model.chatModel', label: 'Модель для текста', type: 'select', default: 'deepseek-flash', options: [
        { value: 'deepseek-flash', label: 'deepseek-flash (быстрая, видит картинки)' },
        { value: 'deepseek-v4-pro', label: 'deepseek-v4-pro (умнее, без зрения)' }
      ], agent: 'ask' },
      { key: 'model.visionModel', label: 'Модель для скриншотов', type: 'select', default: 'deepseek-flash', options: [
        { value: 'deepseek-flash', label: 'deepseek-flash' }
      ], agent: 'ask' },
      { key: 'model.thinking', label: 'Режим размышления', type: 'boolean', default: true, agent: 'ask' },
      { key: 'model.reasoningEffort', label: 'Усилие размышления', type: 'select', default: 'high', options: [
        { value: 'low', label: 'Низкое: быстро и дёшево' },
        { value: 'high', label: 'Обычное' },
        { value: 'max', label: 'Максимум' }
      ], help: 'Сколько модель думает перед ответом (reasoning_effort: low, high или max — три ступени DeepSeek). «Низкое» для простых вопросов, «Обычное» на каждый день, «Максимум» для сложных задач: дольше и дороже, рассуждение оплачивается как ответ, а лимит ответа поднимается до 32 768 токенов. Без размышления — выключите «Режим размышления»', agent: 'ask' },
      { key: 'model.visionEffort', label: 'Усилие на скриншотах', type: 'select', default: 'max', options: [
        { value: 'same', label: 'Как текст' },
        { value: 'low', label: 'Низкое' },
        { value: 'high', label: 'Обычное' },
        { value: 'max', label: 'Максимум' }
      ], help: 'Шаги, где модель смотрит на снимок экрана (вопрос по скрину, управление ПК). Там ошибки дороже всего, поэтому по умолчанию «Максимум»', agent: 'ask' },
      { key: 'model.temperature', label: 'Температура', type: 'range', min: 0, max: 2, step: 0.05, default: 0.7, agent: 'ask' },
      { key: 'model.maxTokens', label: 'Максимум токенов ответа', type: 'number', min: 256, max: 65536, step: 256, default: 8192, agent: 'ask' },
      { key: 'model.historyMessages', label: 'Помнить сообщений', type: 'number', min: 4, max: 100, step: 2, default: 30, help: 'Сколько последних сообщений отправлять модели', agent: 'ask' },
      { key: 'model.compactAfter', label: 'Сжимать историю после', type: 'number', min: 20, max: 400, step: 10, default: 60, help: 'Старые сообщения сворачиваются в краткую сводку', agent: 'ask' },
      { key: 'model.systemPrompt', label: 'Характер (системный промпт)', type: 'textarea', default: 'Ты Deepe — мини-копия AI-агента, живущая на ПК пользователя. Отвечай коротко, живо и по делу. Ты умеешь работать с файлами, командами, интернетом и экраном.', agent: 'guarded' }
    ]
  },
  {
    id: 'memory',
    title: 'Память',
    description: 'Что Deepe помнит о тебе между разговорами.',
    fields: [
      { key: 'memory.enabled', label: 'Помнить между чатами', type: 'boolean', default: true, help: 'Попроси «запомни, что…», и Deepe будет знать это в каждом новом диалоге', agent: 'ask' },
      { key: 'memory.auto', label: 'Запоминать самой', type: 'boolean', default: true, help: 'Deepe сама сохраняет устойчивые факты: имя, предпочтения, проекты. Пароли и ключи не сохраняет', agent: 'ask' },
      {
        key: 'memory.notes',
        label: 'Что Deepe помнит',
        type: 'textarea',
        default: '',
        help: 'Краткая выжимка, по факту на строку. Можно править вручную. Больше ~1800 символов сжимается моделью'
      }
    ]
  },
  {
    id: 'agent',
    title: 'Агент',
    description: 'Что Deepe разрешено делать на компьютере.',
    fields: [
      { key: 'agent.confirmations', label: 'Подтверждения', type: 'select', default: 'dangerous', options: [
        { value: 'always', label: 'Спрашивать всегда' },
        { value: 'dangerous', label: 'Только для опасных действий' },
        { value: 'never', label: 'Не спрашивать' }
      ], agent: 'guarded', help: '«Только для опасных»: спрашивает перед скачиванием, установкой и запуском программ, удалением и перезаписью файлов, изменением системы и перед тем, как взять мышь и клавиатуру. Просмотр папок, чтение и новые заметки — без вопросов.' },
      { key: 'agent.shellMode', label: 'Командная строка', type: 'select', default: 'readonly', options: [
        { value: 'off', label: 'Запрещена' },
        { value: 'readonly', label: 'Только чтение' },
        { value: 'full', label: 'Полный доступ' }
      ], agent: 'guarded' },
      { key: 'agent.allowedDirs', label: 'Разрешённые папки', type: 'textarea', default: 'D:\\AI Work Region', help: 'По одной папке на строку', agent: 'guarded' },
      { key: 'agent.sourceDir', label: 'Папка исходников', type: 'text', default: '', help: 'Копия репозитория Дипи (github.com/whiskm/deepe) на этом ПК. Дипи читает и правит её файлы как в разрешённой папке. Пусто: Дипи может сама найти копию на дисках и предложить путь', agent: 'guarded' },
      { key: 'agent.maxSteps', label: 'Максимум шагов на задачу', type: 'number', min: 1, max: 60, step: 1, default: 20, agent: 'guarded' },
      { key: 'agent.commandTimeoutSec', label: 'Таймаут команды, с', type: 'number', min: 5, max: 600, step: 5, default: 60, agent: 'guarded' },
      { key: 'agent.autoReturnSec', label: 'Автовозврат управления, с', type: 'number', min: 10, max: 600, step: 5, default: 60, agent: 'guarded' }
    ]
  },
  {
    id: 'limits',
    title: 'Лимиты',
    description:
      'Три лимита трат: обычный чат за несколько часов, общий за неделю (чат и «Погружение» вместе) и отдельный для «Погружения». Если задан пароль сброса, лимиты меняются и сбрасываются только с ним.',
    fields: [
      { key: 'limits.enabled', label: 'Включить лимиты', type: 'boolean', default: false, agent: 'guarded' },
      { key: 'limits.chat.enabled', label: 'Обычный чат: лимит включён', type: 'boolean', default: true, help: 'Запросы «Погружения» в этот лимит не входят', agent: 'guarded' },
      { key: 'limits.chat.usd', label: 'Обычный чат: сумма, $', type: 'number', min: 0.01, max: 1000, step: 0.01, default: 0.1, agent: 'guarded' },
      { key: 'limits.chat.hours', label: 'Обычный чат: окно, ч', type: 'number', min: 1, max: 24, step: 1, default: 2, agent: 'guarded' },
      { key: 'limits.chat.window', label: 'Обычный чат: отсчёт окна', type: 'select', default: 'session', options: [
        { value: 'session', label: 'С первого запроса' },
        { value: 'rolling', label: 'Скользящее (последние N ч)' },
        { value: 'calendar', label: 'Календарное (от 00:00)' }
      ], agent: 'guarded' },
      { key: 'limits.chat.mode', label: 'Обычный чат: при исчерпании', type: 'select', default: 'hard', options: [
        { value: 'hard', label: 'Останавливаться' },
        { value: 'soft', label: 'Спрашивать разрешение' },
        { value: 'warn', label: 'Только предупреждать' }
      ], agent: 'guarded' },
      { key: 'limits.week.enabled', label: 'Недельный: лимит включён', type: 'boolean', default: true, help: 'Общий: обычный чат и «Погружение» вместе', agent: 'guarded' },
      { key: 'limits.week.usd', label: 'Недельный: сумма, $', type: 'number', min: 0.01, max: 10000, step: 0.01, default: 1, agent: 'guarded' },
      { key: 'limits.week.days', label: 'Недельный: окно, дней', type: 'number', min: 1, max: 31, step: 1, default: 7, agent: 'guarded' },
      { key: 'limits.week.window', label: 'Недельный: отсчёт окна', type: 'select', default: 'calendar', options: [
        { value: 'calendar', label: 'Календарное (с понедельника)' },
        { value: 'session', label: 'С первого запроса' },
        { value: 'rolling', label: 'Скользящее (последние N дней)' }
      ], agent: 'guarded' },
      { key: 'limits.week.mode', label: 'Недельный: при исчерпании', type: 'select', default: 'hard', options: [
        { value: 'hard', label: 'Останавливаться' },
        { value: 'soft', label: 'Спрашивать разрешение' },
        { value: 'warn', label: 'Только предупреждать' }
      ], agent: 'guarded' },
      { key: 'limits.immersion.enabled', label: '«Погружение»: лимит включён', type: 'boolean', default: false, help: 'Только запросы «Погружения»', agent: 'guarded' },
      { key: 'limits.immersion.usd', label: '«Погружение»: сумма, $', type: 'number', min: 0.01, max: 10000, step: 0.01, default: 1, agent: 'guarded' },
      { key: 'limits.immersion.period', label: '«Погружение»: окно', type: 'number', min: 1, max: 168, step: 1, default: 24, agent: 'guarded' },
      { key: 'limits.immersion.unit', label: '«Погружение»: окно в', type: 'select', default: 'hours', options: [
        { value: 'hours', label: 'часах' },
        { value: 'days', label: 'днях' }
      ], agent: 'guarded' },
      { key: 'limits.immersion.window', label: '«Погружение»: отсчёт окна', type: 'select', default: 'session', options: [
        { value: 'session', label: 'С первого запроса' },
        { value: 'rolling', label: 'Скользящее' },
        { value: 'calendar', label: 'Календарное (от 00:00 / понедельника)' }
      ], agent: 'guarded' },
      { key: 'limits.immersion.taskUsd', label: '«Погружение»: на одну задачу, $', type: 'number', min: 0, max: 10000, step: 0.01, default: 0, help: '0 — без предела на задачу', agent: 'guarded' },
      { key: 'limits.immersion.mode', label: '«Погружение»: при исчерпании', type: 'select', default: 'hard', options: [
        { value: 'hard', label: 'Останавливаться' },
        { value: 'soft', label: 'Спрашивать разрешение' },
        { value: 'warn', label: 'Только предупреждать' }
      ], agent: 'guarded' }
    ]
  },
  {
    id: 'vision',
    title: 'Зрение',
    fields: [
      { key: 'vision.captureMode', label: 'Что снимать по умолчанию', type: 'select', default: 'full-screen', options: [
        { value: 'full-screen', label: 'Весь экран' },
        { value: 'active-window', label: 'Активное окно' }
      ], help: 'Для управления мышью Deepe всё равно снимает весь экран', agent: 'ask' },
      { key: 'vision.keepScreenshots', label: 'Хранить последние снимки', type: 'number', min: 0, max: 100, step: 1, default: 0, help: 'Папка screenshots в данных Deepe; 0 — не хранить', agent: 'guarded' },
      { key: 'vision.seeSelf', label: 'Видеть себя на своих снимках', type: 'boolean', default: true, help: 'На снимках, которые Дипи делает сама, видны её моделька, маленький диалог и большое окно, а в ответе указано, где они. Выключено: она и её окна на снимке не видны', agent: 'ask' },
      { key: 'vision.hotkeyShowsDeepe', label: 'Показывать Дипи на снимке по горячей клавише', type: 'boolean', default: true, help: 'Снимок экрана для Deepe по горячей клавише. Маленький диалог на нём не виден всегда, чтобы не закрывать экран', agent: 'ask' }
    ]
  },
  {
    id: 'curiosity',
    title: 'Любопытство',
    description: 'Если к Дипи давно не обращались, она сама спрашивает, как дела и чем ты занят. Вопрос приходит в текущий чат, открывается маленький диалог. Включает только пользователь.',
    fields: [
      { key: 'curiosity.enabled', label: 'Спрашивать самой', type: 'boolean', default: false, help: 'Выключено: Дипи заговаривает, только когда к ней обращаются' },
      { key: 'curiosity.after', label: 'Пауза без общения', type: 'duration', min: 60, max: 24 * 3600, default: '1200-3600', range: true, help: 'Через сколько после последнего обращения спросить. Диапазон: каждый раз случайное время из него', agent: 'ask' },
      { key: 'curiosity.activeMin', label: 'Только если за ПК, мин', type: 'number', min: 1, max: 120, step: 1, default: 5, help: 'Спрашивает, только если мышью или клавиатурой пользовались за последние столько минут', agent: 'ask' },
      { key: 'curiosity.skipFullscreen', label: 'Не мешать в полноэкранных программах', type: 'boolean', default: true, help: 'Игра, фильм, презентация во весь экран: не спрашивает', agent: 'ask' },
      { key: 'curiosity.quietHours', label: 'Тихие часы', type: 'text', default: '23:00-09:00', help: 'В это время не спрашивает. Формат 23:00-09:00, пусто: тихих часов нет', agent: 'ask' },
      { key: 'curiosity.perDay', label: 'Не больше раз в день', type: 'number', min: 1, max: 50, step: 1, default: 5, agent: 'ask' },
      { key: 'curiosity.questions', label: 'Вопросы', type: 'textarea', default: DEFAULT_QUESTIONS, help: 'По одному на строку. Дипи берёт случайный, не повторяя три последних. Список правит и она сама (инструмент curiosity)', agent: 'ask' },
      { key: 'curiosity.compose', label: 'Сочинять свои вопросы', type: 'boolean', default: false, help: 'Дипи придумывает вопрос сама по тому, что помнит о тебе, и по времени суток. Каждый такой вопрос стоит 1 запрос к модели', agent: 'ask' },
      { key: 'curiosity.screen', label: 'Смотреть на экран', type: 'boolean', default: false, help: 'Иногда Дипи делает снимок экрана и спрашивает, чем ты занят. Снимок не сохраняется, вопрос стоит 1 запрос модели зрения. Включает только пользователь' },
      { key: 'curiosity.screenShare', label: 'Как часто смотреть на экран', type: 'range', min: 0, max: 100, step: 5, unit: '%', default: 30, help: 'Доля вопросов со снимком, когда «Смотреть на экран» включено', agent: 'ask' },
      { key: 'curiosity.stopWords', label: 'Не смотреть, если в заголовке окна', type: 'textarea', default: 'банк\nпароль\nоплата\nвход\nbank\npassword\nlogin\npay', help: 'По слову на строку. Если активное окно называется с одним из них, на экран Дипи не смотрит', agent: 'guarded' }
    ]
  },
  {
    id: 'files',
    title: 'Файлы в чате',
    description: 'Файлы и фото, приложенные к сообщению: кнопка 📎, перетаскивание в окно чата или на Дипи, Ctrl+V картинки.',
    fields: [
      { key: 'files.maxFileMb', label: 'Предел размера файла', type: 'number', min: 1, max: 500, step: 1, unit: 'МБ', default: 20, help: 'Файл больше этого не прикрепится. Картинки перед отправкой всё равно уменьшаются до 1920 px', agent: 'ask' },
      { key: 'files.maxTextKb', label: 'Предел текста из файла', type: 'number', min: 1, max: 2000, step: 1, unit: 'КБ', default: 100, help: 'Сколько текста из файла (txt, код, PDF, .docx) уходит модели; дальше обрезается с пометкой. Большой текст дороже: 100 КБ это около 30 000 токенов', agent: 'ask' },
      { key: 'files.maxCount', label: 'Файлов в одном сообщении', type: 'number', min: 1, max: 20, step: 1, default: 5, agent: 'ask' }
    ]
  },
  {
    id: 'interface',
    title: 'Интерфейс и уведомления',
    fields: [
      { key: 'ui.theme', label: 'Тема панели', type: 'select', default: 'dark', options: [
        { value: 'dark', label: 'Тёмная фиолетовая' },
        { value: 'light', label: 'Светлая' }
      ], agent: 'ask' },
      { key: 'ui.language', label: 'Язык ответов Deepe', type: 'select', default: 'ru', options: [
        { value: 'ru', label: 'Русский' },
        { value: 'en', label: 'English' }
      ], help: 'Интерфейс пока только на русском', agent: 'ask' },
      { key: 'ui.toasts', label: 'Уведомления Windows', type: 'boolean', default: true, help: 'Когда задача закончилась, а окна Deepe закрыты', agent: 'ask' },
      { key: 'ui.sound', label: 'Звук уведомлений', type: 'boolean', default: false, help: 'Короткий сигнал по завершении задачи', agent: 'ask' }
    ]
  },
  {
    id: 'system',
    title: 'Система',
    fields: [
      { key: 'system.autostart', label: 'Запускать с Windows', type: 'boolean', default: true, agent: 'ask' },
      { key: 'system.alwaysOnTopPanel', label: 'Панель поверх окон', type: 'boolean', default: true, agent: 'ask' },
      { key: 'system.autoUpdate', label: 'Автоматически обновляться с GitHub', type: 'boolean', default: true, agent: 'ask' },
      { key: 'system.updateIntervalHours', label: 'Проверять обновления, ч', type: 'number', min: 1, max: 72, step: 1, default: 6, agent: 'ask' }
    ]
  },
  {
    id: 'plugins',
    title: 'Плагины',
    description: 'Каталог плагинов на вкладке «Плагины». Плагины исполняются с правами Deepe — ставь только те, которым доверяешь.',
    fields: [
      { key: 'plugins.catalogUrl', label: 'Адрес каталога плагинов', type: 'text', default: 'https://raw.githubusercontent.com/whiskm/deepe/main/plugins/catalog.json', help: 'Пусто — только каталог, встроенный в Deepe. Обычный каталог лежит в репозитории Deepe' }
    ]
  }
]

export function allFields(): FieldDef[] {
  return SCHEMA.flatMap((s) => s.fields)
}

export function defaultsFromSchema(): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const f of allFields()) out[f.key] = f.default
  return out
}

export function fieldByKey(key: string): FieldDef | undefined {
  return allFields().find((f) => f.key === key)
}
