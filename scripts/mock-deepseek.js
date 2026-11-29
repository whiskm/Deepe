// Локальная заглушка DeepSeek API для разработки и тестов.
// Запуск: node scripts/mock-deepseek.js
// В настройках Deepe укажи Base URL = http://127.0.0.1:8787 и любой ключ.
const http = require('node:http')

const PORT = Number(process.env.PORT || 8787)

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

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user') return textOf(m)
  }
  return ''
}

// Проверки, которые делает настоящий API DeepSeek: без них клиент «работал» на заглушке,
// но получал HTTP 400 от боевого API.
function validate(payload) {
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
    if (!['low', 'high', 'max'].includes(payload.reasoning_effort)) return `Invalid reasoning_effort: ${payload.reasoning_effort}`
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

const server = http.createServer((req, res) => {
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
    const messages = payload.messages ?? []
    const last = messages[messages.length - 1]
    const userText = lastUserText(messages)
    const hasImage = messages.some(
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
    if (invalid) {
      console.log('[mock] 400:', invalid)
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: invalid, type: 'invalid_request_error' } }))
      return
    }
    const thinking = Boolean(payload.thinking && payload.thinking.type === 'enabled')
    // клиент просит ставить тег эмоции, только если включены реакции на сообщения
    const moodsOn = String((messages[0] && messages[0].content) || '').includes('[[mood:')
    const reply = (words, mood) => answer(res, withMood(words, moodsOn ? mood ?? moodFor(userText) : null))

    const systemText = String((messages[0] && messages[0].content) || '')
    if (systemText.includes('знаю о пользователе')) {
      const idx = systemText.indexOf('знаю о пользователе')
      console.log('[mock] memory notes in system prompt:', systemText.slice(idx, idx + 80).replace(/\n/g, ' '))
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

    if (hasImage) {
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

server.listen(PORT, '127.0.0.1', () => console.log(`mock DeepSeek on http://127.0.0.1:${PORT}`))
