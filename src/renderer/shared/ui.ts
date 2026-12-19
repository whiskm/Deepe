/**
 * Общие куски интерфейса для панели и компактного диалога:
 * безопасный markdown, подписи инструментов, тема.
 */
import { abilityByName } from '../../shared/abilities'
import { fieldByKey } from '../../shared/schema'
import { TEXT_AREA_LIST, textScale, type TextArea } from '../../shared/text-size'
import { chartHtml, chartPendingHtml, parseChart } from './chart'
import { iconSvg } from './icons'
import { onPhone } from './remote'

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const PH = '\u0001'

/** Ссылка в чате: только http, https и mailto. javascript: и прочее остаётся текстом. */
function linkHtml(url: string, label: string): string {
  return `<a href="${escapeHtml(url)}" title="${escapeHtml(url)}">${escapeHtml(label)}</a>`
}

function countOf(text: string, ch: string): number {
  return text.split(ch).length - 1
}

/** Голый адрес без хвоста: знаки препинания и закрывающая скобка без пары внутри адреса остаются текстом. */
function trimUrl(url: string): string {
  let out = url
  for (;;) {
    const last = out[out.length - 1]
    if (/[.,;:!?'*~…]/.test(last)) out = out.slice(0, -1)
    else if (last === ')' && countOf(out, '(') < countOf(out, ')')) out = out.slice(0, -1)
    else if (last === ']' && countOf(out, '[') < countOf(out, ']')) out = out.slice(0, -1)
    else return out
  }
}

/** [текст](адрес), адрес со скобками одного уровня и необязательным "заголовком", как в CommonMark. */
const MD_LINK = /\[([^\]\n]+)\]\(\s*<?((?:https?:\/\/|mailto:)(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/g
/** голый адрес: после начала строки или любого знака, кроме букв, цифр и частей другого адреса */
const BARE_URL = /(^|[^\w/@&=%#.\-\u0001])((?:https?:\/\/|www\.)[^\s<>"«»`\u0001]+)/g

function inline(line: string): string {
  const tokens: string[] = []
  const keep = (html: string): string => {
    tokens.push(html)
    return `${PH}${tokens.length - 1}${PH}`
  }
  let out = line
  // код и ссылки прячем первыми, чтобы внутри них не срабатывало форматирование
  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    // в коде один адрес: он остаётся кодом и открывается по клику
    const url = /^\s*(https?:\/\/\S+?)\s*$/.exec(code)?.[1]
    return keep(url ? `<code>${linkHtml(url, url)}</code>` : `<code>${escapeHtml(code)}</code>`)
  })
  out = out.replace(MD_LINK, (_m, label: string, url: string) => keep(linkHtml(url, label)))
  out = out.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/g, (_m, url: string) => keep(linkHtml(url, url)))
  out = out.replace(BARE_URL, (_m, pre: string, raw: string) => {
    const url = trimUrl(raw)
    const tail = raw.slice(url.length)
    if (/^www\.$/i.test(url) || !/[a-z0-9]\.[a-z]/i.test(url)) return `${pre}${raw}`
    const href = /^www\./i.test(url) ? `https://${url}` : url
    return `${pre}${keep(linkHtml(href, url))}${tail}`
  })
  out = escapeHtml(out)
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1<em>$2</em>')
  out = out.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>')
  return out.replace(new RegExp(`${PH}(\\d+)${PH}`, 'g'), (_m, i: string) => tokens[Number(i)] ?? '')
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

/** Markdown-lite: код, списки, заголовки, цитаты, таблицы, ссылки. Весь текст экранируется. */
export function mdToHtml(text: string): string {
  const blocks: string[] = []
  const codeBlock = (code: string): string =>
    `<pre><button class="code-copy" type="button" title="Копировать код" aria-label="Копировать код">${iconSvg('copy', 13)}</button><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`
  const source = text.replace(/\r\n?/g, '\n').replace(/```([^\n`]*)\n?([\s\S]*?)(```|$)/g, (_m, lang: string, code: string, end: string) => {
    if (lang.trim().toLowerCase() === 'chart') {
      // график: пока блок печатается, место под него; неверные данные остаются кодом с пояснением
      const spec = end ? parseChart(code) : null
      if (!end) blocks.push(chartPendingHtml())
      else if (spec) blocks.push(chartHtml(spec))
      else blocks.push(`${codeBlock(code)}<p class="viz-error">График не построился: данные не в формате графика.</p>`)
    } else blocks.push(codeBlock(code))
    return `\n\u0000${blocks.length - 1}\u0000\n`
  })

  const lines = source.split('\n')
  const html: string[] = []
  let list: 'ul' | 'ol' | null = null
  let paragraph: string[] = []

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      html.push(`<p>${paragraph.join('<br>')}</p>`)
      paragraph = []
    }
  }
  const closeList = (): void => {
    if (list) {
      html.push(`</${list}>`)
      list = null
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '')
    const block = /^\u0000(\d+)\u0000$/.exec(line.trim())
    if (block) {
      flushParagraph()
      closeList()
      html.push(blocks[Number(block[1])] ?? '')
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      closeList()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flushParagraph()
      closeList()
      const level = Math.min(6, heading[1].length + 2)
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushParagraph()
      closeList()
      html.push('<hr>')
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flushParagraph()
      closeList()
      html.push(`<blockquote>${inline(quote[1])}</blockquote>`)
      continue
    }
    // таблица: строка с | и строка-разделитель под ней
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flushParagraph()
      closeList()
      const head = splitRow(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]))
        i += 1
      }
      i -= 1
      html.push(
        `<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${head.map((_c, k) => `<td>${inline(r[k] ?? '')}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`
      )
      continue
    }
    const bullet = /^\s*[-*•+]\s+(.*)$/.exec(line)
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushParagraph()
      const kind = bullet ? 'ul' : 'ol'
      if (list !== kind) {
        closeList()
        list = kind
        html.push(kind === 'ol' && numbered && numbered[1] !== '1' ? `<ol start="${Number(numbered[1])}">` : `<${kind}>`)
      }
      html.push(`<li>${inline(bullet ? bullet[1] : numbered![2])}</li>`)
      continue
    }
    closeList()
    paragraph.push(inline(line))
  }
  flushParagraph()
  closeList()
  return html.join('')
}

/** Стрелка вверх в пустом поле ввода: последнее сообщение пользователя снова в поле, его можно поправить. */
export function recallLast(e: KeyboardEvent, input: HTMLTextAreaElement, last: string): boolean {
  if (e.key !== 'ArrowUp' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false
  if (input.value !== '' || !last) return false
  input.value = last
  input.setSelectionRange(last.length, last.length)
  input.dispatchEvent(new Event('input'))
  return true
}

/** Клик по ссылке в сообщении открывает браузер, окно Deepe никуда не уходит. */
export function bindLinks(container: HTMLElement): void {
  container.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    const link = target?.closest('a[href]') as HTMLAnchorElement | null
    if (!link) return
    e.preventDefault()
    window.deepe.openExternal(link.href)
  })
}

const TOOL_LABELS: Record<string, string> = {
  app_control: 'Дипи',
  show_animation: 'анимация',
  memory: 'память',
  get_time: 'время',
  list_dir: 'папка',
  read_file: 'читаю файл',
  send_file: 'файл пользователю',
  write_file: 'запись файла',
  office_edit: 'правка Word и Excel',
  load_tools: 'выбор инструментов',
  edit_file: 'правка файла',
  file_search: 'поиск файлов',
  file_manage: 'файлы',
  archive: 'архив',
  convert: 'конвертация',
  run_code: 'код',
  undo: 'откат',
  project: 'проект',
  delegate: 'помощники',
  schedule: 'задачи по расписанию',
  mcp: 'серверы MCP',
  shell_run: 'команда',
  shell_job: 'фоновая команда',
  web_search: 'поиск',
  web_fetch: 'страница',
  deep_research: 'глубокий поиск',
  screen_capture: 'снимок экрана',
  screen_text: 'текст экрана',
  ui_move: 'мышь',
  ui_click: 'клик',
  ui_drag: 'перетаскивание',
  ui_type: 'ввод текста',
  ui_key: 'клавиша',
  ui_scroll: 'прокрутка',
  limit_override: 'лимит',
  chat_memory: 'память чата',
  plan: 'план',
  view_pinned: 'закреплённое',
  chat_search: 'поиск по чатам',
  chat_read: 'архив чатов',
  chat_settings: 'настройки чата',
  self_check: 'самопроверка'
}

export function toolLabel(name: string): string {
  // инструменты серверов MCP: mcp_<сервер>_<инструмент>
  if (!TOOL_LABELS[name] && name.startsWith('mcp_')) return `MCP · ${name.slice(4)}`
  return TOOL_LABELS[name] ?? name
}

function parseArgs(args: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(args) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** Короткое описание вызова для чипа: «команда dir C:\». */
export function toolSummary(name: string, args: string, max = 56): string {
  const obj = parseArgs(args)
  let detail = ''
  if (obj && name === 'app_control') {
    // «Дипи: пройтись → cursor, run», «Дипи: изменить настройку Имя = Мику»
    const def = abilityByName(String(obj.action ?? ''))
    const title = def?.title.toLowerCase() ?? String(obj.action ?? '')
    if (def?.name === 'set_setting') {
      const field = fieldByKey(String(obj.key ?? ''))
      detail = `${title}: ${field?.label ?? String(obj.key ?? '')} = ${String(obj.value ?? '')}`
    } else {
      const extra = ['to', 'pace', 'minutes', 'display', 'section']
        .filter((k) => obj[k] !== undefined && obj[k] !== '')
        .map((k) => String(obj[k]))
      detail = extra.length > 0 ? `${title} → ${extra.join(', ')}` : title
    }
    const text = `${toolLabel(name)}: ${detail}`
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
  } else if (obj && name === 'chat_memory') {
    const verbs: Record<string, string> = { add: 'записать', update: 'обновить', remove: 'убрать', list: 'показать' }
    const action = verbs[String(obj.action ?? '')] ?? String(obj.action ?? '')
    detail = obj.text ? `${action}: «${String(obj.text)}»` : obj.id ? `${action} ${String(obj.id)}` : action
  } else if (obj && name === 'plan') {
    const action = String(obj.action ?? '')
    if (action === 'set') detail = `составить: ${Array.isArray(obj.steps) ? obj.steps.length : 0} шагов`
    else if (action === 'update') detail = `шаг ${String(obj.step ?? '')}: ${({ done: 'сделан', skipped: 'пропущен', active: 'в работе', todo: 'к выполнению' } as Record<string, string>)[String(obj.status ?? '')] ?? String(obj.status ?? '')}`
    else if (action === 'add') detail = `добавить шаг «${String(obj.text ?? '')}»`
    else if (action === 'clear') detail = 'убрать'
    else detail = action
  } else if (obj && name === 'chat_settings') {
    const action = String(obj.action ?? 'get')
    detail = action === 'set' ? `${String(obj.key ?? '')} = ${String(obj.value ?? '')}` : action === 'reset' ? `вернуть общее ${String(obj.key ?? 'всё')}` : 'посмотреть'
  } else if (obj && name === 'memory') {
    const verbs: Record<string, string> = { remember: 'запомнить', forget: 'забыть', list: 'показать', clear: 'забыть всё' }
    const action = verbs[String(obj.action ?? '')] ?? String(obj.action ?? '')
    detail = obj.text ? `${action}: «${String(obj.text)}»` : action
  } else if (obj && name === 'file_search') {
    // «поиск файлов «read_file» в tools» : что ищем важнее пути
    const what = typeof obj.text === 'string' && obj.text ? `«${obj.text}»` : String(obj.name ?? '')
    const where = String(obj.path ?? '').split(/[\\/]/).filter(Boolean).pop() ?? ''
    detail = where ? `${what} в ${where}` : what
  } else if (obj && name === 'file_manage') {
    // «файлы: переместить отчёт.docx → Архив»
    const verbs: Record<string, string> = { copy: 'копировать', move: 'переместить', rename: 'переименовать', delete: 'в Корзину', mkdir: 'новая папка' }
    const paths = [...(Array.isArray(obj.paths) ? obj.paths.map(String) : []), ...(typeof obj.path === 'string' ? [obj.path] : [])]
    const what = paths.length > 1 ? `${paths.length} шт.` : baseName(paths[0] ?? '')
    const to = typeof obj.to === 'string' && obj.to ? ` → ${baseName(obj.to)}` : ''
    detail = `${verbs[String(obj.action ?? '')] ?? String(obj.action ?? '')} ${what}${to}`
  } else if (obj && name === 'archive') {
    const verbs: Record<string, string> = { list: 'содержимое', read: 'прочитать', extract: 'распаковать', create: 'упаковать в', add: 'дописать в' }
    detail = `${verbs[String(obj.action ?? '')] ?? String(obj.action ?? '')} ${baseName(String(obj.path ?? ''))}${obj.action === 'read' && typeof obj.name === 'string' ? `: ${obj.name}` : ''}`
  } else if (obj && name === 'convert') {
    const inputs = Array.isArray(obj.input) ? obj.input.map(String) : [String(obj.input ?? '')]
    detail = `${inputs.length > 1 ? `${inputs.length} файлов` : baseName(inputs[0] ?? '')} → ${String(obj.to ?? '')}${obj.merge === true ? ' (один файл)' : ''}`
  } else if (obj && name === 'run_code') {
    const lang: Record<string, string> = { javascript: 'JavaScript', python: 'Python', powershell: 'PowerShell' }
    const first = String(obj.code ?? '').split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('//') && !l.startsWith('#')) ?? ''
    detail = `${lang[String(obj.language ?? 'javascript')] ?? String(obj.language ?? '')}: ${first}`
  } else if (obj && name === 'delegate') {
    const tasks = Array.isArray(obj.tasks) ? obj.tasks : []
    const titles = tasks.map((t, k) => (t && typeof t === 'object' && typeof (t as { title?: unknown }).title === 'string' ? String((t as { title: string }).title) : `${k + 1}`))
    detail = `${tasks.length}: ${titles.join(', ')}`
  } else if (obj && name === 'schedule') {
    const verbs: Record<string, string> = { list: 'список', create: 'создать', update: 'изменить', delete: 'удалить', enable: 'включить', disable: 'выключить', run_now: 'запустить', history: 'история' }
    detail = [verbs[String(obj.action)], obj.title ?? obj.id].filter(Boolean).join(' ')
  } else if (obj && name === 'mcp') {
    // значения ключей (env, headers) в строку не попадают
    const verbs: Record<string, string> = { list: 'список', logs: 'вывод', restart: 'перезапуск', enable: 'включить', disable: 'выключить', add: 'подключить', remove: 'удалить' }
    const action = String(obj.action ?? 'list')
    const target = String(obj.name ?? '')
    const launch = action === 'add' ? (typeof obj.url === 'string' && obj.url ? obj.url : [obj.command, ...(Array.isArray(obj.args) ? obj.args : [])].filter((x) => typeof x === 'string').join(' ')) : ''
    detail = [verbs[action] ?? action, target, launch ? `(${launch})` : ''].filter(Boolean).join(' ')
  } else if (obj && name === 'undo') {
    detail = obj.action === 'restore' ? `вернуть к ${String(obj.id ?? '')}`.trim() : 'точки отката'
  } else if (obj && name === 'shell_job') {
    const verbs: Record<string, string> = { output: 'вывод', stop: 'остановить', list: 'список' }
    const action = verbs[String(obj.action ?? '')] ?? String(obj.action ?? '')
    detail = typeof obj.id === 'number' ? `${action} №${obj.id}` : action
  } else if (obj) {
    if (typeof obj.command === 'string') detail = obj.command
    else if (typeof obj.path === 'string') detail = obj.path
    else if (typeof obj.url === 'string') detail = obj.url
    else if (typeof obj.query === 'string') detail = obj.query
    else if (typeof obj.action === 'string') detail = obj.action
    else if (Array.isArray(obj.names)) detail = obj.names.join(', ')
    else if (typeof obj.text === 'string') detail = `«${obj.text}»`
    else if (typeof obj.x === 'number' && typeof obj.y === 'number') detail = `${Math.round(obj.x)}, ${Math.round(obj.y)}`
    else
      detail = Object.values(obj)
        .map((v) => String(v))
        .join(' ')
  } else {
    detail = args
  }
  const text = `${toolLabel(name)} ${detail}`.trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Что именно разрешает пользователь: показываем аргументы по-человечески, без JSON. */
export function confirmDetails(name: string, args: string): Array<[string, string]> {
  const obj = parseArgs(args)
  if (!obj) return args.trim() ? [['аргументы', args]] : []
  if (name === 'edit_file') {
    // правка: путь и пары «было → станет», без JSON списка правок
    const cut = (v: unknown): string => {
      const t = String(v ?? '')
      return t.length > 400 ? `${t.slice(0, 400)}… (${t.length} символов)` : t
    }
    const rows: Array<[string, string]> = [['путь', String(obj.path ?? '')]]
    const list = Array.isArray(obj.edits) && obj.edits.length > 0 ? obj.edits : [obj]
    list.slice(0, 5).forEach((raw, i) => {
      const e = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
      const n = list.length > 1 ? ` ${i + 1}` : ''
      rows.push([`было${n}`, cut(e.old_text)], [`станет${n}`, cut(e.new_text)])
      if (e.replace_all === true) rows.push([`все вхождения${n}`, 'да'])
    })
    if (list.length > 5) rows.push(['ещё правок', String(list.length - 5)])
    return rows
  }
  if (name === 'app_control') {
    // вопрос уже сказан словами («Разрешить: закрыть Deepe?»); показываем только что меняется
    const field = typeof obj.key === 'string' ? fieldByKey(obj.key) : undefined
    return field ? [['настройка', field.label], ['значение', String(obj.value ?? '')]] : []
  }
  const rows: Array<[string, string]> = []
  const label: Record<string, string> = {
    command: 'команда',
    shell: 'оболочка',
    cwd: 'папка',
    path: 'путь',
    content: 'текст',
    append: 'дописать',
    background: 'в фоне',
    url: 'адрес',
    query: 'запрос',
    text: 'текст',
    x: 'x',
    y: 'y',
    button: 'кнопка',
    double: 'двойной',
    vk: 'клавиша',
    delta: 'прокрутка'
  }
  for (const [key, value] of Object.entries(obj)) {
    let text = typeof value === 'string' ? value : JSON.stringify(value)
    if (key === 'content' && text.length > 400) text = `${text.slice(0, 400)}… (${text.length} символов)`
    rows.push([label[key] ?? key, text])
  }
  void name
  return rows
}

/**
 * Тема, строка расхода и «Размер текста» окна. area: часть, к которой относится окно целиком
 * (маленькое окно, строка вопроса, «Знакомство»); у большого окна это меню и заголовки, а вкладки
 * берут свои --fs-<часть> через CSS (panel/style.css).
 */
export function applyTheme(values: Record<string, string | number | boolean>, area: TextArea = 'windows'): void {
  const root = document.documentElement
  const theme = String(values['ui.theme'] ?? 'dark') === 'light' ? 'light' : 'dark'
  root.dataset.theme = theme
  // строка расхода под ответами Дипи (Расход токенов → Расход под ответом)
  root.dataset.usage = values['tokens.showUsage'] === false ? 'off' : 'on'
  root.dataset.expIndicator =
    values['memory.enabled'] === false ||
    values['memory.learn'] === false ||
    values['memory.showExperienceIndicator'] === false
      ? 'off'
      : 'on'
  const phone = onPhone()
  for (const part of TEXT_AREA_LIST) root.style.setProperty(`--fs-${part}`, String(textScale(values, part, phone)))
  root.style.setProperty('--font-scale', String(textScale(values, area, phone)))
}

export function characterName(values: Record<string, string | number | boolean>): string {
  const name = String(values['character.name'] ?? '').trim()
  return name || 'Deepe'
}
