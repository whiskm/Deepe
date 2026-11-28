import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import { getApiKey } from './secrets'
import { streamCompletion, type ChatMessage, type ContentPart, type ToolCall, type Usage, LlmError } from './llm'
import { runTool, takeScreenshot, toolIsDangerous, toolsSchema } from './tools'
import { checkBudget, computeState } from './limits'
import { estimateCost } from './pricing'
import { recordSpend } from './ledger'
import { enterPilot, exitPilot, isPilotActive, touchWatchdog } from './pilot'

export interface StoredMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  reasoning?: string
  tool_calls?: ToolCall[]
  tool_call_id?: string
  name?: string
  ts: number
}

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  count: number
}

interface SessionRecord extends SessionMeta {
  summary?: string
  summaryUpTo?: number
}

type Emitter = (channel: string, payload: unknown) => void
type BusyHandler = (busy: boolean) => void

let emit: Emitter = () => {}
let onBusyChange: BusyHandler = () => {}
let activeSessionId: string | null = null
let abortController: AbortController | null = null
let busy = false
let onLimitsChange: (state: ReturnType<typeof computeState>) => void = () => {}

export function setLimitsListener(listener: (state: ReturnType<typeof computeState>) => void): void {
  onLimitsChange = listener
}

const pendingConfirmations = new Map<string, (approved: boolean) => void>()

export function resolveConfirmation(id: string, approved: boolean): void {
  const resolver = pendingConfirmations.get(id)
  if (!resolver) return
  pendingConfirmations.delete(id)
  resolver(approved)
}

function needsConfirmation(name: string): boolean {
  const policy = String(get<string>('agent.confirmations') ?? 'dangerous')
  if (policy === 'never') return false
  if (policy === 'always') return true
  return toolIsDangerous(name)
}

function requestConfirmation(
  sessionId: string,
  call: ToolCall,
  signal: AbortSignal,
  pilot = false
): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const id = call.id
    const timer = setTimeout(() => {
      if (pendingConfirmations.delete(id)) resolvePromise(false)
    }, 120000)
    pendingConfirmations.set(id, (approved) => {
      clearTimeout(timer)
      resolvePromise(approved)
    })
    if (process.env['DEEPE_AUTO_APPROVE']) {
      setTimeout(() => resolveConfirmation(id, true), 900)
    }
    const onAbort = (): void => {
      const resolver = pendingConfirmations.get(id)
      if (resolver) {
        pendingConfirmations.delete(id)
        clearTimeout(timer)
        resolver(false)
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
    emit('chat:confirm', {
      sessionId,
      id,
      name: call.function.name,
      args: call.function.arguments,
      pilot
    })
  })
}

export function initChat(emitter: Emitter, busyHandler: BusyHandler): void {
  emit = emitter
  onBusyChange = busyHandler
}

export function isBusy(): boolean {
  return busy
}

function chatDir(): string {
  const dir = join(app.getPath('userData'), 'chat')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function indexPath(): string {
  return join(chatDir(), 'index.json')
}

function sessionPath(id: string): string {
  return join(chatDir(), `${id}.jsonl`)
}

function readIndex(): SessionMeta[] {
  try {
    if (!existsSync(indexPath())) return []
    const parsed = JSON.parse(readFileSync(indexPath(), 'utf8').replace(/^\uFEFF/, '')) as SessionMeta[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeIndex(list: SessionMeta[]): void {
  try {
    writeFileSync(indexPath(), JSON.stringify(list, null, 2), 'utf8')
  } catch (err) {
    console.error('[chat] cannot write index', err)
  }
}

function readRecords(): SessionRecord[] {
  return readIndex() as SessionRecord[]
}

function updateSummary(id: string, summary: string, upTo: number): void {
  const records = readRecords()
  const record = records.find((r) => r.id === id)
  if (!record) return
  record.summary = summary
  record.summaryUpTo = upTo
  writeIndex(records)
}

export function listSessions(): SessionMeta[] {
  return readIndex().sort((a, b) => b.updatedAt - a.updatedAt)
}

function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function createSession(title = 'Новый диалог'): SessionMeta {
  const meta: SessionMeta = { id: newId(), title, createdAt: Date.now(), updatedAt: Date.now(), count: 0 }
  writeIndex([meta, ...readIndex()])
  writeFileSync(sessionPath(meta.id), '', 'utf8')
  activeSessionId = meta.id
  return meta
}

export function deleteSession(id: string): void {
  writeIndex(readIndex().filter((s) => s.id !== id))
  try {
    if (existsSync(sessionPath(id))) unlinkSync(sessionPath(id))
  } catch {
    /* ignore */
  }
  if (activeSessionId === id) activeSessionId = null
}

export function readSession(id: string): StoredMessage[] {
  try {
    if (!existsSync(sessionPath(id))) return []
    return readFileSync(sessionPath(id), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as StoredMessage)
  } catch (err) {
    console.error('[chat] cannot read session', err)
    return []
  }
}

function appendMessage(id: string, message: StoredMessage): void {
  try {
    writeFileSync(sessionPath(id), `${JSON.stringify(message)}\n`, { encoding: 'utf8', flag: 'a' })
  } catch (err) {
    console.error('[chat] cannot append message', err)
  }
  const index = readIndex()
  const meta = index.find((s) => s.id === id)
  if (meta) {
    meta.count += 1
    meta.updatedAt = message.ts
    if (meta.title === 'Новый диалог' && message.role === 'user') {
      meta.title = message.content.slice(0, 48) || 'Диалог'
    }
    writeIndex(index)
  }
}

export function ensureSession(): SessionMeta {
  const index = readIndex()
  if (activeSessionId) {
    const found = index.find((s) => s.id === activeSessionId)
    if (found) return found
  }
  if (index.length > 0) {
    activeSessionId = index[0].id
    return index[0]
  }
  return createSession()
}

export function currentView(): { meta: SessionMeta; messages: StoredMessage[] } {
  const meta = ensureSession()
  return { meta, messages: readSession(meta.id) }
}

export function switchSession(id: string): SessionMeta | null {
  const found = readIndex().find((s) => s.id === id)
  if (found) activeSessionId = found.id
  return found ?? null
}

function toApiMessage(message: StoredMessage): ChatMessage {
  const base: ChatMessage = { role: message.role, content: message.content }
  if (message.tool_calls && message.tool_calls.length > 0) base.tool_calls = message.tool_calls
  if (message.tool_call_id) base.tool_call_id = message.tool_call_id
  if (message.name) base.name = message.name
  return base
}

function systemPrompt(): string {
  const base = String(get<string>('model.systemPrompt') ?? '')
  const now = new Date().toLocaleString('ru-RU', { dateStyle: 'full', timeStyle: 'short' })
  const dirs = String(get<string>('agent.allowedDirs') ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  const parts = [
    base,
    `Сейчас: ${now}.`,
    dirs.length > 0 ? `Разрешённые папки: ${dirs.join('; ')}.` : 'Доступ к файлам не настроен.',
    'Ты работаешь внутри виджета на экране пользователя. Отвечай коротко и по делу, без лишних извинений.',
    'Для доступа к файлам, интернету и времени используй инструменты, а не догадки.',
    'Своим интерфейсом управляй инструментом app_control: открыть настройки, статистику, панель или диалог, лечь спать, проснуться, скрыть/показать точку, включить/выключить управление компьютером, узнать версию. Не используй shell_run для управления Deepe.'
  ]
  const notes = String(get<string>('memory.notes') ?? '').trim()
  if (Boolean(get<boolean>('memory.enabled')) && notes) {
    parts.push(`Что я знаю о пользователе:\n${notes.slice(0, 3000)}`)
  }
  return parts.join('\n')
}

function buildContext(all: StoredMessage[], extra: ChatMessage[] = [], summary?: string): ChatMessage[] {
  const limit = Number(get<number>('model.historyMessages') ?? 30)
  const sliced = all.slice(-Math.max(2, limit))
  const firstUser = sliced.findIndex((m) => m.role === 'user')
  const trimmed = firstUser > 0 ? sliced.slice(firstUser) : sliced
  const system = summary ? `${systemPrompt()}\n\nКраткое содержание предыдущего разговора:\n${summary}` : systemPrompt()
  return [{ role: 'system', content: system }, ...trimmed.map(toApiMessage), ...extra]
}

function friendlyError(err: unknown): string {
  if (err instanceof LlmError) {
    if (err.status === 401) return 'Ключ API не принят. Проверь его в Настройках → Модель.'
    if (err.status === 402) return 'На балансе DeepSeek недостаточно средств.'
    if (err.status === 429) return 'Слишком много запросов, попробуй через несколько секунд.'
    if (err.status >= 500) return 'Сервис DeepSeek временно недоступен. Попробуй позже.'
    return err.message
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return 'Остановлено.'
    return err.message
  }
  return String(err)
}

function isRetriable(err: unknown): boolean {
  if (err instanceof LlmError) return err.status === 0 || err.status === 429 || err.status >= 500
  if (err instanceof TypeError) return true
  return false
}

async function compactIfNeeded(
  sessionId: string,
  apiKey: string,
  baseUrl: string,
  model: string,
  signal: AbortSignal
): Promise<void> {
  const threshold = Math.max(20, Number(get<number>('model.compactAfter') ?? 60))
  const all = readSession(sessionId)
  if (all.length <= threshold) return

  const record = readRecords().find((r) => r.id === sessionId)
  const upTo = Number(record?.summaryUpTo ?? 0)
  const keep = 20
  if (all.length - upTo <= keep + 8) return

  const chunk = all.slice(upTo, all.length - keep)
  if (chunk.length < 6) return

  const transcript = chunk
    .map((m) => `${m.role}: ${(m.content ?? '').slice(0, 1200)}`)
    .join('\n')
    .slice(0, 16000)

  const prompt = record?.summary
    ? `Предыдущая сводка:\n${record.summary}\n\nНовый фрагмент диалога:\n${transcript}\n\nОбнови сводку: 5–10 предложений, сохрани факты, решения, пути к файлам и договорённости.`
    : `Фрагмент диалога:\n${transcript}\n\nСожми в 5–10 предложений: факты, решения, пути к файлам, договорённости.`

  const result = await streamCompletion({
    baseUrl,
    apiKey,
    model,
    messages: [
      { role: 'system', content: 'Ты сжимаешь диалог в память. Пиши по-русски, кратко и по фактам, без воды.' },
      { role: 'user', content: prompt }
    ],
    temperature: 0.2,
    maxTokens: 700,
    thinking: false,
    signal
  })

  const summary = result.content.trim()
  if (!summary) return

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
      sessionId,
      label: 'compact'
    })
    onLimitsChange(computeState())
  }

  updateSummary(sessionId, summary, all.length - keep)
  emit('chat:notice', { sessionId, message: 'Старую часть диалога свернула в краткую сводку.' })
}

async function runLoop(sessionId: string, model: string, apiKey: string, baseUrl: string, signal: AbortSignal): Promise<void> {
  const maxSteps = Math.max(1, Number(get<number>('agent.maxSteps') ?? 12))
  const visionModel = String(get<string>('model.visionModel') ?? 'deepseek-flash')
  const extra: ChatMessage[] = []
  let lastUsage: Usage = {}

  try {
    await compactIfNeeded(sessionId, apiKey, baseUrl, model, signal)
  } catch (err) {
    console.error('[chat] compaction failed', err)
  }

  for (let step = 0; step < maxSteps; step++) {
    if (signal.aborted) return
    const all = readSession(sessionId)
    const hasImages = extra.some((m) => Array.isArray(m.content))
    const summary = readRecords().find((r) => r.id === sessionId)?.summary
    const messages = buildContext(all, extra, summary)

    const budget = checkBudget()
    if (!budget.allowed) {
      emit('chat:error', { sessionId, message: budget.warning ?? 'Исчерпан лимит трат.' })
      emit('chat:done', { sessionId, aborted: true })
      return
    }
    if (budget.warning) emit('chat:notice', { sessionId, message: budget.warning })

    const usedModel = hasImages ? visionModel : model
    let result: Awaited<ReturnType<typeof streamCompletion>> | null = null
    let emitted = false

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await streamCompletion({
          baseUrl,
          apiKey,
          model: usedModel,
          messages,
          tools: toolsSchema(),
          temperature: Number(get<number>('model.temperature') ?? 0.7),
          maxTokens: Number(get<number>('model.maxTokens') ?? 8192),
          thinking: Boolean(get<boolean>('model.thinking')),
          signal,
          onDelta: (text) => {
            emitted = true
            emit('chat:delta', { sessionId, text })
          },
          onReasoning: (text) => emit('chat:reasoning', { sessionId, text })
        })
        break
      } catch (err) {
        if (emitted || attempt === 2 || !isRetriable(err) || signal.aborted) throw err
        emit('chat:notice', { sessionId, message: 'Связь с API прервалась — пробую ещё раз.' })
        await new Promise((resolve) => setTimeout(resolve, 900 * (attempt + 1)))
      }
    }
    if (!result) throw new Error('Модель не ответила')
    lastUsage = result.usage

    const cost = estimateCost(usedModel, result.usage)
    if (cost > 0) {
      recordSpend({
        ts: Date.now(),
        model: usedModel,
        kind: hasImages ? 'vision' : 'chat',
        tokensIn: Number(result.usage.prompt_tokens ?? 0),
        tokensOut: Number(result.usage.completion_tokens ?? 0),
        cacheHit: Number(result.usage.prompt_cache_hit_tokens ?? 0),
        costUsd: cost,
        sessionId
      })
      onLimitsChange(computeState())
    }

    const assistant: StoredMessage = {
      role: 'assistant',
      content: result.content,
      ts: Date.now()
    }
    if (result.reasoning) assistant.reasoning = result.reasoning
    if (result.toolCalls.length > 0) assistant.tool_calls = result.toolCalls
    appendMessage(sessionId, assistant)
    emit('chat:assistant', { sessionId, message: assistant, usage: result.usage })

    if (result.toolCalls.length === 0) {
      emit('chat:done', { sessionId, usage: result.usage })
      return
    }

    for (const call of result.toolCalls) {
      if (signal.aborted) return
      const toolName = call.function.name
      const isUiTool = toolName.startsWith('ui_')
      const skippedByPilot = isUiTool && isPilotActive()

      if (needsConfirmation(toolName) && !skippedByPilot) {
        const approved = await requestConfirmation(sessionId, call, signal, isUiTool)
        if (signal.aborted) return
        if (!approved) {
          const denied: StoredMessage = {
            role: 'tool',
            content: 'Пользователь отклонил выполнение инструмента.',
            tool_call_id: call.id,
            name: toolName,
            ts: Date.now()
          }
          appendMessage(sessionId, denied)
          emit('chat:tool', {
            sessionId,
            status: 'denied',
            name: toolName,
            args: call.function.arguments,
            output: 'отклонено пользователем'
          })
          continue
        }
      }

      if (isUiTool && !isPilotActive()) {
        const entered = await enterPilot('agent')
        if (!entered) {
          const failed: StoredMessage = {
            role: 'tool',
            content: 'Не удалось включить режим управления ПК (helper недоступен).',
            tool_call_id: call.id,
            name: toolName,
            ts: Date.now()
          }
          appendMessage(sessionId, failed)
          emit('chat:tool', {
            sessionId,
            status: 'denied',
            name: toolName,
            args: call.function.arguments,
            output: 'управление ПК недоступно'
          })
          continue
        }
      }

      emit('chat:tool', {
        sessionId,
        status: 'start',
        name: toolName,
        args: call.function.arguments
      })
      const output = await runTool(toolName, call.function.arguments)
      if (isUiTool) touchWatchdog()

      if (toolName === 'screen_capture') {
        const png = takeScreenshot()
        if (png) {
          const dataUrl = `data:image/png;base64,${png.toString('base64')}`
          const parts: ContentPart[] = [
            { type: 'text', text: 'Вот текущий снимок экрана пользователя.' },
            { type: 'image_url', image_url: { url: dataUrl } }
          ]
          extra.push({ role: 'user', content: parts })
          while (extra.filter((m) => Array.isArray(m.content)).length > 2) {
            const index = extra.findIndex((m) => Array.isArray(m.content))
            if (index >= 0) extra.splice(index, 1)
          }
        }
      }

      const toolMessage: StoredMessage = {
        role: 'tool',
        content: output,
        tool_call_id: call.id,
        name: toolName,
        ts: Date.now()
      }
      appendMessage(sessionId, toolMessage)
      emit('chat:tool', {
        sessionId,
        status: 'done',
        name: toolName,
        args: call.function.arguments,
        output: output.slice(0, 600)
      })
    }
  }

  emit('chat:done', { sessionId, usage: lastUsage, note: 'Достигнут лимит шагов' })
}

export function sendLocalExchange(text: string, reply: string): { sessionId: string } {
  const session = ensureSession()
  const userMessage: StoredMessage = { role: 'user', content: text, ts: Date.now() }
  appendMessage(session.id, userMessage)
  emit('chat:user', { sessionId: session.id, message: userMessage })
  const assistantMessage: StoredMessage = { role: 'assistant', content: reply, ts: Date.now() }
  appendMessage(session.id, assistantMessage)
  emit('chat:assistant', { sessionId: session.id, message: assistantMessage })
  emit('chat:done', { sessionId: session.id })
  return { sessionId: session.id }
}

export function sendMessage(text: string): { sessionId: string } {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('Пустое сообщение')
  if (busy) throw new Error('Deepe ещё не закончила')

  const apiKey = getApiKey()
  if (!apiKey) throw new Error('Сначала вставь API-ключ DeepSeek в Настройках → Модель.')

  const session = ensureSession()
  const userMessage: StoredMessage = { role: 'user', content: trimmed, ts: Date.now() }
  appendMessage(session.id, userMessage)
  emit('chat:user', { sessionId: session.id, message: userMessage })
  emit('chat:start', { sessionId: session.id })

  busy = true
  onBusyChange(true)
  abortController = new AbortController()

  const baseUrl = String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com')
  const model = String(get<string>('model.chatModel') ?? 'deepseek-flash')

  void runLoop(session.id, model, apiKey, baseUrl, abortController.signal)
    .catch((err) => {
      if (abortController?.signal.aborted) {
        emit('chat:done', { sessionId: session.id, aborted: true })
        return
      }
      emit('chat:error', { sessionId: session.id, message: friendlyError(err) })
    })
    .finally(() => {
      busy = false
      abortController = null
      onBusyChange(false)
      exitPilot('turn-end')
    })

  return { sessionId: session.id }
}

export function stopGeneration(): void {
  if (abortController) abortController.abort()
}

