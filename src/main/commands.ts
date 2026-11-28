export type AppAction =
  | AnimationAction
  | 'open_settings'
  | 'open_stats'
  | 'open_chat'
  | 'open_dialog'
  | 'sleep'
  | 'wake'
  | 'pilot_start'
  | 'pilot_stop'
  | 'version'
  | 'animations_all'
  | 'input_diag'

export interface AppCommand {
  action: AppAction
  reply: string
}

// Одни и те же имена доступны быстрым командам и инструменту app_control.
export const ANIMATIONS = {
  show_happy: { mode: 'happy', reply: 'Радуюсь!', words: /^(радост[ьи]|радуюсь|радуешься|улыбку|улыбаешься|счастье|happy)$/ },
  show_cry: { mode: 'cry', reply: 'Показываю, как я плачу.', words: /^(плач|слезы|грусть|грусти|плачешь|грустишь|sad|cry)$/ },
  show_wave: { mode: 'wave', reply: 'Машу тебе рукой!', words: /^(приветствие|приветствия|машешь рукой|wave)$/ },
  show_laugh: { mode: 'laugh', reply: 'Смеюсь!', words: /^(смех|смеха|смеешься|laugh)$/ },
  show_surprise: { mode: 'surprised', reply: 'Удивляюсь!', words: /^(удивление|удивления|удивляешься|surprise)$/ },
  show_celebrate: { mode: 'celebrate', reply: 'Праздную!', words: /^(праздник|празднования|празднуешь|celebrate)$/ },
  show_yawn: { mode: 'yawn', reply: 'Зеваю!', words: /^(зевок|зевка|зеваешь|yawn)$/ }
} as const

type AnimationAction = keyof typeof ANIMATIONS

const GESTURES: Record<string, AnimationAction> = {
  'улыбнись': 'show_happy', 'порадуйся': 'show_happy', 'поплачь': 'show_cry',
  'заплачь': 'show_cry', 'помаши': 'show_wave', 'помаши рукой': 'show_wave',
  'посмейся': 'show_laugh', 'удивись': 'show_surprise', 'зевни': 'show_yawn'
}

export function socialReaction(raw: string): 'happy' | 'cry' | null {
  // Начало реплики или новое предложение. Чужие цитаты и «ты не глупая» не совпадают.
  const text = normalize(raw).replace(/[«“"][^»”"]*[»”"]/g, '').replace(PREFIX, '')
  const address = /(?:^|[.!?]\s+)(?:ты\s+)?(?:(?:такая|просто|вообще|полная|очень)\s+)*(умница|умничка|молодец|лучшая|классная|крутая|супер|отлично справилась|хорошая работа|спасибо|бестолковая|бесполезная|тупая|тупица|дура|глупая|идиотка|плохо справилась)(?=$|[\s,.!?])/u
  const word = text.match(address)?.[1]
  if (!word) return null
  return /^(бестолковая|бесполезная|тупая|тупица|дура|глупая|идиотка|плохо справилась)$/.test(word) ? 'cry' : 'happy'
}

const OPEN_VERB = /^(открой|открывай|открыть|покажи|показать|запусти|запустить|перейди|зайди|вызови|open|show)(\s|$)/

// обращение и вежливые слова в начале: «Дипи, пожалуйста, открой настройки»
const PREFIX = /^((дипи|deepe|дипа|эй|слушай|ну|давай|пожалуйста|плиз|please|можешь|можно|могла бы ты|будь добра)[\s,]+)+/
// вопросы про то, «как» что-то сделать, — это вопрос к модели, а не команда
const QUESTION = /^(как|почему|зачем|что|где|когда|куда|сколько|какой|какая|какие|можно ли|а как|how|why|what|where|when)(\s|$)/

function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.!…]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Быстрые команды приложению: выполняются мгновенно, без обращения к модели.
 * Возвращает null, если текст не похож на команду (тогда идёт обычный чат).
 */
export function parseAppCommand(raw: string): AppCommand | null {
  let text = normalize(raw)
  if (!text || text.length > 70) return null
  if (QUESTION.test(text)) return null
  const polite = PREFIX.test(text)
  text = text.replace(PREFIX, '').replace(/[,\s]+(пожалуйста|плиз|please)$/, '').trim()
  // «можешь открыть настройки?» — просьба; «настройки?» без глагола — вопрос
  if (text.endsWith('?')) {
    if (!polite) return null
    text = text.replace(/\?+$/, '').trim()
  }
  if (!text) return null

  const gesture = Object.hasOwn(GESTURES, text) ? GESTURES[text] : undefined
  if (gesture) return { action: gesture, reply: ANIMATIONS[gesture].reply }
  const request = text.match(/^(?:покажи|показать|изобрази|сыграй|включи|show)[,\s]+(?:(?:мне|свою|своё|свое|как ты|анимацию|эмоцию)\s+)*(.+)$/)
  if (request) {
    for (const action of Object.keys(ANIMATIONS) as AnimationAction[]) {
      if (ANIMATIONS[action].words.test(request[1])) return { action, reply: ANIMATIONS[action].reply }
    }
  }

  if (/^(версия|version)$/.test(text)) return { action: 'version', reply: '' }

  // «проверь управление пк»: диагностика helper без кликов, отчёт прямо в чат
  if (/^(проверь|проверить|протестируй|диагностика|тест)\s.{0,24}(управлени|ввод|мыш|клик|пилот|pilot)/.test(text)) {
    return { action: 'input_diag', reply: '' }
  }

  // «покажи все анимации» без модели: мгновенно и бесплатно; про отдельные анимации решает модель
  if (/^(покажи|показать|проиграй|продемонстрируй|show)\s+(мне\s+)?(все|всё|all)\s+(свои\s+|твои\s+)?(анимации|эмоции|позы|animations)$/.test(text)) {
    return { action: 'animations_all', reply: '' }
  }

  if (/^(усни|засни|спи|спать|иди спать|ложись( спать)?|отдохни|спрячься|sleep)$/.test(text)) {
    return { action: 'sleep', reply: 'Ухожу в режим ожидания.' }
  }
  if (/^(проснись|вставай|встань|wake( up)?)$/.test(text)) {
    return { action: 'wake', reply: 'Просыпаюсь.' }
  }

  if (/^(включи|включить|возьми|взять|активируй|начни)\s.{0,24}(управлен|пилот|pilot)/.test(text)) {
    return { action: 'pilot_start', reply: 'Включаю управление компьютером. TAB вернёт управление.' }
  }
  if (/^(выключи|выключить|верни|вернуть|отпусти|заверши|останови|стоп)\s.{0,24}(управлен|пилот|pilot)/.test(text) || /^отпусти$/.test(text)) {
    return { action: 'pilot_stop', reply: 'Возвращаю управление.' }
  }

  const withVerb = OPEN_VERB.test(text)
  if (/настройк/.test(text) && (withVerb || text === 'настройки')) {
    return { action: 'open_settings', reply: 'Открываю настройки.' }
  }
  if (/(статистик|расход|трат)/.test(text) && (withVerb || text === 'статистика')) {
    return { action: 'open_stats', reply: 'Открываю статистику.' }
  }
  if (/(диалог|окошко)/.test(text) && withVerb) {
    return { action: 'open_dialog', reply: 'Открываю диалог.' }
  }
  if (/(панель|чат)/.test(text) && withVerb) {
    return { action: 'open_chat', reply: 'Открываю панель.' }
  }

  return null
}
