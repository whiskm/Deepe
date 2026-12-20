import { hasProfileRoot, isUnsafeExperienceTextExceptProfilePath, PROFILE_ROOT, type LearningTurnInput } from './experienceLearn'

/**
 * Обезличивание путей профиля в копии хода для фонового разбора «Опыта».
 * Путь профиля (C:\Users\имя\…, /home/имя/…, /Users/имя/…) заменяется на PROFILE_DIR,
 * имя из пути в остальном тексте на PROFILE_NAME. История чата, команды и область проекта
 * не меняются: правится только копия, которая уходит аналитику.
 *
 * Порядок проверок:
 * - исходный текст сначала проверяется на секреты, ссылки и внедрённые инструкции, без правила путей:
 *   замена пути не должна скрыть секрет внутри или рядом с ним;
 * - имя без завершающего разделителя («C:\Users\Иван Петров» в конце фразы) неоднозначно:
 *   такой путь остаётся как есть, и ход получает обычный отказ unsafe_input;
 * - корень профиля ищет тот же детектор, что и фильтр (PROFILE_ROOT): любой оставшийся корень закрывает разбор;
 * - результат проверяется повторно тем же фильтром, что и любой ход (evaluateLearningWorthiness).
 * Заменители не являются переменными окружения: модель не может выполнить их как путь.
 */
export const PROFILE_DIR = '[папка профиля]'
export const PROFILE_NAME = '[пользователь]'

// Общий с фильтром детектор: замена не распознаёт форм, которых не видит проверка, и наоборот.
const ROOT = PROFILE_ROOT
// Имя завершается разделителем пути: граница однозначна, допустимы пробелы и кириллица.
const SEPARATED = new RegExp(`${ROOT}([^\\\\/:*?"<>|\\r\\n,;()\\[\\]{}]{1,40}?)(?=[\\\\/])`, 'giu')
// Имя без разделителя после него: однозначно только перед концом строки, кавычкой или знаком препинания.
const BARE = new RegExp(`${ROOT}([^\\s\\\\/:*?"<>|,;()\\[\\]{}'\`]{1,40}?)(?=$|[\\r\\n"'\`,;)\\]}]|\\.(?:\\s|$)|\\s)`, 'giu')
// Служебные имена профиля не личные: в остальном тексте их не трогаем.
const GENERIC = new Set(['user', 'users', 'admin', 'administrator', 'public', 'default', 'guest', 'runner', 'root', 'home', 'all users', 'default user'])

export interface RedactedLearningInput {
  input: LearningTurnInput
  /** имена из путей профиля: ответ аналитика с ними отклоняется */
  names: string[]
}

/** Та же нормализация, что у фильтров: без неё имя с символом нулевой ширины прошло бы мимо замены. */
function normal(value: string): string {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '')
}

function clean(value: string): string {
  return value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ')
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Текст содержит одно из имён целым словом, без учёта регистра. */
export function mentionsName(text: string, names: readonly string[]): boolean {
  return names.some(name => nameRegex(name).test(clean(text)))
}

function nameRegex(name: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escape(name)}(?![\\p{L}\\p{N}_])`, 'giu')
}

/**
 * Копия хода без путей профиля и имён из них. Если исходный текст содержит секрет,
 * ссылку или внедрённую инструкцию, возвращается исходный ход без изменений: фильтр откажет.
 */
export function redactProfilePaths(input: LearningTurnInput): RedactedLearningInput {
  const raw = [input.question, input.answer, input.previousAssistant ?? '', ...(input.reviewProblems ?? []), ...input.tools.map(t => t.output)]
  // исходник проверяется всеми правилами, кроме пути: замена пути не должна скрыть секрет, флаг --token или длинную строку
  if (raw.some(isUnsafeExperienceTextExceptProfilePath)) return { input, names: [] }
  const texts = raw.map(normal)
  // без пути профиля ход не меняется
  if (!texts.some(hasProfileRoot)) return { input, names: [] }
  const names = new Set<string>()
  for (const t of texts) for (const m of t.matchAll(SEPARATED)) names.add(m[1].trim())
  const known = (name: string) => [...names].some(n => n.toLowerCase() === name.toLowerCase())
  // имя из нескольких слов («Иван Петров») убираем и по отдельным словам
  const personal = () => {
    const out = new Set<string>()
    for (const n of names) {
      if (n.length < 2 || GENERIC.has(n.toLowerCase())) continue
      out.add(n)
      for (const word of n.split(/\s+/u)) if (word.length >= 3 && !GENERIC.has(word.toLowerCase())) out.add(word)
    }
    return [...out].sort((a, b) => b.length - a.length)
  }

  const redact = (text: string): string => {
    if (!text) return text
    let out = text.replace(SEPARATED, PROFILE_DIR)
    out = out.replace(BARE, (match, name: string, offset: number, whole: string) => {
      const next = whole[offset + match.length]
      // после имени пробел: возможно, это часть имени («Иван Петров»), если имя не встречалось с разделителем
      if (next !== undefined && /\s/u.test(next) && next !== '\n' && next !== '\r' && !known(name)) return match
      names.add(name)
      return PROFILE_DIR
    })
    return out
  }
  // первый проход собирает имена из всех частей хода, второй заменяет
  for (const t of texts) redact(t)
  const finish = (text: string): string => {
    let out = redact(normal(text))
    for (const name of personal()) out = out.replace(nameRegex(name), PROFILE_NAME)
    return out
  }
  const copy: LearningTurnInput = {
    ...input,
    question: finish(input.question),
    answer: finish(input.answer),
    ...(input.previousAssistant !== undefined ? { previousAssistant: finish(input.previousAssistant) } : {}),
    ...(input.reviewProblems ? { reviewProblems: input.reviewProblems.map(finish) } : {}),
    tools: input.tools.map(t => ({ ...t, output: finish(t.output) }))
  }
  const left = personal()
  const parts = [copy.question, copy.answer, copy.previousAssistant ?? '', ...(copy.reviewProblems ?? []), ...copy.tools.map(t => t.output)]
  // имя или корень профиля остались после замены (неоднозначное окончание имени):
  // копия ненадёжна, исходный ход получит отказ фильтра
  if (parts.some(t => hasProfileRoot(t) || mentionsName(t, left))) return { input, names: [] }
  return { input: copy, names: left }
}
