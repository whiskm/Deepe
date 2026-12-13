/**
 * API плагинов Deepe, версия 2: что получает плагин и какие разрешения он может попросить.
 *
 * Один и тот же объект `DeepeHost` получают оба вида плагинов:
 * - официальные (из каталога Deepe) работают в главном процессе и вызывают хост напрямую;
 * - локальные (из файла или чужого каталога) работают в изолированном окне Chromium без Node,
 *   и каждый вызов хоста идёт через IPC с проверкой разрешений в главном процессе.
 *
 * Поэтому всё, что трогает приложение, возвращает Promise. Синхронны только настройки плагина:
 * их значения хост держит рядом с плагином и обновляет сам.
 *
 * Плагины на TypeScript импортируют типы отсюда через `plugins/sdk` (см. docs/PLUGINS-DEV.md).
 */
import type { PluginValue } from './plugins'

/* ---------------------------------- разрешения ---------------------------------- */

export type PluginPermission =
  | 'chat.read'
  | 'chat.send'
  | 'chat.intercept'
  | 'llm'
  | 'tools'
  | 'agent'
  | 'screen'
  | 'windows'
  | 'input'
  | 'memory'
  | 'prompt'
  | 'app.settings'
  | 'app.control'
  | 'network'
  | 'immersion'
  | 'remote'
  | 'extended'

export type PermissionRisk = 'low' | 'medium' | 'high'

export interface PermissionInfo {
  /** короткая подпись для карточки плагина */
  label: string
  /** что плагин сможет сделать, одним предложением */
  detail: string
  risk: PermissionRisk
  /** только официальным плагинам: локальному плагину это разрешение выдать нельзя */
  officialOnly?: boolean
}

export const PERMISSIONS: Record<PluginPermission, PermissionInfo> = {
  'chat.read': { label: 'Читать чат', detail: 'Видит сообщения текущего чата и события разговора.', risk: 'medium' },
  'chat.send': { label: 'Писать в чат', detail: 'Пишет сообщения от имени Дипи и открывает маленький диалог.', risk: 'low' },
  'chat.intercept': { label: 'Отвечать вместо Дипи', detail: 'Получает ваши сообщения раньше Дипи и может ответить сам.', risk: 'high' },
  llm: { label: 'Запросы к модели', detail: 'Делает запросы к модели за ваш счёт. Лимиты и журнал трат действуют как в чате.', risk: 'medium' },
  tools: { label: 'Инструменты для Дипи', detail: 'Добавляет Дипи свои инструменты. Их ответы Дипи читает как результат.', risk: 'low' },
  agent: { label: 'Инструменты ядра', detail: 'Запускает инструменты Дипи: команды, файлы, браузер, управление ПК.', risk: 'high' },
  screen: { label: 'Снимок экрана', detail: 'Делает снимки экрана.', risk: 'high' },
  windows: { label: 'Окна программ', detail: 'Видит заголовки окон, их положение и элементы интерфейса.', risk: 'medium' },
  input: { label: 'Мышь и клавиатура', detail: 'Кликает и перетаскивает в окнах, включает режим управления ПК.', risk: 'high' },
  memory: { label: 'Память', detail: 'Читает факты из долговременной памяти Дипи.', risk: 'medium' },
  prompt: { label: 'Поведение Дипи', detail: 'Дописывает свой текст в системный промпт всех ответов.', risk: 'medium' },
  'app.settings': { label: 'Настройки приложения', detail: 'Читает и меняет настройки Deepe (кроме API-ключа и паролей).', risk: 'high' },
  'app.control': { label: 'Действия Дипи', detail: 'Запускает действия приложения (ходьба, сон, показ окон) и добавляет свои.', risk: 'medium' },
  network: { label: 'Интернет', detail: 'Отправляет запросы в интернет.', risk: 'high' },
  immersion: { label: 'Движок «Погружения»', detail: 'Управляет режимом «Погружение» в ядре.', risk: 'high', officialOnly: true },
  remote: { label: 'Удалённое подключение', detail: 'Даёт телефону панель Deepe: чат, задачи Дипи, настройки и плагины.', risk: 'high', officialOnly: true },
  extended: {
    label: 'Память и настройки чатов',
    detail: 'Включает в ядре память чата, закреплённое, план, поиск по чатам, настройки чата и самопроверку ответа.',
    risk: 'medium',
    officialOnly: true
  }
}

export const PERMISSION_IDS = Object.keys(PERMISSIONS) as PluginPermission[]

export function isPermission(value: unknown): value is PluginPermission {
  return typeof value === 'string' && Object.hasOwn(PERMISSIONS, value)
}

/* ---------------------------------- вклад плагина ---------------------------------- */

/** Где показывается HTML-окно плагина. window: отдельное окно, его открывает host.ui.openWindow. */
export type PluginViewSlot = 'tab' | 'settings' | 'composer' | 'window'

export interface PluginViewContribution {
  /** уникален в пределах плагина: латиница, цифры, дефис */
  id: string
  title: string
  slot: PluginViewSlot
  /** путь к HTML-файлу внутри плагина, например views/stats.html */
  html: string
  /** начальная высота в пикселях для settings и composer; дальше окно подстраивается само */
  height?: number
}

export interface PluginSkinContribution {
  id: string
  name: string
  /** папка внутри плагина с rig.json и картинками поз */
  path: string
  /** картинка для выбора скина, путь внутри плагина */
  preview?: string
}

export interface PluginAnimationContribution {
  name: string
  kind: 'reaction' | 'loop' | 'effect'
  /** длительность, мс */
  dur?: number
  /** описание для модели: когда показывать */
  ru: string
  /** CSS-анимация оверлея класса `pafx-<name>` в окне персонажа */
  css?: string
}

export interface PluginMoodContribution {
  name: string
  ru: string
  /** анимация реакции: встроенная или своя */
  reaction: string
}

export interface PluginContributes {
  views?: PluginViewContribution[]
  skins?: PluginSkinContribution[]
  animations?: PluginAnimationContribution[]
  moods?: PluginMoodContribution[]
}

/* ---------------------------------- данные хоста ---------------------------------- */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export interface ToolSpec {
  /** латиница, цифры, _ и -, до 64 символов; имена ядра заняты */
  name: string
  description: string
  /** JSON Schema параметров */
  parameters: Record<string, unknown>
  /** перед запуском Дипи спрашивает пользователя карточкой */
  dangerous?: boolean
  /** инструмент управляет компьютером: карточка «управление компьютером» */
  controlsComputer?: boolean
}

export type ToolRun = (args: Record<string, unknown>) => Promise<string> | string

export interface LlmRequest {
  system: string
  user: string
  /** картинка для модели зрения, base64 */
  image?: { data: string; mime: string }
  /** по умолчанию модель чата из настроек */
  model?: string
  maxTokens?: number
  temperature?: number
  thinking?: boolean
  /** подпись в журнале трат */
  label?: string
  kind?: 'chat' | 'vision'
}

export interface ScreenShot {
  /** картинка в base64 */
  data: string
  mime: string
  width?: number
  height?: number
}

export interface WindowInfo {
  ok: boolean
  name: string
  /** окно целиком, физические пиксели экрана: x, y, ширина, высота */
  rect?: [number, number, number, number]
  /** клиентская область окна */
  client?: [number, number, number, number]
  /** фокус действительно на этом окне */
  focused?: boolean
  /** helper | no-window | … */
  error?: string
}

export interface WindowElement {
  type: string
  name: string
  x: number
  y: number
  w: number
  h: number
  /** имя родителя */
  p?: string
}

export interface WindowElements {
  ok: boolean
  error?: string
  count: number
  elements: WindowElement[]
  /** поправка координат UIA к реальному окну */
  calib?: [number, number]
}

/**
 * Результат клика. reason: код ядра: helper (нет хелпера), no-window, no-element, no-rect,
 * invoke-failed, focus-lost, blocked и др. summary: описание доставки ввода от ядра (как у ui_click).
 */
export interface ClickResult {
  ok: boolean
  reason?: string
  message?: string
  /** была видимая реакция в точке клика */
  changed?: boolean
  element?: string
  elementType?: string
  elementRect?: [number, number, number, number]
  /** клик выполнен UIA-паттерном, без мыши */
  invoked?: boolean
  method?: string
  /** итоговая точка на экране */
  point?: [number, number]
  summary: string
}

/** Итог перетаскивания: point, куда отпущено; from, где нажато (обе точки на экране). */
export interface DragResult extends ClickResult {
  /** changed: реакция у точки отпускания, changedFrom: у точки нажатия */
  changedFrom?: boolean
  from?: [number, number]
}

export interface ChatLine {
  role: string
  text: string
}

export interface InterceptContext {
  sessionId: string
  text: string
  attachment: { mime: string; data: string } | null
  signal: AbortSignal
}

/** Контрол декларативного интерфейса: рисует ядро, логика у плагина. */
export type UiControl =
  | { kind: 'toggle'; label: string; hint?: string; get(): PluginValue | Promise<PluginValue>; set(v: PluginValue): void | Promise<void> }
  | { kind: 'select'; label: string; options(): Array<{ value: string; label: string }> | Promise<Array<{ value: string; label: string }>>; get(): string | Promise<string>; set(v: string): void | Promise<void> }
  | { kind: 'status'; label?: string; text(): string | Promise<string> }
  | { kind: 'button'; label: string; run(): void | string | Promise<void | string> }
  | { kind: 'text'; label?: string; text(): string | Promise<string> }

export interface UiBlock {
  id: string
  title: string
  controls: UiControl[]
}

export interface AbilitySpec {
  name: string
  title: string
  description: string
  tier?: 'free' | 'confirm' | 'guarded'
  params?: string[]
}

/** События, которые хост рассылает плагинам. */
export interface PluginEvents {
  /** пользователь обратился к Дипи: написал, кликнул, открыл чат */
  contact: { text: string }
  'chat-message': { role: 'user' | 'assistant'; content: string; sessionId: string }
  'presence:changed': string
  'setting-changed': { key: string; value: unknown }
  /** настройки этого плагина изменились (key null: сброс) */
  'plugin:settings': { id: string; key: string | null; values: Record<string, PluginValue> }
}

export type PluginEventName = keyof PluginEvents

/** Какие разрешения нужны, чтобы получать событие. Без записи событие доступно всем. */
export const EVENT_PERMISSION: Partial<Record<PluginEventName, PluginPermission>> = {
  contact: 'chat.read',
  'chat-message': 'chat.read',
  'setting-changed': 'app.settings'
}

export interface ImmersionInfo {
  enabled: boolean
  profiles: Array<{ id: string; name: string }>
}

/** Настройки плагина «Расширенные возможности» (src/shared/extended.ts, ExtendedSettings): плоский объект полей. */
export type ExtendedConfig = Record<string, string | number | boolean>

/** Телефон, с которого пришёл вызов (раздел host.remote). */
export interface RemoteCaller {
  deviceId: string
  name: string
}

/** Файл для скачивания на телефон: файл Дипи из send_file или экспорт с токеном на 10 минут. */
export type RemoteFileRef = { kind: 'out'; id: string } | { kind: 'download'; token: string }

/** Файлы панели для телефона: пути через «/» от root (папка out/renderer). */
export interface RemotePanelBundle {
  version: string
  root: string
  files: string[]
}

export interface RemotePluginFile {
  /** MIME-тип с кодировкой */
  type: string
  data: Uint8Array
}

/* ---------------------------------- хост ---------------------------------- */

export interface PluginLifecycle {
  deactivate?(): void | Promise<void>
}

/** Точка входа плагина: `module.exports = async (host) => ({ deactivate })`. */
export type PluginEntry = (host: DeepeHost) => PluginLifecycle | void | Promise<PluginLifecycle | void>

export interface DeepeHost {
  readonly api: 2
  readonly id: string
  readonly appVersion: string
  /** official: плагин из каталога Deepe, local: из файла или чужого каталога (работает в песочнице) */
  readonly trust: 'official' | 'local'
  /** выданные разрешения на момент запуска; при их смене плагин перезапускается */
  readonly permissions: readonly PluginPermission[]
  /** прерывается при выключении плагина */
  readonly signal: AbortSignal
  log(...args: unknown[]): void
  has(permission: PluginPermission): boolean

  /** настройки из manifest.settings: get и all синхронны */
  settings: {
    get<T extends PluginValue>(key: string): T
    all(): Record<string, PluginValue>
    set(key: string, value: PluginValue): Promise<void>
    reset(): Promise<void>
  }
  /** своё хранилище JSON (до 5 МБ), переживает обновления плагина */
  storage: {
    get<T extends JsonValue>(key: string): Promise<T | undefined>
    set(key: string, value: JsonValue): Promise<void>
    delete(key: string): Promise<void>
    keys(): Promise<string[]>
  }
  events: {
    on<E extends PluginEventName>(event: E, handler: (payload: PluginEvents[E]) => void | Promise<void>): void
    off<E extends PluginEventName>(event: E, handler: (payload: PluginEvents[E]) => void | Promise<void>): void
  }
  /** разрешение tools */
  tools: {
    register(spec: ToolSpec, run: ToolRun): Promise<void>
    unregister(name: string): Promise<void>
  }
  chat: {
    /** можно ли сейчас написать от лица Дипи: она не занята, пользователь не печатает */
    canAsk(): Promise<boolean>
    /** chat.send */
    send(text: string): Promise<boolean>
    /** chat.read: последние сообщения, текст обрезан до 200 символов */
    recent(n: number): Promise<ChatLine[]>
    /** chat.intercept: ответ строкой или null, тогда ответит Дипи */
    intercept(handler: (ctx: InterceptContext) => Promise<string | null>): Promise<boolean>
    releaseIntercept(): Promise<void>
  }
  /** разрешение llm */
  llm: {
    complete(request: LlmRequest): Promise<string | null>
  }
  /** разрешение agent */
  agent: {
    runTool(name: string, args: Record<string, unknown>): Promise<string>
  }
  /** разрешение screen */
  screen: {
    capture(): Promise<ScreenShot | null>
  }
  /** разрешение windows */
  windows: {
    foreground(): Promise<{ title: string; fullscreen?: boolean } | null>
    focus(query: string): Promise<WindowInfo>
    rect(query: string): Promise<WindowInfo>
    elements(query: string, options?: { depth?: number; wake?: boolean }): Promise<WindowElements>
  }
  /** разрешение input */
  input: {
    /** клик в координатах от левого верхнего угла клиентской области окна */
    click(query: string, x: number, y: number, options?: { button?: 'left' | 'right'; double?: boolean; force?: boolean }): Promise<ClickResult>
    clickElement(query: string, kind: 'name' | 'type', needle: string, options?: { button?: 'left' | 'right'; force?: boolean; wake?: boolean }): Promise<ClickResult>
    /** нажать в (x1, y1), довести до (x2, y2) и отпустить; координаты от угла клиентской области окна, как у click; нужен helper v7 */
    drag(query: string, x1: number, y1: number, x2: number, y2: number, options?: { button?: 'left' | 'right'; force?: boolean }): Promise<DragResult>
    pilotActive(): Promise<boolean>
    /** включить режим управления ПК (щит и блокировка ввода) */
    ensurePilot(): Promise<boolean>
    /**
     * Общая с ядром защита от кликов по кругу: текст отказа или null. Вызывать перед каждым кликом:
     * force снимает блок после 4 промахов в области и 2 в точке, свежий снимок после 2 промахов нужен всё равно.
     */
    guard(x: number, y: number, force?: boolean): Promise<string | null>
    remember(x: number, y: number, changed?: boolean): Promise<void>
  }
  /** разрешение memory */
  memory: {
    facts(n: number): Promise<string[]>
  }
  /** разрешение prompt: пустая строка убирает дополнение */
  prompt: {
    set(text: string): Promise<void>
  }
  app: {
    /** app.settings: ключи как в settings.json, кроме секретов */
    getSetting(key: string): Promise<PluginValue | undefined>
    setSetting(key: string, value: PluginValue): Promise<void>
    /** app.settings: сырое значение из файла настроек, для миграции старых ключей */
    storedSetting(key: string): Promise<PluginValue | undefined>
    /** app.control: действие приложения (walk, sleep, wake, hide, show…) */
    run(action: string, args: Record<string, unknown>): Promise<string>
    /** app.control: своё действие app_control для Дипи */
    register(ability: AbilitySpec, run: (args: Record<string, unknown>) => string | Promise<string>): Promise<boolean>
    unregister(name: string): Promise<void>
  }
  system: {
    /** сколько секунд пользователь не трогал мышь и клавиатуру */
    idleSeconds(): Promise<number>
  }
  /** уведомление Windows от имени плагина */
  notify(text: string): Promise<void>
  /** интерфейс: декларативные блоки и HTML-окна из manifest.contributes.views */
  ui: {
    widget(block: UiBlock): Promise<void>
    settingsSection(block: UiBlock): Promise<void>
    panelTab(block: UiBlock): Promise<void>
    menuItem(item: { id: string; label: string; icon?: string; run(): void | string | Promise<void | string> }): Promise<void>
    /** перерисовать декларативные блоки */
    refresh(): Promise<void>
    /** обработчик вызова `deepe.call(method, data)` из HTML-окна плагина */
    handle(method: string, handler: (data: JsonValue, view: string) => JsonValue | void | Promise<JsonValue | void>): void
    /** сообщение всем открытым HTML-окнам плагина (или одному по id) */
    post(message: JsonValue, view?: string): Promise<void>
    /**
     * Открыть HTML-окно со слотом window отдельным окном (уже открытое выходит вперёд).
     * Размер по умолчанию 520 × 640, onTop: поверх других окон. false: такого окна нет в манифесте.
     */
    openWindow(viewId: string, options?: { width?: number; height?: number; onTop?: boolean }): Promise<boolean>
    closeWindow(viewId: string): Promise<void>
  }
  chibi: {
    mode(name: string): Promise<void>
    play(names: string[] | string, seconds?: number): Promise<string>
    addAnimation(info: PluginAnimationContribution): Promise<boolean>
    removeAnimation(name: string): Promise<void>
  }
  moods: {
    register(mood: PluginMoodContribution): Promise<boolean>
    unregister(name: string): Promise<void>
  }
  /** разрешение immersion (только официальный плагин «Погружение») */
  immersion: {
    arm(): Promise<boolean>
    disarm(): Promise<void>
    config(): Promise<ImmersionInfo>
    setEnabled(enabled: boolean): Promise<ImmersionInfo>
    recover(): Promise<number>
  }
  /** разрешение extended (только официальный плагин «Расширенные возможности») */
  extended: {
    /** включить движок с настройками плагина; false: движок занят другим плагином */
    arm(settings: ExtendedConfig): Promise<boolean>
    disarm(): Promise<void>
    /** настройки плагина изменились */
    configure(settings: ExtendedConfig): Promise<void>
  }
  /** разрешение remote (только официальный плагин «Удалённое подключение») */
  remote: {
    /** канал панели от телефона; запрещённый канал даёт ошибку «Меняется только на ПК» */
    invoke(channel: string, args: JsonValue[], from: RemoteCaller): Promise<JsonValue | null>
    /** канал без ответа */
    send(channel: string, args: JsonValue[], from: RemoteCaller): Promise<void>
    /** события окон панели: общая рассылка ядра, chat:event и update:state */
    onEvent(handler: (channel: string, args: JsonValue[]) => void): void
    offEvent(handler: (channel: string, args: JsonValue[]) => void): void
    bundle(): Promise<RemotePanelBundle>
    /** путь к файлу на ПК или null, если файла нет или токен истёк */
    filePath(ref: RemoteFileRef): Promise<string | null>
    /** файл HTML-окна другого включённого плагина (до 8 МБ) */
    pluginFile(pluginId: string, path: string): Promise<RemotePluginFile | null>
    /** папка входящих файлов с телефона (userData/remote-inbox), создаётся при вызове */
    inbox(): Promise<string>
    /** приложить файлы из папки входящих к следующему сообщению; ответ: что не прикрепилось */
    attach(paths: string[]): Promise<string[]>
  }
}

/** Методы хоста, которые можно вызвать из песочницы: путь «раздел.метод». */
export const HOST_METHODS = [
  'settings.set', 'settings.reset',
  'events.on', 'events.off',
  'storage.get', 'storage.set', 'storage.delete', 'storage.keys',
  'tools.register', 'tools.unregister',
  'chat.canAsk', 'chat.send', 'chat.recent', 'chat.intercept', 'chat.releaseIntercept',
  'llm.complete', 'agent.runTool', 'screen.capture',
  'windows.foreground', 'windows.focus', 'windows.rect', 'windows.elements',
  'input.click', 'input.clickElement', 'input.drag', 'input.pilotActive', 'input.ensurePilot', 'input.guard', 'input.remember',
  'memory.facts', 'prompt.set',
  'app.getSetting', 'app.setSetting', 'app.storedSetting', 'app.run', 'app.register', 'app.unregister',
  'system.idleSeconds', 'notify',
  'ui.widget', 'ui.settingsSection', 'ui.panelTab', 'ui.menuItem', 'ui.refresh', 'ui.handle', 'ui.post',
  'ui.openWindow', 'ui.closeWindow',
  'chibi.mode', 'chibi.play', 'chibi.addAnimation', 'chibi.removeAnimation',
  'moods.register', 'moods.unregister',
  'immersion.arm', 'immersion.disarm', 'immersion.config', 'immersion.setEnabled', 'immersion.recover',
  'extended.arm', 'extended.disarm', 'extended.configure',
  'remote.invoke', 'remote.send', 'remote.onEvent', 'remote.offEvent', 'remote.bundle', 'remote.filePath',
  'remote.pluginFile', 'remote.inbox', 'remote.attach'
] as const

export type HostMethod = (typeof HOST_METHODS)[number]

export function isHostMethod(value: unknown): value is HostMethod {
  return typeof value === 'string' && (HOST_METHODS as readonly string[]).includes(value)
}

/* ------------------------------ песочница: протокол IPC ------------------------------ */

/** Функция плагина, переданная хосту: хост вызывает её обратно по номеру. */
export interface RemoteFn {
  __deepeFn: number
}

/** AbortSignal хоста внутри аргументов вызова плагина. */
export interface RemoteSignal {
  __deepeSignal: number
  aborted: boolean
}

export interface RunnerInit {
  id: string
  name: string
  appVersion: string
  trust: 'official' | 'local'
  permissions: PluginPermission[]
  settings: Record<string, PluginValue>
}

export type RunnerReply = { ok: true; value: unknown } | { ok: false; error: string }

export interface RunnerInvoke {
  callId: number
  fn: number
  args: unknown[]
}
