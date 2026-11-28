export type FieldType =
  | 'text'
  | 'textarea'
  | 'password'
  | 'number'
  | 'range'
  | 'boolean'
  | 'select'
  | 'color'

export interface FieldDef {
  key: string
  label: string
  type: FieldType
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: Array<{ value: string; label: string }>
  help?: string
  default: string | number | boolean
}

export interface SectionDef {
  id: string
  title: string
  description?: string
  badge?: string
  fields: FieldDef[]
}

const CORNERS = [
  { value: 'top-right', label: 'Правый верхний' },
  { value: 'top-left', label: 'Левый верхний' },
  { value: 'bottom-right', label: 'Правый нижний' },
  { value: 'bottom-left', label: 'Левый нижний' }
]

export const SCHEMA: SectionDef[] = [
  {
    id: 'character',
    title: 'Персонаж',
    description: 'Внешний вид, размер и живость. Площадь виджета ограничена 5% экрана.',
    fields: [
      { key: 'character.name', label: 'Имя', type: 'text', default: 'Deepe' },
      { key: 'character.scale', label: 'Общий размер', type: 'range', min: 0.5, max: 1.8, step: 0.05, default: 1, help: 'Ограничивается автоматически, чтобы не занимать больше 5% экрана' },
      { key: 'character.opacity', label: 'Непрозрачность', type: 'range', min: 0.3, max: 1, step: 0.05, default: 1 },
      { key: 'character.headScale', label: 'Размер головы', type: 'range', min: 0.85, max: 1.15, step: 0.01, default: 1 },
      { key: 'character.eyeScale', label: 'Размер глаз', type: 'range', min: 0.8, max: 1.25, step: 0.01, default: 1 },
      { key: 'character.bodyScale', label: 'Размер тела', type: 'range', min: 0.85, max: 1.15, step: 0.01, default: 1 },
      { key: 'character.skinColor', label: 'Цвет кожи', type: 'color', default: '#FFE3D3' },
      { key: 'character.hairColor', label: 'Цвет волос', type: 'color', default: '#8B5CF6' },
      { key: 'character.outfitColor', label: 'Цвет одежды', type: 'color', default: '#6D4AFF' },
      { key: 'character.accentColor', label: 'Акцентный цвет', type: 'color', default: '#C4B5FD' },
      { key: 'character.themeColors', label: 'Перекрашивать волосы и кожу', type: 'boolean', default: false, help: 'По умолчанию арт остаётся авторским' },
      { key: 'character.breathSpeed', label: 'Скорость дыхания', type: 'range', min: 0.5, max: 2, step: 0.05, default: 1 },
      { key: 'character.blinkMin', label: 'Моргание: пауза мин, с', type: 'range', min: 1, max: 8, step: 0.1, default: 2.4 },
      { key: 'character.blinkMax', label: 'Моргание: пауза макс, с', type: 'range', min: 2, max: 15, step: 0.1, default: 7 },
      { key: 'character.emotionIntensity', label: 'Интенсивность эмоций', type: 'range', min: 0, max: 100, step: 1, default: 80, unit: '%' },
      { key: 'character.followCursor', label: 'Следить взглядом за курсором', type: 'boolean', default: true },
      { key: 'character.reactToClicks', label: 'Реагировать на клики', type: 'boolean', default: true },
      { key: 'character.shadow', label: 'Тень под персонажем', type: 'boolean', default: true },
      { key: 'character.alwaysOnTop', label: 'Поверх всех окон', type: 'boolean', default: true }
    ]
  },
  {
    id: 'presence',
    title: 'Присутствие и сон',
    description: 'Где живёт точка, когда Deepe прячется и как просыпается.',
    fields: [
      { key: 'presence.corner', label: 'Угол точки', type: 'select', options: CORNERS, default: 'top-right' },
      { key: 'presence.dotSize', label: 'Размер точки, px', type: 'range', min: 6, max: 14, step: 1, default: 8 },
      { key: 'presence.dotOpacity', label: 'Яркость точки', type: 'range', min: 0.3, max: 1, step: 0.05, default: 1 },
      { key: 'presence.sleepTimeoutMin', label: 'Засыпать через, мин', type: 'range', min: 1, max: 60, step: 1, default: 7 },
      { key: 'presence.startAsleep', label: 'Запускаться спящей', type: 'boolean', default: true },
      { key: 'presence.autoHideFullscreen', label: 'Прятаться в полноэкранных приложениях', type: 'boolean', default: false, help: 'По умолчанию Deepe остаётся поверх всех окон' }
    ]
  },
  {
    id: 'hotkeys',
    title: 'Горячие клавиши',
    badge: 'beta',
    fields: [
      { key: 'hotkeys.toggle', label: 'Показать / спрятать', type: 'text', default: 'Control+Alt+D' },
      { key: 'hotkeys.pilot', label: 'Вкл / выкл управление ПК', type: 'text', default: 'Control+Alt+P' },
      { key: 'hotkeys.screenshot', label: 'Снимок экрана для Deepe', type: 'text', default: 'Alt+Shift+S' },
      { key: 'hotkeys.panic', label: 'Аварийный возврат управления', type: 'text', default: 'Control+Alt+Q' }
    ]
  },
  {
    id: 'model',
    title: 'Модель',
    badge: 'v0.2',
    description: 'Подключение к DeepSeek API.',
    fields: [
      { key: 'model.apiKey', label: 'API-ключ', type: 'password', default: '' },
      { key: 'model.baseUrl', label: 'Base URL', type: 'text', default: 'https://api.deepseek.com' },
      { key: 'model.chatModel', label: 'Модель для текста', type: 'select', default: 'deepseek-flash', options: [
        { value: 'deepseek-flash', label: 'deepseek-flash (быстрая, видит картинки)' },
        { value: 'deepseek-v4-pro', label: 'deepseek-v4-pro (умнее, без зрения)' }
      ] },
      { key: 'model.visionModel', label: 'Модель для скриншотов', type: 'select', default: 'deepseek-flash', options: [
        { value: 'deepseek-flash', label: 'deepseek-flash' }
      ] },
      { key: 'model.thinking', label: 'Режим размышления', type: 'boolean', default: true },
      { key: 'model.temperature', label: 'Температура', type: 'range', min: 0, max: 2, step: 0.05, default: 0.7 },
      { key: 'model.maxTokens', label: 'Максимум токенов ответа', type: 'number', min: 256, max: 65536, step: 256, default: 8192 },
      { key: 'model.historyMessages', label: 'Помнить сообщений', type: 'number', min: 4, max: 100, step: 2, default: 30, help: 'Сколько последних сообщений отправлять модели' },
      { key: 'model.compactAfter', label: 'Сжимать историю после', type: 'number', min: 20, max: 400, step: 10, default: 60, help: 'Старые сообщения сворачиваются в краткую сводку' },
      { key: 'model.systemPrompt', label: 'Характер (системный промпт)', type: 'textarea', default: 'Ты Deepe — мини-копия AI-агента, живущая на ПК пользователя. Отвечай коротко, живо и по делу. Ты умеешь работать с файлами, командами, интернетом и экраном.' }
    ]
  },
  {
    id: 'memory',
    title: 'Память',
    description: 'Что Deepe помнит о тебе между разговорами.',
    fields: [
      { key: 'memory.enabled', label: 'Учитывать заметки о тебе', type: 'boolean', default: true },
      {
        key: 'memory.notes',
        label: 'Заметки о тебе',
        type: 'textarea',
        default: '',
        help: 'Факты и предпочтения, которые Deepe будет учитывать в каждом диалоге'
      }
    ]
  },
  {
    id: 'agent',
    title: 'Агент',
    badge: 'v0.3',
    description: 'Что Deepe разрешено делать на компьютере.',
    fields: [
      { key: 'agent.confirmations', label: 'Подтверждения', type: 'select', default: 'dangerous', options: [
        { value: 'always', label: 'Спрашивать всегда' },
        { value: 'dangerous', label: 'Только для опасных действий' },
        { value: 'never', label: 'Не спрашивать' }
      ] },
      { key: 'agent.shellMode', label: 'Командная строка', type: 'select', default: 'readonly', options: [
        { value: 'off', label: 'Запрещена' },
        { value: 'readonly', label: 'Только чтение' },
        { value: 'full', label: 'Полный доступ' }
      ] },
      { key: 'agent.allowedDirs', label: 'Разрешённые папки', type: 'textarea', default: 'D:\\AI Work Region', help: 'По одной папке на строку' },
      { key: 'agent.maxSteps', label: 'Максимум шагов на задачу', type: 'number', min: 1, max: 60, step: 1, default: 20 },
      { key: 'agent.commandTimeoutSec', label: 'Таймаут команды, с', type: 'number', min: 5, max: 600, step: 5, default: 60 },
      { key: 'agent.autoReturnSec', label: 'Автовозврат управления, с', type: 'number', min: 10, max: 600, step: 5, default: 60 }
    ]
  },
  {
    id: 'limits',
    title: 'Лимиты трат',
    badge: 'v0.4',
    description: 'Выключены по умолчанию. Включаются только здесь.',
    fields: [
      { key: 'limits.enabled', label: 'Включить лимиты', type: 'boolean', default: false },
      { key: 'limits.dailyUsd', label: 'Лимит в сутки, $', type: 'number', min: 0.01, max: 100, step: 0.01, default: 0.1 },
      { key: 'limits.weeklyUsd', label: 'Лимит в неделю, $', type: 'number', min: 0.01, max: 1000, step: 0.01, default: 1 },
      { key: 'limits.mode', label: 'При исчерпании', type: 'select', default: 'hard', options: [
        { value: 'hard', label: 'Останавливаться' },
        { value: 'soft', label: 'Спрашивать разрешение' },
        { value: 'warn', label: 'Только предупреждать' }
      ] },
      { key: 'limits.windowKind', label: 'Тип окна', type: 'select', default: 'calendar', options: [
        { value: 'calendar', label: 'Календарное (с 00:00 / с понедельника)' },
        { value: 'rolling', label: 'Скользящее (24 ч / 7 дней)' }
      ] }
    ]
  },
  {
    id: 'vision',
    title: 'Зрение',
    badge: 'v0.4',
    fields: [
      { key: 'vision.captureMode', label: 'Что снимать по умолчанию', type: 'select', default: 'active-window', options: [
        { value: 'active-window', label: 'Активное окно' },
        { value: 'full-screen', label: 'Весь экран' },
        { value: 'region', label: 'Выделенная область' }
      ] },
      { key: 'vision.keepScreenshots', label: 'Хранить последние снимки', type: 'number', min: 0, max: 100, step: 1, default: 0 },
      { key: 'vision.blurPrivate', label: 'Размывать области с паролями', type: 'boolean', default: false, help: 'В разработке' }
    ]
  },
  {
    id: 'interface',
    title: 'Интерфейс и уведомления',
    fields: [
      { key: 'ui.theme', label: 'Тема панели', type: 'select', default: 'dark', options: [
        { value: 'dark', label: 'Тёмная фиолетовая' },
        { value: 'light', label: 'Светлая' }
      ] },
      { key: 'ui.language', label: 'Язык', type: 'select', default: 'ru', options: [
        { value: 'ru', label: 'Русский' },
        { value: 'en', label: 'English' }
      ] },
      { key: 'ui.toasts', label: 'Уведомления Windows', type: 'boolean', default: true },
      { key: 'ui.sound', label: 'Звук уведомлений', type: 'boolean', default: false }
    ]
  },
  {
    id: 'system',
    title: 'Система',
    fields: [
      { key: 'system.autostart', label: 'Запускать с Windows', type: 'boolean', default: true },
      { key: 'system.alwaysOnTopPanel', label: 'Панель поверх окон', type: 'boolean', default: true },
      { key: 'system.autoUpdate', label: 'Автоматически обновляться с GitHub', type: 'boolean', default: true },
      { key: 'system.updateIntervalHours', label: 'Проверять обновления, ч', type: 'number', min: 1, max: 72, step: 1, default: 6 },
      {
        key: 'system.updateToken',
        label: 'GitHub-токен для обновлений',
        type: 'password',
        default: '',
        help: 'Нужен только для приватного репозитория: PAT с доступом к релизам'
      }
    ]
  }
]

export function allFields(): FieldDef[] {
  return SCHEMA.flatMap((s) => s.fields)
}

export function defaultsFromSchema(): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const f of allFields()) out[f.key] = f.default
  return out
}

export function fieldByKey(key: string): FieldDef | undefined {
  return allFields().find((f) => f.key === key)
}
