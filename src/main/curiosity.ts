import { powerMonitor } from 'electron'
import { checkBudget } from './limits'
import { recordSpend } from './ledger'
import { streamCompletion, type ChatMessage } from './llm'
import { memoryEnabled, memoryFacts } from './memory'
import { estimateCost } from './pricing'
import { get, setValue, spanSeconds } from './settings'
import type { Screenshot } from './tools'
import { lastForeground } from './watcher'

/**
 * «Любопытство» (раздел настроек curiosity, по умолчанию выключено). Если к Дипи давно не обращались, она
 * сама спрашивает пользователя: вопрос из списка (бесплатно), свой вопрос (1 запрос) или вопрос по снимку экрана
 * (1 запрос модели зрения). Вопрос пишется в текущий чат как её сообщение, main открывает маленький диалог.
 *
 * Не спрашивает: пока выключено, пока она занята или пользователь не за ПК (не было ввода за curiosity.activeMin),
 * в полноэкранной программе, в тихие часы, сверх curiosity.perDay в день и на исчерпанном жёстком лимите.
 */

export interface CuriosityHost {
  /** можно спросить сейчас: не занята, не управляет ПК, нет открытого диалога, не держат мышкой */
  canAsk(): boolean
  apiKey(): string | null
  /** снимок экрана для вопроса (без окон Дипи) */
  capture(): Promise<Screenshot | null>
  /** вопрос готов: записать в текущий чат и открыть маленький диалог; false — не вышло (началась задача) */
  deliver(question: string, how: 'list' | 'own' | 'screen'): boolean
  /** последние сообщения текущего чата (роль и текст, обрезанный) — чтобы вопрос был по теме разговора */
  recentChat(n: number): Array<{ role: string; text: string }>
}


/** Пауза прошла, а спросить нельзя: через столько проверить снова. */
const RETRY_MS = 60_000

let host: CuriosityHost | null = null
let timer: NodeJS.Timeout | null = null
let asking = false
/** вопрос задан, ответа ещё нет: следующий не задаём, пока пользователь не напишет или не кликнет */
let waitingReply = false
/** когда к Дипи обращались в последний раз (сообщение в чат, клик, команда) */
let lastContact = Date.now()
/** сколько раз спросила сегодня: день и счёт */
let today = { day: '', count: 0 }
const recent: string[] = []

function debug(...args: unknown[]): void {
  if (process.env['DEEPE_DEBUG_CURIOSITY']) console.log('[curiosity]', ...args)
}

export function curiosityEnabled(): boolean {
  return get<boolean>('curiosity.enabled') === true
}

/** Вопросы из настройки: по одному на строку. */
export function questionList(): string[] {
  return String(get<string>('curiosity.questions') ?? '')
    .split(/\r?\n/)
    .map((q) => q.trim())
    .filter(Boolean)
}

/** «23:00-09:00» → сейчас тихие часы. Пустая или неверная строка: тихих часов нет. Проверяется юнит-тестом. */
export function inQuietHours(spec: string, now = new Date()): boolean {
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-–…]\s*(\d{1,2}):(\d{2})\s*$/.exec(spec)
  if (!m) return false
  const from = Number(m[1]) * 60 + Number(m[2])
  const to = Number(m[3]) * 60 + Number(m[4])
  const t = now.getHours() * 60 + now.getMinutes()
  if (from === to) return false
  return from < to ? t >= from && t < to : t >= from || t < to
}

/** Заголовок окна с одним из стоп-слов: на экран не смотрим. */
export function hasStopWord(title: string, words: string): boolean {
  const t = title.toLowerCase()
  return words
    .split(/\r?\n|,/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean)
    .some((w) => t.includes(w))
}

/** Вопрос из списка, не из трёх последних (если есть из чего выбрать). */
export function pickQuestion(list: string[], last: readonly string[], random: () => number = Math.random): string | null {
  if (list.length === 0) return null
  const fresh = list.filter((q) => !last.includes(q))
  const pool = fresh.length > 0 ? fresh : list
  return pool[Math.floor(random() * pool.length)] ?? null
}

function dayKey(now = new Date()): string {
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
}

/** Почему сейчас не спрашивать; null, если можно. */
function reasonNotToAsk(): string | null {
  if (!curiosityEnabled()) return 'выключено'
  if (!host || asking) return 'занята'
  if (waitingReply) return 'ждёт ответа на прошлый вопрос'
  if (!host.canAsk()) return 'занята или открыт диалог'
  const activeMin = Math.max(1, Number(get<number>('curiosity.activeMin') ?? 5) || 5)
  if (powerMonitor.getSystemIdleTime() > activeMin * 60) return 'пользователь не за ПК'
  if (get<boolean>('curiosity.skipFullscreen') !== false && lastForeground()?.fullscreen) return 'полноэкранная программа'
  if (inQuietHours(String(get<string>('curiosity.quietHours') ?? ''))) return 'тихие часы'
  const day = dayKey()
  if (today.day !== day) today = { day, count: 0 }
  const perDay = Math.max(1, Number(get<number>('curiosity.perDay') ?? 5) || 5)
  if (today.count >= perDay) return `уже ${today.count} раз сегодня`
  return null
}

const ASK_RULES =
  'Ты Дипи, дружелюбный персонаж-помощник на экране пользователя. Задай пользователю один короткий живой вопрос (до 15 слов), ' +
  'как друг, которому интересно, как у него дела. Без советов, оценок и приветствий. Только сам вопрос, по-русски, без кавычек. ' +
  'Если в контексте есть недавние сообщения разговора — вопрос должен быть по их теме, а не общий «чем занят». ' +
  'Не задавай вопрос, похожий на тот, на который в разговоре только что отвечали.'

/** Один короткий запрос к модели: свой вопрос или вопрос по снимку. Расход пишется в журнал как обычный чат. */
async function askModel(messages: ChatMessage[], model: string, label: string): Promise<string | null> {
  const apiKey = host?.apiKey()
  if (!apiKey) return null
  const budget = checkBudget('chat')
  if (!budget.allowed || budget.needsApproval) {
    debug('лимит:', budget.warning)
    return null
  }
  const result = await streamCompletion({
    baseUrl: String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com'),
    apiKey,
    model,
    messages,
    temperature: 0.9,
    maxTokens: 120,
    thinking: false,
    signal: AbortSignal.timeout(60_000)
  })
  recordSpend({
    ts: Date.now(),
    model,
    kind: label === 'curiosity-screen' ? 'vision' : 'chat',
    tokensIn: Number(result.usage.prompt_tokens ?? 0),
    tokensOut: Number(result.usage.completion_tokens ?? 0),
    cacheHit: Number(result.usage.prompt_cache_hit_tokens ?? 0),
    costUsd: estimateCost(model, result.usage),
    label,
    mode: 'chat',
    effort: 'none'
  })
  const text = result.content.replace(/\[\[mood:[^\]]*\]\]/g, '').trim().replace(/^["«]|["»]$/g, '')
  return text ? text.slice(0, 300) : null
}

async function ownQuestion(): Promise<string | null> {
  const facts = memoryEnabled() ? memoryFacts().slice(0, 12) : []
  const chat = host?.recentChat(4) ?? []
  const now = new Date().toLocaleString('ru-RU', { weekday: 'long', hour: '2-digit', minute: '2-digit' })
  const lines: string[] = [`Сейчас ${now}.`]
  if (chat.length > 0) {
    lines.push('Недавние сообщения текущего разговора (роль: текст):')
    for (const m of chat) lines.push(`- ${m.role}: ${m.text.slice(0, 200)}`)
    lines.push('Разговор только что шёл — спроси по его теме.')
  }
  if (facts.length) {
    lines.push(`Что ты знаешь о пользователе (давние факты из памяти, текущий разговор может быть о другом): ${facts.join(' ')}`)
  }
  debug('own: recent=' + chat.length + ' facts=' + facts.length)
  return askModel([{ role: 'system', content: ASK_RULES }, { role: 'user', content: lines.join('\n') }], String(get<string>('model.chatModel') ?? 'deepseek-flash'), 'curiosity')
}

async function screenQuestion(): Promise<string | null> {
  const title = lastForeground()?.title ?? ''
  if (hasStopWord(title, String(get<string>('curiosity.stopWords') ?? ''))) {
    debug('стоп-слово в заголовке окна, на экран не смотрю')
    return null
  }
  const shot = await host?.capture()
  if (!shot) return null
  const messages: ChatMessage[] = [
    { role: 'system', content: `${ASK_RULES} Перед тобой снимок экрана пользователя: спроси, чем он занят, по тому, что видно. Не пересказывай снимок и не называй личные данные с него.` },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Снимок экрана пользователя (не сохраняется).' },
        { type: 'image_url', image_url: { url: `data:${shot.mime};base64,${shot.data.toString('base64')}` } }
      ]
    }
  ]
  return askModel(messages, String(get<string>('model.visionModel') ?? 'deepseek-flash'), 'curiosity-screen')
}

async function ask(): Promise<void> {
  const why = reasonNotToAsk()
  if (why) {
    debug('не спрашиваю:', why)
    // пауза уже прошла, но сейчас нельзя (тихие часы, открыт диалог): следующая проверка через минуту
    schedule(RETRY_MS)
    return
  }
  asking = true
  try {
    let question: string | null = null
    let how: 'list' | 'own' | 'screen' = 'list'
    const share = Math.max(0, Math.min(100, Number(get<number>('curiosity.screenShare') ?? 30))) / 100
    if (get<boolean>('curiosity.screen') === true && Math.random() < share) {
      question = await screenQuestion().catch(() => null)
      how = 'screen'
    }
    if (!question && get<boolean>('curiosity.compose') === true) {
      question = await ownQuestion().catch(() => null)
      how = 'own'
    }
    if (!question) {
      question = pickQuestion(questionList(), recent)
      how = 'list'
    }
    // пока сочинялся вопрос, пользователь мог начать задачу: тогда вопрос не задан и не считается
    if (!question || !host || !host.canAsk() || !host.deliver(question, how)) return
    recent.push(question)
    if (recent.length > 3) recent.shift()
    today.count += 1
    waitingReply = true
    debug('спрашиваю', how, question)
  } finally {
    asking = false
    lastContact = Date.now()
    schedule()
  }
}

/** прошлый ответ пользователя был очень коротким («да», «норм»): следующую паузу удваиваем */
let doublePause = false

/** Следующий вопрос: через «Паузу без общения» после последнего обращения (случайное время из диапазона). */
function schedule(minDelay = 5_000): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (!curiosityEnabled() || waitingReply) return
  const dev = Number(process.env['DEEPE_CURIOSITY_SEC']) || 0
  let wait = dev > 0 ? dev * 1000 : spanSeconds('curiosity.after') * 1000
  // короткий ответ пользователя — не частить: пауза вдвое (в отладочном режиме не мешаем)
  if (doublePause && dev <= 0) wait *= 2
  debug('wait=', Math.round(wait / 1000), 'с dev=', dev, 'double=', doublePause)
  doublePause = false
  const due = Math.max(dev > 0 ? 5_000 : minDelay, lastContact + wait - Date.now())
  timer = setTimeout(() => void ask(), due)
  debug('следующий вопрос через', Math.round(due / 1000), 'с')
}

/** К Дипи обратились: пауза начинается заново. userText — текст сообщения пользователя (если есть). */
export function noteContact(userText?: string): void {
  lastContact = Date.now()
  waitingReply = false
  const t = typeof userText === 'string' ? userText.trim() : ''
  doublePause = t.length > 0 && t.length < 15
  debug('контакт', JSON.stringify(t).slice(0, 40), 'double=', doublePause)
  schedule()
}

/** Настройки поменялись: включили, выключили, сменили паузу. */
export function curiositySettingsChanged(): void {
  schedule()
}

export function initCuriosity(h: CuriosityHost): void {
  host = h
  lastContact = Date.now()
  schedule()
}

export function stopCuriosity(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

/** Инструмент curiosity: показать, добавить или убрать вопрос из списка. */
export function curiosityTool(action: string, text: string): string {
  const list = questionList()
  const q = text.trim()
  if (action === 'list') return list.length ? `Вопросы «Любопытства» (${list.length}):\n${list.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : 'Список вопросов пуст.'
  if (!q) return 'Нужен text: вопрос или его часть.'
  if (action === 'add') {
    if (list.some((x) => x.toLowerCase() === q.toLowerCase())) return `«${q}» уже в списке.`
    if (list.length >= 100) return 'В списке уже 100 вопросов.'
    setValue('curiosity.questions', [...list, q.slice(0, 200)].join('\n'))
    return `Добавила вопрос «${q}». Всего ${list.length + 1}.`
  }
  if (action === 'remove') {
    const needle = q.toLowerCase()
    const kept = list.filter((x) => !x.toLowerCase().includes(needle))
    if (kept.length === list.length) return `Вопроса с «${q}» в списке нет.`
    setValue('curiosity.questions', kept.join('\n'))
    return `Убрала ${list.length - kept.length} из списка. Осталось ${kept.length}.`
  }
  return 'action: list, add или remove.'
}
