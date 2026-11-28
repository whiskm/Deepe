import { desktopCapturer, screen } from 'electron'
import { exec } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { isAbsolute, normalize, resolve, sep } from 'node:path'
import { get } from './settings'
import { input } from './input'

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  dangerous?: boolean
  run: (args: Record<string, unknown>) => Promise<string>
}

const MAX_RESULT = 20000

const BLOCKED = [
  /\bdel\b/i,
  /\berase\b/i,
  /\brd\b/i,
  /\brmdir\b/i,
  /\bformat\b/i,
  /\bshutdown\b/i,
  /\brestart-computer\b/i,
  /\btaskkill\b/i,
  /\bdiskpart\b/i,
  /\bmkfs\b/i,
  /\bremove-item\b/i,
  /\brm\s+-rf\b/i,
  /\breg\s+delete\b/i,
  /\bnet\s+user\b/i,
  /\bcipher\s+\/w\b/i
]

const READONLY = [
  /^dir\b/i,
  /^ls\b/i,
  /^type\b/i,
  /^cat\b/i,
  /^get-childitem\b/i,
  /^get-content\b/i,
  /^get-location\b/i,
  /^pwd\b/i,
  /^where\b/i,
  /^whereis\b/i,
  /^whoami\b/i,
  /^echo\b/i,
  /^ipconfig\b/i,
  /^systeminfo\b/i,
  /^hostname\b/i,
  /^node\s+--version\b/i,
  /^git\s+status\b/i,
  /^git\s+log\b/i,
  /^git\s+diff\b/i
]

let lastScreenshot: Buffer | null = null

export function takeScreenshot(): Buffer | null {
  const shot = lastScreenshot
  lastScreenshot = null
  return shot
}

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

function runShell(command: string, cwd: string, timeoutMs: number): Promise<string> {
  return new Promise((resolvePromise) => {
    exec(
      command,
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const parts: string[] = []
        if (stdout && stdout.trim()) parts.push(stdout.trim())
        if (stderr && stderr.trim()) parts.push(`stderr:\n${stderr.trim()}`)
        if (error) parts.push(`код выхода: ${error.code ?? 'ошибка'}`)
        resolvePromise(truncate(parts.join('\n\n') || '(пустой вывод)'))
      }
    )
  })
}

let appControlHandler: ((action: string) => Promise<string> | string) | null = null

export function setAppControlHandler(handler: (action: string) => Promise<string> | string): void {
  appControlHandler = handler
}

export const TOOLS: ToolDef[] = [
  {
    name: 'app_control',
    description:
      'Управляет самим приложением Deepe: открыть настройки, статистику, панель чата или диалог, лечь спать, проснуться, скрыть/показать точку в углу, включить или выключить управление компьютером, узнать версию. Используй этот инструмент, когда просят открыть настройки Deepe или изменить её состояние. Не используй shell_run для управления Deepe.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'open_settings',
            'open_stats',
            'open_chat',
            'open_dialog',
            'sleep',
            'wake',
            'hide_dot',
            'show_dot',
            'pilot_start',
            'pilot_stop',
            'version'
          ],
          description: 'Что сделать'
        }
      },
      required: ['action'],
      additionalProperties: false
    },
    run: async (args) => {
      const action = String(args.action ?? '')
      if (!action) return 'Не указано действие.'
      if (!appControlHandler) return 'Управление интерфейсом сейчас недоступно.'
      return await appControlHandler(action)
    }
  },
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
      properties: { path: { type: 'string', description: 'Абсолютный путь к папке' } },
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
    name: 'write_file',
    description: 'Создать или перезаписать текстовый файл. Требует подтверждения пользователя.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Абсолютный путь к файлу' },
        content: { type: 'string', description: 'Новый текст файла' },
        append: { type: 'boolean', description: 'Дописать в конец вместо перезаписи' }
      },
      required: ['path', 'content'],
      additionalProperties: false
    },
    run: async (args) => {
      const path = String(args.path ?? '')
      const content = String(args.content ?? '')
      const append = Boolean(args.append)
      if (!isAbsolute(path)) return 'Ошибка: нужен абсолютный путь.'
      if (!isAllowed(path)) return `Доступ к файлу запрещён настройками: ${path}`
      if (content.length > 2 * 1024 * 1024) return 'Слишком большой файл для записи.'
      await fs.mkdir(resolve(path, '..'), { recursive: true })
      if (append) await fs.appendFile(path, content, 'utf8')
      else await fs.writeFile(path, content, 'utf8')
      return `${append ? 'Дописано в' : 'Записано в'} ${path} (${content.length} символов).`
    }
  },
  {
    name: 'shell_run',
    description:
      'Выполнить команду в командной строке Windows. Возвращает stdout и stderr. Требует подтверждения.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Команда для cmd.exe или PowerShell' },
        cwd: { type: 'string', description: 'Рабочая папка (абсолютный путь)' }
      },
      required: ['command'],
      additionalProperties: false
    },
    run: async (args) => {
      const command = String(args.command ?? '').trim()
      if (!command) return 'Пустая команда.'
      const mode = String(get<string>('agent.shellMode') ?? 'readonly')
      if (mode === 'off') return 'Командная строка запрещена в настройках Deepe.'
      if (BLOCKED.some((pattern) => pattern.test(command))) return 'Команда заблокирована политикой безопасности Deepe.'
      if (mode === 'readonly' && !READONLY.some((pattern) => pattern.test(command))) {
        return 'Включён режим «только чтение»: разрешены лишь безопасные команды (dir, type, git status и т.п.).'
      }
      const cwdArg = String(args.cwd ?? '').trim()
      const dirs = allowedDirs()
      const cwd = cwdArg && isAllowed(cwdArg) ? cwdArg : dirs[0] || process.env.USERPROFILE || process.cwd()
      const timeoutMs = Math.min(600, Math.max(5, Number(get<number>('agent.commandTimeoutSec') ?? 60))) * 1000
      return runShell(command, cwd, timeoutMs)
    }
  },
  {
    name: 'web_fetch',
    description: 'Скачать страницу по URL и вернуть её текст без HTML-разметки.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Полный http(s)-адрес' } },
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
  },
  {
    name: 'ui_move',
    description: 'Переместить курсор мыши в точку экрана. Работает в режиме управления ПК.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Координата X в пикселях' },
        y: { type: 'number', description: 'Координата Y в пикселях' }
      },
      required: ['x', 'y'],
      additionalProperties: false
    },
    run: async (args) => {
      const x = Number(args.x)
      const y = Number(args.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Нужны числовые координаты.'
      await input.move(x, y)
      return `Курсор перемещён в (${Math.round(x)}, ${Math.round(y)}).`
    }
  },
  {
    name: 'ui_click',
    description: 'Кликнуть мышью в точке экрана. Работает в режиме управления ПК.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Координата X' },
        y: { type: 'number', description: 'Координата Y' },
        button: { type: 'string', enum: ['left', 'right'], description: 'Кнопка мыши' },
        double: { type: 'boolean', description: 'Двойной клик' }
      },
      required: ['x', 'y'],
      additionalProperties: false
    },
    run: async (args) => {
      const x = Number(args.x)
      const y = Number(args.y)
      const button = args.button === 'right' ? 'right' : 'left'
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Нужны числовые координаты.'
      if (args.double) await input.doubleClick(x, y)
      else await input.click(x, y, button)
      return `${args.double ? 'Двойной клик' : 'Клик'} (${Math.round(x)}, ${Math.round(y)}).`
    }
  },
  {
    name: 'ui_type',
    description: 'Ввести текст с клавиатуры в активное окно. Работает в режиме управления ПК.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Текст для ввода' }
      },
      required: ['text'],
      additionalProperties: false
    },
    run: async (args) => {
      const text = String(args.text ?? '')
      if (!text) return 'Пустой текст.'
      if (text.length > 2000) return 'Слишком длинный текст для ввода (максимум 2000 символов).'
      await input.type(text)
      return `Введено ${text.length} символов.`
    }
  },
  {
    name: 'ui_key',
    description: 'Нажать клавишу по виртуальному коду Windows (например, 13 — Enter, 27 — Esc, 112 — F1).',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        vk: { type: 'number', description: 'Виртуальный код клавиши' }
      },
      required: ['vk'],
      additionalProperties: false
    },
    run: async (args) => {
      const vk = Number(args.vk)
      if (!Number.isFinite(vk) || vk < 1 || vk > 255) return 'Нужен код клавиши от 1 до 255.'
      await input.key(vk)
      return `Нажата клавиша VK ${Math.round(vk)}.`
    }
  },
  {
    name: 'ui_scroll',
    description: 'Прокрутить колесо мыши в активном окне. Работает в режиме управления ПК.',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        delta: { type: 'number', description: 'Положительное — вверх, отрицательное — вниз' }
      },
      required: ['delta'],
      additionalProperties: false
    },
    run: async (args) => {
      const delta = Number(args.delta ?? 0)
      if (!Number.isFinite(delta)) return 'Нужно число.'
      await input.scroll(delta)
      return `Прокручено на ${Math.round(delta)}.`
    }
  },
  {
    name: 'screen_capture',
    description:
      'Сделать снимок экрана, чтобы увидеть, что сейчас на мониторе. Используй, когда пользователь просит посмотреть на экран или объяснить ошибку.',
    parameters: {
      type: 'object',
      properties: {
        display: { type: 'number', description: 'Номер монитора, начиная с 1 (по умолчанию 1)' }
      },
      additionalProperties: false
    },
    run: async (args) => {
      const index = Math.max(0, Number(args.display ?? 1) - 1)
      const displays = screen.getAllDisplays()
      const target = displays[index] ?? screen.getPrimaryDisplay()
      const scale = Math.min(2, target.scaleFactor || 1)
      const size = {
        width: Math.round(target.size.width * scale),
        height: Math.round(target.size.height * scale)
      }
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
      const source = sources.find((s) => String(s.display_id) === String(target.id)) ?? sources[0]
      if (!source) return 'Не удалось получить изображение экрана.'
      const png = source.thumbnail.toPNG()
      lastScreenshot = png
      const s = source.thumbnail.getSize()
      return `Снимок экрана готов (${s.width}×${s.height}).`
    }
  }
]

export function toolsSchema(): unknown[] {
  return TOOLS.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters }
  }))
}

export function toolIsDangerous(name: string): boolean {
  return Boolean(TOOLS.find((t) => t.name === name)?.dangerous)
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
