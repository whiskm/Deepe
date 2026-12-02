/**
 * Пример плагина Deepe (api 1).
 * Демонстрирует: инструмент для модели, настройки, события чата, активацию/деактивацию.
 * Установить: вкладка «Плагины» → «Установить из файла…» → папка плагина или zip.
 */
module.exports = function (host) {
  const id = host.id
  host.log(`активирован, Deepe ${host.appVersion}`)

  host.tools.register(
    {
      name: 'plugin_hello',
      description:
        'Поздороваться от имени плагина «Привет-плагин». Отвечает его настройкой-приветствием. ' +
        'Используй, когда пользователь просит проверить, что плагин работает.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Дополнительный текст приветствия (необязательно)' }
        },
        additionalProperties: false
      }
    },
    function (args) {
      const greeting = host.settings.get('greeting') || 'Привет!'
      const extra = String(args && args.text ? args.text : '').trim()
      return [greeting, extra].filter(Boolean).join(' ')
    }
  )

  const onChatEvent = function (payload) {
    if (payload && payload.type === 'user' && host.settings.get('noteEveryMessage') === true) {
      host.log('пользователь написал сообщение')
    }
  }
  host.events.on('chat:event', onChatEvent)

  return {
    deactivate: function () {
      host.log('деактивирован')
      host.events.off('chat:event', onChatEvent)
      host.tools.unregister('plugin_hello')
    }
  }
}
