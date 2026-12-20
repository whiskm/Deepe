import { namedProject, type Experience } from './experience'
import { searchPriorityOffset } from './experienceScore'
import { hasWord, normalizeFact } from './facts'

export function projectMismatch(project: string | undefined, item: Pick<Experience, 'situation' | 'title' | 'fix'>): boolean {
  if (!project) return false
  const scope = namedProject(item.situation) ?? namedProject(item.title)
  if (scope) return scope !== project
  // У старых карточек без области не подставляем параметры чужой сборки.
  return /--(?:profile|schema|config|target|preset|configuration)\b|(?:^|\s)-c\s/iu.test(item.fix) &&
    !normalizeFact(item.title + ' ' + item.situation).split(' ').includes(project)
}

export interface ExperienceQuery {
  query?: string
  tag?: string
  limit?: number
  /** Автоподбор требует совпадения с задачей, а не только с текстом решения. */
  automatic?: boolean
  scope?: string
  /** Управляемое время для детерминированного учёта свежести при тестировании. */
  now?: number
}

const ignore = new Set((
  'как что где когда этот эта это эти для или при без под над тут вот там еще мне мой меня тебе надо нужно ' +
  'можно можешь пожалуйста давай сделай сделать помоги помогите исправь проверь напиши создай покажи найди ' +
  'попробуй снова теперь опыт раньше прошлый задача задачу проблема проблему ошибка ошибку ошибки работает ' +
  'работать получилось получается файл файлы файле привет спасибо было чтобы после если уже будет ' +
  'нужен сейчас просто весь все самом другой этом раза the for and with how this help please error fix'
).split(' '))

// Общие расширения и названия приложений в русских и английских запросах.
const aliases = new Map<string, string>()
for (const group of ['powerpoint pptx ppt поверпоинт пауэрпоинт', 'word docx ворд', 'excel xlsx эксель экселе экселя',
  'python питон питоне питона пайтон', 'pdf пдф', 'github гитхаб']) {
  const words = group.split(' ')
  for (const word of words) aliases.set(word, words[0])
}

export function experienceTokens(value: string): string[] {
  // Составные имена инструментов и числа со знаком сравниваем целиком.
  const clean = value.normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
    .replace(/(?<![\p{L}\d])[-−](?=\d)/gu, 'minus').replace(/(?<![\p{L}\d])\+(?=\d)/gu, 'plus')
    .replace(/\bc\+\+/g, 'cplusplus').replace(/\bc#/g, 'csharp')
    .replace(/\b[a-z][a-z\d]*(?:_[a-z\d]+)+\b/g, name => name.replaceAll('_', ''))
  return normalizeFact(clean).split(' ').map(w => /^презентаци(?:я|и|ю|й|ей|ях|ям|ями)$/.test(w) ? 'powerpoint' : aliases.get(w) ?? w)
}

export function isImportantExperienceToken(w: string): boolean {
  return (w.length >= 3 || /\d/.test(w) || /^[a-z]{2}$/.test(w)) && !ignore.has(w)
}

interface Terms {
  title: string[]
  tags: string[]
  task: string[]
  detail: string[]
}

// Внутри хранилища при правке создаётся новый объект. Старые термины уходят вместе с записью.
const indexed = new WeakMap<Experience, Terms>()
function terms(item: Experience): Terms {
  const cached = indexed.get(item)
  if (cached) return cached
  const result = {
    title: experienceTokens(item.title),
    tags: experienceTokens(item.tags.join(' ')),
    task: experienceTokens(item.situation + ' ' + item.error),
    detail: experienceTokens([item.cause, ...item.attempts, item.fix, item.check].join(' '))
  }
  indexed.set(item, result)
  return result
}

function match(words: string[], word: string): boolean {
  // У кодов ошибок и латинских идентификаторов значим каждый символ.
  if (!/^[а-я]+$/.test(word)) return words.includes(word)
  if (hasWord(words, word)) return true
  const base = word.replace(/(?:ами|ями)$/, '')
  return base.length >= 4 && words.some(w => w.startsWith(base) && w.length <= base.length + 3)
}

function weight(t: Terms, word: string): number {
  if (match(t.tags, word)) return 6
  if (match(t.title, word)) return 5
  if (match(t.task, word)) return 3
  return match(t.detail, word) ? 1 : 0
}

/**
 * Только активные записи. Частота показов не считается доказательством успеха.
 * Релевантность текущей задаче остаётся главным критерием: поправка динамического
 * приоритета строго меньше минимального веса совпадения (1).
 */
export function searchExperience(items: Iterable<Experience>, options: ExperienceQuery): Experience[] {
  const { query = '', automatic = false } = options
  // В рабочем поиске вызывающий код не передаёт время; без значения по умолчанию
  // пассивный штраф за давность никогда не применялся бы к приоритету.
  const priorityNow = options.now ?? Date.now()
  const tag = options.tag?.trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-') ?? ''
  const requested = options.limit ?? 5
  const limit = Number.isInteger(requested) ? Math.min(20, Math.max(1, requested)) : 5
  const words = [...new Set(experienceTokens(query.slice(0, 4096)).filter(isImportantExperienceToken))].slice(0, 24)
  if (!words.length && (!tag || query.trim())) return []
  // Год в теме доклада не должен скрывать опыт оформления презентаций.
  const codePattern = /(?:ошибк[аиуе]?|код|error|http|status)\s*[:№#]?\s*([-+−]?\d+)/giu
  const codes = words.length === 1 && /^(?:minus|plus)?\d+$/.test(words[0])
    ? words : [...query.slice(0, 4096).matchAll(codePattern)].map(m => experienceTokens(m[1])[0]).slice(0, 8)
  const project = automatic ? namedProject(query) : undefined
  const ranked: { item: Experience; score: number; priority: number }[] = []
  for (const item of items) {
    if (item.scope !== options.scope) continue
    if (item.archivedAt !== null || (tag && !item.tags.includes(tag))) continue
    if (projectMismatch(project, item)) continue
    const t = terms(item)
    let score = 0
    let anchors = 0
    for (const word of words) {
      const value = weight(t, word)
      if (value >= 3 && !/^\d+$/.test(word)) anchors++
      score += value
    }
    if (words.length && !score) continue
    if (codes.length ? !codes.some(code => weight(t, code) >= 3) : automatic && !anchors) continue
    const priority = score + searchPriorityOffset(item, priorityNow)
    ranked.push({ item, score, priority })
  }
  ranked.sort((a, b) =>
    b.score - a.score ||
    b.priority - a.priority ||
    b.item.updatedAt - a.item.updatedAt ||
    a.item.id.localeCompare(b.item.id)
  )
  return ranked.slice(0, limit).map(hit => hit.item)
}
