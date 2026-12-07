/** «Сохранить чат»: диалог «Сохранить как» и запись файла. Текст файла собирает `chatMarkdown.ts`. */
import { app, dialog, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { listSessions, readSession } from './chat'
import { chatToMarkdown, exportFileName } from './chatMarkdown'
import { get } from './settings'

export interface ChatExportResult {
  ok: boolean
  canceled?: boolean
  path?: string
  error?: string
}

/** Диалог «Сохранить как» и запись файла. Отмена: ok и canceled. */
export async function exportChat(win: BrowserWindow | null, id: string): Promise<ChatExportResult> {
  const meta = listSessions().find((s) => s.id === id)
  if (!meta) return { ok: false, error: 'Чат не найден: возможно, его уже удалили.' }
  const messages = readSession(id)
  if (!messages.some((m) => m.role !== 'tool' && !m.notice && (m.content ?? '').trim())) {
    return { ok: false, error: 'В этом чате ещё нет сообщений.' }
  }
  const name = String(get<string>('character.name') ?? '').trim() || 'Deepe'
  const text = chatToMarkdown(meta.title, messages, name)
  const options = {
    title: 'Сохранить чат',
    defaultPath: join(app.getPath('documents'), exportFileName(meta.title, Date.now())),
    filters: [{ name: 'Markdown', extensions: ['md'] }]
  }
  try {
    const result = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { ok: true, canceled: true }
    await fs.writeFile(result.filePath, text, 'utf8')
    return { ok: true, path: result.filePath }
  } catch (err) {
    return { ok: false, error: `Не удалось сохранить чат: ${err instanceof Error ? err.message : String(err)}` }
  }
}
