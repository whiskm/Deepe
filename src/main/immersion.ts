/**
 * Режим «Погружение» (docs/pogruzhenie/TZ.md).
 *
 * Пользователь задаёт вопрос один раз. Аналитики (А1, А2, …) независимо готовят варианты, проверяющие
 * (П<раунд>.<номер>) по раундам ищут в них ошибки. Ведущая Дипи видит вопрос, все варианты и замечания
 * с номерами (К0·А1, К0·П1.1), работает обычными инструментами и сама решает, когда дать итоговый ответ.
 *
 * Хранение:
 *   — в истории чата: вопрос пользователя, уточняющие вопросы Дипи, ответы на них и один итоговый ответ
 *     (с reasoning_content, чтобы обычный чат передавал его так же, как свои ответы);
 *   — в userData/immersion/tasks/<чат>.json: материалы задач (варианты, замечания, консультации, сводка),
 *     их видит только Дипи в следующих задачах «Погружения» и через read_advice;
 *   — цепочка шагов Дипи (ходы с reasoning_content и ответы инструментов) живёт только в памяти до конца задачи.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import {
  appendMessage,
  closeTurn,
  conversation,
  emitChat,
  executeToolCalls,
  externalSourcesOf,
  imageMessage,
  isRetriable,
  noticeOnce,
  readSession,
  sanitizeHistory,
  systemPrompt,
  toApiMessage,
  type DelegatedTurn,
  type StoredMessage,
  type TurnState
} from './chat'
import { streamCompletion, LlmError, type ChatMessage, type CompletionResult, type ToolCall, type Usage } from './llm'
import { toolsSchema, type Screenshot } from './tools'
import { estimateCost } from './pricing'
import { recordSpend, type SpendKind } from './ledger'
import { computeState } from './limits'
import { deepeModelFor, getImmersionConfig, immersionDir, listModels, modelInfo } from './immersionStore'
import { immerseMascot } from './immerseMascot'
import {
  PROFILE_LABELS,
  apiLevel,
  maxLevel,
  parseAdviceRef,
  participantsOf,
  type ImmersionConfig,
  type ImmersionStatus,
  type Participant,
  type Role
} from '../shared/immersion'

/* ------------------------------ материалы и задачи ------------------------------ */

/** Ответ участника с номером «К3·А1». */
export interface Advice {
  ref: string
  consult: number
  label: string
  role: Role
  slot: number
  model: string
  effort: string
  /** вопрос Дипи (для повторных консультаций) */
  question?: string
  text: string
  ok: boolean
  /** проверяющий ответил «Замечаний нет» */
  clean?: boolean
}

export type TaskStatus = 'running' | 'paused' | 'done' | 'stopped' | 'error' | 'interrupted' | 'closed'

/** Задача, как она хранится вместе с историей чата. */
export interface TaskRecord {
  id: string
  sessionId: string
  number: number
  status: TaskStatus
  question: string
  createdAt: number
  finishedAt?: number
  final?: string
  advice: Advice[]
  consults: Array<{ n: number; to: string[]; question: string }>
  /** рабочая сводка после сжатия контекста */
  summary?: string
  participants: Array<{ label: string; role: Role; model: string; effort: string }>
  steps: number
  calls: number
  spentUsd: number
}

function tasksPath(sessionId: string): string {
  const safe = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '')
  return join(immersionDir(), `tasks-${safe}.json`)
}

export function readTasks(sessionId: string): TaskRecord[] {
  try {
    if (!existsSync(tasksPath(sessionId))) return []
    const parsed = JSON.parse(readFileSync(tasksPath(sessionId), 'utf8').replace(/^﻿/, '')) as TaskRecord[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveTask(record: TaskRecord): void {
  const list = readTasks(record.sessionId).filter((t) => t.id !== record.id)
  list.push(record)
  list.sort((a, b) => a.number - b.number)
  try {
    writeFileSync(tasksPath(record.sessionId), JSON.stringify(list, null, 1), 'utf8')
  } catch (err) {
    console.error('[immersion] cannot save task', err)
  }
}

/* ------------------------------ задача в памяти ------------------------------ */

interface Snapshot {
  cfg: ImmersionConfig
  participants: Participant[]
  deepeModel: string
  deepeEffort: string
  deepeMaxTokens: number
  chatModel: string
  chatThinking: boolean
  chatEffort: string
  profile: ImmersionConfig['spend']['profile']
}

interface Task {
  record: TaskRecord
  snap: Snapshot
  /** вопрос пользователя, с которого началась задача (в истории) */
  ask: StoredMessage
  /** ходы Дипи в этой задаче: assistant с reasoning_content и ответы инструментов */
  chain: StoredMessage[]
  /** снимок, приложенный к вопросу (для модели Дипи со зрением): сразу после вопроса */
  attach: ChatMessage[]
  /** снимки экрана инструмента screen_capture: в конце запроса, как в обычном чате */
  extra: ChatMessage[]
  shot: Screenshot | null
  /** текстовое описание снимка для моделей без зрения: готовится один раз */
  shotText?: Promise<string>
  /** вопрос для Дипи без зрения: текст и описание снимка */
  askText?: string
  status: ImmersionStatus
  /** задача ждёт пользователя: offer — «Ответить в обычном режиме», ask — ответ на уточняющий вопрос */
  park?: { kind: 'offer' | 'ask'; call?: ToolCall }
}

/** Задача, которая сейчас выполняется. */
let current: Task | null = null
/** Задача, которая ждёт пользователя (без платных вызовов). Одна на всё приложение. */
let parked: Task | null = null

function newTaskId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function snapshot(cfg: ImmersionConfig): Snapshot {
  const deepe = deepeModelFor(cfg)
  const chatThinking = Boolean(get<boolean>('model.thinking'))
  const configured = Number(get<number>('model.maxTokens') ?? 8192)
  return {
    cfg: JSON.parse(JSON.stringify(cfg)) as ImmersionConfig,
    participants: participantsOf(cfg),
    deepeModel: deepe.model,
    deepeEffort: deepe.effort ?? 'max',
    // авто: максимум размышления быстро съедает 8К, поэтому не меньше 32К
    deepeMaxTokens: cfg.deepe.maxTokens ?? Math.max(configured, 32768),
    chatModel: String(get<string>('model.chatModel') ?? 'deepseek-flash'),
    chatThinking,
    chatEffort: String(get<string>('model.reasoningEffort') ?? 'high'),
    profile: cfg.spend.profile
  }
}

/* ------------------------------ строка статуса ------------------------------ */

function emitStatus(task: Task, patch: Partial<ImmersionStatus>): void {
  task.status = { ...task.status, ...patch, steps: task.record.steps, calls: task.record.calls, spentUsd: task.record.spentUsd }
  lastStatus = task.status
  emitChat('chat:immersion', task.status)
}

let lastStatus: ImmersionStatus | null = null

/** Строка статуса для окна, открытого посреди задачи. */
export function immersionStatus(): ImmersionStatus | null {
  return lastStatus
}

function profileThreshold(snap: Snapshot): string | undefined {
  if (snap.profile === 'none') return undefined
  if (snap.profile === 'shared') {
    const state = computeState()
    if (!state.enabled) return undefined
    const parts: string[] = []
    if (state.dayLimit) parts.push(`$${state.dayLimit.toFixed(2)} в сутки`)
    if (state.weekLimit) parts.push(`$${state.weekLimit.toFixed(2)} в неделю`)
    return parts.join(', ') || undefined
  }
  const own = snap.cfg.spend.own
  const parts: string[] = []
  if (own.taskUsd) parts.push(`$${own.taskUsd.toFixed(2)} на задачу`)
  if (own.dayUsd) parts.push(`$${own.dayUsd.toFixed(2)} в сутки`)
  if (own.weekUsd) parts.push(`$${own.weekUsd.toFixed(2)} в неделю`)
  return parts.join(', ') || undefined
}

/* ------------------------------ запросы к моделям ------------------------------ */

interface CallSpec {
  model: string
  messages: ChatMessage[]
  tools?: unknown[]
  thinking?: boolean
  effort?: string
  maxTokens: number
  participant: string
  kind: SpendKind
  label?: string
}

/** Журнал фактических запросов (model, thinking, reasoning_effort) для проверки на заглушке. */
function logRequest(task: Task, spec: CallSpec): void {
  if (!process.env['DEEPE_DEBUG_IMMERSE']) return
  const roles = spec.messages.map((m) => m.role[0]).join('')
  console.log(
    `[immersion] З${task.record.number} ${spec.participant} model=${spec.model} thinking=${spec.thinking === undefined ? '-' : spec.thinking ? 'enabled' : 'disabled'} effort=${spec.effort ?? '-'} max_tokens=${spec.maxTokens} tools=${spec.tools?.length ?? 0} messages=${roles}`
  )
}

function recordUsage(task: Task, spec: CallSpec, usage: Usage): void {
  const cost = estimateCost(spec.model, usage)
  task.record.spentUsd = Number((task.record.spentUsd + cost).toFixed(8))
  recordSpend({
    ts: Date.now(),
    model: spec.model,
    kind: spec.kind,
    tokensIn: Number(usage.prompt_tokens ?? 0),
    tokensOut: Number(usage.completion_tokens ?? 0),
    cacheHit: Number(usage.prompt_cache_hit_tokens ?? 0),
    costUsd: cost,
    sessionId: task.record.sessionId,
    label: spec.label ?? 'immersion',
    mode: 'immersion',
    profile: task.snap.profile,
    taskId: task.record.id,
    participant: spec.participant,
    effort: spec.thinking === false ? 'none' : spec.effort ?? '-'
  })
}

/**
 * Один запрос с сетевыми повторами. Каждый отправленный запрос (и повтор) входит в счётчик обращений,
 * usage учитывается ровно один раз — по ответу, который пришёл.
 */
async function call(
  task: Task,
  spec: CallSpec,
  signal: AbortSignal,
  stream?: { onDelta?: (text: string) => boolean | void; onReasoning?: (text: string) => void }
): Promise<CompletionResult> {
  const baseUrl = String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com')
  const apiKey = currentKey
  let emitted = false
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw new DOMException('Остановлено', 'AbortError')
    task.record.calls += 1
    emitStatus(task, {})
    logRequest(task, spec)
    try {
      const result = await streamCompletion({
        baseUrl,
        apiKey,
        model: spec.model,
        messages: spec.messages,
        tools: spec.tools,
        temperature: Number(get<number>('model.temperature') ?? 0.7),
        maxTokens: spec.maxTokens,
        thinking: spec.thinking,
        reasoningEffort: spec.effort,
        signal,
        onDelta: stream?.onDelta
          ? (text) => {
              emitted = true
              stream.onDelta?.(text)
            }
          : undefined,
        onReasoning: stream?.onReasoning
      })
      recordUsage(task, spec, result.usage)
      emitStatus(task, {})
      return result
    } catch (err) {
      if (signal.aborted) throw err
      if (emitted || attempt >= 2 || !isRetriable(err)) throw err
      emitChat('chat:notice', { sessionId: task.record.sessionId, message: 'Связь с API прервалась — пробую ещё раз.' })
      await new Promise((resolve) => setTimeout(resolve, 900 * (attempt + 1)))
    }
  }
}

let currentKey = ''

/* ------------------------------ участники ------------------------------ */

const NO_ISSUES = /^\s*[«"]?замечаний\s+нет[»"]?[.!]?\s*$/i

function language(): string {
  return String(get<string>('ui.language') ?? 'ru') === 'en' ? 'Answer in English.' : 'Пиши по-русски.'
}

function advisorParams(task: Task, p: Participant): { model: string; thinking?: boolean; effort?: string; effortLabel: string; maxTokens: number } {
  const model = p.model || task.snap.chatModel
  const info = modelInfo(model)
  const choice = p.effort === 'inherit' ? (task.snap.chatThinking ? task.snap.chatEffort : 'none') : p.effort
  const configured = Number(get<number>('model.maxTokens') ?? 8192)
  if (choice === 'none') {
    // DeepSeek думает по умолчанию на high: «Без размышления» передаём явно, без reasoning_effort
    return { model, thinking: false, effortLabel: 'none', maxTokens: configured }
  }
  if (info.levels.length === 0) {
    // уровень задаёт модель: неподдерживаемые параметры не отправляем
    return { model, effortLabel: 'модель', maxTokens: Math.max(configured, 16384) }
  }
  const level = apiLevel(choice, info)
  return { model, thinking: true, effort: level, effortLabel: level, maxTokens: level === maxLevel(info) ? Math.max(configured, 32768) : Math.max(configured, 16384) }
}

/** Переписка для советников: только реплики пользователя и итоговые ответы Дипи, без советов прошлых задач. */
function advisorHistory(task: Task): ChatMessage[] {
  const all = readSession(task.record.sessionId)
  const before = conversation(all.slice(0, Math.max(0, all.findIndex((m) => m.immersion?.taskId === task.record.id))))
  const out: ChatMessage[] = []
  for (const m of before) {
    if (m.role === 'tool' || !m.content.trim()) continue
    out.push({ role: m.role, content: m.content })
  }
  return out.slice(-Number(get<number>('model.historyMessages') ?? 30))
}

/** Описание снимка для моделей без зрения: один вызов штатной модели зрения на задачу. */
function screenshotText(task: Task, signal: AbortSignal): Promise<string> {
  if (!task.shot) return Promise.resolve('')
  if (!task.shotText) {
    const shot = task.shot
    const visionModel = String(get<string>('model.visionModel') ?? 'deepseek-flash')
    task.shotText = call(
      task,
      {
        model: visionModel,
        messages: [
          { role: 'system', content: `Опиши снимок экрана подробно и по фактам: окна, тексты, числа, ошибки. ${language()}` },
          imageMessage(shot, `Снимок экрана (${shot.width}×${shot.height}), который пользователь приложил к вопросу.`)
        ],
        thinking: false,
        maxTokens: 1500,
        participant: 'снимок',
        kind: 'vision',
        label: 'immersion-vision'
      },
      signal
    )
      .then((r) => r.content.trim() || '[Снимок прочитать не удалось: модель зрения вернула пустой ответ]')
      .catch((err) => {
        if (signal.aborted) throw err
        return `[Снимок прочитать не удалось: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}]`
      })
  }
  return task.shotText
}

/** Вопрос пользователя для участника: с картинкой, если модель видит, иначе с описанием снимка. */
async function questionFor(task: Task, model: string, text: string, signal: AbortSignal): Promise<ChatMessage> {
  if (!task.shot) return { role: 'user', content: text }
  if (modelInfo(model).vision) return imageMessage(task.shot, text)
  const described = await screenshotText(task, signal)
  return { role: 'user', content: `${text}\n\nОписание приложенного снимка экрана (подготовлено моделью зрения):\n${described}` }
}

function analystSystem(): string {
  return [
    'Ты нейтральный аналитик. Тебе дают вопрос пользователя и переписку до него.',
    'Подготовь свой вариант решения. Структура: «Решение» — ответ по существу; «Допущения» — существенные допущения; «Недостающие данные» — что неизвестно и важно.',
    'Пиши для ведущей, которая сверит несколько вариантов: без обращений к пользователю, без воды.',
    `Сейчас: ${new Date().toLocaleString('ru-RU', { dateStyle: 'full', timeStyle: 'short' })}. ${language()}`
  ].join('\n')
}

function reviewerSystem(): string {
  return [
    'Ты нейтральный проверяющий. Тебе дают вопрос пользователя, переписку, пронумерованные варианты решения и замечания прошлых раундов.',
    'Найди ошибки. Для каждой укажи: в каком варианте (номер, например К0·А1), в чём ошибка, чем это обосновано и как исправить.',
    'Если ошибок нет, ответь ровно: «Замечаний нет».',
    `Сейчас: ${new Date().toLocaleString('ru-RU', { dateStyle: 'full', timeStyle: 'short' })}. ${language()}`
  ].join('\n')
}

function adviceBlock(list: Advice[]): string {
  return [...list]
    .sort((a, b) => a.consult - b.consult || a.slot - b.slot)
    .filter((a) => a.ok)
    .map((a) => `[${a.ref}] ${a.role === 'analyst' ? 'вариант' : 'проверка'} (${a.model}, ${a.effort})${a.question ? `\nВопрос Дипи: ${a.question}` : ''}\n${a.text}`)
    .join('\n\n')
}

/** Запрос одного участника. Ошибку возвращает текстом: участник отмечается недоступным, задача продолжается. */
async function askParticipant(task: Task, p: Participant, consult: number, userText: string, system: string, signal: AbortSignal, question?: string): Promise<Advice> {
  const params = advisorParams(task, p)
  const advice: Advice = {
    ref: `К${consult}·${p.label}`,
    consult,
    label: p.label,
    role: p.role,
    slot: p.slot,
    model: params.model,
    effort: params.effortLabel,
    question,
    text: '',
    ok: false
  }
  try {
    const last = await questionFor(task, params.model, userText, signal)
    const result = await call(
      task,
      {
        model: params.model,
        // советники работают без инструментов: их размышление не нужно хранить и пересылать
        messages: [{ role: 'system', content: system }, ...advisorHistory(task), last],
        thinking: params.thinking,
        effort: params.effort,
        maxTokens: params.maxTokens,
        participant: p.label,
        kind: 'chat'
      },
      signal
    )
    advice.text = result.content.trim()
    advice.ok = advice.text.length > 0
    if (!advice.ok) advice.text = '[пустой ответ]'
    if (p.role === 'reviewer') advice.clean = NO_ISSUES.test(advice.text)
  } catch (err) {
    if (signal.aborted) throw err
    const reason =
      err instanceof LlmError && err.status === 400 && /reasoning_effort|effort|thinking/i.test(err.message)
        ? `API отверг уровень размышления ${params.effortLabel}: ${err.message.replace(/^HTTP 400:\s*/, '').slice(0, 200)}`
        : err instanceof Error
          ? err.message.slice(0, 240)
          : String(err)
    advice.text = `[участник недоступен: ${reason}]`
    advice.ok = false
  }
  return advice
}

/** Анализ и раунды проверки (К0). Возвращает false, если не готов ни один вариант. */
async function prepare(task: Task, turn: TurnState, signal: AbortSignal): Promise<boolean> {
  const { participants } = task.snap
  const analysts = participants.filter((p) => p.role === 'analyst')
  const question = task.ask.content
  let ready = 0
  emitStatus(task, { line: `Готовлю варианты · 0 из ${analysts.length}`, phase: 'prepare' })
  await Promise.all(
    analysts.map(async (p) => {
      const advice = await askParticipant(task, p, 0, `Вопрос пользователя:\n${question}`, analystSystem(), signal)
      if (signal.aborted) return
      task.record.advice.push(advice)
      if (advice.ok) {
        ready += 1
        immerseMascot.talk(p.slot)
      } else immerseMascot.fail(p.slot)
      emitStatus(task, { line: `Готовлю варианты · ${ready} из ${analysts.length}` })
    })
  )
  if (signal.aborted) return false
  const failed = analysts.length - ready
  if (failed > 0 && ready > 0) noticeOnce(turn, `Получено ${ready} из ${analysts.length} вариантов.`)
  if (ready === 0) return false

  const rounds = task.snap.cfg.rounds
  for (let r = 0; r < rounds.length; r++) {
    if (signal.aborted) return false
    const reviewers = participants.filter((p) => p.role === 'reviewer' && p.round === r + 1)
    immerseMascot.stage('review')
    let got = 0
    emitStatus(task, { line: `Проверяю · раунд ${r + 1} из ${rounds.length}`, phase: 'review' })
    const variants = task.record.advice.filter((a) => a.role === 'analyst' && a.ok)
    const reviews = task.record.advice.filter((a) => a.role === 'reviewer' && a.ok)
    const text = [
      `Вопрос пользователя:\n${question}`,
      `Варианты решения:\n\n${adviceBlock(variants)}`,
      reviews.length > 0 ? `Замечания прошлых раундов:\n\n${adviceBlock(reviews)}` : '',
      'Проверь варианты. Для каждой ошибки укажи номер варианта, обоснование и исправление. Ошибок нет — ответь «Замечаний нет».'
    ]
      .filter(Boolean)
      .join('\n\n')
    const results = await Promise.all(reviewers.map((p) => askParticipant(task, p, 0, text, reviewerSystem(), signal)))
    if (signal.aborted) return false
    for (const advice of results) {
      task.record.advice.push(advice)
      if (advice.ok) {
        got += 1
        immerseMascot.talk(advice.slot, Boolean(advice.clean))
      } else immerseMascot.fail(advice.slot)
    }
    if (got < reviewers.length) noticeOnce(turn, `Получена ${got} из ${reviewers.length} проверок (раунд ${r + 1}).`)
  }
  return true
}

/* ------------------------------ ведущая Дипи ------------------------------ */

const READ_ADVICE_TOOL = {
  type: 'function',
  function: {
    name: 'read_advice',
    description:
      'Полный текст ответа участника «Погружения» по номеру: «К0·А1», «К3·П2.1» в этой задаче или «З12/К0·А1» из прошлой задачи этого чата. Бесплатно, не консультация.',
    parameters: {
      type: 'object',
      properties: { ref: { type: 'string', description: 'номер ответа, например К0·А1 или З2/К1·П1.1' } },
      required: ['ref']
    }
  }
}

function participantList(task: Task): string {
  return task.snap.participants
    .map((p) => {
      const params = advisorParams(task, p)
      const role = p.role === 'analyst' ? 'аналитик' : `проверяющий, раунд ${p.round}`
      return `- ${p.label} · ${role} · ${params.model} · ${params.effortLabel === 'none' ? 'без размышления' : params.effortLabel}`
    })
    .join('\n')
}

/** Материалы прошлых задач: две последние полностью, старые — краткой сводкой. */
function pastTasksText(task: Task): string {
  const done = readTasks(task.record.sessionId).filter((t) => t.id !== task.record.id && t.status === 'done')
  if (done.length === 0) return ''
  const full = done.slice(-2)
  const brief = done.slice(0, -2)
  const parts: string[] = ['Материалы прошлых задач «Погружения» в этом чате (номера — для read_advice):']
  for (const t of brief) {
    const keys = t.advice
      .filter((a) => a.ok)
      .map((a) => `${a.label}: ${a.text.replace(/\s+/g, ' ').slice(0, 160)}`)
      .join('; ')
    parts.push(`З${t.number} (кратко). Вопрос: ${t.question.slice(0, 300)}\nИтог: ${(t.final ?? '').replace(/\s+/g, ' ').slice(0, 400)}\nКлючевые выводы участников: ${keys}`)
  }
  for (const t of full) {
    const advice = t.advice
      .filter((a) => a.ok)
      .map((a) => `[З${t.number}/${a.ref}]${a.question ? ` (вопрос: ${a.question})` : ''}\n${a.text}`)
      .join('\n\n')
    parts.push(`З${t.number}. Вопрос: ${t.question}\n${advice}${t.summary ? `\nРабочая сводка: ${t.summary}` : ''}\nИтоговый ответ: ${t.final ?? ''}`)
  }
  return parts.join('\n\n')
}

function deepeSystem(task: Task): string {
  const k0 = task.record.advice.filter((a) => a.consult === 0)
  const failed = k0.filter((a) => !a.ok).map((a) => a.label)
  const parts = [
    systemPrompt(false),
    [
      `Режим «Погружение», задача З${task.record.number}. Ты ведущая. Пользователь задал вопрос один раз; нейтральные участники подготовили и проверили варианты решения.`,
      'Сверь аргументы вариантов и замечаний. Ты можешь отклонить ошибочную правку, объединить верные части или предложить своё решение.',
      'Для действий используй обычные инструменты. read_advice возвращает полный текст ответа участника по номеру.',
      'Когда задача решена, дай итоговый ответ обычным сообщением без вызова инструментов: его увидит пользователь. Не пересказывай номера участников, если пользователь не спрашивал.',
      'Номера: стартовый разбор — К0, повторные консультации — К1, К2, …; ответ участника — «К3·А1»; прошлые задачи — «З12/К3·А1».',
      `Участники (номер · роль · модель · уровень размышления):\n${participantList(task)}`
    ].join('\n'),
    pastTasksText(task),
    `Стартовый разбор К0 задачи З${task.record.number}:\n\n${adviceBlock(k0) || '(вариантов нет)'}${failed.length > 0 ? `\n\nНедоступны: ${failed.join(', ')}.` : ''}`,
    task.record.summary ? `Рабочая сводка ранних шагов этой задачи (подробности — read_advice):\n${task.record.summary}` : ''
  ]
  return parts.filter(Boolean).join('\n\n')
}

function deepeTools(): unknown[] {
  return [...toolsSchema(), READ_ADVICE_TOOL]
}

/** Сообщения запроса Дипи: инструкция, переписка до задачи, вопрос, цепочка шагов задачи, снимки. */
function deepeMessages(task: Task): ChatMessage[] {
  const all = readSession(task.record.sessionId)
  const startIndex = all.findIndex((m) => m.immersion?.taskId === task.record.id)
  const before = conversation(all.slice(0, startIndex >= 0 ? startIndex : all.length))
  // у Дипи всегда есть инструменты, поэтому reasoning_content уходит в каждом её ходе (иначе HTTP 400)
  const history = sanitizeHistory(before).map((m) => toApiMessage({ ...m, immersion: undefined }, true))
  const ask = toApiMessage(task.askText ? { ...task.ask, content: task.askText } : task.ask, true)
  return [
    { role: 'system', content: deepeSystem(task) },
    ...history,
    ask,
    ...task.attach,
    ...task.chain.map((m) => toApiMessage(m, true)),
    ...task.extra
  ]
}

/** read_advice: полный текст по номеру из этой задачи или прошлой задачи этого чата. */
function readAdvice(task: Task, raw: string): string {
  const ref = parseAdviceRef(raw)
  if (!ref) return `Не понимаю номер «${raw}». Примеры: К0·А1, К2·П1.1, З3/К0·А2.`
  const source = ref.task === undefined || ref.task === task.record.number ? task.record : readTasks(task.record.sessionId).find((t) => t.number === ref.task)
  if (!source) return `Задачи З${ref.task} в этом чате нет.`
  const found = source.advice.find((a) => a.consult === ref.consult && a.label === ref.label)
  if (!found) return `Ответа ${ref.task !== undefined ? `З${ref.task}/` : ''}К${ref.consult}·${ref.label} нет.`
  const head = `${ref.task !== undefined && ref.task !== task.record.number ? `З${ref.task}/` : ''}${found.ref} · ${found.role === 'analyst' ? 'аналитик' : 'проверяющий'} · ${found.model} · ${found.effort}`
  return `${head}${found.question ? `\nВопрос Дипи: ${found.question}` : ''}${found.ok ? '' : '\n(участник был недоступен)'}\n\n${found.text}`
}

async function internalTool(task: Task, toolCall: ToolCall): Promise<string | null> {
  const name = toolCall.function.name
  let args: Record<string, unknown> = {}
  try {
    args = JSON.parse(toolCall.function.arguments || '{}') as Record<string, unknown>
  } catch {
    args = {}
  }
  if (name === 'read_advice') return readAdvice(task, String(args.ref ?? args.number ?? ''))
  return null
}

/** Ошибка API на максимуме размышления: без перехода на другой уровень. */
function maxRejected(err: unknown, task: Task): Error | null {
  if (!(err instanceof LlmError) || err.status !== 400) return null
  if (!/reasoning_effort|effort|thinking|max/i.test(err.message)) return null
  return new Error(
    `API не принял максимальный уровень размышления (${task.snap.deepeEffort}) для модели ${task.snap.deepeModel}: ${err.message.replace(/^HTTP 400:\s*/, '').slice(0, 240)}. Выбери совместимую модель в Настройки → Погружение.`
  )
}

/** Шаги ведущей Дипи до итогового ответа. */
async function lead(task: Task, turn: TurnState, signal: AbortSignal): Promise<void> {
  const { sessionId } = task.record
  const cfg = task.snap.cfg
  if (task.shot && !task.askText && !modelInfo(task.snap.deepeModel).vision) {
    // модель Дипи без зрения: снимок приходит ей общим описанием (один вызов модели зрения на задачу)
    task.askText = `${task.ask.content}\n\nОписание приложенного снимка экрана (подготовлено моделью зрения):\n${await screenshotText(task, signal)}`
  }
  for (;;) {
    if (signal.aborted) return
    if (!cfg.steps.unlimited && task.record.steps >= cfg.steps.limit) {
      task.record.status = 'stopped'
      saveTask(task.record)
      emitStatus(task, { line: `Достигнут предел шагов «Погружения» (${cfg.steps.limit})`, phase: 'stopped' })
      immerseMascot.end('stop')
      noticeOnce(turn, `Достигнут предел шагов «Погружения» (${cfg.steps.limit}). Его можно изменить в Настройки → Погружение → Лимиты.`)
      closeTurn(turn, 'chat:done', { note: 'Достигнут предел шагов' })
      return
    }
    immerseMascot.stage('think')
    emitStatus(task, { line: `Шаг ${task.record.steps + 1} · думаю`, phase: 'work' })

    let streamed = false
    let result: CompletionResult
    try {
      result = await call(
        task,
        {
          model: task.snap.deepeModel,
          messages: deepeMessages(task),
          tools: deepeTools(),
          // ведущая Дипи всегда на максимуме своей модели: с первого шага до итогового ответа
          thinking: true,
          effort: task.snap.deepeEffort,
          maxTokens: task.snap.deepeMaxTokens,
          participant: 'Дипи',
          kind: task.shot && task.record.steps === 0 && modelInfo(task.snap.deepeModel).vision ? 'vision' : 'chat'
        },
        signal,
        {
          onDelta: (text) => {
            if (!streamed) {
              streamed = true
              immerseMascot.stage('answer')
              emitStatus(task, { line: 'Собираю ответ', phase: 'answer' })
            }
            emitChat('chat:delta', { sessionId, text })
          },
          onReasoning: () => emitChat('chat:reasoning', { sessionId })
        }
      )
    } catch (err) {
      const rejected = maxRejected(err, task)
      throw rejected ?? err
    }
    task.record.steps += 1
    emitStatus(task, {})

    const assistant: StoredMessage = { role: 'assistant', content: result.content, reasoning: result.reasoning, ts: Date.now() }
    if (result.toolCalls.length === 0) {
      // итоговый ответ: один в истории, вместе с reasoning_content
      const final: StoredMessage = {
        role: 'assistant',
        content: result.content.trim() || '(пустой ответ)',
        reasoning: result.reasoning || undefined,
        immersion: { taskId: task.record.id, number: task.record.number, kind: 'final' },
        ts: Date.now()
      }
      appendMessage(sessionId, final)
      task.record.final = final.content
      task.record.status = 'done'
      task.record.finishedAt = Date.now()
      saveTask(task.record)
      emitChat('chat:assistant', { sessionId, message: final, usage: result.usage })
      emitStatus(task, { line: 'Готово', phase: 'done' })
      immerseMascot.end('done')
      closeTurn(turn, 'chat:done', { usage: result.usage })
      return
    }

    // промежуточный ход с инструментами: текст в ленту не попадает
    if (streamed) {
      emitChat('chat:discard', { sessionId })
      immerseMascot.stage('think')
    }
    assistant.tool_calls = result.toolCalls
    task.chain.push(assistant)
    const outcome = await executeToolCalls(turn, result.toolCalls, signal, task.extra, {
      store: (message) => task.chain.push(message),
      sources: () => externalSourcesOf([...readSession(sessionId), ...task.chain]),
      internal: (c) => internalTool(task, c),
      onAction: () => immerseMascot.action(),
      onActionDone: () => immerseMascot.resume()
    })
    if (outcome === 'aborted') return
    immerseMascot.resume()
  }
}

/* ------------------------------ запуск ------------------------------ */

function startTask(sessionId: string, text: string, attachment: Screenshot | null): Task {
  const cfg = getImmersionConfig()
  const snap = snapshot(cfg)
  const number = readTasks(sessionId).reduce((n, t) => Math.max(n, t.number), 0) + 1
  const id = `${sessionId.slice(0, 8)}-${newTaskId()}`
  const record: TaskRecord = {
    id,
    sessionId,
    number,
    status: 'running',
    question: text,
    createdAt: Date.now(),
    advice: [],
    consults: [],
    participants: snap.participants.map((p) => ({ label: p.label, role: p.role, model: p.model || snap.chatModel, effort: p.effort })),
    steps: 0,
    calls: 0,
    spentUsd: 0
  }
  const task: Task = {
    record,
    snap,
    ask: { role: 'user', content: text, ts: Date.now(), image: attachment ? true : undefined, immersion: { taskId: id, number, kind: 'ask' } },
    chain: [],
    attach: [],
    extra: [],
    shot: attachment,
    status: {
      sessionId,
      taskId: id,
      number,
      line: 'Готовлю варианты',
      phase: 'prepare',
      steps: 0,
      consults: 0,
      calls: 0,
      spentUsd: 0,
      profileLabel: PROFILE_LABELS[snap.profile],
      threshold: profileThreshold(snap)
    }
  }
  saveTask(record)
  return task
}

async function runTask(task: Task, turn: TurnState, signal: AbortSignal): Promise<void> {
  immerseMascot.start(task.snap.participants.length)
  emitStatus(task, {})
  const ok = await prepare(task, turn, signal)
  if (signal.aborted) return
  if (!ok) {
    // ни одного варианта: задача ждёт выбора пользователя, киты остаются до «Ответить в обычном режиме» или «Остановить»
    task.park = { kind: 'offer' }
    parked = task
    saveTask(task.record)
    immerseMascot.stage('wait')
    emitStatus(task, { line: 'Не готов ни один вариант', phase: 'error', offerPlain: true })
    closeTurn(turn, 'chat:error', { message: 'Ни один аналитик не подготовил вариант. Можно ответить в обычном режиме.', immersionPlain: true })
    return
  }
  await lead(task, turn, signal)
}

/** Закрыть задачу, которая ждёт пользователя. */
function closeParked(reason: 'closed' | 'stopped', line: string): void {
  const task = parked
  if (!task) return
  parked = null
  task.park = undefined
  task.record.status = reason
  task.record.finishedAt = Date.now()
  saveTask(task.record)
  emitStatus(task, { line, phase: reason === 'closed' ? 'closed' : 'stopped', offerPlain: false })
  immerseMascot.end('stop')
}

/** Подключается к chat.ts: сообщение при включённом тумблере выполняет «Погружение». */
export function immersionDelegate(sessionId: string, text: string, attachment: Screenshot | null): DelegatedTurn | null {
  const cfg = getImmersionConfig()
  if (parked) {
    // новое сообщение: задача без вариантов закрывается; ответ на вопрос Дипи продолжает задачу (этап 2)
    closeParked(parked.park?.kind === 'ask' ? 'closed' : 'stopped', parked.park?.kind === 'ask' ? 'Закрыта без продолжения' : 'Остановлено')
  }
  if (!cfg.enabled) return null
  const task = startTask(sessionId, text, attachment)
  current = task
  return {
    tag: { taskId: task.record.id, number: task.record.number, kind: 'ask' },
    run: async (turn, signal, ctx) => {
      currentKey = ctx.apiKey
      task.ask.ts = Date.now()
      // уровни моделей из GET /models (кэш 10 минут): без них модель с отдельным medium выглядела бы «неизвестной»
      await listModels().catch(() => [])
      const deepe = deepeModelFor(task.snap.cfg)
      task.snap.deepeModel = deepe.model
      task.snap.deepeEffort = deepe.effort ?? 'max'
      if (task.shot && modelInfo(deepe.model).vision && task.attach.length === 0) {
        task.attach.push(imageMessage(task.shot, `Снимок экрана, который пользователь приложил к вопросу (${task.shot.width}×${task.shot.height}).`))
      }
      await runTask(task, turn, signal)
    },
    finish: ({ aborted, error }) => finishTurn(task, aborted, error)
  }
}

function finishTurn(task: Task, aborted: boolean, error?: string): void {
  if (current !== task) return
  current = null
  if (task.park) return
  if (aborted && task.record.status === 'running') {
    task.record.status = 'stopped'
    task.record.finishedAt = Date.now()
    saveTask(task.record)
    emitStatus(task, { line: 'Остановлено', phase: 'stopped' })
    immerseMascot.end('stop')
  } else if (error && task.record.status === 'running') {
    task.record.status = 'error'
    task.record.finishedAt = Date.now()
    saveTask(task.record)
    emitStatus(task, { line: 'Ошибка', phase: 'error' })
    immerseMascot.end('fail')
  }
}

/** «Остановить», когда ход не идёт: закрывает задачу, которая ждёт пользователя. */
export function stopIdleImmersion(): boolean {
  if (!parked) return false
  closeParked(parked.park?.kind === 'ask' ? 'closed' : 'stopped', parked.park?.kind === 'ask' ? 'Задача закрыта' : 'Остановлено')
  return true
}

/** Тумблер выключили, пока задача ждала ответа: «Закрыта без продолжения». */
export function onImmersionToggled(enabled: boolean): void {
  if (!enabled && parked) closeParked('closed', 'Закрыта без продолжения')
}

/** «Ответить в обычном режиме»: задача без вариантов закрывается, вопрос уходит обычному чату. */
export function takePlainAnswer(): string | null {
  if (!parked || parked.park?.kind !== 'offer') return null
  const sessionId = parked.record.sessionId
  closeParked('stopped', 'Отвечаю в обычном режиме')
  return sessionId
}
