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
      '| image:',
      hasImage,
      '| user:',
      userText.slice(0, 60)
    )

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
      if (last.name === 'shell_run') {
        answer(res, ['Команда', ' выполнена', '. ', 'Вывод', ' получила', ' и', ' передаю', ' его', ' тебе.'])
        return
      }
      if (last.name === 'app_control') {
        answer(res, ['Готово', ' — ', 'интерфейс', ' обновлён', '.'])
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

    if (/код|markdown/i.test(userText)) {
      answer(res, [
        'Вот пример:\n\n```js\nconst x = 1\nconsole.log(x)\n```\n\n- пункт один\n- пункт два\n\n**жирный** и `код`.'
      ])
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
    toolCall(res, 'get_time', '{}')
  })
})

server.listen(PORT, '127.0.0.1', () => console.log(`mock DeepSeek on http://127.0.0.1:${PORT}`))
