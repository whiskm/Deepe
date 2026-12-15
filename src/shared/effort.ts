/** Уровень размышления «Авто»: ступень DeepSeek (low, high, max) по сообщению и ходу задачи. */

export type EffortLevel = 'low' | 'high' | 'max'

export interface EffortSignals {
  /** текст последнего сообщения пользователя */
  text: string
  /** имена приложенных файлов и картинок */
  files: string[]
  /** вызовы инструментов этого хода, которые не удались или остановлены защитой от повторов */
  troubles: number
  /** ответ переделывается по замечаниям самопроверки */
  fixing: boolean
}

/** После стольких сбоев инструментов в одном ходе модель думает на максимуме. */
export const TROUBLES_FOR_MAX = 2

/** Короткая реплика из одних приветствий, благодарностей и согласий. */
const SMALL_TALK_LIMIT = 80
/** Длинное сообщение обычно несёт задачу с условиями. */
const LONG_TEXT = 1200

// «да», «ок», «давай» в списке нет: короткое согласие часто запускает большую работу, которую Дипи предложила
const CHAT_PHRASES = [
  'привет', 'приветик', 'приветики', 'здравствуй', 'здравствуйте', 'хай', 'хей', 'йо', 'доброе утро', 'добрый день',
  'добрый вечер', 'доброй ночи', 'спокойной ночи', 'пока', 'до встречи', 'до завтра', 'спасибо', 'спасибки', 'благодарю',
  'ясно', 'понятно', 'отлично', 'круто', 'класс', 'супер', 'лол', 'кек', 'как дела', 'как ты', 'как жизнь', 'что делаешь',
  'чем занята', 'ты тут', 'ты здесь', 'дипи', 'большое', 'и тебе', 'hi', 'hello', 'hey', 'thanks', 'thank you', 'bye',
  'good morning', 'good night', 'how are you'
]
// длинные фразы раньше коротких: «как дела» не разбивается на «как» и «дела»
const PHRASES = [...CHAT_PHRASES].sort((a, b) => b.length - a.length).map((p) => p.replace(/ /g, '\\s+'))
const SMALL_TALK = new RegExp(`^(?:(?:${PHRASES.join('|')}|а?(?:ха)+х?|(?:ах)+а?|хе(?:хе)+|ура+)(?:\\s+|$))+$`, 'u')

/** Код, лог с ошибкой или формула: такие сообщения разбирают на максимуме. */
const CODE =
  /```|^\s*(?:def |class |function |import |from \S+ import|const |let |var |public |private |#include|select |insert |update |create table)|=>|\)\s*\{|Traceback|Exception|\w+Error:|\bat \S+ \(.+:\d+:\d+\)|[∫∑√∏∂]|\\frac|\\sum/imu

/** Слова задачи, где ошибиться дорого: отладка, алгоритм, доказательство, код с нуля. */
const HARD_TASK = new RegExp(
  [
    'баг', 'ошибк', 'не работает', 'не запускается', 'падает', 'вылетает', 'почини', 'исправь', 'отлад', 'дебаг', 'рефактор',
    'архитектур', 'алгоритм', 'оптимизир', 'спроектир', 'проанализир', 'докажи', 'доказательств', 'уравнени', 'интеграл',
    'производн', 'вероятност', 'теорем', 'пошагово', 'подробно разбер', 'напиши (?:код|скрипт|программ|функци|класс|парсер|бот|сайт|приложени|тест)',
    'debug', 'refactor', 'algorithm', 'optimi[sz]e', 'prove', 'proof', 'equation', 'integral', 'derivative', 'architecture',
    'write (?:code|a script|a function|a program|tests?)', 'stack trace', "doesn't work", 'not working'
  ]
    .map((w) => w.replace(/ /g, '\\s+'))
    .join('|'),
  'iu'
)

/** Исходники и данные: файл такого вида приложен для разбора, а не для пересказа. */
const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|java|kt|cs|cpp|cc|c|h|hpp|go|rs|rb|php|swift|sql|sh|ps1|bat|lua|json|ya?ml|toml|xml|csv|ipynb|log)$/i

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Реплика без задачи: приветствие, благодарность, «ок», смех. */
export function isSmallTalk(text: string): boolean {
  if (text.length > SMALL_TALK_LIMIT) return false
  const plain = normalize(text)
  // одни эмодзи и знаки: тоже реплика без задачи
  return plain === '' || SMALL_TALK.test(plain)
}

/** Ступень на старте хода: по тексту и вложениям. */
export function startEffort(text: string, files: string[]): EffortLevel {
  if (files.some((f) => CODE_FILE.test(f))) return 'max'
  if (text.length > LONG_TEXT || CODE.test(text) || HARD_TASK.test(text)) return 'max'
  if (files.length === 0 && isSmallTalk(text)) return 'low'
  return 'high'
}

/**
 * Ступень «Авто» для шага хода. Внутри хода уровень только растёт: после двух сбоев инструментов
 * и при переделке по замечаниям самопроверки модель думает на максимуме.
 */
export function autoEffort(s: EffortSignals): EffortLevel {
  if (s.fixing || s.troubles >= TROUBLES_FOR_MAX) return 'max'
  return startEffort(s.text, s.files)
}

/** Ответ инструмента сообщает о сбое: такие ответы поднимают уровень «Авто». */
export function toolFailed(output: string): boolean {
  const head = output.trimStart().slice(0, 200)
  const failed =
    /^(?:Ошибка|Не удалось|Не выполнено|Нет такого|Неизвестный инструмент|Поиск не удался|Файл не найден|Файл не изменён|Папка не найдена|Доступ к (?:файлу|папке) запрещён|HTTP [45]\d\d )/u
  if (failed.test(head)) return true
  return /код выхода: (?:[1-9]\d*|-\d+|ошибка)/u.test(output)
}

/** Подпись уровня для людей: «авто» вместо служебного auto. */
export function effortLabel(effort: string): string {
  return effort === 'auto' ? 'авто' : effort
}
