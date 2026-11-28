import { promises as fs } from 'node:fs'
import { isAbsolute, normalize, resolve, sep } from 'node:path'
import { get } from './settings'

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  run: (args: Record<string, unknown>) => Promise<string>
}

const MAX_RESULT = 20000

function allowedDirs(): string[] {
  const raw = String(get<string>('agent.allowedDirs') ?? '')
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => normalize(resolve(line)))
}

function isAllowed(target: string): boolean {
  const normalized = normalize(resolve(target))
  return allowedDirs().some((dir) => normalized === dir || normalized.startsWith(dir.endsWith(sep) ? dir : dir + sep))
}

function truncate(text: string, limit = MAX_RESULT): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n\n… обрезано, всего ${text.length} символов`
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const TOOLS: ToolDef[] = [
  {
    name: 'get_time',
    description: 'Текущие дата и время на компьютере пользователя.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => new Date().toLocaleString('ru-RU', { dateStyle: 'full', timeStyle: 'medium' })
  },
  {
    name: 'list_dir',
    description: 'Показать содержимое папки. Возвращает имена файлов и папок с размерами.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к папке' }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args) => {
      const path = String(args.path ?? '')
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!isAllowed(path)) return `Доступ к папке запрещён настройками: ${path}`
      const entries = await fs.readdir(path, { withFileTypes: true })
      const rows = await Promise.all(
        entries.slice(0, 300).map(async (entry) => {
          let size = ''
          try {
            if (entry.isFile()) {
              const stat = await fs.stat(resolve(path, entry.name))
              size = ` — ${Math.max(1, Math.round(stat.size / 1024))} КБ`
            }
          } catch {
            /* ignore */
          }
          return `${entry.isDirectory() ? '[папка]' : '[файл]'} ${entry.name}${size}`
        })
      )
      return truncate(`${path}\n\n${rows.join('\n') || '(пусто)'}`)
    }
  },
  {
    name: 'read_file',
    description: 'Прочитать текстовый файл. Для больших файлов возвращает начало и конец.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к файлу' },
        maxChars: { type: 'number', description: 'Сколько символов прочитать (по умолчанию 12000)' }
      },
      required: ['path'],
      additionalProperties: false
    },
    run: async (args) => {
      const path = String(args.path ?? '')
      const maxChars = Math.min(60000, Math.max(500, Number(args.maxChars ?? 12000)))
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!isAllowed(path)) return `Доступ к файлу запрещён настройками: ${path}`
      const stat = await fs.stat(path)
      if (stat.size > 8 * 1024 * 1024) return `Файл слишком большой (${Math.round(stat.size / 1024 / 1024)} МБ).`
      const text = await fs.readFile(path, 'utf8')
      if (text.length <= maxChars) return text
      const head = text.slice(0, Math.floor(maxChars * 0.7))
      const tail = text.slice(-Math.floor(maxChars * 0.3))
      return `${head}\n\n… пропущено ${text.length - maxChars} символов …\n\n${tail}`
    }
  },
  {
    name: 'web_fetch',
    description: 'Скачать страницу по URL и вернуть её текст без HTML-разметки.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Полный http(s)-адрес' }
      },
      required: ['url'],
      additionalProperties: false
    },
    run: async (args) => {
      const url = String(args.url ?? '')
      if (!/^https?:\/\//i.test(url)) return 'Ошибка: нужен http(s)-адрес.'
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 Deepe/0.1', Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
        signal: AbortSignal.timeout(20000)
      })
      const raw = (await res.text()).slice(0, 400000)
      const contentType = res.headers.get('content-type') ?? ''
      const body = contentType.includes('json') ? raw : htmlToText(raw)
      return truncate(`HTTP ${res.status} ${url}\n\n${body}`)
    }
  }
]

export function toolsSchema(): unknown[] {
  return TOOLS.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters }
  }))
}

export async function runTool(name: string, rawArgs: string): Promise<string> {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) return `Неизвестный инструмент: ${name}`
  let args: Record<string, unknown> = {}
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {}
  } catch {
    return `Не удалось разобрать аргументы: ${rawArgs.slice(0, 300)}`
  }
  try {
    return truncate(await tool.run(args))
  } catch (err) {
    return `Ошибка инструмента ${name}: ${err instanceof Error ? err.message : String(err)}`
  }
}
