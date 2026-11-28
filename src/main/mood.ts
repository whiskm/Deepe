import { moodToReaction } from '../shared/animations'

/** Тег эмоции в начале ответа: [[mood:cry]] */
const HEAD = /^\s*\[\[\s*mood\s*[:=]\s*([a-z_-]+)\s*\]\]\s*/i
/** Тег в любом месте текста (модель иногда ставит его в конец). */
const ANY = /[ \t]*\[\[\s*mood\s*[:=]\s*([a-z_-]*)\s*\]\][ \t]*\n?/gi
/** Начало, которое ещё может дорасти до тега: «[», «[[mo», «[[mood:sa», «[[mood:sad]». */
const PARTIAL = /^\[(\[\s*(m(o(o(d\s*([:=]\s*[a-z_-]*\s*\]?)?)?)?)?)?)?$/i

/** Убирает все теги эмоций из текста. mood: реакция первого распознанного тега. */
export function extractMood(text: string): { text: string; mood: string | null } {
  let mood: string | null = null
  const cleaned = text.replace(ANY, (_all, name: string) => {
    if (mood === null && name) mood = moodToReaction(name)
    return ''
  })
  return { text: cleaned === text ? text : cleaned.replace(/^\s+/, ''), mood }
}

/**
 * Вырезает тег эмоции из начала потока ответа, чтобы пользователь его не видел.
 * Текст держится в буфере, только пока он похож на начало тега (обычно 0 символов).
 */
export class MoodStream {
  private head = ''
  private decided = false
  mood: string | null = null

  constructor(
    private readonly onText: (text: string) => void,
    private readonly onMood: (mood: string) => void
  ) {}

  push(chunk: string): void {
    if (this.decided) {
      this.onText(chunk)
      return
    }
    this.head += chunk
    const probe = this.head.replace(/^\s+/, '')
    if (!probe) return
    const match = HEAD.exec(probe)
    if (match) {
      const rest = probe.slice(match[0].length)
      // тег мог прийти без хвоста пробелов: ждём, пока станет ясно, что он закончился
      if (!rest && probe.length < 40 && !/\]\]\s+$/.test(probe)) return
      this.decided = true
      const mood = moodToReaction(match[1])
      if (mood) {
        this.mood = mood
        this.onMood(mood)
      }
      if (rest) this.onText(rest)
      return
    }
    if (probe.length < 40 && PARTIAL.test(probe)) return
    this.decided = true
    this.onText(this.head)
  }

  /** Конец потока: отдать то, что осталось в буфере. */
  end(): void {
    if (this.decided) return
    this.decided = true
    const match = HEAD.exec(this.head)
    if (match) {
      const mood = moodToReaction(match[1])
      if (mood) {
        this.mood = mood
        this.onMood(mood)
      }
      const rest = this.head.replace(/^\s+/, '').slice(match[0].length)
      if (rest) this.onText(rest)
      return
    }
    if (this.head) this.onText(this.head)
  }
}
