export type AppAction =
  | 'open_settings'
  | 'open_stats'
  | 'open_chat'
  | 'open_dialog'
  | 'sleep'
  | 'wake'
  | 'hide_dot'
  | 'show_dot'
  | 'pilot_start'
  | 'pilot_stop'
  | 'version'

export interface AppCommand {
  action: AppAction
  reply: string
}

const OPEN_VERB = /^(открой|открывай|открыть|покажи|показать|запусти|запустить|перейди|зайди|open|show)(\s|$)/

function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[.!?…]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Быстрые команды приложению: выполняются мгновенно, без обращения к модели.
 * Возвращает null, если текст не похож на команду (тогда идёт обычный чат).
 */
export function parseAppCommand(raw: string): AppCommand | null {
  const text = normalize(raw)
  if (!text || text.length > 70) return null

  if (/^(версия|version)$/.test(text)) return { action: 'version', reply: '' }

  if (/^(усни|засни|спи|спать|ложись|отдохни|спрячься|sleep)$/.test(text)) {
    return { action: 'sleep', reply: 'Ухожу в режим ожидания.' }
  }
  if (/^(проснись|вставай|встань|wake)$/.test(text)) {
    return { action: 'wake', reply: 'Просыпаюсь.' }
  }

  if (/(скрой|убери|спрячь).{0,14}точк/.test(text)) {
    return { action: 'hide_dot', reply: 'Скрыла точку в углу.' }
  }
  if (/(покажи|верни).{0,14}точк/.test(text)) {
    return { action: 'show_dot', reply: 'Точка снова в углу.' }
  }

  if (/(включи|включить|возьми|активируй).{0,24}(управлен|пилот|pilot)/.test(text)) {
    return { action: 'pilot_start', reply: 'Включаю управление компьютером. TAB вернёт управление.' }
  }
  if (/(выключи|верни|отпусти|заверши|стоп).{0,24}(управлен|пилот|pilot)/.test(text) || /^отпусти$/.test(text)) {
    return { action: 'pilot_stop', reply: 'Возвращаю управление.' }
  }

  const withVerb = OPEN_VERB.test(text)
  if (/настройк/.test(text) && (withVerb || text === 'настройки')) {
    return { action: 'open_settings', reply: 'Открываю настройки.' }
  }
  if (/(статистик|расход|трат)/.test(text) && (withVerb || text === 'статистика')) {
    return { action: 'open_stats', reply: 'Открываю статистику.' }
  }
  if (/(диалог|окошко)/.test(text) && withVerb) {
    return { action: 'open_dialog', reply: 'Открываю диалог.' }
  }
  if (/(панель|чат)/.test(text) && withVerb) {
    return { action: 'open_chat', reply: 'Открываю панель.' }
  }

  return null
}
