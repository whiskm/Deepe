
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

/** Условие показа поля: другая настройка key имеет одно из значений values. */
export interface ShowIf {
  key: string
  values: ReadonlyArray<string | number | boolean>
}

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
  /**
   * select: варианты приходят во время работы (скины плагинов, setFieldOptions). Сохранённое значение
   * не сбрасывается, пока его варианта нет: плагин могли выключить, а при включении выбор вернётся.
   */
  dynamic?: boolean
  /**
   * Поле видно в Настройках, только когда выполнены все условия: «Скин» только у облика «Дипи»,
   * «Звук уведомлений» только при включённых уведомлениях. Скрытое поле хранит значение и появляется
   * снова, когда условие вернулось. Проверка: fieldVisible.
   */
  showIf?: ShowIf[]
}

/** Быстрый набор значений раздела: кнопка над его полями. */
export interface SectionPreset {
  id: string
  label: string
  hint: string
  values: Record<string, string | number | boolean>
}

export interface SectionDef {
  id: string
  title: string
  description?: string
  badge?: string
  presets?: SectionPreset[]
  fields: FieldDef[]
}

export const SCHEMA: SectionDef[] = [
  {
    id: 'character',
    title: 'Персонаж',
    description: 'Размер и живость. Арт не перекрашивается и не искажается. Площадь виджета ограничена 5% экрана.',
    fields: [
      { key: 'character.name', label: 'Имя', type: 'text', default: 'Deepe', help: 'Показывается в заголовках окон', agent: 'ask' },
      {
        key: 'character.form',
        label: 'Облик',
        type: 'select',
        default: 'chibi',
        options: [
          { value: 'chibi', label: 'Дипи (моделька)' },
          { value: 'orb', label: 'Сфера без модельки' }
        ],
        help: 'Сфера: светящийся фиолетовый шар с кольцами вместо модельки. Поведение то же: поверх окон, клик открывает диалог, файлы на сферу, прогулки, эмоции, «Погружение». Моделька не показывается, пока облик не вернут',
        agent: 'ask'
      },
      { key: 'character.skin', label: 'Скин', type: 'select', default: '', options: [{ value: '', label: 'Дипи (стандартный)' }], dynamic: true, help: 'Скины добавляют плагины. Если плагин скина выключен, Дипи выглядит как обычно. В облике «Сфера» скин не используется', agent: 'ask', showIf: [{ key: 'character.form', values: ['chibi'] }] },
      { key: 'character.scale', label: 'Размер модельки', type: 'range', min: 0.5, max: 1.8, step: 0.05, default: 1, help: 'Для облика «Дипи». Ограничивается автоматически, чтобы не занимать больше 5% экрана', agent: 'ask', showIf: [{ key: 'character.form', values: ['chibi'] }] },
      { key: 'character.orbScale', label: 'Размер сферы', type: 'range', min: 0.3, max: 1.8, step: 0.05, default: 1, help: 'Для облика «Сфера», отдельно от модельки. При 100% сфера ростом с Дипи. Тоже не больше 5% экрана', agent: 'ask', showIf: [{ key: 'character.form', values: ['orb'] }] },
      { key: 'character.opacity', label: 'Непрозрачность', type: 'range', min: 0.3, max: 1, step: 0.05, default: 1, agent: 'ask' },
      { key: 'character.accentColor', label: 'Акцентный цвет', type: 'color', default: '#C4B5FD', help: 'Аура, индикатор лимита и цвет сферы', agent: 'ask' },
      { key: 'character.breathSpeed', label: 'Скорость анимаций', type: 'range', min: 0.5, max: 2, step: 0.05, default: 1, help: 'Дыхание, хвост, переходы между позами', agent: 'ask' },
      { key: 'character.blinkMin', label: 'Моргание: пауза мин, с', type: 'range', min: 1, max: 8, step: 0.1, default: 2.4, agent: 'ask' },
      { key: 'character.blinkMax', label: 'Моргание: пауза макс, с', type: 'range', min: 2, max: 15, step: 0.1, default: 7, agent: 'ask' },
      { key: 'character.emotionIntensity', label: 'Интенсивность эмоций', type: 'range', min: 0, max: 100, step: 1, default: 80, unit: '%', help: '0 — без реакций, до 30 — без эффектов (искры, капли), выше — всё', agent: 'ask' },
      { key: 'character.followCursor', label: 'Следить взглядом за курсором', type: 'boolean', default: true, agent: 'ask' },
      { key: 'character.reactToMessages', label: 'Реагировать на сообщения', type: 'boolean', default: true, help: 'Модель сама выбирает эмоцию: на обычные вопросы реакции нет, на обиду плачет, на испуг пугается. Стоит ~10 токенов на ответ', agent: 'ask' },
      { key: 'character.reactToClicks', label: 'Радоваться клику', type: 'boolean', default: true, help: 'Диалог по клику открывается в любом случае', agent: 'ask' },
      { key: 'character.shadow', label: 'Тень под персонажем', type: 'boolean', default: false, agent: 'ask' },
      {
        key: 'character.fps',
        label: 'Частота кадров',
        type: 'select',
        default: '60',
        options: [
          { value: '30', label: '30 в секунду: экономия батареи' },
          { value: '60', label: '60 в секунду' },
          { value: '0', label: 'Как у экрана' }
        ],
        help: 'Сколько раз в секунду рисуется Дипи. Во сне всегда не больше 30',
        agent: 'ask'
      }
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
      { key: 'walk.wander', label: 'Гулять самой', type: 'boolean', default: true, help: 'Иногда прохаживается вдоль экрана, когда ничего не делает и диалог закрыт', agent: 'ask', showIf: [{ key: 'walk.enabled', values: [true] }] },
      { key: 'walk.wanderEvery', label: 'Гулять примерно раз в', type: 'duration', min: 10, max: 2 * 3600, default: '180-420', range: true, help: 'Каждый раз случайное время из диапазона, чтобы прогулки не шли по часам', agent: 'ask', showIf: [{ key: 'walk.enabled', values: [true] }, { key: 'walk.wander', values: [true] }] },
      { key: 'walk.distance', label: 'Как далеко уходить', type: 'select', default: 'medium', options: [
        { value: 'near', label: 'Рядом: пара шагов' },
        { value: 'medium', label: 'Средне' },
        { value: 'far', label: 'Далеко: через полэкрана' }
      ], help: 'Для прогулок самой и «погуляй»', agent: 'ask', showIf: [{ key: 'walk.enabled', values: [true] }] },
      { key: 'walk.runChance', label: 'Бегом вместо шага', type: 'range', min: 0, max: 100, step: 5, default: 15, unit: '%', help: 'Как часто сама прогулка будет пробежкой', agent: 'ask', showIf: [{ key: 'walk.enabled', values: [true] }, { key: 'walk.wander', values: [true] }] },
      { key: 'walk.speed', label: 'Скорость', type: 'range', min: 0.5, max: 2, step: 0.05, default: 1, help: 'И для шага, и для бега', agent: 'ask', showIf: [{ key: 'walk.enabled', values: [true] }] },
      { key: 'walk.avoidWindows', label: 'Выходить из-за окон', type: 'boolean', default: true, help: 'Большое окно и диалог закрывают Дипи. Если окно закрывает её дольше 5 с, она выходит на видное место. С выключенной ходьбой перепрыгивает', agent: 'ask' },
      { key: 'walk.keepAway', label: 'Не мешать работе', type: 'boolean', default: false, help: 'Если Дипи перекрывает активное окно другой программы, она отходит на свободное место рядом. Если места нет, встаёт сбоку с отступом от края экрана. Остаётся видна поверх всех окон и сама в это окно не гуляет', agent: 'ask' },
      { key: 'walk.keepAwayDelay', label: 'Отходить через', type: 'duration', min: 1, max: 600, default: '3-10', range: true, help: 'Сколько ждать после перехода в другое окно, чтобы не бегать на каждый Alt+Tab', agent: 'ask', showIf: [{ key: 'walk.keepAway', values: [true] }] }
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
      { key: 'voice.hotkey', label: 'Голосовой ввод', type: 'text', default: 'Alt+V', help: 'Начать или остановить запись' },
      { key: 'hotkeys.panic', label: 'Аварийный возврат управления', type: 'text', default: 'Control+Alt+Q', help: 'Останавливает задачу и снимает блокировку ввода, работает и во время управления ПК', agent: 'guarded' }
    ]
  },
  {
    id: 'clicks',
    title: 'Расширенные возможности',
    description: 'Настройка кликов: что делается по кликам по Дипи и по горячим клавишам. Правила и цепочки действий собираются на карточке ниже.',
    fields: [
      { key: 'ui.clickOpens', label: 'Клик по Дипи открывает', type: 'select', default: 'mini', options: [
        { value: 'mini', label: 'Строку быстрого вопроса' },
        { value: 'popup', label: 'Маленькое окно чата' },
        { value: 'panel', label: 'Большое окно' }
      ], help: 'Работает, пока не задано ни одного правила кликов. Строка встаёт над Дипи: вопрос, ответ в 4 строки и «Продолжить в чате»', agent: 'ask' },
      { key: 'clicks.delay', label: 'Пауза между кликами серии', type: 'number', min: 200, max: 1500, step: 50, unit: 'мс', default: 400, help: 'Сколько ждать после последнего клика, чтобы понять: серия закончена и пора выполнять правило', agent: 'ask' },
      { key: 'clicks.showCounter', label: 'Показывать счётчик кликов', type: 'boolean', default: true, help: 'Пузырёк над Дипи: сколько кликов уже нажато и сколько нужно до правила (2 / 3)', agent: 'ask' },
      { key: 'clicks.counterAfterAction', label: 'Скрывать счётчик после действия', type: 'boolean', default: true, help: 'Сразу после выполнения цепочки счётчик исчезает. Если выключить, он гаснет только по таймауту', agent: 'ask' },
      { key: 'clicks.counterHideMs', label: 'Счётчик гаснет через', type: 'number', min: 300, max: 5000, step: 100, unit: 'мс', default: 1500, agent: 'ask' },
      { key: 'clicks.rules', label: 'Правила кликов', type: 'textarea', default: '[]', help: 'Правила хранятся в формате JSON. Редактируются конструктором на карточке «Настройка кликов»' }
    ]
  },
  {
    id: 'voice',
    title: 'Голосовой ввод',
    description: 'Whisper распознаёт речь на этом ПК. При включении скачаются движок и выбранная модель. Запись до 5 минут. Нажмите микрофон для старта, ещё раз для остановки. Можно удерживать его во время речи. Esc отменяет запись.',
    fields: [
      { key: 'voice.enabled', label: 'Включить голосовой ввод', type: 'boolean', default: false },
      { key: 'voice.model', label: 'Модель Whisper', type: 'select', default: 'base', options: [
        { value: 'base', label: 'Base · 148 МБ' }, { value: 'small', label: 'Small · 488 МБ' }
      ], help: 'Обе модели многоязычные. Base быстрее и легче, Small точнее на длинных фразах и редких словах, но думает дольше. Сравните на своём языке в проверке ниже.' },
      { key: 'voice.language', label: 'Язык речи', type: 'select', default: 'auto', options: [
        { value: 'auto', label: 'Определять автоматически' }, { value: 'ru', label: 'Русский' }, { value: 'en', label: 'Английский' }
      ] },
      // micId рисует свой блок «Проверка микрофона» (renderer/panel/voice-settings.ts), в общем списке поля нет
      { key: 'voice.micId', label: 'Микрофон', type: 'text', default: '', help: 'Устройство ввода для голосового ввода. Пусто — системный микрофон.' },
      { key: 'voice.gain', label: 'Усиление микрофона', type: 'range', min: 50, max: 300, step: 5, unit: '%', default: 100, help: 'Больше 100 % — для тихого микрофона. Слушайте себя в проверке ниже, чтобы не перегрузить звук.' },
      { key: 'voice.noiseSuppression', label: 'Шумодав', type: 'boolean', default: true, help: 'Системное подавление ровного фона. Если тихие слова пропадают — выключите.' },
      { key: 'voice.echoCancellation', label: 'Эхоподавление', type: 'boolean', default: false, help: 'Убирает эхо из колонок. Включайте, если рядом с микрофоном играет звук, иначе оно может резать речь.' },
      { key: 'voice.highpass', label: 'Срезать низкие частоты', type: 'boolean', default: true, help: 'Убирает гул вентилятора, ветер и удары по столу (ниже 80 Гц).' },
      { key: 'voice.autoLevel', label: 'Выравнивать громкость', type: 'boolean', default: true, help: 'Тихая запись поднимается перед распознаванием целиком, без скачков в паузах.' },
      { key: 'voice.accurate', label: 'Точное распознавание', type: 'boolean', default: true, help: 'Убирает неречевые пометки вроде «(музыка)» и не тянет контекст прошлой фразы — меньше выдуманных слов на коротких фразах.' },
      { key: 'voice.silenceStop', label: 'Останавливать после паузы', type: 'boolean', default: true, help: 'При удержании кнопки запись идёт до отпускания' },
      { key: 'voice.silenceMs', label: 'Длительность паузы', type: 'range', min: 1500, max: 2000, step: 100, unit: 'мс', default: 1800, showIf: [{ key: 'voice.silenceStop', values: [true] }] },
      { key: 'voice.autoSend', label: 'Отправлять автоматически', type: 'boolean', default: false, help: 'По умолчанию текст остаётся в поле для проверки. Если включить, через 3 секунды отправится весь текст поля. Esc или правка отменит отправку.' }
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
        { value: 'max', label: 'Максимум' },
        { value: 'auto', label: 'Авто: Дипи выбирает сама' }
      ], help: 'Сколько модель думает перед ответом (reasoning_effort, три ступени DeepSeek: low, high и max). «Низкое» для простых вопросов, «Обычное» на каждый день, «Максимум» для сложных задач: дольше и дороже, рассуждение оплачивается как ответ, а лимит ответа поднимается до 32 768 токенов. «Авто» выбирает ступень на каждый ответ: низкую для приветствий и благодарностей, максимум для кода, логов с ошибками, формул, приложенных исходников и длинных задач, обычную для остального. После двух сбоев инструментов или замечаний самопроверки ход идёт на максимуме. Без размышления: выключите «Режим размышления»', agent: 'ask' },
      { key: 'model.visionEffort', label: 'Усилие на скриншотах', type: 'select', default: 'max', options: [
        { value: 'same', label: 'Как текст' },
        { value: 'low', label: 'Низкое' },
        { value: 'high', label: 'Обычное' },
        { value: 'max', label: 'Максимум' }
      ], help: 'Шаги, где модель смотрит на снимок экрана (вопрос по скрину, управление ПК). Там ошибки дороже всего, поэтому по умолчанию «Максимум»', agent: 'ask' },
      { key: 'model.temperature', label: 'Температура', type: 'range', min: 0, max: 2, step: 0.05, default: 0.7, agent: 'ask' },
      { key: 'model.maxTokens', label: 'Максимум токенов ответа', type: 'number', min: 256, max: 65536, step: 256, default: 8192, agent: 'ask' },
      { key: 'model.systemPrompt', label: 'Характер (системный промпт)', type: 'textarea', default: 'Ты Deepe — мини-копия AI-агента, живущая на ПК пользователя. Отвечай коротко, живо и по делу. Ты умеешь работать с файлами, командами, интернетом и экраном.', agent: 'guarded' }
    ]
  },
  {
    id: 'tokens',
    presets: [
      {
        id: 'economy',
        label: 'Экономно',
        hint: 'Помнит 12 реплик, из прошлых действий видит только названия инструментов, ответ инструмента до 8 000 символов',
        values: { 'model.historyMessages': 12, 'tokens.summary': true, 'tokens.pastTools': 'none', 'tokens.toolResultChars': 8000 }
      },
      {
        id: 'normal',
        label: 'Обычно',
        hint: 'Значения по умолчанию: 30 реплик, прошлые действия сокращены до 800 символов, ответ инструмента до 20 000 символов',
        values: { 'model.historyMessages': 30, 'tokens.summary': true, 'tokens.pastTools': 'brief', 'tokens.pastToolChars': 800, 'tokens.toolResultChars': 20000 }
      },
      {
        id: 'detailed',
        label: 'Подробно',
        hint: 'Помнит 80 реплик и прошлые действия целиком, ответ инструмента до 40 000 символов. Дороже на длинных чатах',
        values: { 'model.historyMessages': 80, 'tokens.summary': true, 'tokens.pastTools': 'full', 'tokens.toolResultChars': 40000 }
      }
    ],
    title: 'Расход токенов',
    description: 'Сколько текста уходит модели в каждом запросе. Меньше текста: дешевле и быстрее, но Дипи помнит меньше.',
    fields: [
      { key: 'model.historyMessages', label: 'Помнить реплик', type: 'number', min: 4, max: 200, step: 2, default: 30, help: 'Сколько последних реплик (ваших сообщений и ответов Дипи) видит модель. Шаги инструментов не считаются. Окно сдвигается порциями: начало запроса совпадает с прошлым и оплачивается по цене кэша DeepSeek, в 50 раз дешевле', agent: 'ask' },
      { key: 'tokens.summary', label: 'Сводка старой части', type: 'boolean', default: true, help: 'То, что вышло из окна, сворачивается в краткую сводку: один дешёвый запрос раз в несколько ответов. Без сводки старое забывается', agent: 'ask' },
      { key: 'tokens.pastTools', label: 'Действия в прошлых ответах', type: 'select', default: 'brief', options: [
        { value: 'brief', label: 'Сокращённо' },
        { value: 'full', label: 'Полностью' },
        { value: 'none', label: 'Только названия инструментов' }
      ], help: 'Что модель видит из прошлых действий Дипи. Ответы инструментов (страницы, файлы, вывод команд) оплачиваются заново в каждом запросе, пока они в окне', agent: 'ask' },
      { key: 'tokens.pastToolChars', label: 'Сокращать прошлые действия до, символов', type: 'number', min: 100, max: 20000, step: 100, default: 800, help: 'Для «Сокращённо»: начало и конец ответа инструмента', agent: 'ask' },
      { key: 'tokens.toolResultChars', label: 'Ответ инструмента не длиннее, символов', type: 'number', min: 2000, max: 60000, step: 1000, default: 20000, help: 'Длинный вывод команды, страница или список обрезаются до этого размера', agent: 'ask' },
      { key: 'tokens.showUsage', label: 'Расход под ответом', type: 'boolean', default: true, help: 'Под каждым ответом Дипи: токены запроса и ответа, доля из кэша, стоимость и число запросов к модели', agent: 'ask' }
    ]
  },
  {
    id: 'economy',
    title: 'Экономия',
    description:
      'Меры, которые уменьшают текст, уходящий модели, не меняя ответа по смыслу: одинаковые ответы инструментов не повторяются, шаги задачи сворачиваются, вывод инструментов режется по смыслу, простые реплики идут на дешёвую модель. Все свои значения: общие настройки «Расход токенов» не меняются. По умолчанию выключена — с тумблером ничего не происходит, пока он не включён. В «Расширенных возможностях» у каждого чата есть свой выбор: как в общих настройках, включить или выключить.',
    presets: [
      {
        id: 'soft',
        label: 'Мягкая',
        hint: 'Экономия включена, но помнит как обычно (30 реплик): не повторяет одинаковые ответы инструментов, не повторяет старые снимки, держит память в конце промпта (кэш), правила плагинов только когда нужны, краткие ответы инструментов. Шаги сворачиваются мягко: 6 последних дословно, раз в 12 шагов',
        values: {
          'economy.enabled': true,
          'economy.historyMessages': 30,
          'economy.summary': true,
          'economy.pastTools': 'brief',
          'economy.pastToolChars': 800,
          'economy.toolResultChars': 20000,
          'economy.dedupe': true,
          'economy.dedupeMinChars': 300,
          'economy.dedupeKeepShots': 1,
          'economy.cacheMoveMemory': true,
          'economy.compressSteps': true,
          'economy.keepSteps': 6,
          'economy.compressEvery': 12,
          'economy.smartTruncate': true,
          'economy.codeChars': 6000,
          'economy.listLines': 80,
          'economy.routing': false,
          'economy.simpleNoThinking': true,
          'economy.simpleMaxChars': 200,
          'economy.lazyPluginRules': true,
          'economy.lazyPluginHint': true,
          'economy.compactTools': true,
          'economy.stats': true
        }
      },
      {
        id: 'strong',
        label: 'Сильная',
        hint: 'Помнит 12 реплик, прошлые результаты — до 800 символов с сохранением начала и конца, ответ инструмента до 8 000 символов, шаги сворачиваются до 3 последних, простые реплики — на дешёвую модель без размышления.',
        values: {
          'economy.enabled': true,
          'economy.historyMessages': 12,
          'economy.summary': true,
          'economy.pastTools': 'brief',
          'economy.pastToolChars': 800,
          'economy.toolResultChars': 8000,
          'economy.dedupe': true,
          'economy.dedupeMinChars': 300,
          'economy.dedupeKeepShots': 1,
          'economy.cacheMoveMemory': true,
          'economy.compressSteps': true,
          'economy.keepSteps': 3,
          'economy.compressEvery': 6,
          'economy.smartTruncate': true,
          'economy.codeChars': 4000,
          'economy.listLines': 60,
          'economy.routing': true,
          'economy.cheapModel': 'deepseek-flash',
          'economy.simpleNoThinking': true,
          'economy.simpleMaxChars': 120,
          'economy.lazyPluginRules': true,
          'economy.lazyPluginHint': false,
          'economy.compactTools': true,
          'economy.stats': true
        }
      }
    ],
    fields: [
      { key: 'economy.enabled', label: 'Включить экономию', type: 'boolean', default: false, help: 'Главный тумблер. Выключено — запросы идут как раньше, все поля ниже не действуют', agent: 'ask' },
      {
        key: 'economy.historyMessages',
        label: 'Помнить реплик (экономия)',
        type: 'number',
        min: 4,
        max: 200,
        step: 2,
        default: 30,
        help: 'Своё значение вместо «Расход токенов → Помнить реплик»: сколько последних реплик видит модель, пока экономия включена',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.summary',
        label: 'Сводка старой части (экономия)',
        type: 'boolean',
        default: true,
        help: 'Своё значение вместо «Расход токенов → Сводка старой части»',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.pastTools',
        label: 'Действия в прошлых ответах (экономия)',
        type: 'select',
        default: 'brief',
        options: [
          { value: 'brief', label: 'Сокращённо' },
          { value: 'full', label: 'Полностью' },
          { value: 'none', label: 'Только названия инструментов' }
        ],
        help: 'Своё значение вместо «Расход токенов → Действия в прошлых ответах»',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.pastToolChars',
        label: 'Сокращать прошлые действия до, символов (экономия)',
        type: 'number',
        min: 100,
        max: 20000,
        step: 100,
        default: 800,
        help: 'Своё значение вместо «Расход токенов → Сокращать прошлые действия до»',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.pastTools', values: ['brief'] }]
      },
      {
        key: 'economy.toolResultChars',
        label: 'Ответ инструмента не длиннее, символов (экономия)',
        type: 'number',
        min: 2000,
        max: 60000,
        step: 1000,
        default: 20000,
        help: 'Своё значение вместо «Расход токенов → Ответ инструмента не длиннее»: предел долгого вывода команды, страницы или списка',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.dedupe',
        label: 'Не повторять одинаковые ответы инструментов',
        type: 'boolean',
        default: true,
        help: 'В прошлых ходах одинаковый результат одного инструмента остаётся только последним; старые заменяются строкой «тот же результат, что в шаге N». На экономию в текущем шаге не влияет',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.dedupeMinChars',
        label: 'Не повторять ответы длиннее, символов',
        type: 'number',
        min: 50,
        max: 5000,
        step: 50,
        default: 300,
        help: 'Короткие ответы (часы, статус) не трогаем: их экономия не стоит риска',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.dedupe', values: [true] }]
      },
      {
        key: 'economy.dedupeKeepShots',
        label: 'Сколько последних снимков оставлять в задаче',
        type: 'number',
        min: 0,
        max: 5,
        step: 1,
        default: 1,
        help: 'Ограничивает снимки, которые Дипи делает сама. При 0 она не увидит даже свежий снимок. Приложенные вами изображения сохраняются.',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.dedupe', values: [true] }]
      },
      {
        key: 'economy.cacheMoveMemory',
        label: 'Оптимизировать кэш DeepSeek',
        type: 'boolean',
        default: true,
        help: 'Постоянные правила остаются в начале запроса, факты идут рядом с вопросом. Новые инструменты добавляются в конец списка. При сжатии до двух небольших шагов могут временно оставаться целиком.',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.compressSteps',
        label: 'Сворачивать шаги длинной задачи',
        type: 'boolean',
        default: true,
        help: 'В длинной задаче результаты инструментов старше последних N сворачиваются в строку «вызов → короткий итог» (около 200 символов). Сохранённая история и ответы не меняются, только то, что уходит модели',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.keepSteps',
        label: 'Шагов дословно',
        type: 'number',
        min: 1,
        max: 20,
        step: 1,
        default: 4,
        help: 'Последние шаги задачи модель видит целиком, более ранние сворачиваются',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.compressSteps', values: [true] }]
      },
      {
        key: 'economy.compressEvery',
        label: 'Сворачивать, начиная с такого числа шагов',
        type: 'number',
        min: 2,
        max: 50,
        step: 1,
        default: 10,
        help: 'Пока в ходе меньше шагов, ничего не сворачивается: коротким задачам сворачивание не нужно',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.compressSteps', values: [true] }]
      },
      {
        key: 'economy.smartTruncate',
        label: 'Обрезать ответ инструмента по смыслу',
        type: 'boolean',
        default: true,
        help: 'Вместо «начала и конца»: у команд и кода остаётся конец (там ошибка), у списков — первые строки и счётчик, у read_file — подсказка «продолжение: offset=N», у остального — предел и подсказка, как сузить запрос',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.codeChars',
        label: 'Вывод команды и кода: оставлять символов',
        type: 'number',
        min: 1000,
        max: 30000,
        step: 500,
        default: 4000,
        help: 'Хвост вывода shell_run, run_code, shell_job: ошибка обычно в конце',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.smartTruncate', values: [true] }]
      },
      {
        key: 'economy.listLines',
        label: 'Списки (list_dir, file_search): строк',
        type: 'number',
        min: 10,
        max: 500,
        step: 5,
        default: 60,
        help: 'Первые N строк списка и «…и ещё M»: дальше модель уточняет путь или фильтр',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.smartTruncate', values: [true] }]
      },
      {
        key: 'economy.routing',
        label: 'Простые реплики — на дешёвую модель',
        type: 'boolean',
        default: false,
        help: 'Приветствия, благодарности, короткие реплики без задачи уходят на выбранную модель без размышления. Просьбы с файлами, инструментами, вопросами «почему/как/сколько» и всё сомнительное — как обычно',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.cheapModel',
        label: 'Дешёвая модель',
        type: 'select',
        default: '',
        options: [
          { value: '', label: 'Не выбирать: маршрутизация не работает' },
          { value: 'deepseek-flash', label: 'deepseek-flash' },
          { value: 'deepseek-v4-pro', label: 'deepseek-v4-pro' }
        ],
        help: 'Для приветствий и коротких бытовых реплик. Более дорогая модель не используется. Пусто — маршрутизация выключена.',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.routing', values: [true] }]
      },
      {
        key: 'economy.simpleNoThinking',
        label: 'Без размышления на простых репликах',
        type: 'boolean',
        default: true,
        help: 'Рассуждение оплачивается как ответ: на «привет» оно не нужно',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.routing', values: [true] }]
      },
      {
        key: 'economy.simpleMaxChars',
        label: 'Простая реплика не длиннее, символов',
        type: 'number',
        min: 50,
        max: 500,
        step: 10,
        default: 200,
        help: 'Длиннее — считается задачей и идёт на основную модель',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.routing', values: [true] }]
      },
      {
        key: 'economy.lazyPluginRules',
        label: 'Правила плагинов — только когда нужны',
        type: 'boolean',
        default: true,
        help: 'Блок правил плагинов в системной инструкции подключается, только когда плагин упомянут в сообщении или памяти чата либо его инструмент уже вызывался в этом ходе. Остальные запросы не платят за эти строки',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.lazyPluginHint',
        label: 'Показывать список плагинов одной строкой',
        type: 'boolean',
        default: true,
        help: 'Вместо скрытых правил — одна строка с названиями плагинов, чтобы Дипи знала, что они есть',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }, { key: 'economy.lazyPluginRules', values: [true] }]
      },
      {
        key: 'economy.compactTools',
        label: 'Краткие ответы инструментов',
        type: 'boolean',
        default: true,
        help: 'get_settings, list_dir, status, schedule list и chat_settings get по умолчанию отвечают кратко (имя и значение, без пояснений); полная форма — параметром brief: false',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      },
      {
        key: 'economy.stats',
        label: 'Считать сэкономленное',
        type: 'boolean',
        default: true,
        help: 'Отчёт «Сколько сэкономила» в этом разделе и строка в статистике: символы, токены и оценка в $ по цене входа модели. Хранится в userData/economy/stats.json, на ledger не влияет',
        agent: 'ask',
        showIf: [{ key: 'economy.enabled', values: [true] }]
      }
    ]
  },
  {
    id: 'memory',
    title: 'Память',
    description: 'Что Deepe помнит о тебе между разговорами.',
    fields: [
      { key: 'memory.enabled', label: 'Помнить между чатами', type: 'boolean', default: true, help: 'Попроси «запомни, что…», и Deepe будет знать это в каждом новом диалоге', agent: 'ask' },
      { key: 'memory.auto', label: 'Запоминать самой', type: 'boolean', default: true, help: 'Deepe сама сохраняет устойчивые факты: имя, предпочтения, проекты. Пароли и ключи не сохраняет', agent: 'ask', showIf: [{ key: 'memory.enabled', values: [true] }] },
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
    id: 'experience',
    title: 'Опыт',
    description: 'Накопленный практический опыт Дипи, проверка качества, предложения и архив.',
    // Настройки обучения живут в своей карточке раздела «Опыт» (experience-settings.ts), а поля
    // схемы остаются здесь: отсюда берутся значения по умолчанию, экспорт и set_setting.
    // Ключи memory.* не переименованы, чтобы не потерять сохранённые значения.
    fields: [
      {
        key: 'memory.learn',
        label: 'Использовать накопленный опыт',
        type: 'boolean',
        default: true,
        help: 'Подбирать подходящие записи из раздела «Опыт» при ответах. Для создания новых карточек включите фоновый разбор отдельно.',
        agent: 'ask',
        showIf: [{ key: 'memory.enabled', values: [true] }]
      },
      {
        key: 'memory.autoLearn',
        label: 'Автоматически разбирать задачи в фоне',
        type: 'boolean',
        default: false,
        help: 'После проверенного результата Дипи отправляет выжимку задачи и до 5 похожих записей на дополнительный платный разбор через API. Полезные решения сохраняются локально в зашифрованном виде.',
        showIf: [{ key: 'memory.enabled', values: [true] }, { key: 'memory.learn', values: [true] }]
      },
      {
        key: 'memory.learnDailyUsd',
        label: 'Дневной бюджет фонового обучения, $',
        type: 'number',
        min: 0,
        max: 50,
        step: 0.01,
        unit: '$',
        default: 0.05,
        help: 'Дополнительное ограничение внутри общих лимитов. 0 — без отдельного предела (действуют только общие лимиты)',
        agent: 'guarded',
        showIf: [
          { key: 'memory.enabled', values: [true] },
          { key: 'memory.learn', values: [true] },
          { key: 'memory.autoLearn', values: [true] }
        ]
      },
      {
        key: 'memory.weeklyReview',
        label: 'Еженедельная ревизия опыта',
        type: 'boolean',
        default: true,
        help: 'Раз в неделю проверяет базу опыта на дубликаты, противоречия и устаревшие решения. При включённом автообучении может уточнять спорные пары через API в рамках дневного лимита',
        showIf: [{ key: 'memory.enabled', values: [true] }, { key: 'memory.learn', values: [true] }]
      },
      {
        key: 'memory.showExperienceIndicator',
        label: 'Показывать индикатор опыта в чате',
        type: 'boolean',
        default: true,
        help: 'Компактная пометка под ответом Дипи, когда при подготовке ответа подбирались записи из базы опыта',
        showIf: [{ key: 'memory.enabled', values: [true] }, { key: 'memory.learn', values: [true] }]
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
      ], agent: 'guarded', help: '«Только для опасных»: спрашивает перед скачиванием, установкой и запуском программ, удалением, перезаписью и правкой файлов, изменением системы и перед тем, как взять мышь и клавиатуру. Просмотр папок, чтение и новые заметки идут без вопросов. «Не спрашивать»: карточек нет, в том числе для «Пилот+» и мыши. Остаются установка и удаление плагинов и защитные настройки.' },
      { key: 'agent.shellMode', label: 'Командная строка', type: 'select', default: 'readonly', options: [
        { value: 'off', label: 'Запрещена' },
        { value: 'readonly', label: 'Только чтение' },
        { value: 'full', label: 'Полный доступ' }
      ], agent: 'guarded' },
      { key: 'agent.runCode', label: 'Запуск кода', type: 'select', default: 'full', options: [
        { value: 'off', label: 'Запрещён' },
        { value: 'sandbox', label: 'Только JavaScript в песочнице' },
        { value: 'full', label: 'JavaScript, Python и PowerShell' }
      ], agent: 'guarded', help: 'Инструмент run_code: Дипи пишет и запускает короткие скрипты для расчётов, таблиц и пакетной обработки файлов. JavaScript идёт в песочнице Node: читает разрешённые папки, пишет только в рабочую папку чата и не запускает программы, поэтому без вопросов. Python и PowerShell работают как обычные программы на ПК: с подтверждением и только если командная строка не запрещена' },
      { key: 'agent.sandboxCheck', label: 'Проверка в изолированной копии', type: 'select', default: 'off', options: [
        { value: 'off', label: 'Выключена' },
        { value: 'on', label: 'Включена' }
      ], help: 'Только Windows 10 1809 и новее. Инструмент sandbox_check: Дипи копирует папку проекта чата без секретов и .git, записывает в копию свои правки и запускает тесты в контейнере без сети и с лимитами. В проект правки попадают только после кнопки «Перенести» на карточке с diff в окне чата на ПК; под ответом остаётся «Откатить перенос». Недоступна в запусках по расписанию и с телефона' },
      { key: 'agent.sandboxAttempts', label: 'Попыток проверки за ход', type: 'number', min: 1, max: 5, step: 1, default: 3, help: 'Сколько раз за ответ Дипи может запустить проверку в копии. Все проверки ответа укладываются в 5 минут' },
      { key: 'agent.allowedDirs', label: 'Разрешённые папки', type: 'textarea', default: 'D:\\AI Work Region', help: 'По одной папке на строку', agent: 'guarded' },
      { key: 'agent.webSearch', label: 'Поиск в интернете', type: 'select', default: 'auto', options: [
        { value: 'auto', label: 'Авто' },
        { value: 'deepseek', label: 'DeepSeek' },
        { value: 'free', label: 'DuckDuckGo и Bing' }
      ], agent: 'ask', help: '«Авто»: при ключе DeepSeek (Base URL api.deepseek.com) поиск и чтение страниц идут через Search API и Fetch API DeepSeek, $0.75 за 1000 запросов, и есть глубокий поиск deep_research. Иначе бесплатный разбор выдачи DuckDuckGo и Bing. «DeepSeek»: те же сервисы по адресу из Base URL. Ошибка сервиса: поиск идёт бесплатным способом' },
      { key: 'agent.browserPath', label: 'Браузер Дипи', type: 'text', default: '', help: 'Путь к chrome.exe, msedge.exe или другому браузеру на Chromium. Пусто: Chrome, если установлен, иначе Edge. Профиль у браузера Дипи свой, входы из вашего браузера в нём не видны', agent: 'guarded' },
      { key: 'agent.sourceDir', label: 'Папка исходников', type: 'text', default: '', help: 'Копия репозитория Дипи (github.com/whiskm/deepe) на этом ПК. Дипи читает и правит её файлы как в разрешённой папке. Пусто: Дипи может сама найти копию на дисках и предложить путь', agent: 'guarded' },
      { key: 'agent.maxSteps', label: 'Максимум шагов на задачу', type: 'number', min: 0, max: 100000, step: 1, default: 20, help: '0 — без ограничения: задача идёт, пока не закончится сама', agent: 'guarded' },
      { key: 'agent.commandTimeoutSec', label: 'Таймаут команды, с', type: 'number', min: 5, max: 600, step: 5, default: 60, agent: 'guarded' },
      { key: 'agent.autoReturnSec', label: 'Автовозврат управления, с', type: 'number', min: 10, max: 600, step: 5, default: 60, agent: 'guarded' },
      { key: 'agent.hideChatInPilot', label: 'Прятать окна чата при управлении ПК', type: 'boolean', default: true, help: 'Окна не закрывают экран и не попадают на снимки Дипи. Вернутся, когда управление закончится, на паузе и при вопросе', agent: 'ask' }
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
      { key: 'vision.grid', label: 'Сетка координат на снимке', type: 'boolean', default: true, help: 'На снимках, которые Дипи делает сама, тонкие линии через каждые 100 пикселей с числами. По ним модель точнее попадает мышью в мелкие кнопки', agent: 'ask' },
      { key: 'vision.keepScreenshots', label: 'Хранить последние снимки', type: 'number', min: 0, max: 100, step: 1, default: 0, help: 'Папка screenshots в данных Deepe; 0 — не хранить', agent: 'guarded' },
      { key: 'vision.seeSelf', label: 'Видеть себя на своих снимках', type: 'boolean', default: true, help: 'На снимках, которые Дипи делает сама, видны её моделька, маленький диалог и большое окно, а в ответе указано, где они. Выключено: она и её окна на снимке не видны', agent: 'ask' },
      { key: 'vision.hotkeyShowsDeepe', label: 'Показывать Дипи на снимке по горячей клавише', type: 'boolean', default: true, help: 'Снимок экрана для Deepe по горячей клавише. Маленький диалог на нём не виден всегда, чтобы не закрывать экран', agent: 'ask' }
    ]
  },
  {
    id: 'files',
    title: 'Файлы в чате',
    description: 'Файлы, фото, архивы и папки, приложенные к сообщению: кнопка 📎, перетаскивание в окно чата или на Дипи, Ctrl+V картинки. Копии лежат в рабочей папке чата: Дипи может их читать, менять, конвертировать и упаковывать.',
    fields: [
      { key: 'files.maxFileMb', label: 'Предел размера файла', type: 'number', min: 1, max: 4096, step: 1, unit: 'МБ', default: 50, help: 'Файл больше этого не прикрепится. Копия файла ложится в рабочую папку чата; картинка уходит модели уменьшенной до 1920 px', agent: 'ask' },
      { key: 'files.maxTextKb', label: 'Предел текста из файла', type: 'number', min: 1, max: 2000, step: 1, unit: 'КБ', default: 100, help: 'Сколько текста из файла (txt, код, PDF, Word, Excel, PowerPoint) уходит модели в сообщении; на все файлы сообщения вдвое больше. Остальное Дипи дочитывает сама по пути. 100 КБ это около 30 000 токенов', agent: 'ask' },
      { key: 'files.maxCount', label: 'Файлов в одном сообщении', type: 'number', min: 1, max: 50, step: 1, default: 10, help: 'Папка или архив считаются одним вложением', agent: 'ask' }
    ]
  },
  {
    id: 'interface',
    title: 'Интерфейс и уведомления',
    fields: [
      { key: 'ui.theme', label: 'Тема окон', type: 'select', default: 'dark', options: [
        { value: 'dark', label: 'Тёмная' },
        { value: 'light', label: 'Светлая' }
      ], help: 'Цвета всех окон Deepe: чат, настройки, меню, «Знакомство»', agent: 'ask' },
      { key: 'ui.popupWidth', label: 'Маленькое окно чата: ширина, px', type: 'number', min: 320, max: 900, step: 10, default: 380, help: 'Окно рядом с Дипи. Больше экрана не станет', agent: 'ask' },
      { key: 'ui.popupHeight', label: 'Маленькое окно чата: высота, px', type: 'number', min: 360, max: 1200, step: 10, default: 440, agent: 'ask' },
      { key: 'ui.panelWidth', label: 'Большое окно чата: ширина, px', type: 'number', min: 380, max: 1600, step: 10, default: 430, help: 'Окно с чатом, настройками и плагинами. Его можно тянуть за край: новый размер запомнится здесь', agent: 'ask' },
      { key: 'ui.panelHeight', label: 'Большое окно чата: высота, px', type: 'number', min: 520, max: 1400, step: 10, default: 660, agent: 'ask' },
      { key: 'ui.wallpaper', label: 'Обои окна «На весь экран»', type: 'select', default: 'sea', options: [
        { value: 'sea', label: 'Вечернее море' },
        { value: 'custom', label: 'Своя картинка' },
        { value: 'none', label: 'Без обоев' }
      ], help: 'Картинка под окном приложения. Свою выбирает кнопка «Выбрать картинку…» на ПК', agent: 'ask' },
      { key: 'ui.wallpaperDim', label: 'Затемнение обоев', type: 'range', min: 0, max: 80, step: 5, unit: '%', default: 25, help: 'Чем больше, тем спокойнее картинка и легче читать текст', agent: 'ask', showIf: [{ key: 'ui.wallpaper', values: ['sea', 'custom'] }] },
      { key: 'ui.language', label: 'Язык ответов Deepe', type: 'select', default: 'ru', options: [
        { value: 'ru', label: 'Русский' },
        { value: 'en', label: 'English' }
      ], help: 'Интерфейс пока только на русском', agent: 'ask' },
      { key: 'ui.toasts', label: 'Уведомления Windows', type: 'boolean', default: true, help: 'Когда задача закончилась, а окна Deepe закрыты', agent: 'ask' },
      { key: 'ui.sound', label: 'Звук уведомлений', type: 'boolean', default: false, help: 'Короткий сигнал по завершении задачи', agent: 'ask', showIf: [{ key: 'ui.toasts', values: [true] }] },
      { key: 'ui.longConfirm', label: 'Подтверждать отправку длинных сообщений', type: 'boolean', default: true, help: 'Перед отправкой длинного текста показать его целиком: «Отправить» или «Вернуть в поле». Надиктованное голосом уходит без окна' },
      { key: 'ui.longConfirmChars', label: 'Длинное сообщение: от скольких символов', type: 'number', min: 200, max: 5000, step: 50, default: 700, help: 'Короткие сообщения уходят сразу, без окна', showIf: [{ key: 'ui.longConfirm', values: [true] }] }
    ]
  },
  {
    id: 'text',
    title: 'Размер текста',
    description: 'Общий множитель умножает каждый ползунок ниже: при 1.1 и чате 120% буквы чата крупнее обычных в 1.32 раза. Итог не меньше 50% и не больше 200%: мельче буквы не читаются, крупнее не помещаются в окна.',
    fields: [
      { key: 'ui.fontScale', label: 'Общий множитель', type: 'range', min: 0.05, max: 2, step: 0.05, unit: '×', default: 1, help: 'Сразу для всех окон: 1 без изменений, 1.1 крупнее на 10%, 0.6 мельче на 40%', agent: 'ask' },
      { key: 'ui.fontChat', label: 'Чат', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Лента и поле ввода в большом окне и в окне «На весь экран»', agent: 'ask' },
      { key: 'ui.fontPopup', label: 'Маленькое окно чата', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Всё окно рядом с Дипи', agent: 'ask' },
      { key: 'ui.fontMini', label: 'Строка быстрого вопроса', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Строка над Дипи: вопрос и короткий ответ', agent: 'ask' },
      { key: 'ui.fontSettings', label: 'Настройки', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Вкладка «Настройки» с разделами', agent: 'ask' },
      { key: 'ui.fontStats', label: 'Статистика', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Вкладка «Статистика»: графики и таблицы', agent: 'ask' },
      { key: 'ui.fontPlugins', label: 'Плагины', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Вкладка «Плагины», окна и вкладки плагинов, их настройки', agent: 'ask' },
      { key: 'ui.fontWindows', label: 'Меню и заголовки окон', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Заголовки и вкладки окон, меню по правому клику, выпадающие списки, уведомления, рамка управления ПК', agent: 'ask' },
      { key: 'ui.fontWelcome', label: 'Знакомство', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Окно «Знакомство» с Дипи', agent: 'ask' },
      { key: 'ui.fontPhone', label: 'Сайт на телефоне', type: 'range', min: 50, max: 200, step: 5, unit: '%', default: 100, help: 'Ещё один множитель поверх остальных, только на телефоне (плагин «Удалённый доступ»)', agent: 'ask' }
    ]
  },
  {
    id: 'system',
    title: 'Система',
    fields: [
      { key: 'system.autostart', label: 'Запускать с Windows', type: 'boolean', default: true, agent: 'ask' },
      { key: 'system.alwaysOnTopPanel', label: 'Панель поверх окон', type: 'boolean', default: true, agent: 'ask' },
      { key: 'system.autoUpdate', label: 'Автоматически обновляться с GitHub', type: 'boolean', default: true, agent: 'ask' },
      { key: 'system.updateIntervalHours', label: 'Проверять обновления, ч', type: 'number', min: 1, max: 72, step: 1, default: 6, agent: 'ask', showIf: [{ key: 'system.autoUpdate', values: [true] }] }
    ]
  },
  {
    id: 'plugins',
    title: 'Плагины',
    description: 'Каталог плагинов на вкладке «Плагины». Плагины каталога Deepe работают с правами приложения. Плагины другого каталога работают в песочнице с разрешениями, которые ты выдал.',
    fields: [
      { key: 'plugins.catalogUrl', label: 'Адрес каталога плагинов', type: 'text', default: 'https://raw.githubusercontent.com/whiskm/deepe/main/plugins/catalog.json', help: 'Пусто — только каталог, встроенный в Deepe. Обычный каталог лежит в репозитории Deepe' }
    ]
  },
  {
    id: 'schedule',
    title: 'Задачи по расписанию',
    description: 'Дипи открывает отдельный чат для каждого запуска. Время берёт с часов компьютера.',
    fields: [
      { key: 'schedule.enabled', label: 'Выполнять задачи по расписанию', type: 'boolean', default: true, agent: 'guarded' },
      { key: 'schedule.confirmTimeoutMin', label: 'Сколько минут ждать разрешения', type: 'number', min: 1, max: 120, step: 1, default: 10, agent: 'guarded', help: 'Если не ответишь, Дипи отклонит действие и продолжит задачу' },
      { key: 'schedule.catchUp', label: 'Пропуски для новых задач', type: 'select', default: 'once', agent: 'ask', options: [
        { value: 'once', label: 'Выполнить один раз за последние сутки' }, { value: 'skip', label: 'Пропустить' }
      ] }
    ]
  },
  {
    id: 'mcp',
    title: 'Серверы MCP',
    description:
      'Серверы MCP дают Дипи инструменты других программ и сервисов: GitHub, Notion, базы данных, браузер. Сервер это программа на ПК (npx, uvx) или адрес в интернете. ' +
      'Ключи хранятся зашифрованными. Перед вызовом, который может изменить данные, Дипи спрашивает, если серверу не включено «Доверять».',
    fields: [
      { key: 'mcp.timeoutSec', label: 'Ожидание ответа инструмента, с', type: 'number', min: 10, max: 1800, step: 10, default: 120, agent: 'ask', help: 'Долгие инструменты могут продлевать ожидание сами, присылая ход работы' }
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

/** Заменить варианты поля select с dynamic (скины плагинов). true: варианты изменились. */
export function setFieldOptions(key: string, options: Array<{ value: string; label: string }>): boolean {
  const field = fieldByKey(key)
  if (!field || field.type !== 'select' || !field.dynamic) return false
  const next = options.map((o) => ({ value: o.value, label: o.label }))
  if (JSON.stringify(field.options ?? []) === JSON.stringify(next)) return false
  field.options = next
  return true
}

export function fieldByKey(key: string): FieldDef | undefined {
  return allFields().find((f) => f.key === key)
}

/** Видно ли поле при этих значениях (условия showIf). Значения нет: берётся умолчание из схемы. */
export function fieldVisible(field: FieldDef, values: Record<string, string | number | boolean>): boolean {
  return (field.showIf ?? []).every((c) => c.values.includes(values[c.key] ?? fieldByKey(c.key)?.default ?? ''))
}
