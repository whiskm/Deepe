/**
 * Текст файла «Сохранить чат» (Markdown). Без Electron: функции проверяются в `pnpm test:chat`.
 *
 * В файл идут реплики пользователя и Дипи, названия вызванных инструментов, имена вложений и файлов
 * Дипи, общий расход. Ответы инструментов и рассуждения не идут: там бывают страницы и вывод команд на
 * тысячи строк. Всё, что похоже на ключ DeepSeek, заменяется маской «sk-…abcd».
 */
import type { StoredMessage } from './chat'
import { maskKey } from '../shared/keys'
import { plural } from '../shared/plural'

const KEYS = /\bsk-[A-Za-z0-9_-]{20,}\b/g

function when(ts: number): string {
  return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function clean(text: string): string {
  return text.replace(KEYS, (key) => maskKey(key)).trim()
}

/** Имя файла из названия чата: без символов, запрещённых в Windows, не длиннее 80 знаков. */
export function exportFileName(title: string, ts: number): string {
  const safe = title
    .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 80)
  const d = new Date(ts)
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${safe || 'Чат'} ${day}.md`
}

/** Текст файла. Подряд идущие вызовы инструментов собираются в одну строку «Действия: …». */
export function chatToMarkdown(title: string, messages: StoredMessage[], name: string, now = Date.now()): string {
  const lines: string[] = []
  let speaker: 'user' | 'assistant' | null = null
  let tools = new Map<string, number>()
  let cost = 0
  let calls = 0

  const head = (who: 'user' | 'assistant', ts: number): void => {
    if (speaker === who) return
    speaker = who
    lines.push(`**${who === 'user' ? 'Вы' : name}** · ${when(ts)}`, '')
  }
  const flushTools = (): void => {
    if (tools.size === 0) return
    const list = [...tools].map(([tool, count]) => (count > 1 ? `${tool} ×${count}` : tool))
    lines.push(`_Действия: ${list.join(', ')}_`, '')
    tools = new Map()
  }

  const shown = messages.filter((m) => m.role !== 'tool')
  for (const m of shown) {
    const text = clean(m.content ?? '')
    if (m.notice) {
      flushTools()
      if (text) lines.push(`> ${text.replace(/\n/g, '\n> ')}`, '')
      speaker = null
      continue
    }
    if (m.role === 'user') {
      flushTools()
      head('user', m.ts)
      if (text) lines.push(text, '')
      const files = (m.files ?? []).map((f) => f.name)
      if (m.image) files.unshift('снимок экрана')
      if (files.length > 0) lines.push(`📎 ${files.join(', ')}`, '')
      continue
    }
    if (m.role !== 'assistant') continue
    if (m.spent && m.spent.calls > 0) {
      cost += m.spent.costUsd
      calls += m.spent.calls
    }
    if (text) {
      head('assistant', m.ts)
      flushTools()
      lines.push(text, '')
    }
    for (const call of m.tool_calls ?? []) {
      head('assistant', m.ts)
      tools.set(call.function.name, (tools.get(call.function.name) ?? 0) + 1)
    }
    const out = m.out ?? []
    if (out.length > 0) {
      head('assistant', m.ts)
      flushTools()
      lines.push(`📄 Файлы: ${out.map((f) => f.name).join(', ')}`, '')
    }
  }
  flushTools()

  const started = shown.length > 0 ? when(shown[0].ts) : when(now)
  const about = [`Чат с ${name}. Начат ${started}, сохранён ${when(now)}.`]
  if (calls > 0) about.push(`Расход: $${cost.toFixed(cost >= 0.01 ? 3 : 5)}, ${plural(calls, 'запрос', 'запроса', 'запросов')} к модели.`)
  const heading = clean(title).replace(/\s+/g, ' ') || 'Чат'
  return [`# ${heading}`, '', about.join(' '), '', '---', '', ...lines].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

const TITLE_MAX = 48

/** Название чата из первого вопроса: до 48 знаков, обрезка по границе слова и «…» в конце. */
export function chatTitleFrom(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= TITLE_MAX) return flat
  const cut = flat.slice(0, TITLE_MAX)
  const space = cut.lastIndexOf(' ')
  const base = space > TITLE_MAX / 2 ? cut.slice(0, space) : cut
  return base.replace(/[\s,.;:!?-]+$/, '') + '…'
}
