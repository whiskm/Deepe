import type { ToolDef } from './tools'

const groups: Record<string, [string, RegExp]> = {
  files: ['файлы, папки, откат', /файл|папк|документ|file|\.txt|\.csv|откат|переимен|вложен/i],
  archive: ['архивы', /архив|archive|zip|tar\b|распак/i],
  office: ['правка Word, Excel', /excel|word|xlsx|docx|ячейк|абзац|таблиц|ворд|эксел/i],
  convert: ['конвертация', /convert|конверт|формат|преобраз|pdf|переведи.+в /i],
  web: ['поиск и браузер', /web_|deep_research|брауз|browser|сайт|интернет|https?:|новост|поищи|поиск|найди/i],
  mcp: ['серверы MCP и их инструменты', /mcp|github|notion|календар|почт|gmail/i],
  system: ['окна, экран, мышь, клавиатура', /окн[аоу]|экран|мыш|клик|клави|буфер|запуст|открой|screen_|ui_|пилот/i],
  code: ['код, команды и процессы', /код|скрипт|программ|команд|shell|run_code|python|javascript|вычисл/i],
  app: ['настройки Дипи, память, плагины, анимации', /app_control|памят|помни|настрой|анимац|плагин|облик|исходник|plugin/i],
  schedule: ['расписание и напоминания', /schedule|расписан|напом|кажд|будн|ежеднев/i],
  other: ['делегирование и расширения', /помощник|делегир|delegate|расширени/i]
}
const names: Record<string, string> = {
  files: 'list_dir read_file send_file write_file edit_file file_search file_manage undo project',
  archive: 'archive', office: 'office_edit', convert: 'convert', web: 'web_search web_fetch deep_research browser',
  mcp: 'mcp', system: 'window_list window_close open wait clipboard ui_move ui_click ui_drag ui_type ui_key ui_scroll screen_capture screen_text',
  code: 'shell_run shell_job run_code sandbox_check', app: 'app_control memory show_animation source plugins plugin_control', schedule: 'schedule'
}
const mapping = new Map(Object.entries(names).flatMap(([g, list]) => list.split(' ').map(n => [n, g] as const)))
const group = (n: string) => n.startsWith('mcp_') ? 'mcp' : mapping.get(n) ?? 'other'
export const loadTools: ToolDef = {
  name: 'load_tools',
  description: 'Если нужного инструмента нет в списке, сначала загрузи группы. Схемы появятся на следующем шаге. ' +
    Object.entries(groups).map(([k, v]) => k + ' — ' + v[0]).join('. '),
  parameters: { type: 'object', required: ['groups'], properties: { groups: { type: 'array', items: { type: 'string', enum: Object.keys(groups) }, minItems: 1 } } },
  run: async a => Array.isArray(a.groups) && a.groups.length && a.groups.every(g => typeof g === 'string' && Object.hasOwn(groups,g))
    ? 'Запрошены группы ' + a.groups.join(', ') + '. Используй доступные схемы следующего шага.'
    : 'Укажи массив groups с именами из каталога.'
}
interface Entry { role: string; content: string; files?: {name: string}[]; tool_calls?: {function: {name: string; arguments: string}}[] }
export function selection(history: Entry[]): (name: string) => boolean {
  let start = history.length - 1
  while (start >= 0 && history[start].role !== 'user') start--
  const last = history[start]
  const question = [last?.content, ...(last?.files ?? []).map(f => f.name)].join(' ')
  const active = new Set(Object.keys(groups).filter(g => groups[g][1].test(question)))
  for (const msg of history.slice(Math.max(0, start))) {
    for (const {function: f} of msg.tool_calls ?? []) {
      if (f.name !== 'load_tools') { active.add(group(f.name)); continue }
      try {
        const a: unknown = JSON.parse(f.arguments)
        if (a && typeof a === 'object' && 'groups' in a && Array.isArray(a.groups)) {
          for (const g of a.groups) if (typeof g === 'string') active.add(g)
        }
      } catch { /* ошибку аргументов вернёт инструмент */ }
    }
  }
  if (['archive','convert','office','code'].some(g => active.has(g))) active.add('files')
  return name => name === 'get_time' || name === 'load_tools' || active.has(group(name)) || question.includes(name)
}
