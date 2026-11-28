import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import { getApiKey } from './secrets'
import { streamCompletion, type ChatMessage, type ToolCall, type Usage, LlmError } from './llm'
import { runTool, toolsSchema } from './tools'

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

type Emitter = (channel: string, payload: unknown) => void
type BusyHandler = (busy: boolean) => void

let emit: Emitter = () => {}
let onBusyChange: BusyHandler = () => {}
let activeSessionId: string | null = null
let abortController: AbortController | null = null
let busy = false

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
  return [
    base,
    `Сейчас: ${now}.`,
    dirs.length > 0 ? `Разрешённые папки: ${dirs.join('; ')}.` : 'Доступ к файлам не настроен.',
    'Ты работаешь внутри виджета на экране пользователя. Отвечай коротко и по делу, без лишних извинений.',
    'Для доступа к файлам, интернету и времени используй инструменты, а не догадки.'
  ].join('\n')
}

function buildContext(all: StoredMessage[]): ChatMessage[] {
  const limit = Number(get<number>('model.historyMessages') ?? 30)
  const sliced = all.slice(-Math.max(2, limit))
  const firstUser = sliced.findIndex((m) => m.role === 'user')
  const trimmed = firstUser > 0 ? sliced.slice(firstUser) : sliced
  return [{ role: 'system', content: systemPrompt() }, ...trimmed.map(toApiMessage)]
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

async function runLoop(sessionId: string, model: string, apiKey: string, baseUrl: string, signal: AbortSignal): Promise<void> {
  const maxSteps = Math.max(1, Number(get<number>('agent.maxSteps') ?? 12))
  let lastUsage: Usage = {}

  for (let step = 0; step < maxSteps; step++) {
    if (signal.aborted) return
    const all = readSession(sessionId)
    const messages = buildContext(all)

    const result = await streamCompletion({
      baseUrl,
      apiKey,
      model,
      messages,
      tools: toolsSchema(),
      temperature: Number(get<number>('model.temperature') ?? 0.7),
      maxTokens: Number(get<number>('model.maxTokens') ?? 4096),
      signal,
      onDelta: (text) => emit('chat:delta', { sessionId, text }),
      onReasoning: (text) => emit('chat:reasoning', { sessionId, text })
    })
    lastUsage = result.usage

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
      emit('chat:tool', {
        sessionId,
        status: 'start',
        name: call.function.name,
        args: call.function.arguments
      })
      const output = await runTool(call.function.name, call.function.arguments)
      const toolMessage: StoredMessage = {
        role: 'tool',
        content: output,
        tool_call_id: call.id,
        name: call.function.name,
        ts: Date.now()
      }
      appendMessage(sessionId, toolMessage)
      emit('chat:tool', {
        sessionId,
        status: 'done',
        name: call.function.name,
        args: call.function.arguments,
        output: output.slice(0, 600)
      })
    }
  }

  emit('chat:done', { sessionId, usage: lastUsage, note: 'Достигнут лимит шагов' })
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
    })

  return { sessionId: session.id }
}

export function stopGeneration(): void {
  if (abortController) abortController.abort()
}

