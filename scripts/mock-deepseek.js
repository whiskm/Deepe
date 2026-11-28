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
    const send = sse(res)
    console.log('[mock] request, last role:', last && last.role, 'model:', payload.model)

    if (last && last.role === 'tool') {
      const words = ['Проверила', ' время:', ' ', new Date().toLocaleTimeString('ru-RU'), '. ', 'Всё', ' работает.']
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
      let i = 0
      const timer = setInterval(() => {
        if (i >= words.length) {
          clearInterval(timer)
          send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
          send({
            choices: [],
            usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132, prompt_cache_hit_tokens: 0 }
          })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        send({ choices: [{ index: 0, delta: { content: words[i++] } }] })
      }, 90)
      return
    }

    send({
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_time', arguments: '' } }]
          }
        }
      ]
    })
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    send({
      choices: [],
      usage: { prompt_tokens: 90, completion_tokens: 8, total_tokens: 98, prompt_cache_hit_tokens: 0 }
    })
    res.write('data: [DONE]\n\n')
    res.end()
  })
})

server.listen(PORT, '127.0.0.1', () => console.log(`mock DeepSeek on http://127.0.0.1:${PORT}`))
