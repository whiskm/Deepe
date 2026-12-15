export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface Usage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  prompt_cache_hit_tokens?: number
  /** DeepSeek: сколько из completion_tokens ушло на размышление (входит в max_tokens) */
  completion_tokens_details?: { reasoning_tokens?: number }
}

export interface CompletionResult {
  content: string
  reasoning: string
  toolCalls: ToolCall[]
  usage: Usage
  /** stop — ответ закончен; length — упёрся в max_tokens; нет — поток оборвался без конца */
  finishReason?: string
  /** DeepSeek web tools: ссылки ответа (url_citation), приходят в последнем чанке */
  annotations?: unknown[]
  /** DeepSeek web tools: шаги поиска на стороне сервиса (поиски, открытые страницы) */
  serverToolCalls?: unknown[]
  /** фрагментов потока, которые не разобрались как JSON: часть ответа могла потеряться */
  brokenChunks?: number
}

/**
 * Почему ответ нельзя считать готовым: null, если поток закончился штатно (stop или tool_calls) и все фрагменты целы.
 * Вызовы инструментов из неполного ответа не выполняются: аргументы могли оборваться на середине.
 */
export function incompleteReason(result: CompletionResult): string | null {
  if (result.brokenChunks) return 'часть ответа потерялась: в потоке был повреждённый фрагмент'
  if (result.finishReason === 'stop' || result.finishReason === 'tool_calls') return null
  if (result.finishReason === 'length') return 'ответ упёрся в лимит токенов'
  if (!result.finishReason) return 'связь оборвалась до конца ответа'
  return `модель остановилась с причиной ${result.finishReason}`
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null | ContentPart[]
  /** DeepSeek: в режиме размышления с инструментами рассуждение нужно возвращать в API, иначе 400 */
  reasoning_content?: string
  tool_calls?: ToolCall[]
  tool_call_id?: string
  name?: string
}

export class LlmError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
    this.name = 'LlmError'
  }
}

/** Адрес API без хвоста /chat/completions: к нему дописываются /chat/completions, /user/balance и другие пути. */
export function apiBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '')
}

function endpoint(baseUrl: string): string {
  return `${apiBase(baseUrl)}/chat/completions`
}

export interface StreamOptions {
  baseUrl: string
  apiKey: string
  model: string
  messages: ChatMessage[]
  tools?: unknown[]
  temperature: number
  maxTokens: number
  thinking?: boolean
  /** DeepSeek V4: сколько думать в режиме размышления (high | max); без поля — значение API по умолчанию */
  reasoningEffort?: string
  /** response_format json_object: ответ API всегда разбирается как JSON (просьбу о JSON всё равно пишет промпт) */
  jsonOutput?: boolean
  signal: AbortSignal
  onDelta?: (text: string) => void
  onReasoning?: (text: string) => void
  onToolCall?: (call: ToolCall) => void
}

interface StreamDelta {
  content?: string
  reasoning_content?: string
  tool_calls?: Array<{
    index?: number
    id?: string
    type?: string
    function?: { name?: string; arguments?: string }
  }>
  annotations?: unknown
  server_tool_calls?: unknown
}

function parses(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

export async function streamCompletion(opts: StreamOptions): Promise<CompletionResult> {
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: opts.temperature,
    max_tokens: opts.maxTokens
  }
  if (opts.tools && opts.tools.length > 0) body.tools = opts.tools
  if (typeof opts.thinking === 'boolean') body.thinking = { type: opts.thinking ? 'enabled' : 'disabled' }
  if (opts.thinking && opts.reasoningEffort) body.reasoning_effort = opts.reasoningEffort
  if (opts.jsonOutput) body.response_format = { type: 'json_object' }

  const res = await fetch(endpoint(opts.baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`
    },
    body: JSON.stringify(body),
    signal: opts.signal
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new LlmError(res.status, `HTTP ${res.status}: ${text.slice(0, 600)}`)
  }
  if (!res.body) throw new LlmError(0, 'Пустой ответ от API')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let reasoning = ''
  let finishReason: string | undefined
  const usage: Usage = {}
  const toolAcc = new Map<number, ToolCall>()
  let annotations: unknown[] | undefined
  let serverToolCalls: unknown[] | undefined
  let brokenChunks = 0

  const handleData = (data: string, done: () => void): void => {
    if (data === '[DONE]') {
      done()
      return
    }
    let json: {
      choices?: Array<{ delta?: StreamDelta; finish_reason?: string | null }>
      usage?: Usage
      error?: { message?: string; code?: string | number; type?: string } | string
    }
    try {
      json = JSON.parse(data)
    } catch {
      brokenChunks += 1
      return
    }
    if (json.error) {
      // ошибка посреди ответа 200 (перегрузка, лимит): это не готовый ответ
      const e = json.error
      const message = typeof e === 'string' ? e : e.message || String(e.code ?? e.type ?? 'неизвестная ошибка')
      const code = typeof e === 'object' && typeof e.code === 'number' ? e.code : 0
      throw new LlmError(code >= 400 && code < 600 ? code : 0, `Ошибка API в потоке: ${message.slice(0, 600)}`)
    }
    if (json.usage) Object.assign(usage, json.usage)
    const choice = json.choices?.[0]
    if (!choice) return
    if (choice.finish_reason) finishReason = choice.finish_reason
    const delta = choice.delta
    if (!delta) return
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content
      opts.onDelta?.(delta.content)
    }
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
      reasoning += delta.reasoning_content
      opts.onReasoning?.(delta.reasoning_content)
    }
    if (Array.isArray(delta.annotations)) annotations = delta.annotations
    if (Array.isArray(delta.server_tool_calls)) serverToolCalls = delta.server_tool_calls
    if (Array.isArray(delta.tool_calls)) {
      for (const part of delta.tool_calls) {
        const index = part.index ?? 0
        const existing =
          toolAcc.get(index) ??
          ({ id: part.id ?? `call_${index}`, type: 'function', function: { name: '', arguments: '' } } as ToolCall)
        if (part.id) existing.id = part.id
        if (part.function?.name) {
          existing.function.name = existing.function.name
            ? `${existing.function.name}${part.function.name}`
            : part.function.name
        }
        if (part.function?.arguments) existing.function.arguments += part.function.arguments
        toolAcc.set(index, existing)
      }
    }
  }

  let finished = false
  const markDone = (): void => {
    finished = true
  }
  /** строки data: текущего события SSE; событие кончается пустой строкой */
  let eventData: string[] = []
  const dispatch = (): void => {
    const lines = eventData.map((l) => l.trim()).filter(Boolean)
    eventData = []
    if (lines.length === 0) return
    const joined = lines.join('\n')
    // по стандарту строки data: одного события склеиваются; часть прокси шлёт так несколько JSON подряд
    if (lines.length === 1 || parses(joined)) return handleData(joined, markDone)
    for (const line of lines) {
      if (finished) break
      handleData(line, markDone)
    }
  }
  const takeLine = (line: string): void => {
    if (line === '') return dispatch()
    if (line.startsWith('data:')) eventData.push(line.slice(line.startsWith('data: ') ? 6 : 5))
  }

  try {
    while (!finished) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // строки SSE кончаются на CRLF, LF или CR; одиночный \r в конце ждёт следующего фрагмента: за ним может прийти \n
      let match: RegExpExecArray | null
      const eol = /\r\n|\n|\r(?=[^\n])/g
      let from = 0
      while (!finished && (match = eol.exec(buffer)) !== null) {
        takeLine(buffer.slice(from, match.index))
        from = match.index + match[0].length
      }
      buffer = buffer.slice(from)
    }
    if (!finished) {
      // поток закончился без пустой строки в конце: последнее событие всё равно разбираем
      buffer += decoder.decode()
      for (const line of buffer.split(/\r\n|\n|\r/)) {
        if (finished) break
        takeLine(line)
      }
      if (!finished) dispatch()
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* ignore */
    }
  }

  const toolCalls = Array.from(toolAcc.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => call)
    .filter((call) => call.function.name.length > 0)

  for (const call of toolCalls) opts.onToolCall?.(call)

  return { content, reasoning, toolCalls, usage, finishReason, annotations, serverToolCalls, ...(brokenChunks > 0 ? { brokenChunks } : {}) }
}
