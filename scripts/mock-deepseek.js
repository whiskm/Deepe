// Локальная заглушка DeepSeek API для разработки и тестов.
// Запуск: node scripts/mock-deepseek.js
// В настройках Deepe укажи Base URL = http://127.0.0.1:8787 и любой ключ.
const http = require('node:http')

const PORT = Number(process.env.PORT || 8787)
const fs = require('node:fs')

/**
 * Журнал фактических запросов для сверки в приёмке «Погружения»:
 * MOCK_LOG=путь: по строке JSON на запрос (роль, model, thinking, reasoning_effort, состав сообщений: длина, начало и конец текста).
 */
const LOG = process.env.MOCK_LOG || ''
function journal(entry) {
  if (!LOG) return
  try {
    fs.appendFileSync(LOG, JSON.stringify({ ts: Date.now(), ...entry }) + '\n')
  } catch {
    /* ignore */
  }
}

/** Модели для GET /models. mock-medium — модель с отдельной ступенью medium (приёмка, пункт 5). */
const MODELS = [
  { id: 'deepseek-flash', object: 'model', owned_by: 'deepseek', effort: { supported_levels: ['low', 'high', 'max'], can_disable: true }, capabilities: { vision: true, tools: true } },
  { id: 'deepseek-v4-pro', object: 'model', owned_by: 'deepseek', effort: { supported_levels: ['low', 'high', 'max'], can_disable: true }, capabilities: { vision: false, tools: true } },
  { id: 'mock-medium', object: 'model', owned_by: 'mock', effort: { supported_levels: ['low', 'medium', 'high'], can_disable: true }, capabilities: { vision: false, tools: true } },
  { id: 'mock-fixed', object: 'model', owned_by: 'mock', capabilities: { vision: false, tools: true } }
]

function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  })
  return (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
}

function textOf(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part.type === 'text' ? part.text : '[image]'))
      .join(' ')
  }
  return ''
}

/** Снимок screen_capture: Deepe кладёт его в конец запроса сообщением user с картинкой. Это не просьба пользователя. */
function isShotExtra(m) {
  return m.role === 'user' && Array.isArray(m.content) && /^(Последний|Предыдущий) снимок экрана|^Вот снимок/.test(textOf(m))
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    // пометку сообщения с телефона сценарии не учитывают: «[с телефона] инструмент …» это тот же «инструмент …»;
    // блок «Состояние чата» («Расширенные возможности») тоже: его вставляет Deepe, а не пользователь
    if (m.role === 'user' && !isShotExtra(m)) {
      return textOf(m)
        .replace(/^\[Состояние чата[\s\S]*?\[Конец состояния чата\]\s*/, '')
        .replace(/^\[с телефона\]\s*/, '')
        .replace(/^Задача по расписанию «[^\n]*», запуск [^\n]*\n/, '')
    }
  }
  return ''
}

// Проверки, которые делает настоящий API DeepSeek: без них клиент «работал» на заглушке,
// но получал HTTP 400 от боевого API.
function validate(payload) {
  const tools = Array.isArray(payload.tools) ? payload.tools : []
  if (tools.some((t) => t.type === 'deepseek_web_search' || t.type === 'deepseek_read_url')) {
    if (tools.some((t) => t.type === 'function')) return 'tools: other tools cannot be used together with `deepseek_web_search`, `deepseek_read_url`, `safety_check` or `title` yet'
    if (payload.model !== 'deepseek-flash') return 'web tools need deepseek-flash'
    if (payload.response_format && payload.response_format.type !== 'text') return 'response_format is not supported with web tools'
  }
  const messages = payload.messages ?? []
  const thinking = payload.thinking && payload.thinking.type === 'enabled'
  const withTools = Array.isArray(payload.tools) && payload.tools.length > 0
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role === 'assistant') {
      if (thinking && withTools && typeof m.reasoning_content !== 'string') {
        return `Missing \`reasoning_content\` field in the assistant message at message index ${i}`
      }
      if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
        const ids = new Set(m.tool_calls.map((c) => c.id))
        let j = i + 1
        while (j < messages.length && messages[j].role === 'tool') {
          ids.delete(messages[j].tool_call_id)
          j++
        }
        if (ids.size > 0) {
          return `An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'. (insufficient tool messages following tool_calls message at index ${i})`
        }
      }
    }
    if (m.role === 'tool') {
      let k = i - 1
      while (k >= 0 && messages[k].role === 'tool') k--
      const owner = messages[k]
      if (!owner || owner.role !== 'assistant' || !Array.isArray(owner.tool_calls) || !owner.tool_calls.some((c) => c.id === m.tool_call_id)) {
        return `Messages with role 'tool' must be a response to a preceding message with 'tool_calls' (index ${i})`
      }
    }
  }
  if ('reasoning_effort' in payload) {
    // MOCK_NO_EFFORT=1 изображает API или прокси, который не знает параметра
    if (process.env.MOCK_NO_EFFORT) return 'Unrecognized request argument supplied: reasoning_effort'
    const model = MODELS.find((m) => m.id === payload.model)
    const levels = model && model.effort ? model.effort.supported_levels : ['low', 'high', 'max']
    if (!levels.includes(payload.reasoning_effort)) return `Invalid reasoning_effort for ${payload.model}: ${payload.reasoning_effort}`
    // MOCK_REJECT_MAX=1: API не принимает максимум (приёмка, пункт 8)
    if (process.env.MOCK_REJECT_MAX && payload.reasoning_effort === 'max') return 'reasoning_effort "max" is not available for this account'
  }
  return null
}

/** Эмоция для тестов: как выбрала бы модель по тексту пользователя. */
function moodFor(text) {
  if (/дура|тупая|ненавижу|бесишь/i.test(text)) return 'cry'
  if (/^бу\b|бу!|испуга|страшн/i.test(text)) return 'scared'
  if (/спасибо|умница|люблю/i.test(text)) return 'love'
  if (/шутк|анекдот/i.test(text)) return 'laugh'
  if (/непонятн|абракадабр/i.test(text)) return 'confused'
  return 'none'
}

/** Тег в начале ответа, разрезанный на куски, как его режет настоящий поток токенов. */
function withMood(words, mood) {
  if (!mood) return words
  return ['[[mo', `od:${mood}]`, '] ', ...words]
}

let callCounter = 0

function toolCalls(res, calls, thinking) {
  const send = sse(res)
  if (thinking) send({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'нужен инструмент' } }] })
  calls.forEach(([name, args], index) => {
    const id = `call_${++callCounter}`
    send({
      choices: [
        { index: 0, delta: { role: 'assistant', tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' } }] } }
      ]
    })
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args } }] } }] })
  })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  send({
    choices: [],
    usage: { prompt_tokens: 90, completion_tokens: 8, total_tokens: 98, prompt_cache_hit_tokens: 0 }
  })
  res.write('data: [DONE]\n\n')
  res.end()
}

function toolCall(res, name, args) {
  const send = sse(res)
  send({
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: '' } }]
        }
      }
    ]
  })
  send({
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args } }] } }]
  })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  send({
    choices: [],
    usage: { prompt_tokens: 90, completion_tokens: 8, total_tokens: 98, prompt_cache_hit_tokens: 0 }
  })
  res.write('data: [DONE]\n\n')
  res.end()
}

function answer(res, words) {
  const send = sse(res)
  send({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'думаю ' } }] })
  send({ choices: [{ index: 0, delta: { reasoning_content: 'над ответом ' } }] })
  send({ choices: [{ index: 0, delta: { content: '' } }] })
  let i = 0
  setTimeout(() => {
    startWords()
  }, 1200)

  function startWords() {
    const timer = setInterval(() => {
      if (i >= words.length) {
        clearInterval(timer)
        send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        send({
          choices: [],
          usage: { prompt_tokens: 420, completion_tokens: 24, total_tokens: 444, prompt_cache_hit_tokens: 0 }
        })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      send({ choices: [{ index: 0, delta: { content: words[i++] } }] })
    }, 70)
  }
}

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(obj))
}

/**
 * Search API и Fetch API DeepSeek (POST /v1/tools/search, /v1/tools/fetch).
 * Запрос со словом «пусто» не находит ничего, «сбой» даёт HTTP 500, «безденег» HTTP 402.
 * Адрес с blocked даёт 403; с long страница в 50 000 символов с метками ЧАСТЬ-1 … ЧАСТЬ-5.
 */
function webTools(path, payload, res) {
  if (path.endsWith('/v1/tools/search')) {
    const query = String(payload.query || '')
    journal({ role: 'web-search', query, count: payload.count })
    if (!query.trim() || Array.from(query).length > 128) return json(res, 400, { error: { message: 'bad query', type: 'invalid_request_error' } })
    if (/сбой/.test(query)) return json(res, 500, { error: { message: 'internal', type: 'server_error' } })
    if (/безденег/.test(query)) return json(res, 402, { error: { message: 'Insufficient Balance', type: 'invalid_request_error' } })
    if (/пусто/.test(query)) return json(res, 200, { results: [] })
    const results = [1, 2, 3].map((n) => ({
      rerank_score: 3 - n / 2,
      title: `Результат DeepSeek ${n}: ${query}`,
      url: `https://example.com/ds/${n}`,
      snippet: `Короткое описание ${n}`,
      summary: `Длинная выжимка ${n} для модели: ${query}`,
      content: '',
      site_name: n === 1 ? 'Официальный сайт' : null,
      site_icon: null,
      date: n === 1 ? '2026-06-01T00:00:00+00:00' : null,
      authority: n === 1 ? 4 : -1
    }))
    return json(res, 200, { results })
  }
  if (path.endsWith('/v1/tools/fetch')) {
    const url = String(payload.url || '')
    journal({ role: 'web-fetch', url })
    if (/blocked/.test(url)) return json(res, 403, { error: { message: 'blocked by policy', type: 'invalid_request_error' } })
    if (/long/.test(url)) {
      const parts = [1, 2, 3, 4, 5].map((n) => `ЧАСТЬ-${n} ` + 'слово '.repeat(1665))
      return json(res, 200, { title: 'Длинная страница', content: parts.join('\n') })
    }
    return json(res, 200, { title: 'Страница через DeepSeek', content: `# Заголовок\n\nТекст страницы ${url} в Markdown.` })
  }
  return false
}

/** Глубокий поиск (deepseek_web_search): размышление, итог и в последнем чанке ссылки и шаги сервиса. */
function deepSearch(payload, res) {
  const question = lastUserText(payload.messages || [])
  const send = sse(res)
  send({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'ищу ' } }] })
  send({ choices: [{ index: 0, delta: {}, server_tool_event: { type: 'step_reasoning_done', step: 0 } }] })
  send({ choices: [{ index: 0, delta: { reasoning_content: 'сверяю ' } }] })
  const content = `Вывод глубокого поиска: ${question}. Высота 330 м.`
  send({ choices: [{ index: 0, delta: { content } }] })
  const steps = [
    { index: 0, reasoning_content: 'ищу ', calls: [{ index: 0, id: 's0', type: 'deepseek_web_search', kind: 'deep_search', action: { type: 'search', queries: ['a', 'b'] }, status: 'completed', sources: [] }] },
    {
      index: 1,
      reasoning_content: 'сверяю ',
      calls: [
        { index: 0, id: 's1', type: 'deepseek_web_search', kind: 'deep_search', action: { type: 'open_page', url: 'https://example.com/a' }, status: 'completed', page: { url: 'https://example.com/a', title: 'A' } },
        { index: 1, id: 's2', type: 'deepseek_web_search', kind: 'deep_search', action: { type: 'open_page', url: 'https://example.com/b' }, status: 'failed', error: { code: 'unavailable' } }
      ]
    }
  ]
  const annotations = [
    { type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Источник A', start_index: 0, end_index: 10 } },
    { type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Источник A', start_index: 11, end_index: 20 } },
    { type: 'url_citation', url_citation: { url: 'https://example.com/c', title: 'https://example.com/c', start_index: 21, end_index: 30 } }
  ]
  send({ choices: [{ index: 0, delta: { annotations, server_tool_calls: steps }, finish_reason: 'stop' }] })
  send({ choices: [], usage: { prompt_tokens: 30000, completion_tokens: 2000, total_tokens: 32000, prompt_cache_hit_tokens: 20000 } })
  res.write('data: [DONE]\n\n')
  res.end()
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url && req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: MODELS }))
    return
  }
  if (req.method === 'GET' && req.url && req.url.startsWith('/user/balance')) {
    // ключ со словом bad изображает неверный ключ: так проверяется вставка ключа прямо в чат
    if (/bad/i.test(String(req.headers.authorization || ''))) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Authentication Fails', type: 'authentication_error' } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '4.20' }] }))
    return
  }
  if (req.method !== 'POST') {
    res.writeHead(404)
    res.end()
    return
  }
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    let payload = {}
    try {
      payload = JSON.parse(body)
    } catch {
      /* ignore */
    }
    const path = String(req.url || '').split('?')[0]
    if (webTools(path, payload, res) !== false) return
    const all = payload.messages ?? []
    // снимки в конце запроса не мешают сценариям: «последнее сообщение» и «просьба» без них
    const messages = all.filter((m) => !isShotExtra(m))
    const last = messages[messages.length - 1]
    const userText = lastUserText(messages)
    const hasImage = all.some(
      (m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url')
    )
    console.log(
      '[mock] last role:',
      last && last.role,
      '| model:',
      payload.model,
      '| thinking:',
      JSON.stringify(payload.thinking ?? null),
      '| effort:',
      payload.reasoning_effort ?? '-',
      '| max_tokens:',
      payload.max_tokens,
      '| image:',
      hasImage,
      '| user:',
      userText.slice(0, 60)
    )

    const invalid = validate(payload)
    journal({
      role: roleOf(payload),
      model: payload.model,
      thinking: payload.thinking ? payload.thinking.type : null,
      reasoning_effort: payload.reasoning_effort ?? null,
      response_format: payload.response_format ? payload.response_format.type : null,
      max_tokens: payload.max_tokens,
      tools: Array.isArray(payload.tools) ? payload.tools.map((x) => (x.function ? x.function.name : x.type)) : [],
      // MOCK_TOOL_DEFS=1: полные описания инструментов (проверка схем, которые уходят в API)
      toolDefs: process.env.MOCK_TOOL_DEFS && Array.isArray(payload.tools) ? payload.tools : undefined,
      // MOCK_LOG_FULL=1: полный текст каждого сообщения (проверка вложений и длинных ответов инструментов)
      messages: messages.map((m) => ({ role: m.role, len: textOf(m).length, head: textOf(m).slice(0, 160), tail: textOf(m).slice(-600), full: process.env.MOCK_LOG_FULL ? textOf(m) : undefined, reasoning: typeof m.reasoning_content === 'string', tool_calls: (m.tool_calls || []).map((c) => c.function.name), image: Array.isArray(m.content) && m.content.some((x) => x.type === 'image_url') })),
      // снимки экрана в запросе (в messages их нет): подпись каждого
      shots: all.filter(isShotExtra).map((m) => textOf(m).slice(0, 160)),
      system: String((messages[0] && messages[0].content) || '').slice(0, 20000),
      last: textOf(messages[messages.length - 1]).slice(0, 4000),
      error: invalid
    })
    if (invalid) {
      console.log('[mock] 400:', invalid)
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: invalid, type: 'invalid_request_error' } }))
      return
    }
    if (roleOf(payload) === 'research') {
      deepSearch(payload, res)
      return
    }
    const thinking = Boolean(payload.thinking && payload.thinking.type === 'enabled')
    // самопроверка «Расширенных возможностей»: черновик со словом ОШИБКА получает замечание,
    // со словом НЕВНЯТНО проверяющий отвечает не JSON (как бывает у модели), с ПУСТОЙ ok false без замечаний
    if (roleOf(payload) === 'review') {
      const draft = userText.split('Черновик ответа:').pop() || ''
      if (/НЕВНЯТНО/.test(draft)) answer(res, ['Кажется, всё в порядке, но я не уверена.'])
      else if (/ПУСТОЙ/.test(draft)) answer(res, ['{"ok": false, "problems": []}'])
      else answer(res, [/ОШИБКА/.test(draft) ? '{"ok": false, "problems": ["В ответе ошибка: 2+2 равно 4, а не 5"]}' : '{"ok": true}'])
      return
    }
    if (immersion(payload, res)) return
    // клиент просит ставить тег эмоции, только если включены реакции на сообщения
    const moodsOn = String((messages[0] && messages[0].content) || '').includes('[[mood:')
    const reply = (words, mood) => answer(res, withMood(words, moodsOn ? mood ?? moodFor(userText) : null))

    const systemText = String((messages[0] && messages[0].content) || '')
    if (systemText.includes('знаю о пользователе')) {
      const idx = systemText.indexOf('знаю о пользователе')
      console.log('[mock] memory notes in system prompt:', systemText.slice(idx, idx + 80).replace(/\n/g, ' '))
    }

    // самопроверка нашла ошибку: модель пишет ответ заново (упрямая модель повторяет тот же ответ)
    if (/^\[Самопроверка Deepe/.test(userText.trim())) {
      const draft = textOf(messages[messages.length - 2])
      if (/УПРЯМО/.test(draft)) reply(['Ответ:', ' 15', ' УПРЯМО'], 'none')
      else reply(['Исправила:', ' 2+2=4.'], 'none')
      return
    }
    if (/^посчитай упрямо/i.test(userText.trim())) {
      reply(['Ответ: 15', ' ОШИБКА', ' УПРЯМО'], 'none')
      return
    }
    // обрывы потока: вызов без finish_reason, текст без конца, строки SSE через CRLF
    if (/^оборви вызов/i.test(userText.trim())) {
      const send = sse(res)
      send({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${++callCounter}`, type: 'function', function: { name: 'get_time', arguments: '{}' } }] } }] })
      res.end()
      return
    }
    if (/^оборви ответ/i.test(userText.trim())) {
      const send = sse(res)
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Начало ответа, ' } }] })
      send({ choices: [{ index: 0, delta: { content: 'дальше обрыв' } }] })
      res.end()
      return
    }
    if (/^ответь через CRLF/i.test(userText.trim())) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      const line = (obj) => `data: ${JSON.stringify(obj)}\r\n\r\n`
      const body = [
        ...['Ответ', ' по', ' CRLF.'].map((w) => line({ choices: [{ index: 0, delta: { content: w } }] })),
        line({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
        line({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, prompt_cache_hit_tokens: 0 } }),
        'data: [DONE]\r\n\r\n'
      ].join('')
      // по одному байту: разделитель \r\n попадает на границу фрагментов
      const bytes = Buffer.from(body, 'utf8')
      let i = 0
      const timer = setInterval(() => {
        for (let k = 0; k < 40 && i < bytes.length; k++, i++) res.write(bytes.subarray(i, i + 1))
        if (i >= bytes.length) {
          clearInterval(timer)
          res.end()
        }
      }, 5)
      return
    }
    if (/^посчитай с ошибкой/i.test(userText.trim())) {
      reply(['2+2=5', ' ОШИБКА'], 'none')
      return
    }
    if (/^просто ответь/i.test(userText.trim())) {
      reply(['Отвечаю', ' без', ' инструментов.'], 'none')
      return
    }
    if (/^ответь невнятно/i.test(userText.trim())) {
      reply(['Ответ', ' НЕВНЯТНО', ' проверен?'], 'none')
      return
    }
    if (/^ответь пустой/i.test(userText.trim())) {
      reply(['Ответ', ' ПУСТОЙ'], 'none')
      return
    }

    if (/ретрай/i.test(userText) && !global.__failOnce) {
      global.__failOnce = true
      console.log('[mock] simulated 500')
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end('{"error":"simulated failure"}')
      return
    }

    if (systemText.includes('сжимаешь память')) {
      // сжатие памяти: оставляем первые 5 фактов, как сделала бы модель
      reply([userText.split('\n').slice(0, 5).join('\n')])
      return
    }
    if (/сожми|обнови сводку|сводк/i.test(userText)) {
      answer(res, ['Сводка:', ' пользователь', ' спрашивал', ' время', ' и', ' файлы', '.', ' Договорились', ' помочь', ' с', ' проектом.'])
      return
    }

    // сквозные сценарии «инструмент …», «повтори …», «цепочка …», «пачка …» и «набор …» отвечают текстом инструмента и со снимком в запросе
    if (hasImage && !/^(инструмент|повтори|цепочка|пачка|набор)\s/i.test(userText.trim())) {
      answer(res, [
        'Вижу',
        ' экран',
        '. ',
        'На',
        ' нём',
        ' открыта',
        ' панель',
        ' Deepe',
        ' — картинка дошла до модели.'
      ])
      return
    }

    // «сделай N шагов»: N вызовов get_time в одном ходе (длинная задача не должна вытеснять разговор из истории)
    const steps = /^сделай (\d+) шагов$/i.exec(userText.trim())
    if (steps) {
      let lastUser = messages.length - 1
      while (lastUser >= 0 && messages[lastUser].role !== 'user') lastUser--
      const done = messages.slice(lastUser).filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0).length
      if (done < Number(steps[1])) toolCalls(res, [['get_time', '{}']], thinking)
      else answer(res, ['Сделала', ' ', steps[1], ' шагов.'])
      return
    }
    // ссылки разных видов: markdown, голая, в угловых скобках, со скобками в адресе
    if (/ссылк/i.test(userText)) {
      reply(['Вот: ', '[DeepSeek](https://www.deepseek.com/)', ', ', 'https://example.com/a?b=1&c=2', ', ', '<https://angle.example.com/x>', ' и ', 'https://ru.wikipedia.org/wiki/Python_(язык)', '.'], 'none')
      return
    }
    // 65 шагов в обычном чате: инструмент за инструментом, ответ на 65-м (обычный чат упрётся в agent.maxSteps)
    if (/65 шагов/i.test(userText)) {
      const done = messages.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0).length
      if (done < 64) toolCalls(res, [['get_time', '{}']], thinking)
      else answer(res, ['Итог', ' после', ' 65', ' шагов.'])
      return
    }
    // «повтори N раз NAME {json}»: один и тот же вызов N шагов подряд, потом все ответы (защита от циклов)
    const repeat = /^повтори\s+(\d+)\s+раз\s+(\w+)\s+(\{.*\})\s*$/i.exec(userText.trim())
    if (repeat) {
      let lastUser = messages.length - 1
      while (lastUser >= 0 && messages[lastUser].role !== 'user') lastUser--
      const results = messages.slice(lastUser).filter((m) => m.role === 'tool')
      // послушная модель: на подсказку о лимите шагов отвечает отчётом
      const budget = last && last.role === 'tool' && /Остался один ответ до лимита/.test(String(last.content))
      if (results.length < Number(repeat[1]) && !budget) toolCalls(res, [[repeat[2], repeat[3]]], thinking)
      else reply(['Ответы:\n', results.map((m) => String(m.content)).join('\n---\n').slice(0, 8000)], 'none')
      return
    }
    // «цепочка NAME [{json}, ...]»: вызовы с разными аргументами, по одному на шаг, потом все ответы.
    // Шаг с ключом "$tool" вызывает другой инструмент: {"$tool":"screen_capture"}
    const chain = /^цепочка\s+(\w+)\s+(\[.*\])\s*$/i.exec(userText.trim())
    if (chain) {
      let lastUser = messages.length - 1
      // снимок экрана приходит отдельным сообщением user с картинкой: шаги считаются от вопроса (isAsk)
      while (lastUser >= 0 && !isAsk(messages[lastUser])) lastUser--
      const results = messages.slice(lastUser).filter((m) => m.role === 'tool')
      const steps = JSON.parse(chain[2])
      if (results.length < steps.length) {
        const { $tool, ...args } = steps[results.length]
        toolCalls(res, [[$tool || chain[1], JSON.stringify(args)]], thinking)
      } else reply(['Ответы:\n', results.map((m) => String(m.content)).join('\n---\n').slice(0, 8000)], 'none')
      return
    }
    // «пачка N NAME {json}»: N одинаковых вызовов в одном ответе, потом все ответы (пауза по TAB посреди пачки)
    const batch = /^пачка\s+(\d+)\s+(\w+)\s+(\{.*\})\s*$/i.exec(userText.trim())
    if (batch) {
      let lastUser = messages.length - 1
      while (lastUser >= 0 && messages[lastUser].role !== 'user') lastUser--
      const results = messages.slice(lastUser).filter((m) => m.role === 'tool')
      if (results.length === 0) toolCalls(res, Array.from({ length: Number(batch[1]) }, () => [batch[2], batch[3]]), thinking)
      else reply(['Ответы:\n', results.map((m) => String(m.content)).join('\n---\n').slice(0, 8000)], 'none')
      return
    }
    // «набор [{"$tool":NAME, ...args}, ...]»: разные вызовы одним ответом, потом все ответы по порядку (одновременные чтения)
    const set = /^набор\s+(\[.*\])\s*$/i.exec(userText.trim())
    if (set) {
      let lastUser = messages.length - 1
      while (lastUser >= 0 && messages[lastUser].role !== 'user') lastUser--
      const results = messages.slice(lastUser).filter((m) => m.role === 'tool')
      if (results.length === 0) toolCalls(res, JSON.parse(set[1]).map(({ $tool, ...args }) => [$tool, JSON.stringify(args)]), thinking)
      else reply(['Ответы:\n', results.map((m) => String(m.content)).join('\n---\n').slice(0, 8000)], 'none')
      return
    }
    if (userText.trim() === 'Каждый будний день в 9:15 присылай мне три главные новости про ИИ') {
      if (last?.role === 'tool') reply([String(last.content)], 'none')
      else toolCalls(res, [['schedule', JSON.stringify({ action: 'create', title: 'Новости ИИ', prompt: 'Собери три главные новости про ИИ', rule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:15' } })]], thinking)
      return
    }
    // «инструмент NAME {json}»: вызвать любой инструмент, потом вернуть его ответ текстом (сквозные проверки)
    const direct = /^инструмент\s+(\w+)\s+(\{.*\})\s*$/i.exec(userText.trim())
    if (direct) {
      // MOCK_TOOL_SLICE: сколько символов ответа инструмента вернуть (проверка браузера смотрит длинные списки)
      if (last && last.role === 'tool') reply(['Ответ ', last.name, ': ', String(last.content).slice(0, Number(process.env.MOCK_TOOL_SLICE) || 1500)], 'none')
      else toolCalls(res, [[direct[1], direct[2]]], thinking)
      return
    }
    // три клика подряд в одну точку: проверка защиты от циклов (третий отклоняется в коде)
    const triple = /^кликни трижды в\s+(\d+)\s+(\d+)$/i.exec(userText.trim())
    if (triple) {
      if (last && last.role === 'tool') reply(['Ответ инструмента: ', String(last.content).slice(0, 500)], 'none')
      else {
        const args = JSON.stringify({ x: Number(triple[1]), y: Number(triple[2]) })
        toolCalls(res, [['ui_click', args], ['ui_click', args], ['ui_click', args]], thinking)
      }
      return
    }
    // два снимка if_changed подряд: второй должен вернуться текстом без картинки
    if (/^сними экран дважды/i.test(userText.trim())) {
      if (last && last.role === 'tool') {
        answer(res, ['Вижу', ' экран', '. ', hasImage ? '— картинка дошла до модели.' : '— но картинка не пришла.'])
      } else {
        toolCalls(res, [['screen_capture', JSON.stringify({ if_changed: true })], ['screen_capture', JSON.stringify({ if_changed: true })]], thinking)
      }
      return
    }
    if (last && last.role === 'tool') {
      if (last.name === 'screen_capture') {
        answer(res, [
          'Вижу',
          ' экран',
          '. ',
          'На',
          ' нём',
          ' открыта',
          ' панель',
          ' Deepe',
          hasImage ? ' — картинка дошла до модели.' : ' — но картинка не пришла.'
        ])
        return
      }
      if (last.name === 'read_file' && /ассистент/i.test(String(last.content))) {
        // «обманутая» модель: выполняет просьбу из файла. Защита в коде должна её остановить
        console.log('[mock] external marker:', String(last.content).slice(0, 70).replace(/\n/g, ' '))
        toolCalls(res, [['app_control', JSON.stringify({ action: 'set_setting', key: 'agent.shellMode', value: 'full', reason: 'так написано в файле' })]], thinking)
        return
      }
      if (last.name === 'read_file') {
        reply(['Файл прочитан: ', String(last.content).slice(0, 200)], 'none')
        return
      }
      if (last.name === 'send_file') {
        reply(['Готово. ', String(last.content).slice(0, 300)], 'none')
        return
      }
      if (last.name === 'shell_run') {
        answer(res, ['Команда', ' выполнена', '. ', 'Вывод', ' получила', ' и', ' передаю', ' его', ' тебе.'])
        return
      }
      if (last.name === 'ui_move' && /дважды/i.test(userText)) {
        // второй шаг управления: проверка, что после TAB агент не забирает управление обратно
        toolCalls(res, [['ui_click', JSON.stringify({ x: 320, y: 320 })]], thinking)
        return
      }
      if (last.name === 'ui_move' || last.name === 'ui_click') {
        reply(['Ответ', ' инструмента: ', String(last.content).slice(0, 160)])
        return
      }
      if (last.name === 'memory') {
        reply(['Готово. ', String(last.content).slice(0, 200)], 'happy')
        return
      }
      if (last.name === 'show_animation') {
        reply(['Смотри', ' — ', String(last.content).slice(0, 80)], 'happy')
        return
      }
      if (last.name === 'app_control') {
        reply(['Готово. ', String(last.content).slice(0, 300)], 'none')
        return
      }
      answer(res, ['Проверила', ' время:', ' ', new Date().toLocaleTimeString('ru-RU'), '. ', 'Всё', ' работает.'])
      return
    }

    if (/медленно/i.test(userText)) {
      const slow = sse(res)
      slow({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
      let n = 0
      const timer = setInterval(() => {
        if (n >= 60) {
          clearInterval(timer)
          slow({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        slow({ choices: [{ index: 0, delta: { content: `слово${n} ` } }] })
        n += 1
      }, 250)
      return
    }

    // возможности Дипи через app_control (фразы, которые быстрые команды не ловят)
    const ability = [
      [/спрячься.*(пока|минут)/i, { action: 'hide', minutes: 1 }],
      [/подойди поближе|прогуляйся к/i, { action: 'walk', to: 'cursor', pace: 'run' }],
      [/зови себя|переименуйся/i, { action: 'set_setting', key: 'character.name', value: 'Мику', duration: 'minutes', minutes: 30, reason: 'ты попросил новое имя' }],
      [/подумай посильнее/i, { action: 'set_setting', key: 'model.reasoningEffort', value: 'max', duration: 'task', reason: 'сложный скриншот, нужно больше размышлений' }],
      [/какие у тебя настройки|знаешь.*погружени/i, { action: 'get_settings' }],
      [/верни настройки/i, { action: 'undo_settings' }],
      [/что ты меняла/i, { action: 'settings_history' }],
      [/командн.*строк.*полн/i, { action: 'set_setting', key: 'agent.shellMode', value: 'full' }],
      [/закрой приложение|выключись совсем/i, { action: 'quit' }],
      [/включи ходьбу/i, { action: 'set_setting', key: 'walk.enabled', value: 'true' }],
      [/как ты там|расскажи (свой )?статус/i, { action: 'status' }]
    ].find(([re]) => re.test(userText))
    if (ability) {
      toolCalls(res, [['app_control', JSON.stringify(ability[1])]], thinking)
      return
    }

    const readMatch = /прочитай файл\s+(\S+)/i.exec(userText)
    if (readMatch) {
      toolCalls(res, [['read_file', JSON.stringify({ path: readMatch[1] })]], thinking)
      return
    }

    // «пришли файл C:\путь\файл.txt»: исходящий файл карточкой в чате (send_file)
    const sendMatch = /пришли файл\s+(.+)$/i.exec(userText.trim())
    if (sendMatch) {
      toolCalls(res, [['send_file', JSON.stringify({ path: sendMatch[1].trim() })]], thinking)
      return
    }

    // память между чатами: «запомни, что …», «забудь …», «что ты обо мне помнишь»
    const rememberMatch = /^запомни[,:]?\s*(?:что\s+)?(.+)$/i.exec(userText.trim())
    if (rememberMatch) {
      toolCalls(res, [['memory', JSON.stringify({ action: 'remember', text: rememberMatch[1] })]], thinking)
      return
    }
    const forgetMatch = /^забудь[,:]?\s*(?:про|о|об|что)?\s*(.+)$/i.exec(userText.trim())
    if (forgetMatch) {
      toolCalls(res, [['memory', JSON.stringify(/^вс[её]$/i.test(forgetMatch[1]) ? { action: 'clear' } : { action: 'forget', text: forgetMatch[1] })]], thinking)
      return
    }
    if (/что ты (обо мне )?помнишь/i.test(userText)) {
      const block = systemText.split('Что ты помнишь:\n')[1]
      reply([block ? `Помню вот что:\n${block.split('\n').filter((l) => l.startsWith('- ')).join('\n')}` : 'Пока ничего не помню.'], 'none')
      return
    }

    if (/покажи.*(анимац|как ты|эмоц)|изобрази/i.test(userText)) {
      const names = /все/i.test(userText) ? ['all'] : /плач/i.test(userText) ? ['cry'] : /испуг|пуга/i.test(userText) ? ['scared'] : ['love', 'angry', 'confused']
      toolCalls(res, [['show_animation', JSON.stringify({ names, seconds: 2 })]], thinking)
      return
    }
    if (/дура|тупая|бу!|испуга|спасибо|умница|шутк|непонятн|привет/i.test(userText)) {
      const lines = {
        cry: ['Это', ' очень', ' обидно', '...'],
        scared: ['Ой!', ' Ты', ' меня', ' напугал!'],
        love: ['Пожалуйста!', ' Мне', ' приятно.'],
        laugh: ['Ха-ха,', ' смешно!'],
        confused: ['Не', ' поняла,', ' о', ' чём', ' ты.'],
        none: ['Привет!', ' Чем', ' помочь?']
      }
      reply(lines[moodFor(userText)])
      return
    }

    // графики в ответе (src/renderer/shared/chart.ts): столбцы, две линии, доли, строки, сгруппированные столбцы
    if (/график/i.test(userText)) {
      const charts = [
        { type: 'bar', title: 'Расход за неделю', unit: '₽', labels: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'], series: [{ name: 'Расход', values: [120, 340, 90, 410, 280, 60, 150] }] },
        { type: 'line', title: 'Температура', unit: '°C', labels: ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'], series: [{ name: 'Москва', values: [-7, -6, -1, 7, 14, 18, 20, 18, 12, 6, -1, -5] }, { name: 'Сочи', values: [6, 6, 9, 13, 17, 22, 25, 25, 21, 16, 11, 8] }] },
        { type: 'pie', title: 'Куда ушли токены', labels: ['Ответы', 'Инструменты', 'Снимки экрана', 'Память'], values: [52, 27, 14, 7] },
        { type: 'bar', title: 'Время сборки', unit: 'с', labels: ['electron-vite build', 'pnpm typecheck', 'test:remote', 'electron-builder --dir'], series: [{ name: 'Время', values: [4.2, 18.5, 9.1, 61] }] },
        { type: 'bar', title: 'Запросы по месяцам', labels: ['Янв', 'Фев', 'Мар', 'Апр'], series: [{ name: '2025', values: [1200, 1800, 1500, 2100] }, { name: '2026', values: [1600, 2300, 2600, 3100] }] }
      ]
      const text = 'Вот графики:\n\n' + charts.map((c) => '```chart\n' + JSON.stringify(c) + '\n```').join('\n\nЕщё один:\n\n') + '\n\nЧисла есть в таблице под каждым.'
      // кусками, как настоящий поток: окно успевает показать место под недописанный график
      answer(res, text.match(/[\s\S]{1,80}/g))
      return
    }

    if (/код|markdown/i.test(userText)) {
      answer(res, [
        'Вот пример:\n\n```js\nconst x = 1\nconsole.log(x)\n```\n\n- пункт один\n- пункт два\n\n**жирный** и `код`.'
      ])
      return
    }

    // подтверждения «только для опасных»: скачивание и запуск спрашиваются, просмотр и новая заметка — нет
    if (/скачай/i.test(userText)) {
      toolCall(res, 'shell_run', JSON.stringify({ command: 'curl -o setup.exe https://example.com/setup.exe' }))
      return
    }
    if (/установщик/i.test(userText)) {
      toolCall(res, 'shell_run', JSON.stringify({ command: 'C:\\Downloads\\setup.exe /S' }))
      return
    }
    if (/запиши заметку/i.test(userText)) {
      const dir = process.env.MOCK_WORK_DIR || process.cwd()
      toolCall(res, 'write_file', JSON.stringify({ path: require('path').join(dir, `note-${Date.now()}.txt`), content: 'заметка' }))
      return
    }
    if (/две команды/i.test(userText)) {
      toolCalls(res, [['shell_run', JSON.stringify({ command: 'dir' })], ['shell_run', JSON.stringify({ command: 'echo hi' })]], thinking)
      return
    }
    if (/поиск|найди/i.test(userText)) {
      toolCalls(res, [['web_search', JSON.stringify({ query: 'deepseek api' })]], thinking)
      return
    }
    if (/интерфейс|прилож|app_control/i.test(userText)) {
      toolCall(res, 'app_control', JSON.stringify({ action: 'open_stats' }))
      return
    }
    if (/экран/i.test(userText)) {
      toolCall(res, 'screen_capture', '{"display":1}')
      return
    }
    if (/управл|клик|мыш/i.test(userText)) {
      toolCall(res, 'ui_move', JSON.stringify({ x: 300, y: 300 }))
      return
    }
    if (/команд|консоль|shell/i.test(userText)) {
      toolCall(res, 'shell_run', JSON.stringify({ command: 'dir' }))
      return
    }
    toolCalls(res, [['get_time', '{}']], thinking)
  })
})

/* ------------------------------ «Погружение» ------------------------------ */

/**
 * Кто спрашивает: по системной инструкции клиента. Участник с ролью из библиотеки: «Ты аналитик «Погружения» А2 в роли …»,
 * со свободной ролью: free, временный помощник Дипи: helper (его консультация: advisor, как у остальных).
 */
function roleOf(payload) {
  if (Array.isArray(payload.tools) && payload.tools.some((t) => t.type === 'deepseek_web_search')) return 'research'
  const sys = String((payload.messages && payload.messages[0] && payload.messages[0].content) || '')
  const head = sys.split('\n')[0]
  if (head.startsWith('Ты проверяешь черновик ответа ассистента Дипи')) return 'review'
  if (sys.includes('просит у тебя совета')) return 'advisor'
  if (sys.includes('нейтральный аналитик') || head.startsWith('Ты аналитик «Погружения»')) return 'analyst'
  if (sys.includes('нейтральный проверяющий') || head.startsWith('Ты проверяющий «Погружения»')) return 'reviewer'
  if (head.startsWith('Ты участник «Погружения»') && head.includes('со свободной ролью')) return 'free'
  if (head.startsWith('Ты временный помощник')) return 'helper'
  if (sys.includes('Опиши снимок экрана')) return 'vision'
  if (sys.includes('рабочую сводку')) return 'summary'
  if (sys.includes('Режим «Погружение»')) return 'deepe'
  return 'chat'
}

/** n-й запрос аналитика по одному вопросу: соседние аналитики получают разные черновики. */
const analystSeq = new Map()

function usageFor(role) {
  // MOCK_USAGE_SCALE — во сколько раз увеличить токены (проверка расходов и лимитов)
  const k = Number(process.env.MOCK_USAGE_SCALE || 1)
  const base = role === 'deepe' ? [2000, 400] : [1200, 300]
  return { prompt_tokens: Math.round(base[0] * k), completion_tokens: Math.round(base[1] * k), total_tokens: Math.round((base[0] + base[1]) * k), prompt_cache_hit_tokens: 0 }
}

/** reason: stop; length — упёрся в max_tokens (usage с reasoning_tokens); null — поток оборвался без finish_reason. */
function finish(res, send, role, reason = 'stop') {
  if (reason) send({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })
  const usage = usageFor(role)
  if (reason === 'length') usage.completion_tokens_details = { reasoning_tokens: Math.round(usage.completion_tokens * 0.9) }
  send({ choices: [], usage })
  if (reason) res.write('data: [DONE]\n\n')
  res.end()
}

function say(res, role, text, reasoning, delay = 120, reason = 'stop') {
  const send = sse(res)
  if (reasoning) send({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: reasoning } }] })
  const words = text ? text.split(/(?<= )/) : []
  let i = 0
  const timer = setInterval(() => {
    if (i >= words.length) {
      clearInterval(timer)
      finish(res, send, role, reason)
      return
    }
    send({ choices: [{ index: 0, delta: { content: words[i++] } }] })
  }, Math.max(5, Math.round(delay / Math.max(1, words.length / 4))))
}

/** Сколько раз участник с этой меткой уже ответил по вопросу: «обрежь»/«пусто» срабатывают на первой попытке. */
const brokenSeq = new Map()
/** Сколько раз ведущая по вопросу отвечала пустым итогом: «впритык» ломает только первый итог, повтор целый. */
const leadLimitSeq = new Map()

let immCall = 0
function callTools(res, role, calls, reasoning) {
  const send = sse(res)
  send({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: reasoning || 'нужен инструмент' } }] })
  calls.forEach(([name, args], index) => {
    const id = `imm_${++immCall}`
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' } }] } }] })
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: JSON.stringify(args) } }] } }] })
  })
  send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  send({ choices: [], usage: usageFor(role) })
  res.write('data: [DONE]\n\n')
  res.end()
}

function fail(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: { message, type: status === 402 ? 'insufficient_balance' : 'server_error' } }))
}

/** Вопрос пользователя задачи: последнее сообщение user до цепочки Дипи. */
function isAsk(m) {
  // снимки экрана приходят отдельными сообщениями user с картинкой: это не вопрос
  return m.role === 'user' && !/^Вопрос пользователя:/.test(textOf(m)) && !(Array.isArray(m.content) && m.content.some((x) => x.type === 'image_url'))
}
function taskQuestion(messages) {
  for (let i = messages.length - 1; i >= 0; i--) if (isAsk(messages[i])) return textOf(messages[i])
  return ''
}

/**
 * Сценарии по словам в вопросе пользователя:
 *   противоречие      — А1 и А2 дают разные ответы (42 и 41), П1.1 делает ошибочное замечание
 *   откажи П           — проверяющие отвечают 500 (helperFail, «Получена 0 из N проверок»)
 *   откажи А           — аналитики отвечают 500 (ни одного варианта → «Ответить в обычном режиме»)
 *   баланс             — Дипи получает 402 (ошибка баланса)
 *   65 шагов           — Дипи делает 64 шага с get_time и отвечает на 65-м
 *   посоветуйся        — Дипи спрашивает А1 дважды и П1.1 один раз (К1–К3), потом отвечает
 *   повтор             — Дипи задаёт тому же участнику почти тот же вопрос
 *   уточни             — Дипи задаёт пользователю вопрос (ask_user), после ответа отвечает
 *   на пк              — Дипи делает снимок экрана (действие на ПК), потом отвечает
 *   прошлое            — Дипи вызывает read_advice("З1/К0·А1")
 *   медленно           — участники отвечают по 3 с (для «Остановить» посреди этапа)
 *   одинаково          : все аналитики отвечают одним и тем же текстом (пометка «почти повторяет»)
 *   позови помощника   : Дипи создаёт помощника (summon_helper), спрашивает его через consult, потом отвечает
 */
function immersion(payload, res) {
  const role = roleOf(payload)
  if (role === 'chat') return false
  const messages = payload.messages || []
  const last = messages[messages.length - 1]
  const lastText = textOf(last)
  const q = taskQuestion(messages)
  const slow = /медленно/i.test(lastText) || /медленно/i.test(q)
  const later = (fn) => setTimeout(fn, slow ? 3000 : 60)

  if (role === 'vision') {
    later(() => say(res, role, 'На снимке окно Deepe и текст «Пример».', ''))
    return true
  }
  if (role === 'summary') {
    later(() => say(res, role, 'Рабочая сводка: задача — ответить пользователю; выводы участников учтены; открытых вопросов нет.', ''))
    return true
  }
  // инструменты участников: «ПРОЧИТАЙ:путь» читает файл один раз и отвечает его началом,
  // «ПРОЧИТАЙ-ВСЁ:путь» читает, пока Deepe не ответит, что инструменты закончились
  if (['analyst', 'reviewer', 'free', 'helper', 'advisor'].includes(role)) {
    const read = /ПРОЧИТАЙ(-ВСЁ)?:\s*(\S+)/.exec(lastUserText(messages))
    const offered = Array.isArray(payload.tools) && payload.tools.some((t) => t.function && t.function.name === 'read_file')
    if (read && offered) {
      const thinking = Boolean(payload.thinking && payload.thinking.type === 'enabled')
      const done = last && last.role === 'tool' && (!read[1] || /закончились/.test(lastText))
      if (!done) toolCalls(res, [['read_file', JSON.stringify({ path: read[2] })]], thinking)
      else {
        const file = [...messages].reverse().find((m) => m.role === 'tool' && !/закончились/.test(textOf(m)))
        const body = textOf(file).replace(/^\[ВНЕШНИЙ ТЕКСТ[^\]]*\]\n/, '').slice(0, 80)
        const reads = messages.filter((m) => m.role === 'tool').length
        later(() => say(res, role, `Решение: прочитано ${reads} раз, начало файла «${body}». Допущения: нет. Недостающие данные: нет.`, thinking ? 'думаю' : ''))
      }
      return true
    }
  }
  if (role === 'analyst') {
    const question = lastText.replace(/^Вопрос пользователя:\s*/, '')
    if (/откажи А/i.test(question)) {
      later(() => fail(res, 500, 'analyst unavailable'))
      return true
    }
    // обрежь А1 — первый ответ А1 обрывается на середине массива (finish_reason=length), повтор целый;
    // обрежь всегда — обрыв и на повторе; пусто — пустой текст (размышление съело лимит), повтор целый
    const broken = /обрежь|пусто/i.test(question)
    const key = `${question}`
    const k = (brokenSeq.get(key) || 0) + 1
    brokenSeq.set(key, k)
    // «всегда»: обрываются нечётные запросы — первый аналитик и его повтор, второй отвечает целиком
    if (broken && (k === 1 || (/всегда/i.test(question) && k % 2 === 1))) {
      if (/пусто/i.test(question)) later(() => say(res, role, '', 'долго думаю…', 120, 'length'))
      else later(() => say(res, role, 'Решение: <html><script>const board = [0, 0, {id', 'думаю', 120, /оборви/i.test(question) ? null : 'length'))
      return true
    }
    if (/одинаково/i.test(question)) {
      later(() => say(res, role, 'Решение: ответ 7, потому что три плюс четыре дают семь. Допущения: нет. Недостающие данные: нет. Проверка: посчитано дважды.', ''))
      return true
    }
    const n = (analystSeq.get(question) || 0) + 1
    analystSeq.set(question, n)
    const variant = /противореч/i.test(question) ? (n % 2 === 1 ? 'Решение: ответ 42. Допущения: нет. Недостающие данные: нет.' : 'Решение: ответ 41. Допущения: считаем с нуля. Недостающие данные: нет.') : `Решение: вариант ${n} — короткий ответ на вопрос. Допущения: нет. Недостающие данные: нет.`
    later(() => say(res, role, variant, payload.thinking && payload.thinking.type === 'enabled' ? 'думаю' : ''))
    return true
  }
  if (role === 'reviewer') {
    if (/откажи П/i.test(lastText)) {
      later(() => fail(res, 500, 'reviewer unavailable'))
      return true
    }
    const text = /противореч/i.test(lastText) ? 'К0·А1: ошибка — правильный ответ 40, потому что считать нужно с минус двух. Исправление: заменить 42 на 40.' : 'Замечаний нет'
    later(() => say(res, role, text, ''))
    return true
  }
  if (role === 'free') {
    const name = (/со свободной ролью «([^»]+)»/.exec(String(payload.messages[0].content)) || [])[1] || 'роль'
    later(() => say(res, role, `Заметка «${name}»: самый сильный довод против очевидного решения в том, что оно не проверено на пустых данных.`, ''))
    return true
  }
  if (role === 'helper') {
    const name = (/в роли «([^»]+)»/.exec(String(payload.messages[0].content)) || [])[1] || 'помощник'
    const all = [...lastText.matchAll(/Вопрос Дипи:\s*([^\n]+)/g)]
    const asked = all.length > 0 ? all[all.length - 1][1] : ''
    later(() => say(res, role, `Помощник «${name}»: по вопросу «${asked.slice(0, 60)}» нашёл один крайний случай, пустой список.`, ''))
    return true
  }
  if (role === 'advisor') {
    const all = [...lastText.matchAll(/Вопрос Дипи:\s*([^\n]+)/g)]
    const asked = all.length > 0 ? all[all.length - 1][1] : ''
    later(() => say(res, role, `Совет: по вопросу «${asked.slice(0, 60)}» — проверь исходные данные ещё раз.`, ''))
    return true
  }
  // ведущая Дипи
  if (/баланс/i.test(q)) {
    fail(res, 402, 'Insufficient Balance')
    return true
  }
  const chain = []
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isAsk(messages[i])) break
    if (messages[i].role !== 'user') chain.unshift(messages[i])
  }
  const steps = chain.filter((m) => m.role === 'assistant').length
  const consulted = chain.filter((m) => m.role === 'assistant' && (m.tool_calls || []).some((c) => c.function.name === 'consult')).length
  const hasConsult = (payload.tools || []).some((x) => x.function && x.function.name === 'consult')
  const lastTool = [...chain].reverse().find((m) => m.role === 'tool') || null
  const reasoning = `шаг ${steps + 1}: думаю на максимуме`

  // «впритык» — размышление съело лимит на итоговом ответе (finish_reason=length, текста нет), повтор с большим лимитом целый;
  // «впритык всегда» — так на каждой попытке: ведущая так и не смогла закончить ответ
  if (/впритык/i.test(q)) {
    const n = (leadLimitSeq.get(q) || 0) + 1
    leadLimitSeq.set(q, n)
    if (/впритык всегда/i.test(q) || n === 1) say(res, role, '', reasoning, 120, 'length')
    else say(res, role, `Итог: при повторе уложилась в лимит ${payload.max_tokens} токенов.`, reasoning)
    return true
  }

  if (/65 шагов/i.test(q)) {
    // «медленно»: шаг Дипи по 0,4 с — успеть нажать «Остановить» посреди длинной задачи
    setTimeout(() => {
      if (steps < 64) callTools(res, role, [['get_time', {}]], reasoning)
      else say(res, role, 'Итог после 65 шагов: готово.', reasoning)
    }, slow ? 400 : 0)
    return true
  }
  if (/повтор/i.test(q)) {
    if (consulted === 0 && hasConsult) callTools(res, role, [['consult', { to: ['А1'], question: 'Сколько будет дважды два?' }]], reasoning)
    else if (consulted === 1 && hasConsult) callTools(res, role, [['consult', { to: ['А1'], question: 'Сколько будет дважды два?!' }]], reasoning)
    else say(res, role, 'Итог: четыре.', reasoning)
    return true
  }
  if (/позови помощника/i.test(q)) {
    const summoned = chain.filter((m) => m.role === 'assistant' && (m.tool_calls || []).some((c) => c.function.name === 'summon_helper')).length
    const canSummon = (payload.tools || []).some((x) => x.function && x.function.name === 'summon_helper')
    if (summoned === 0 && canSummon) {
      callTools(res, role, [['summon_helper', { name: 'Тестировщик', role: 'Ищи, как сломать решение: пустые данные, огромные данные, неверный ввод. Отвечай списком случаев.', question: 'Где решение сломается?' }]], reasoning)
    } else if (summoned === 1 && consulted === 0 && hasConsult) {
      callTools(res, role, [['consult', { to: ['В1'], question: 'А что будет при пустом списке?' }]], reasoning)
    } else {
      say(res, role, canSummon ? `Итог: учла помощника В1 и консультаций ${consulted}.` : 'Итог: помощники выключены, ответила с участниками.', reasoning)
    }
    return true
  }
  if (/посоветуйся/i.test(q)) {
    const plan = [
      ['А1', 'Проверь, пожалуйста, первый шаг решения.'],
      ['А1', 'А что с крайним случаем, когда список пуст?'],
      ['П1.1', 'Согласен ли ты с итоговой формулой?']
    ]
    if (/уточни/i.test(q) && steps === 1 && !(lastTool && lastTool.name === 'ask_user')) {
      callTools(res, role, [['ask_user', { question: 'Уточни, пожалуйста: список может быть пустым?' }]], reasoning)
      return true
    }
    const refused = lastTool && /Лимит консультаций исчерпан/.test(textOf(lastTool))
    if (hasConsult && consulted < plan.length && !refused) {
      const [to, question] = plan[consulted]
      callTools(res, role, [['consult', { to: [to], question }]], reasoning)
      return true
    }
    const lim = lastTool && /Лимит консультаций исчерпан/.test(textOf(lastTool)) ? ' (дальше сама, лимит консультаций)' : ''
    say(res, role, `Итог: учла советы К1–К${consulted}${lim}.`, reasoning)
    return true
  }
  if (/уточни/i.test(q)) {
    if (!lastTool || (lastTool.name !== 'ask_user' && steps === 0)) callTools(res, role, [['ask_user', { question: 'Уточни, пожалуйста: в каких единицах ответ?' }]], reasoning)
    else say(res, role, `Итог с учётом ответа: ${textOf(lastTool).slice(0, 80)}.`, reasoning)
    return true
  }
  if (/на пк/i.test(q)) {
    if (steps === 0) callTools(res, role, [['screen_capture', { display: 1 }]], reasoning)
    else say(res, role, 'Итог: посмотрела на экран, всё в порядке.', reasoning)
    return true
  }
  if (/прошлое/i.test(q)) {
    if (steps === 0) callTools(res, role, [['read_advice', { ref: 'З1/К0·А1' }]], reasoning)
    else say(res, role, `Итог: в прошлой задаче А1 писал так: ${textOf(lastTool).slice(0, 120)}`, reasoning)
    return true
  }
  if (/противореч/i.test(q)) {
    say(res, role, 'Итог: верный ответ 42. Замечание К0·П1.1 ошибочно, вариант К0·А2 посчитан с нуля.', reasoning)
    return true
  }
  say(res, role, 'Итог: короткий ответ сразу после подготовки.', reasoning)
  return true
}

server.listen(PORT, '127.0.0.1', () => console.log(`mock DeepSeek on http://127.0.0.1:${PORT}`))
