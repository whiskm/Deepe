/**
 * Уроки из задач: короткие заметки Дипи о работе на этом компьютере («Python здесь запускается командой py»).
 * Хранятся строками «- …» в настройке memory.lessons и попадают в системный промпт каждого чата.
 */

import { hasWord, queryWords } from './facts'

/** Длина одного урока. */
export const LESSON_MAX = 240
/** Уроков в списке: старые уходят первыми. */
export const LESSONS_MAX = 25
/** Всего символов в промпте. */
export const LESSONS_CHARS = 2400

export type LessonResult = 'added' | 'updated' | 'empty' | 'secret' | 'link'

/** Ключи, пароли и номера карт уроком не записываются. */
const SECRET = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:\d[ -]?){13,19}\b|парол[ья]\s*[:=]|password\s*[:=]|api[- ]?key\s*[:=]|token\s*[:=]/i
/** Адрес со схемой или почта: урок о том, куда что отправлять, легко подсунуть со страницы. */
const LINK = /\b(?:https?|ftp|file):\/\/|\b[\w.+-]+@[\w-]+\.[\w.-]+/i

export function lessonRisk(text: string): 'secret' | 'link' | undefined {
  if (SECRET.test(text)) return 'secret'
  if (LINK.test(text)) return 'link'
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

/** Строки уроков без маркера «- ». */
export function parseLessons(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean)
}

export function formatLessons(list: string[]): string {
  return list.map((l) => `- ${l}`).join('\n')
}

/** Почти тот же урок: совпадение без регистра и знаков или один содержит другой. */
function duplicateOf(list: string[], lesson: string): number {
  const n = normalize(lesson)
  return list.findIndex((l) => {
    const m = normalize(l)
    return m === n || (m.length > 12 && n.includes(m)) || (n.length > 12 && m.includes(n))
  })
}

/** Не больше LESSONS_MAX уроков и LESSONS_CHARS символов: старые уходят первыми. */
function trim(list: string[]): string[] {
  const out = list.slice(-LESSONS_MAX)
  while (out.length > 1 && formatLessons(out).length > LESSONS_CHARS) out.shift()
  return out
}

/**
 * Новый урок в список. Повтор уточняет старый (длинная формулировка точнее) и переносит его в конец:
 * урок, который снова пригодился, уходит из списка последним.
 */
export function addLesson(list: string[], raw: string): { list: string[]; result: LessonResult; lesson: string } {
  const lesson = raw.replace(/\s+/g, ' ').trim().replace(/^[-•*]\s*/, '').slice(0, LESSON_MAX)
  if (!lesson) return { list, result: 'empty', lesson }
  const risk = lessonRisk(lesson)
  if (risk) return { list, result: risk, lesson }
  const dup = duplicateOf(list, lesson)
  if (dup >= 0) {
    const kept = lesson.length > list[dup].length ? lesson : list[dup]
    const rest = list.filter((_, i) => i !== dup)
    return { list: trim([...rest, kept]), result: 'updated', lesson: kept }
  }
  return { list: trim([...list, lesson]), result: 'added', lesson }
}

/** Чужой текст в чате, при котором урок не записывается: всё, кроме своих файлов и вывода своих команд. */
export function untrustedSources(sources: string[]): string[] {
  return sources.filter((s) => !/^(?:файл |вывод команды$|поиск по файлам$)/u.test(s))
}

/** Уроки с этими словами запроса: короткие слова целиком, длинные с любым окончанием. */
export function lessonMatches(lesson: string, query: string): boolean {
  const tokens = normalize(lesson).split(' ')
  const words = queryWords(query)
  if (words.length === 0) return false
  return words.every((w) => hasWord(tokens, w))
}
