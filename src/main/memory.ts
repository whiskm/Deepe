import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { get, setValue } from './settings'
import { getApiKey } from './secrets'
import { streamCompletion, incompleteReason } from './llm'
import { estimateCost } from './pricing'
import { recordSpend } from './ledger'
import { checkBudget } from './limits'
import { duplicateOf, matchFacts } from '../shared/facts'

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
const clearHandlers: Array<() => Promise<number> | number> = []

/** main рассылает новые настройки окнам, когда память поменялась. */
export function onMemoryChange(cb: () => void): void {
  onChange = cb
}

/** Обработчик очистки связанных хранилищ (например, хранилища опыта) при clearMemory. */
export function onMemoryClear(cb: () => Promise<number> | number): () => void {
  clearHandlers.push(cb)
  return () => {
    const idx = clearHandlers.indexOf(cb)
    if (idx >= 0) clearHandlers.splice(idx, 1)
  }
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
  const previous = memoryFacts()
  const origin = readOrigin()
  // забытый помеченный факт ещё звучит в ответе forget: его текст остаётся внешним
  for (const f of previous) if (!facts.includes(f) && isTainted(f, origin)) forgottenTainted.add(f)
  setValue('memory.notes', facts.map((f) => `- ${f}`).join('\n'))
  if (origin.corrupt) {
    // повреждённый файл: все прежние факты считаем помеченными, новые слова пользователя нет
    writeOrigin(previous.filter(f => facts.includes(f)).map(factKey))
  } else if (!origin.broken) {
    // метки только у оставшихся фактов; метка прошлой версии переписывается в текущий ключ
    const kept = [...new Set(facts.filter(f => isTainted(f, origin)).map(factKey))]
    if (kept.length !== origin.marked.size || kept.some(k => !origin.marked.has(k))) writeOrigin(kept)
  }
  onChange()
}

/*
 * Происхождение фактов. Факт, записанный по запросу модели, которая видела внешний текст
 * (страницу, файл, имена файлов) или его пересказ, помечается. Помеченный факт в запросе
 * закрывает фоновое обучение в любом чате, пока его не забудут. Метка привязана к точному тексту:
 * факт, который пользователь переписал сам в настройках, считается его словами.
 * В файле хранятся хэши фактов, без их текста. Запись атомарная. Если файл не читается,
 * все факты считаются помеченными; повреждённый файл при следующей записи заменяется
 * метками на все прежние факты. Новый факт с меткой без записи метки не сохраняется.
 * Граница: факты, записанные до этой версии, меток не имеют и считаются чистыми.
 */
const ORIGIN_FILE = 'memory-origin.json'
const forgottenTainted = new Set<string>()
let taintedShows = 0

interface Origin {
  /** хэши помеченных фактов */
  marked: Set<string>
  /** файл не прочитан: все факты считаются помеченными */
  broken: boolean
  /** файл прочитан, но испорчен: его можно заменить */
  corrupt: boolean
}

function originPath(): string {
  return join(app.getPath('userData'), ORIGIN_FILE)
}

/** Факт в той форме, в какой его вернёт memoryFacts: пробелы схлопнуты, по краям нет. */
function normalFact(fact: string): string {
  return fact.replace(/\s+/g, ' ').trim()
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function factKey(fact: string): string {
  return hash(normalFact(fact))
}

function readOrigin(): Origin {
  let raw: string
  try {
    if (!existsSync(originPath())) return { marked: new Set(), broken: false, corrupt: false }
    raw = readFileSync(originPath(), 'utf8')
  } catch (err) {
    console.error('[memory] cannot read origin', err)
    return { marked: new Set(), broken: true, corrupt: false }
  }
  try {
    const data = JSON.parse(raw) as { tainted?: unknown }
    if (!Array.isArray(data.tainted) || data.tainted.some(f => typeof f !== 'string')) throw new Error('bad shape')
    // текст вместо хэша остался от первой версии меток
    return { marked: new Set((data.tainted as string[]).map(f => (/^[0-9a-f]{64}$/.test(f) ? f : factKey(f)))), broken: false, corrupt: false }
  } catch (err) {
    console.error('[memory] origin file is damaged', err)
    return { marked: new Set(), broken: true, corrupt: true }
  }
}

function writeOrigin(keys: Iterable<string>): boolean {
  const tmp = `${originPath()}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify({ tainted: [...new Set(keys)] }), 'utf8')
    renameSync(tmp, originPath())
    return true
  } catch (err) {
    console.error('[memory] cannot write origin', err)
    return false
  }
}

function isTainted(fact: string, origin: Origin): boolean {
  // до исправления метка могла записаться для факта с пробелом на конце после обрезки до FACT_MAX
  return origin.broken || origin.marked.has(factKey(fact)) || origin.marked.has(hash(`${normalFact(fact)} `))
}

/** Пометить факты. false: метку записать не удалось, факт сохранять нельзя. */
function markTainted(facts: string[]): boolean {
  if (facts.length === 0) return true
  const origin = readOrigin()
  // файл не читается: слить метки нельзя, перезапись потеряла бы чужие метки
  if (origin.broken && !origin.corrupt) return false
  const base = origin.corrupt ? memoryFacts().map(factKey) : [...origin.marked]
  return writeOrigin([...base, ...facts.map(factKey)])
}

/** Помеченные факты из тех, что уходят в запрос к модели (memoryData). */
export function taintedFactsShown(): string[] {
  if (!memoryEnabled()) return []
  const origin = readOrigin()
  return shownFacts().filter(f => isTainted(f, origin))
}

/** Сколько раз помеченные факты ушли в запрос: ход сравнивает число до и после сборки запроса. */
export function taintedShowCount(): number {
  return taintedShows
}

/** Текст содержит помеченный факт, в том числе уже забытый: ответ инструмента памяти пересказывает его. */
export function mentionsTaintedFact(text: string): boolean {
  if (!text) return false
  const origin = readOrigin()
  for (const f of memoryFacts()) if (isTainted(f, origin) && text.includes(f)) return true
  for (const f of forgottenTainted) if (text.includes(f)) return true
  return false
}

/** Ключи, пароли и номера карт в память не пишем, даже если попросили. */
const SECRET = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:\d[ -]?){13,19}\b|парол[ья]\s*[:=]|password\s*[:=]|api[- ]?key\s*[:=]/i

const ORIGIN_FAILED = 'Не запомнила: не удалось записать, откуда взят факт. Память не изменена.'

/** tainted: факт пишется по запросу модели, которая видела внешний текст или его пересказ. */
export async function remember(raw: string, tainted = false): Promise<string> {
  // обрезка может оставить пробел на конце: метка и сохранение идут по одной форме текста
  const fact = normalFact(normalFact(raw).replace(/^[-•*]\s*/, '').slice(0, FACT_MAX))
  if (!fact) return 'Нечего запоминать: пустой текст.'
  if (SECRET.test(fact)) return 'Не запоминаю пароли, ключи и номера карт: это небезопасно. Скажи пользователю, что такое лучше хранить в менеджере паролей.'
  const facts = memoryFacts()
  const dup = duplicateOf(facts, fact)
  if (dup >= 0) {
    // уточнение старого факта: заменяем, длинная формулировка обычно точнее
    const refined = fact.length > facts[dup].length
    const target = refined ? fact : facts[dup]
    // уточнённый факт наследует метку старого
    if ((tainted || (refined && isTainted(facts[dup], readOrigin()))) && !markTainted([target])) return ORIGIN_FAILED
    facts[dup] = target
    save(facts)
    return `Это уже есть в памяти: «${facts[dup]}».`
  }
  // сжимаем старые факты, новый добавляем после: в выжимке он не потеряется
  const compressed = facts.join('\n').length + fact.length > MEMORY_SOFT_LIMIT ? await compressIfNeeded(true) : false
  if (tainted && !markTainted([fact])) return ORIGIN_FAILED
  save([...memoryFacts(), fact])
  return `Запомнила: «${fact}». Фактов в памяти: ${memoryFacts().length}${compressed ? ' (старые сжала в краткую выжимку)' : ''}.`
}

/**
 * Факт с этим началом: заменить (пустой text убирает его). Например, «Как обращаться к пользователю: …»
 * из быстрой настройки. Возвращает false, если текст похож на секрет.
 */
export function replaceFact(prefix: string, text: string): boolean {
  const value = normalFact(normalFact(text).slice(0, FACT_MAX - prefix.length - 1))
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

/**
 * «Забудь …»: факты, в которых есть все значимые слова запроса. Если под запрос подходит
 * несколько фактов, без all ничего не удаляется: Дипи показывает их и уточняет, какой забыть.
 */
export function forget(raw: string, all = false): string {
  if (!raw.trim()) return 'Не указано, что забыть.'
  const facts = memoryFacts()
  const hit = matchFacts(facts, raw)
  if (hit.length > 1 && !all) {
    return (
      `Под «${raw.trim()}» подходят ${hit.length} факта, ничего не удалено:\n${hit.map((i) => `- ${facts[i]}`).join('\n')}\n` +
      'Чтобы забыть один, повтори forget с его полным текстом. Чтобы забыть все эти факты, повтори с all: true.'
    )
  }
  const keep = facts.filter((_, i) => !hit.includes(i))
  if (!hit.length) return `В памяти нет ничего про «${raw.trim()}». Сейчас там:\n${listMemory()}`
  save(keep)
  const gone = hit.map(i => `- ${facts[i]}`)
  return `Забыла:\n${gone.join('\n')}\nОсталось фактов: ${keep.length}.`
}

export async function clearMemory(): Promise<string> {
  const count = memoryFacts().length
  save([])
  let experiences = 0
  let failed = false
  for (const handler of [...clearHandlers]) {
    try {
      experiences += Number(await handler()) || 0
    } catch (err) {
      failed = true
      console.error('[memory] clear handler failed', err)
    }
  }
  if (failed) return 'Факты удалены. Не удалось полностью очистить хранилище опыта.'
  if (count === 0 && experiences === 0) return 'Память и так пуста.'
  const parts = [`фактов ${count}`]
  if (experiences > 0) parts.push(`записей опыта ${experiences}`)
  return `Память очищена: удалено ${parts.join(', ')}.`
}

export function listMemory(): string {
  const facts = memoryFacts()
  return facts.length > 0 ? facts.map(f => `- ${f}`).join('\n') : 'Память пуста.'
}

/** Доступ к базе опыта зависит от общего переключателя памяти. */
export function learnEnabled(): boolean {
  return memoryEnabled() && get<boolean>('memory.learn') !== false
}

/** Автоматический фоновый разбор задач: память, обучение и отдельный тумблер фонового анализа. */
export function autoLearnEnabled(): boolean {
  return learnEnabled() && get<boolean>('memory.autoLearn') === true
}

/** Автоматическая еженедельная ревизия базы опыта. */
export function weeklyReviewEnabled(): boolean {
  return learnEnabled() && get<boolean>('memory.weeklyReview') !== false
}

/** Показывать ли под ответами в чате компактный индикатор использованного опыта. */
export function showExperienceIndicator(): boolean {
  return learnEnabled() && get<boolean>('memory.showExperienceIndicator') !== false
}

/** Память переросла предел: просим дешёвую модель свести её в краткую выжимку. */
/**
 * Сжатие сохраняет память, если что-то пошло не так: при обрыве, пустом или подозрительно коротком ответе,
 * исчерпанном лимите и правке памяти во время запроса факты остаются как были. Без ключа API остаются свежие.
 */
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
  // сжатие платное: при исчерпанном лимите или до согласия на перерасход факты просто копятся
  const budget = checkBudget()
  if (!budget.allowed || budget.needsApproval) return false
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
    // пока шёл запрос, память правили (очистка, «забудь», окно настроек): выжимка устарела
    if (memoryNotes() !== notes) return false
    if (incompleteReason(result)) return false
    const compact = memoryFacts(result.content)
    // одна-две строки вместо десятка фактов: ответ скорее сломан, чем сжат
    if (compact.length < Math.min(3, facts.length) || compact.join('\n').length >= notes.length) return false
    // выжимка смешивает факты: если среди исходных был помеченный, помечены все
    const origin = readOrigin()
    if (facts.some(f => isTainted(f, origin)) && !markTainted(compact)) return false
    save(compact)
    return true
  } catch (err) {
    console.error('[memory] compression failed', err)
    return false
  }
}

/** Блок для системного промпта. */
export function memoryRules(auto: boolean): string {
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
  return lines.join('\n')
}

/** Факты, которые уходят в запрос: при памяти больше предела (сжатие отложено) самые свежие. */
function shownFacts(): string[] {
  const shown: string[] = []
  let size = 0
  for (const f of [...memoryFacts()].reverse()) {
    if (size + f.length + 3 > MEMORY_HARD_LIMIT) break
    shown.unshift(f)
    size += f.length + 3
  }
  return shown
}

export function memoryData(empty = 'Пока ты ничего не запомнила.'): string {
  const facts = shownFacts()
  if (facts.length > 0) {
    const origin = readOrigin()
    if (facts.some(f => isTainted(f, origin))) taintedShows++
  }
  const shown = facts.map(f => `- ${f}`)
  return shown.length > 0 ? `Что ты помнишь:\n${shown.join('\n')}` : empty
}

export function memoryPrompt(auto: boolean): string {
  return memoryRules(auto) + '\n' + memoryData()
}
