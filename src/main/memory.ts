import { get, setValue } from './settings'
import { getApiKey } from './secrets'
import { streamCompletion } from './llm'
import { estimateCost } from './pricing'
import { recordSpend } from './ledger'

/**
 * Память между чатами: короткие факты о пользователе, по одному на строку «- …».
 * Хранится в настройке memory.notes, поэтому её видно и можно править в Настройки → Память.
 * Попадает в системный промпт каждого нового диалога.
 */

/** Больше этого память сжимается моделью в краткую выжимку. */
export const MEMORY_SOFT_LIMIT = 1800
/** Жёсткий предел: в промпт уходит не больше. */
export const MEMORY_HARD_LIMIT = 3000
const FACT_MAX = 240

let onChange: () => void = () => {}

/** main рассылает новые настройки окнам, когда память поменялась. */
export function onMemoryChange(cb: () => void): void {
  onChange = cb
}

export function memoryEnabled(): boolean {
  return get<boolean>('memory.enabled') !== false
}

export function memoryNotes(): string {
  return String(get<string>('memory.notes') ?? '').trim()
}

/** Строки памяти без маркера «- ». */
export function memoryFacts(notes = memoryNotes()): string[] {
  return notes
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean)
}

function save(facts: string[]): void {
  setValue('memory.notes', facts.map((f) => `- ${f}`).join('\n'))
  onChange()
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

/** Почти тот же факт уже есть: совпадение без учёта регистра и знаков или одно содержит другое. */
function duplicateOf(facts: string[], fact: string): number {
  const n = normalize(fact)
  return facts.findIndex((f) => {
    const m = normalize(f)
    return m === n || (m.length > 12 && n.includes(m)) || (n.length > 12 && m.includes(n))
  })
}

/** Ключи, пароли и номера карт в память не пишем, даже если попросили. */
const SECRET = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:\d[ -]?){13,19}\b|парол[ья]\s*[:=]|password\s*[:=]|api[- ]?key\s*[:=]/i

export async function remember(raw: string): Promise<string> {
  const fact = raw.replace(/\s+/g, ' ').trim().replace(/^[-•*]\s*/, '').slice(0, FACT_MAX)
  if (!fact) return 'Нечего запоминать: пустой текст.'
  if (SECRET.test(fact)) return 'Не запоминаю пароли, ключи и номера карт: это небезопасно. Скажи пользователю, что такое лучше хранить в менеджере паролей.'
  const facts = memoryFacts()
  const dup = duplicateOf(facts, fact)
  if (dup >= 0) {
    // уточнение старого факта: заменяем, длинная формулировка обычно точнее
    if (fact.length > facts[dup].length) facts[dup] = fact
    save(facts)
    return `Это уже есть в памяти: «${facts[dup]}».`
  }
  // сжимаем старые факты, новый добавляем после: в выжимке он не потеряется
  const compressed = facts.join('\n').length + fact.length > MEMORY_SOFT_LIMIT ? await compressIfNeeded(true) : false
  save([...memoryFacts(), fact])
  return `Запомнила: «${fact}». Фактов в памяти: ${memoryFacts().length}${compressed ? ' (старые сжала в краткую выжимку)' : ''}.`
}

/**
 * Факт с этим началом: заменить (пустой text убирает его). Например, «Как обращаться к пользователю: …»
 * из быстрой настройки. Возвращает false, если текст похож на секрет.
 */
export function replaceFact(prefix: string, text: string): boolean {
  const value = text.replace(/\s+/g, ' ').trim().slice(0, FACT_MAX - prefix.length - 1)
  if (SECRET.test(value)) return false
  const facts = memoryFacts().filter((f) => !f.startsWith(prefix))
  save(value ? [...facts, `${prefix} ${value}`] : facts)
  return true
}

/** Факт с этим началом без самого начала, или пустая строка. */
export function factAfter(prefix: string): string {
  const fact = memoryFacts().find((f) => f.startsWith(prefix))
  return fact ? fact.slice(prefix.length).trim() : ''
}

/** Слово запроса есть в факте: короткие слова и числа целиком, длинные с любым окончанием («собаку» — «собака»). */
function hasWord(tokens: string[], word: string): boolean {
  if (word.length < 5) return tokens.includes(word)
  const stem = word.slice(0, word.length - 2)
  return tokens.some((t) => t.startsWith(stem))
}

export function forget(raw: string): string {
  const query = normalize(raw)
  if (!query) return 'Не указано, что забыть.'
  const facts = memoryFacts()
  const words = query.split(' ').filter((w) => w.length > 2 || /\d/.test(w))
  const keep = facts.filter((f) => {
    const tokens = normalize(f).split(' ')
    // «забудь про собаку», «забудь номер 3»: в факте есть все значимые слова запроса
    return !(words.length > 0 && words.every((w) => hasWord(tokens, w)))
  })
  const removed = facts.length - keep.length
  if (removed === 0) return `В памяти нет ничего про «${raw.trim()}». Сейчас там:\n${listMemory()}`
  save(keep)
  return `Забыла фактов: ${removed}. Осталось: ${keep.length}.`
}

export function clearMemory(): string {
  const count = memoryFacts().length
  save([])
  return count > 0 ? `Память очищена: удалено ${count} фактов.` : 'Память и так пуста.'
}

export function listMemory(): string {
  const facts = memoryFacts()
  return facts.length > 0 ? facts.map((f) => `- ${f}`).join('\n') : 'Память пуста.'
}

/** Память переросла предел: просим дешёвую модель свести её в краткую выжимку. */
async function compressIfNeeded(force = false): Promise<boolean> {
  const notes = memoryNotes()
  if (!force && notes.length <= MEMORY_SOFT_LIMIT) return false
  if (!notes) return false
  const apiKey = getApiKey()
  const facts = memoryFacts(notes)
  const fallback = (): boolean => {
    // без модели: оставляем самые свежие факты в пределах лимита
    const kept: string[] = []
    let size = 0
    for (const f of [...facts].reverse()) {
      if (size + f.length + 3 > MEMORY_SOFT_LIMIT - FACT_MAX) break
      kept.unshift(f)
      size += f.length + 3
    }
    save(kept)
    return true
  }
  if (!apiKey) return fallback()
  const model = 'deepseek-flash'
  try {
    const result = await streamCompletion({
      baseUrl: String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com'),
      apiKey,
      model,
      messages: [
        {
          role: 'system',
          content:
            'Ты сжимаешь память ассистента о пользователе. Объедини похожие и устаревшие факты, убери мелочи и повторы. ' +
            'Сохрани имя, предпочтения, проекты, договорённости, важные даты. Если факты противоречат друг другу, оставь более поздний (ниже в списке). ' +
            'Ответ: только список, каждый факт с новой строки, начиная с «- », не больше 20 строк и 1200 символов.'
        },
        { role: 'user', content: notes }
      ],
      temperature: 0.2,
      maxTokens: 800,
      thinking: false,
      signal: AbortSignal.timeout(30000)
    })
    const cost = estimateCost(model, result.usage)
    if (cost > 0) {
      recordSpend({
        ts: Date.now(),
        model,
        kind: 'chat',
        tokensIn: Number(result.usage.prompt_tokens ?? 0),
        tokensOut: Number(result.usage.completion_tokens ?? 0),
        cacheHit: Number(result.usage.prompt_cache_hit_tokens ?? 0),
        costUsd: cost,
        label: 'memory'
      })
    }
    const compact = memoryFacts(result.content)
    if (compact.length === 0 || compact.join('\n').length >= notes.length) return fallback()
    save(compact)
    return true
  } catch (err) {
    console.error('[memory] compression failed', err)
    return fallback()
  }
}

/** Блок для системного промпта. */
export function memoryPrompt(auto: boolean): string {
  const lines = [
    'Память между чатами. Ниже то, что ты запомнила о пользователе в прошлых разговорах; это видно в каждом новом диалоге.',
    'Если пользователь просит что-то запомнить, вызови memory с action remember и коротким фактом: одно предложение от третьего лица («Пользователя зовут Артём», «Любит короткие ответы»).',
    'Если просит забыть, вызови forget с ключевыми словами; «забудь всё» — clear. На вопрос «что ты обо мне помнишь» ответь по списку ниже.'
  ]
  if (auto) {
    lines.push(
      'Сама запоминай только устойчивые полезные факты: имя, как обращаться, предпочтения, проекты, договорённости, важные даты. ' +
        'Не запоминай пароли, ключи, номера карт, разовые мелочи и то, что уже есть в списке. Не говори о каждом сохранении, просто продолжай разговор.'
    )
  }
  const facts = memoryFacts()
  lines.push(facts.length > 0 ? `Что ты помнишь:\n${facts.map((f) => `- ${f}`).join('\n').slice(0, MEMORY_HARD_LIMIT)}` : 'Пока ты ничего не запомнила.')
  return lines.join('\n')
}
