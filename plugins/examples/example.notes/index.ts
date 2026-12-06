/**
 * «Заметки» — пример плагина с HTML-вкладкой.
 * Окно views/notes.html зовёт плагин через deepe.call(); плагин хранит заметки в host.storage
 * и рассылает окну новый список через host.ui.post. Дипи читает заметки инструментом notes
 * (разрешение tools).
 */
import { definePlugin, type JsonValue } from '../../sdk'

interface Note {
  text: string
  at: number
}

function isNote(v: unknown): v is Note {
  return Boolean(v) && typeof v === 'object' && typeof (v as Note).text === 'string' && typeof (v as Note).at === 'number'
}

export default definePlugin(async host => {
  const load = async (): Promise<Note[]> => {
    const raw = await host.storage.get<JsonValue>('notes')
    const notes: Note[] = []
    if (Array.isArray(raw)) for (const v of raw) if (isNote(v)) notes.push(v)
    return notes
  }
  const save = async (notes: Note[]): Promise<Note[]> => {
    const limit = Math.max(1, Number(host.settings.get('limit')) || 50)
    const kept = notes.slice(-limit)
    await host.storage.set('notes', kept.map(n => ({ text: n.text, at: n.at })))
    // все открытые окна плагина видят новый список
    await host.ui.post({ notes: kept.map(n => ({ text: n.text, at: n.at })) })
    return kept
  }
  const toJson = (notes: Note[]): JsonValue => notes.map(n => ({ text: n.text, at: n.at }))

  host.ui.handle('list', async () => toJson(await load()))
  host.ui.handle('add', async data => {
    const text = typeof data === 'string' ? data.trim().slice(0, 500) : ''
    if (!text) throw new Error('Пустая заметка')
    return toJson(await save([...(await load()), { text, at: Date.now() }]))
  })
  host.ui.handle('remove', async data => {
    const at = typeof data === 'number' ? data : -1
    return toJson(await save((await load()).filter(n => n.at !== at)))
  })

  await host.tools.register(
    {
      name: 'notes',
      description: 'Заметки пользователя из вкладки «Заметки» (плагин-пример). Возвращает список, новые сверху.',
      parameters: { type: 'object', properties: {}, additionalProperties: false }
    },
    async () => {
      const notes = await load()
      if (notes.length === 0) return 'Заметок нет.'
      return notes
        .slice()
        .reverse()
        .map(n => `- ${new Date(n.at).toLocaleString('ru-RU')}: ${n.text}`)
        .join('\n')
    }
  )
})
