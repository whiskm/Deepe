/**
 * Менеджер плагинов Deepe.
 *
 * Плагины живут в `userData/plugins/<id>/`: `manifest.json` + CommonJS-модуль (`main`, по умолчанию
 * index.js). Модуль экспортирует функцию активации: `module.exports = async (host) => ({ deactivate })`.
 * Плагины исполняются в главном процессе с полным доступом Node — как расширения VS Code.
 *
 * Также есть встроенные плагины (`registerBuiltinPlugin`): поставляются с приложением, их нельзя
 * удалить, только выключить и сбросить. Встроенные плагины — путь миграции существующих функций.
 *
 * Каталог: встроенные записи + локальный `resources/plugins/catalog.json` + удалённый каталог
 * (настройка `plugins.catalogUrl`, по умолчанию — GitHub-репозиторий приложения). Удалённые записи
 * заменяют локальные по id.
 */
import { app, Notification, shell } from 'electron'
import { createHash } from 'node:crypto'
import { extractPluginArchive, MAX_ZIP_BYTES } from './pluginArchive'
import { createRequire } from 'node:module'
import { existsSync, promises as fs } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { compareVersions, PLUGIN_ID_RE, type CatalogEntry, type InstalledPluginInfo, type PluginFieldDef, type PluginManifest, type PluginOp, type PluginUiView, type PluginsView, type PluginValue } from '../shared/plugins'
import { setAbilityHandler, type AbilityDef, type Args, type Tier } from '../shared/abilities'

/* ---------------------------------- типы ---------------------------------- */

export interface PluginToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
  dangerous?: boolean
  controlsComputer?: boolean
}

type ToolHandler = (args: Record<string, unknown>) => Promise<string> | string

/** Возможности, которые приложение передаёт плагинам (адаптеры подключает main/index.ts). */
export interface PluginHostAdapters {
  /** можно ли сейчас что-то спросить/написать от лица Дипи */
  canAsk(): boolean
  /** отправить сообщение Дипи в текущий чат и показать маленький диалог; false — не вышло */
  send(text: string): boolean
  /** снимок экрана (для плагинов с вопросами по экрану) */
  capture(): Promise<{ data: Buffer; mime: string; width?: number; height?: number } | null>
  /** получить/изменить настройку приложения (для встроенных плагинов) */
  getSetting(key: string): PluginValue | undefined
  setSetting(key: string, value: PluginValue): void
  /** сырое значение из файла настроек, даже если ключа уже нет в схеме — миграция старых настроек */
  getStoredSetting?(key: string): PluginValue | undefined
  /** факты долговременной памяти пользователя (до n штук) */
  memoryFacts?(n: number): string[]
  /* ---- окна и UIA (хелпер v5) — для внешних плагинов управления окнами, например «Пилот+» ---- */
  windowFocus?(query: string): Promise<PluginWindowResult>
  windowRect?(query: string): Promise<PluginWindowResult>
  windowElements?(query: string, depth: number, wake: boolean): Promise<PluginElementsResult>
  windowClickElement?(query: string, kind: 'name' | 'type', needle: string, button: 'left' | 'right', force: boolean, wake: boolean): Promise<PluginClickResult>
  windowClick?(query: string, x: number, y: number, button: 'left' | 'right', count: number, force: boolean): Promise<PluginClickResult>
  /* ---- режим управления ПК и память кликов ---- */
  pilotActive?(): boolean
  pilotEnsure?(): Promise<boolean>
  clickGuard?(x: number, y: number): string | null
  clickRemember?(x: number, y: number, changed: boolean | undefined): void
  /* ---- разговор, экран и модель — для плагинов вроде «Любопытства» ---- */
  /** последние сообщения текущего чата: роль и текст, обрезанный */
  chatRecent?(n: number): Array<{ role: string; text: string }>
  /** активное окно другой программы (заголовок и полноэкранность) — для стоп-слов и вопросов по экрану */
  windowForeground?(): { title: string; fullscreen?: boolean } | null
  /** один запрос к модели как у ядра: бюджет, журнал трат, честный null, если нельзя */
  llmComplete?(opts: PluginLlmRequest): Promise<string | null>
  /* ---- режим «Погружение» (движок в приложении, активирует и управляет плагин) ---- */
  /** перехват хода чата: armed — задача вместо обычного цикла, false — вернуть обычный цикл */
  turnDelegate?(armed: boolean): void
  immersionConfig?(): { enabled: boolean; profiles: Array<{ id: string; name: string }> }
  immersionSetEnabled?(enabled: boolean): Promise<{ enabled: boolean; profiles: Array<{ id: string; name: string }> }>
  immersionChatProfile?(): Promise<string>
  immersionSetChatProfile?(profileId: string): Promise<string>
  immersionStatus?(): unknown
  immersionStatusText?(): string
  immersionRecover?(): number
  immersionPlain?(): { ok: boolean; error?: string }
  /* ---- универсальные возможности: любой плагин, вплоть до меняющего ядро ---- */
  /** перехват сообщений пользователя: вернёт текст — Дипи ответит им; null — обычный цикл */
  setUserInterceptor?(next: ((ctx: { sessionId: string; text: string; attachment: unknown; signal: AbortSignal }) => Promise<string | null>) | null): void
  /** дополнение системного промпта (снимается при деактивации плагина) */
  addSystemExtension?(id: string, text: string): void
  removeSystemExtension?(id: string): void
  /** выполнить инструмент ядра или плагина (та же функция, что у модели) */
  runTool?(name: string, args: Record<string, unknown>): Promise<string>
  /** выполнить способность приложения (walk, sleep, wake, hide, set_setting…) */
  runAbility?(action: string, args: Record<string, unknown>): Promise<string>
  /** интерфейс плагина изменился (host.ui.refresh): перерисовать */
  pluginsUiChanged?(): void
  /* ---- персонаж, эмоции, способности — плагин меняет модельку и поведение ---- */
  chibiMode?(mode: string): void
  chibiShowcase?(names: string[], seconds: number): string
  chibiAnimAdd?(info: { name: string; kind: 'reaction' | 'loop' | 'effect'; dur?: number; ru: string; css?: string }): boolean
  chibiAnimRemove?(name: string): void
  moodRegister?(mood: { name: string; ru: string; reaction: string }): boolean
  moodUnregister?(name: string): void
  abilityRegister?(def: { name: string; title: string; description: string; tier?: string; params?: string[]; phrases?: Array<{ re: string; args?: (m: string[]) => Record<string, unknown> }> }): boolean
  abilityUnregister?(name: string): void
}

/* ------------------------------ декларативный интерфейс ------------------------------ */

/** Элемент интерфейса плагина: тумблер, выбор, статус, кнопка или строка. Рисует ядро, логика — у плагина. */
export type PluginUiControl =
  | { kind: 'toggle'; label: string; hint?: string; get(): PluginValue; set(v: PluginValue): void | Promise<void> }
  | { kind: 'select'; label: string; options(): Array<{ value: string; label: string }>; get(): string; set(v: string): void | Promise<void> }
  | { kind: 'status'; label?: string; text(): string }
  | { kind: 'button'; label: string; run(): void | Promise<string> }
  | { kind: 'text'; label?: string; text(): string }

/** Зарегистрированный элемент интерфейса (виджет композера или секция настроек). */
export interface PluginUiBlock {
  title: string
  controls: Map<string, PluginUiControl>
}

/** Пункт меню Дипи (правый клик по персонажу). */
export interface PluginMenuItem {
  label: string
  icon?: string
  run(): void | Promise<string>
}

/** Запрос к модели для плагина (host.llm.complete). */
export interface PluginLlmRequest {
  system: string
  user: string
  /** картинка для модели зрения (base64) */
  image?: { data: string; mime: string }
  /** по умолчанию model.chatModel */
  model?: string
  maxTokens?: number
  temperature?: number
  thinking?: boolean
  /** подпись в журнале трат */
  label?: string
  /** вид траты: обычный чат или зрение */
  kind?: 'chat' | 'vision'
}

/** Окно: поиск по заголовку/классу, прямоугольники в физических пикселях экрана. */
export interface PluginWindowResult {
  ok: boolean
  name: string
  rect?: [number, number, number, number]
  client?: [number, number, number, number]
  /** v5: фокус действительно на этом окне (по факту, а не по намерению) */
  focused?: boolean
  error?: string
}

/** Дерево элементов окна (UI Automation). */
export interface PluginElementsResult {
  ok: boolean
  error?: string
  count: number
  elements: Array<{ type: string; name: string; x: number; y: number; w: number; h: number; p?: string }>
  /** v5: поправка координат UIA к реальному окну (если была) */
  calib?: [number, number]
}

/** Клик: доставлен ли, была ли видимая реакция, готовый текст для модели. */
export interface PluginClickResult {
  ok: boolean
  error?: string
  changed?: boolean
  element?: string
  elementType?: string
  elementRect?: [number, number, number, number]
  /** v5: клик выполнен «изнутри» через UIA-паттерн, без мыши */
  invoked?: boolean
  method?: string
  text: string
}

/** API, которое получает плагин (хост v1). */
export interface PluginHost {
  appVersion: string
  id: string
  readonly signal: AbortSignal
  log(...args: unknown[]): void
  settings: {
    get<T extends PluginValue>(key: string): T
    set(key: string, value: PluginValue): void
    all(): Record<string, PluginValue>
    reset(): void
  }
  tools: {
    register(spec: PluginToolSpec, run: ToolHandler): void
    unregister(name: string): void
  }
  events: {
    on(event: string, handler: (payload: unknown) => void): void
    off(event: string, handler: (payload: unknown) => void): void
  }
  /** один запрос к модели как у ядра: бюджет и журнал трат — на стороне приложения */
  llm: {
    complete(opts: PluginLlmRequest): Promise<string | null>
  }
  screen: {
    capture(): Promise<{ data: Buffer; mime: string; width?: number; height?: number } | null>
  }
  notify(text: string): void
  /** окна и UI Automation (хелпер v5): focus/rect/elements/click/clickElement */
  windows: {
    focus(query: string): Promise<PluginWindowResult>
    rect(query: string): Promise<PluginWindowResult>
    elements(query: string, opts?: { depth?: number; wake?: boolean }): Promise<PluginElementsResult>
    clickElement(query: string, kind: 'name' | 'type', needle: string, opts?: { button?: 'left' | 'right'; force?: boolean; wake?: boolean }): Promise<PluginClickResult>
    click(query: string, x: number, y: number, opts?: { button?: 'left' | 'right'; double?: boolean; force?: boolean }): Promise<PluginClickResult>
    /** активное окно другой программы (для стоп-слов и вопросов по экрану) */
    foreground(): { title: string; fullscreen?: boolean } | null
  }
  /** режим управления ПК: щит и блокировка ввода, как у ui_* инструментов */
  pilot: {
    active(): boolean
    ensure(): Promise<boolean>
  }
  /** общая с ядром память кликов: защита от циклов */
  input: {
    guard(x: number, y: number): string | null
    remember(x: number, y: number, changed?: boolean): void
  }
  /** режим «Погружение»: движок живёт в приложении, но включается и управляется только плагином */
  immersion: {
    /** захватить ход чата (сообщения пользователя пойдут в задачи); false — ход занят другим плагином */
    arm(): boolean
    /** вернуть ход обычному циклу чата */
    disarm(): void
    config(): { enabled: boolean; profiles: Array<{ id: string; name: string }> }
    setEnabled(enabled: boolean): Promise<{ enabled: boolean; profiles: Array<{ id: string; name: string }> }>
    /** профиль текущего чата */
    chatProfile(): Promise<string>
    setChatProfile(profileId: string): Promise<string>
    /** задача текущего чата или null */
    status(): unknown
    /** строка для настроек: состояние режима и профиль чата */
    statusText(): string
    /** задачи, прерванные прошлым завершением приложения: закрыть */
    recover(): number
    /** «Ответить в обычном режиме» для задачи на паузе */
    plain(): { ok: boolean; error?: string }
  }
  /** универсальные возможности: от простых плагинов до меняющих ядро */
  core: {
    /** выполнить инструмент ядра или плагина (как модель) — для собственных агентных циклов */
    runTool(name: string, args: Record<string, unknown>): Promise<string>
  }
  /** управление приложением из плагина (способности app_control) */
  app: {
    getSetting(key: string): PluginValue | undefined
    setSetting(key: string, value: PluginValue): void
    /** сырое значение из файла настроек (ключи старых версий) — для миграции */
    getStoredSetting(key: string): PluginValue | undefined
    /** способность приложения: walk, sleep, wake, hide, show, set_setting и др. (как app_control) */
    run(action: string, args: Record<string, unknown>): Promise<string>
    /**
     * Добавить своё действие app_control: Дипи увидит его в списке действий и сможет вызывать
     * (с карточкой подтверждения, если tier не free). run(args) — что делать; верни текст для Дипи.
     */
    register(ability: { name: string; title: string; description: string; tier?: 'free' | 'confirm' | 'guarded'; params?: string[]; run(args: Record<string, unknown>): string | Promise<string> }): boolean
    /** снять своё действие */
    unregister(name: string): void
  }
  /** долговременная память пользователя: факты для контекста плагина */
  memory: {
    facts(n: number): string[]
  }
  /** дополнение системного промпта: влияет на все ответы модели, пока плагин включён */
  context: {
    /** заменить своё дополнение (пустая строка — убрать); снимается при деактивации */
    system(text: string): void
  }
  /** перехват сообщений пользователя: плагин отвечает сам */
  chat: {
    canAsk(): boolean
    send(text: string): boolean
    /** последние сообщения текущего чата (роль и текст, обрезанный до 200 символов) */
    recent(n: number): Array<{ role: string; text: string }>
    /**
     * Перехватить сообщения пользователя: handler возвращает текст ответа Дипи или null —
     * тогда сообщение пойдёт в обычный цикл. Один владелец на приложение (с «Погружением» — общий слот).
     */
    intercept(handler: (ctx: { sessionId: string; text: string; attachment: { mime: string; data: Buffer } | null; signal: AbortSignal }) => Promise<string | null>): boolean
    /** снять свой перехват */
    releaseIntercept(): void
  }
  /** декларативный интерфейс: ядро рисует, логика — у плагина. Снимается при деактивации. */
  ui: {
    /** блок под полем ввода (панель и мини-чат) */
    widget(block: { id: string; title: string; controls: PluginUiControl[] }): void
    /** секция в диалоге настроек плагина (карточка → «Настройки») */
    settingsSection(block: { id: string; title: string; controls: PluginUiControl[] }): void
    /** пункт в меню по правому клику на Дипи */
    menuItem(item: { id: string; label: string; icon?: string; run(): void | Promise<string> }): void
    /** новая вкладка в панели (рядом с Чат/Плагины/Настройки/Статистика) с контролами плагина */
    panelTab(block: { id: string; title: string; controls: PluginUiControl[] }): void
    /** перерисовать свой интерфейс (после смены состояния вне вызовов контролов) */
    refresh(): void
  }
  /** персонаж: режимы, показ анимаций и свои анимации (CSS-оверлеи) */
  chibi: {
    /** поза/реакция персонажа: greet, relieved, thinking, working, sleep… или имя своей анимации */
    mode(name: string): void
    /** показать анимации по именам (или «all»); вернёт текст результата, как у show_animation */
    play(names: string[] | string, seconds?: number): string
    /**
     * Добавить свою анимацию: name — уникальное имя, kind — reaction/loop/effect,
     * dur — длительность мс, ru — описание для модели, css — CSS-анимация для оверлея
     * класса `pafx-<name>` в окне персонажа. false — имя занято.
     */
    addAnimation(info: { name: string; kind: 'reaction' | 'loop' | 'effect'; dur?: number; ru: string; css?: string }): boolean
    removeAnimation(name: string): void
  }
  /** эмоции тегов [[mood:X]]: свои эмоции со своей реакцией */
  moods: {
    register(mood: { name: string; ru: string; reaction: string }): boolean
    unregister(name: string): void
  }
}

interface BuiltinPlugin {
  manifest: PluginManifest
  factory: (host: PluginHost) => unknown
}

interface PluginInstance {
  manifest: PluginManifest
  dir: string | null
  enabled: boolean
  settings: Record<string, PluginValue>
  source: 'builtin' | 'catalog' | 'file'
  installedAt: number
  updatedAt: number
  builtin: boolean
  error: string
  loaded: boolean
  lifecycle: { deactivate?: () => void | Promise<void> } | null
  tools: Map<string, { spec: PluginToolSpec; run: ToolHandler }>
  handlers: Map<string, Set<(payload: unknown) => void>>
  /** декларативный интерфейс: виджеты композера, секции настроек, пункты меню, вкладки панели */
  ui: { widgets: Map<string, PluginUiBlock>; sections: Map<string, PluginUiBlock>; menuItems: Map<string, PluginMenuItem>; tabs: Map<string, PluginUiBlock> }
  /** что плагин зарегистрировал в ядре: снимается при деактивации */
  activation?: AbortController
  extras: { animations: Set<string>; moods: Set<string>; abilities: Set<string> }
}

interface PluginStateFile {
  version: 1
  entries: Record<string, { enabled: boolean; settings: Record<string, PluginValue>; source: 'builtin' | 'catalog' | 'file'; installedAt: number; updatedAt: number }>
  removed: Record<string, { settings: Record<string, PluginValue>; ts: number }>
}

/* ---------------------------------- состояние ---------------------------------- */

const plugins: Map<string, PluginInstance> = new Map()
const builtins: Map<string, BuiltinPlugin> = new Map()
const localCatalog = new Map<string, CatalogEntry>()
let remoteCatalog = new Map<string, CatalogEntry>()
let refreshGeneration = 0
const reservedToolNames = new Set<string>()

let adapters: PluginHostAdapters | null = null
let busy: { id: string; op: PluginOp } | null = null
let remoteError = ''
let remoteUrl = ''
let onViewChange: ((view: PluginsView) => void) | null = null
let remoteTimer: NodeJS.Timeout | null = null

function debug(...args: unknown[]): void {
  // stderr, а не stdout: у GUI-приложения stdout часто не подключён к консоли/логу
  if (process.env['DEEPE_DEBUG_PLUGINS']) console.error('[plugins]', ...args)
}

function pluginsDir(): string {
  return join(app.getPath('userData'), 'plugins')
}

function statePath(): string {
  return join(pluginsDir(), 'state.json')
}

let state: PluginStateFile = { version: 1, entries: {}, removed: {} }

async function loadState(): Promise<void> {
  try {
    const raw = await fs.readFile(statePath(), 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as Partial<PluginStateFile>
    if (!parsed || parsed.version !== 1 || !parsed.entries || Array.isArray(parsed.entries) || typeof parsed.entries !== 'object') throw new Error('Повреждён файл состояния плагинов')
    if (parsed && parsed.entries && typeof parsed.entries === 'object') state.entries = parsed.entries as PluginStateFile['entries']
    if (parsed && parsed.removed && typeof parsed.removed === 'object') state.removed = parsed.removed as PluginStateFile['removed']
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

let stateGeneration = 0
let stateWrites = Promise.resolve()
function saveState(): Promise<void> {
  const generation = ++stateGeneration
  stateWrites = stateWrites.then(async () => {
    if (generation !== stateGeneration) return
    const snapshot = JSON.stringify(state, null, 2)
    const file = statePath()
    await fs.mkdir(pluginsDir(), { recursive: true })
    await fs.writeFile(file + '.tmp', snapshot, 'utf8')
    await fs.rename(file + '.tmp', file)
  }).catch(err => console.error('[plugins] cannot write state', err))
  return stateWrites
}

function persistEntry(id: string): void {
  const p = plugins.get(id)
  if (!p) return
  state.entries[id] = {
    enabled: p.enabled,
    settings: { ...p.settings },
    source: p.source,
    installedAt: p.installedAt,
    updatedAt: p.updatedAt
  }
  void saveState()
}

/* ------------------------------ значения настроек ------------------------------ */

function coercePluginValue(def: PluginFieldDef, raw: unknown): PluginValue {
  switch (def.type) {
    case 'number':
    case 'range': {
      let n = typeof raw === 'number' ? raw : Number(String(raw).replace(',', '.'))
      if (!Number.isFinite(n)) n = Number(def.default)
      if (typeof def.min === 'number') n = Math.max(def.min, n)
      if (typeof def.max === 'number') n = Math.min(def.max, n)
      return n
    }
    case 'boolean':
      return Boolean(raw)
    case 'color': {
      const s = String(raw ?? '')
      return /^#[0-9a-fA-F]{6}$/.test(s) ? s : String(def.default)
    }
    case 'select': {
      const s = String(raw ?? '')
      return def.options?.some((o) => o.value === s) ? s : String(def.default)
    }
    default: {
      const s = String(raw ?? '')
      return s.length > 20000 ? s.slice(0, 20000) : s
    }
  }
}

function defaultsFromSchema(schema: PluginFieldDef[] | undefined): Record<string, PluginValue> {
  const out: Record<string, PluginValue> = {}
  for (const f of schema ?? []) out[f.key] = coercePluginValue(f, f.default)
  return out
}

/** Значения настроек: сохранённые, дополненные умолчаниями схемы. */
function pluginValues(p: PluginInstance): Record<string, PluginValue> {
  const values: Record<string, PluginValue> = {}
  for (const field of p.manifest.settings ?? []) {
    values[field.key] = coercePluginValue(field, p.settings[field.key] ?? field.default)
  }
  return values
}

/* ---------------------------------- проверки ---------------------------------- */

function validPluginId(id: string): boolean {
  return PLUGIN_ID_RE.test(id) && !id.endsWith('.') && !Object.hasOwn(Object.prototype, id) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|^state\.json(?:\.tmp)?$/i.test(id)
}

function validateManifest(m: Partial<PluginManifest> | null | undefined): string | null {
  if (!m || typeof m !== 'object') return 'нет manifest.json'
  if (m.api !== 1) return `неподдерживаемый api плагина: ${String(m.api)} (нужен 1)`
  if (typeof m.id !== 'string' || !PLUGIN_ID_RE.test(m.id)) return 'неверный id плагина (латиница, цифры, точка, дефис)'
  if (typeof m.name !== 'string' || !m.name.trim()) return 'нет имени'
  if (typeof m.version !== 'string' || !/^[0-9][a-z0-9.+-]*$/i.test(m.version)) return 'нет версии'
  if (m.minApp && compareVersions(app.getVersion(), String(m.minApp)) < 0) {
    return `нужна Deepe ${m.minApp} (установлена ${app.getVersion()})`
  }
  if (m.main !== undefined && (typeof m.main !== 'string' || !m.main || /[:*?\x22<>|]/.test(m.main) || m.main.includes('..') || m.main.includes('/') || m.main.includes('\\'))) return 'main должен быть именем файла в папке плагина'
  if (!validPluginId(m.id)) return 'id зарезервирован Windows или менеджером плагинов'
  if (m.settings !== undefined && !Array.isArray(m.settings)) return 'settings должен быть массивом'
  const keys = new Set<string>()
  for (const f of m.settings ?? []) {
    if (!f || typeof f.key !== 'string' || !f.key) return 'у настройки нет key'
    if (keys.has(f.key) || Object.hasOwn(Object.prototype, f.key)) return 'Недопустимый или повторяющийся ключ настройки'
    keys.add(f.key)
    if (f.type === 'select' && (!Array.isArray(f.options) || !f.options.every(o => o && typeof o.value === 'string' && typeof o.label === 'string'))) return 'Неверные варианты выбора'
    if (typeof f.label !== 'string') return `у настройки ${f.key} нет подписи`
    if (!['text', 'textarea', 'password', 'number', 'range', 'boolean', 'select', 'color'].includes(f.type)) {
      return `у настройки ${f.key} неверный тип`
    }
  }
  return null
}

/* ---------------------------------- загрузка ---------------------------------- */

async function readManifest(dir: string): Promise<PluginManifest | null> {
  try {
    const parsed = JSON.parse((await fs.readFile(join(dir, 'manifest.json'), 'utf8')).replace(/^\uFEFF/, '')) as Partial<PluginManifest>
    const err = validateManifest(parsed)
    if (err) return null
    return parsed as PluginManifest
  } catch {
    return null
  }
}

async function instantiate(p: PluginInstance): Promise<void> {
  const activation = new AbortController()
  p.activation = activation
  const host = makeHost(p, activation.signal)
  try {
    if (p.builtin) {
      const builtin = builtins.get(p.manifest.id)
      if (!builtin) throw new Error('встроенный плагин не зарегистрирован')
      p.lifecycle = await maybeLifecycle(await builtin.factory(host), host)
    } else if (p.dir) {
      const entry = join(p.dir, p.manifest.main ?? 'index.js')
      if (!existsSync(entry)) throw new Error(`нет файла ${p.manifest.main ?? 'index.js'}`)
      const req = createRequire(entry)
      const prefix = resolve(p.dir) + sep
      for (const file of Object.keys(req.cache)) {
        if (file.startsWith(prefix) && !file.endsWith('.node')) delete req.cache[file]
      }
      p.lifecycle = await maybeLifecycle(req(entry) as unknown, host)
    }
    p.loaded = true
    p.error = ''
    debug('плагин загружен', p.manifest.id, p.manifest.version)
  } catch (err) {
    activation.abort()
    p.error = err instanceof Error ? err.message : String(err)
    console.error(`[plugins] ${p.manifest.id}: не загрузился:`, err)
    unregisterAll(p)
    p.loaded = false
    p.lifecycle = null
    throw err
  }
}

async function maybeLifecycle(exported: unknown, host: PluginHost): Promise<{ deactivate?: () => void | Promise<void> } | null> {
  if (typeof exported === 'function') {
    const result = await Promise.resolve((exported as (host: PluginHost) => unknown)(host))
    if (result && typeof result === 'object') return result as { deactivate?: () => void | Promise<void> }
    return null
  }
  if (exported && typeof exported === 'object') return exported as { deactivate?: () => void | Promise<void> }
  return null
}

async function deactivate(p: PluginInstance): Promise<void> {
  if (!p.loaded) return
  p.loaded = false
  p.activation?.abort()
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([Promise.resolve(p.lifecycle?.deactivate?.()), new Promise((r) => { timer = setTimeout(r, 3000) })])
  } catch (err) {
    console.error(`[plugins] ${p.manifest.id}: deactivate failed`, err)
  } finally {
    clearTimeout(timer)
  }
  unregisterAll(p)
  p.lifecycle = null
  p.loaded = false
}

function releaseTurn(p: PluginInstance): void {
  if (turnOwner !== p) return
  turnOwner = null
  adapters?.setUserInterceptor?.(null)
  adapters?.turnDelegate?.(false)
}

function unregisterAll(p: PluginInstance): void {
  releaseTurn(p)
  for (const name of [...p.tools.keys()]) {
    p.tools.delete(name)
    debug('инструмент плагина снят', name)
  }
  p.handlers.clear()
  p.ui.widgets.clear()
  p.ui.sections.clear()
  p.ui.menuItems.clear()
  p.ui.tabs.clear()
  // дополнение системного промпта снимается вместе с плагином
  try {
    adapters?.removeSystemExtension?.(`plugin:${p.manifest.id}`)
  } catch (err) {
    console.error('[plugins] removeSystemExtension failed', err)
  }
  // анимации, эмоции и действия — тоже снимаются
  for (const name of [...p.extras.animations]) {
    try {
      adapters?.chibiAnimRemove?.(name)
    } catch {
      /* ignore */
    }
  }
  p.extras.animations.clear()
  for (const name of [...p.extras.moods]) {
    try {
      adapters?.moodUnregister?.(name)
    } catch {
      /* ignore */
    }
  }
  p.extras.moods.clear()
  for (const name of [...p.extras.abilities]) {
    try {
      adapters?.abilityUnregister?.(name)
    } catch {
      /* ignore */
    }
  }
  p.extras.abilities.clear()
}

/* ---------------------------------- хост API ---------------------------------- */

/** Плагин, владеющий перехватом хода чата («Погружение»): один на всё приложение. */
let turnOwner: PluginInstance | null = null

function makeHost(p: PluginInstance, signal: AbortSignal): PluginHost {
  return {
    appVersion: app.getVersion(),
    id: p.manifest.id,
    signal,
    log: (...args: unknown[]) => console.log(`[plugin:${p.manifest.id}]`, ...args),
    settings: {
      get: <T extends PluginValue>(key: string): T => pluginValues(p)[key] as T,
      set: (key: string, value: PluginValue) => setPluginSetting(p.manifest.id, key, value),
      all: () => pluginValues(p),
      reset: () => resetPluginSettings(p.manifest.id)
    },
    tools: {
      register: (spec, run) => { if (!signal.aborted) registerPluginTool(p, spec, run) },
      unregister: (name) => {
        p.tools.delete(String(name))
        notifyViewChange()
      }
    },
    events: {
      on: (event, handler) => {
        if (!p.handlers.has(event)) p.handlers.set(event, new Set())
        p.handlers.get(event)!.add(handler)
      },
      off: (event, handler) => {
        p.handlers.get(event)?.delete(handler)
      }
    },
    chat: {
      canAsk: () => !signal.aborted && (adapters?.canAsk() ?? false),
      send: (text) => !signal.aborted && (adapters?.send(String(text)) ?? false),
      recent: (n) => (adapters?.chatRecent ? adapters.chatRecent(Math.max(1, Math.round(n))) : []),
      intercept: (handler) => {
        if (signal.aborted || (turnOwner && turnOwner !== p)) return false
        releaseTurn(p)
        turnOwner = p
        adapters?.setUserInterceptor?.(async (ctx) => {
          try {
            const abort = AbortSignal.any([signal, ctx.signal])
            if (abort.aborted) return null
            let cancel!: () => void
            const stopped = new Promise<null>(resolve => { cancel = () => resolve(null) })
            abort.addEventListener('abort', cancel, { once: true })
            try {
              return await Promise.race([handler({ sessionId: ctx.sessionId, text: ctx.text, attachment: ctx.attachment as { mime: string; data: Buffer } | null, signal: abort }), stopped])
            } finally {
              abort.removeEventListener('abort', cancel)
            }
          } catch (err) {
            console.error(`[plugins] ${p.manifest.id}: перехватчик упал`, err)
            return null
          }
        })
        return true
      },
      releaseIntercept: () => {
        releaseTurn(p)
      }
    },
    core: {
      runTool: async (name, args) => {
        if (!adapters?.runTool) return 'Инструменты из плагина недоступны в этой сборке.'
        try {
          return String(await adapters.runTool(String(name), args ?? {}))
        } catch (err) {
          return `Инструмент ${String(name)} не выполнился: ${err instanceof Error ? err.message : String(err)}`
        }
      }
    },
    app: {
      getSetting: (key) => adapters?.getSetting(String(key)),
      setSetting: (key, value) => adapters?.setSetting(String(key), value),
      getStoredSetting: (key) => adapters?.getStoredSetting?.(String(key)),
      run: async (action, args) => {
        if (!adapters?.runAbility) return 'Способности приложения из плагина недоступны.'
        try {
          return String(await adapters.runAbility(String(action), args ?? {}))
        } catch (err) {
          return `Способность ${String(action)} не выполнилась: ${err instanceof Error ? err.message : String(err)}`
        }
      },
      register: (ability) => {
        const name = String(ability?.name ?? '').trim().toLowerCase()
        if (!name || !adapters?.abilityRegister) return false
        const tier: Tier = ability?.tier === 'free' || ability?.tier === 'guarded' ? ability.tier : 'confirm'
        const def: AbilityDef = {
          name,
          group: 'system',
          title: String(ability?.title ?? name),
          description: String(ability?.description ?? ''),
          tier,
          params: (ability?.params ?? []).map(String),
          phrases: []
        }
        const ok = adapters.abilityRegister({
          name: def.name,
          title: def.title,
          description: def.description,
          tier,
          params: def.params,
          phrases: []
        })
        if (ok) {
          setAbilityHandler(name, async (args: Args) => {
            try {
              return String(await Promise.resolve((ability as { run(args: Record<string, unknown>): string | Promise<string> }).run(args ?? {})))
            } catch (err) {
              return `Действие ${name} не выполнилось: ${err instanceof Error ? err.message : String(err)}`
            }
          })
          p.extras.abilities.add(name)
        }
        return ok
      },
      unregister: (name) => {
        const key = String(name).trim().toLowerCase()
        if (p.extras.abilities.delete(key)) adapters?.abilityUnregister?.(key)
      }
    },
    memory: {
      facts: (n) => (adapters?.memoryFacts ? adapters.memoryFacts(Math.max(1, Math.round(n))) : [])
    },
    context: {
      system: (text) => adapters?.addSystemExtension?.(`plugin:${p.manifest.id}`, String(text))
    },
    llm: {
      complete: async (opts) => (adapters?.llmComplete ? adapters.llmComplete(opts) : null)
    },
    screen: {
      capture: async () => (adapters ? adapters.capture() : null)
    },
    notify: (text) => {
      const body = String(text).slice(0, 200)
      try {
        if (Notification.isSupported()) new Notification({ title: `${p.manifest.name} (Deepe)`, body }).show()
        else console.log(`[plugin:${p.manifest.id}]`, body)
      } catch {
        console.log(`[plugin:${p.manifest.id}]`, body)
      }
    },
    windows: {
      focus: async (query) => (adapters?.windowFocus ? adapters.windowFocus(String(query)) : windowUnavailable('окна недоступны в этой сборке')),
      rect: async (query) => (adapters?.windowRect ? adapters.windowRect(String(query)) : windowUnavailable('окна недоступны в этой сборке')),
      elements: async (query, opts) => (adapters?.windowElements ? adapters.windowElements(String(query), Number(opts?.depth ?? 8), opts?.wake !== false) : { ok: false, error: 'окна недоступны в этой сборке', count: 0, elements: [] }),
      clickElement: async (query, kind, needle, opts) => (adapters?.windowClickElement ? adapters.windowClickElement(String(query), kind, String(needle), opts?.button === 'right' ? 'right' : 'left', opts?.force === true, opts?.wake !== false) : { ok: false, error: 'окна недоступны в этой сборке', text: 'окна недоступны в этой сборке' }),
      click: async (query, x, y, opts) => (adapters?.windowClick ? adapters.windowClick(String(query), Math.round(x), Math.round(y), opts?.button === 'right' ? 'right' : 'left', opts?.double ? 2 : 1, opts?.force === true) : { ok: false, error: 'окна недоступны в этой сборке', text: 'окна недоступны в этой сборке' }),
      foreground: () => (adapters?.windowForeground ? adapters.windowForeground() : null)
    },
    pilot: {
      active: () => adapters?.pilotActive?.() ?? false,
      ensure: async () => (adapters?.pilotEnsure ? adapters.pilotEnsure() : false)
    },
    input: {
      guard: (x, y) => adapters?.clickGuard?.(x, y) ?? null,
      remember: (x, y, changed) => adapters?.clickRemember?.(x, y, changed)
    },
    immersion: {
      arm: () => {
        if (signal.aborted || (turnOwner && turnOwner !== p)) return false
        releaseTurn(p)
        turnOwner = p
        adapters?.turnDelegate?.(true)
        return true
      },
      disarm: () => {
        releaseTurn(p)
      },
      config: () => (adapters?.immersionConfig ? adapters.immersionConfig() : { enabled: false, profiles: [] }),
      setEnabled: async (enabled) => (adapters?.immersionSetEnabled ? adapters.immersionSetEnabled(Boolean(enabled)) : { enabled: false, profiles: [] }),
      chatProfile: async () => (adapters?.immersionChatProfile ? adapters.immersionChatProfile() : ''),
      setChatProfile: async (profileId) => (adapters?.immersionSetChatProfile ? adapters.immersionSetChatProfile(String(profileId)) : ''),
      status: () => adapters?.immersionStatus?.() ?? null,
      statusText: () => adapters?.immersionStatusText?.() ?? '«Погружение» недоступно.',
      recover: () => adapters?.immersionRecover?.() ?? 0,
      plain: () => adapters?.immersionPlain?.() ?? { ok: false, error: 'недоступно' }
    },
    ui: {
      widget: (block) => {
        p.ui.widgets.set(String(block?.id ?? ''), {
          title: String(block?.title ?? ''),
          controls: new Map((block?.controls ?? []).map((c, i) => [`widgets:${block.id}:${i}`, c]))
        })
        notifyViewChange()
      },
      settingsSection: (block) => {
        p.ui.sections.set(String(block?.id ?? ''), {
          title: String(block?.title ?? ''),
          controls: new Map((block?.controls ?? []).map((c, i) => [`sections:${block.id}:${i}`, c]))
        })
        notifyViewChange()
      },
      menuItem: (item) => {
        p.ui.menuItems.set(String(item?.id ?? ''), { label: String(item?.label ?? ''), icon: item?.icon ? String(item.icon) : undefined, run: item?.run ?? (() => undefined) })
        notifyViewChange()
      },
      panelTab: (block) => {
        p.ui.tabs.set(String(block?.id ?? ''), {
          title: String(block?.title ?? ''),
          controls: new Map((block?.controls ?? []).map((c, i) => [`tabs:${block.id}:${i}`, c]))
        })
        notifyViewChange()
      },
      refresh: () => {
        adapters?.pluginsUiChanged?.()
        notifyViewChange()
      }
    },
    chibi: {
      mode: (name) => adapters?.chibiMode?.(String(name)),
      play: (names, seconds) => (adapters?.chibiShowcase ? adapters.chibiShowcase(Array.isArray(names) ? names.map(String) : [String(names)], Number(seconds) || 0) : 'Персонаж недоступен.'),
      addAnimation: (info) => {
        const name = String(info?.name ?? '').trim().toLowerCase()
        const ok = adapters?.chibiAnimAdd ? adapters.chibiAnimAdd({ name, kind: info?.kind ?? 'reaction', dur: Number(info?.dur) || undefined, ru: String(info?.ru ?? ''), css: info?.css ? String(info.css) : undefined }) : false
        if (ok) p.extras.animations.add(name)
        return ok
      },
      removeAnimation: (name) => {
        const key = String(name).trim().toLowerCase()
        if (p.extras.animations.delete(key)) adapters?.chibiAnimRemove?.(key)
      }
    },
    moods: {
      register: (mood) => {
        const ok = adapters?.moodRegister ? adapters.moodRegister({ name: String(mood?.name ?? '').trim().toLowerCase(), ru: String(mood?.ru ?? ''), reaction: String(mood?.reaction ?? '') }) : false
        if (ok) p.extras.moods.add(String(mood?.name ?? '').trim().toLowerCase())
        return ok
      },
      unregister: (name) => {
        const key = String(name).trim().toLowerCase()
        if (p.extras.moods.delete(key)) adapters?.moodUnregister?.(key)
      }
    }
  }
}

function windowUnavailable(message: string): PluginWindowResult {
  return { ok: false, name: '', error: message }
}

/* ------------------------------ декларативный интерфейс ------------------------------ */

function serializeControl(control: PluginUiControl): { kind: string; label: string; hint?: string; value: string | boolean; options?: Array<{ value: string; label: string }> } {
  const safe = <T>(fn: () => T): T | undefined => {
    try {
      return fn()
    } catch {
      return undefined
    }
  }
  switch (control.kind) {
    case 'toggle':
      return { kind: 'toggle', label: control.label, hint: control.hint, value: Boolean(safe(control.get)) }
    case 'select':
      return { kind: 'select', label: control.label, options: safe(control.options) ?? [], value: safe(control.get) ?? '' }
    case 'status':
      return { kind: 'status', label: control.label ?? '', value: String(safe(control.text) ?? '') }
    case 'button':
      return { kind: 'button', label: control.label, value: '' }
    case 'text':
      return { kind: 'text', label: control.label ?? '', value: String(safe(control.text) ?? '') }
  }
}

/** Весь интерфейс активных плагинов для рендера: значения раскрыты в главном процессе. */
export function pluginsUiView(): PluginUiView {
  const widgets: PluginUiView['widgets'] = []
  const sections: PluginUiView['sections'] = []
  const menuItems: PluginUiView['menuItems'] = []
  const tabs: PluginUiView['tabs'] = []
  for (const p of plugins.values()) {
    if (!p.enabled || !p.loaded) continue
    for (const [id, block] of p.ui.widgets) {
      widgets.push({ pluginId: p.manifest.id, pluginName: p.manifest.name, id, title: block.title, controls: [...block.controls].map(([cid, c]) => ({ ...serializeControl(c), id: cid })) })
    }
    for (const [id, block] of p.ui.sections) {
      sections.push({ pluginId: p.manifest.id, pluginName: p.manifest.name, id, title: block.title, controls: [...block.controls].map(([cid, c]) => ({ ...serializeControl(c), id: cid })) })
    }
    for (const [id, item] of p.ui.menuItems) {
      menuItems.push({ pluginId: p.manifest.id, id, label: item.label, icon: item.icon })
    }
    for (const [id, block] of p.ui.tabs) {
      tabs.push({ pluginId: p.manifest.id, pluginName: p.manifest.name, id, title: block.title, controls: [...block.controls].map(([cid, c]) => ({ ...serializeControl(c), id: cid })) })
    }
  }
  return { widgets, sections, menuItems, tabs }
}

/** Вызов контрола плагина из окна: set — значение, run — кнопка. */
export async function pluginUiCall(pluginId: string, controlId: string, op: 'set' | 'run', value?: PluginValue): Promise<{ ok: boolean; error?: string; value?: PluginValue }> {
  const p = plugins.get(String(pluginId))
  if (!p || !p.enabled || !p.loaded) return { ok: false, error: 'Плагин не активен' }
  for (const block of [...p.ui.widgets.values(), ...p.ui.sections.values(), ...p.ui.tabs.values()]) {
    const control = block.controls.get(String(controlId))
    if (!control) continue
    try {
      if (op === 'set') {
        if (control.kind === 'toggle') await Promise.resolve(control.set(Boolean(value)))
        else if (control.kind === 'select') await Promise.resolve(control.set(String(value ?? '')))
        else return { ok: false, error: 'У контрола нет значения' }
        adapters?.pluginsUiChanged?.()
        return { ok: true, value }
      }
      if (op === 'run' && control.kind === 'button') {
        const result = await Promise.resolve(control.run())
        adapters?.pluginsUiChanged?.()
        return { ok: true, value: typeof result === 'string' ? result : '' }
      }
      return { ok: false, error: 'Операция не подходит контролу' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  return { ok: false, error: 'Контрол не найден' }
}

/** Пункт меню Дипи от плагина. */
export async function pluginMenuRun(pluginId: string, id: string): Promise<{ ok: boolean; error?: string; value?: string }> {
  const p = plugins.get(String(pluginId))
  if (!p || !p.enabled || !p.loaded) return { ok: false, error: 'Плагин не активен' }
  const item = p.ui.menuItems.get(String(id))
  if (!item) return { ok: false, error: 'Пункт не найден' }
  try {
    const result = await Promise.resolve(item.run())
    return { ok: true, value: typeof result === 'string' ? result : '' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Пункты меню Дипи от плагинов: {id: «plugin:<pluginId>:<id>»}. */
export function pluginMenuEntries(): Array<{ id: string; label: string; icon?: string; run: () => void }> {
  const out: Array<{ id: string; label: string; icon?: string; run: () => void }> = []
  for (const p of plugins.values()) {
    if (!p.enabled || !p.loaded) continue
    for (const [id, item] of p.ui.menuItems) {
      out.push({ id: `plugin:${p.manifest.id}:${id}`, label: item.label, icon: item.icon, run: () => void pluginMenuRun(p.manifest.id, id) })
    }
  }
  return out
}

/* ------------------------------ инструменты модели ------------------------------ */

/** Зарезервировать имена инструментов ядра: плагин не может их переопределить. Вызывается из tools.ts. */
export function reserveToolNames(names: Iterable<string>): void {
  for (const n of names) reservedToolNames.add(n)
}

function registerPluginTool(p: PluginInstance, spec: PluginToolSpec, run: ToolHandler): void {
  const name = String(spec?.name ?? '')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || typeof run !== 'function' || reservedToolNames.has(name) || [...plugins.values()].some(other => other !== p && other.tools.has(name))) {
    console.error(`[plugins] ${p.manifest.id}: имя инструмента «${name}» занято или неверно`)
    return
  }
  p.tools.set(name, { spec, run })
  debug('инструмент плагина', p.manifest.id, name)
  notifyViewChange()
}

/** Инструменты активных плагинов — добавляются к TOOLS (src/main/tools.ts). */
export function pluginTools(): Array<{ name: string; description: string; parameters: Record<string, unknown>; dangerous?: boolean; controlsComputer?: boolean }> {
  const out: Array<{ name: string; description: string; parameters: Record<string, unknown>; dangerous?: boolean; controlsComputer?: boolean }> = []
  for (const p of plugins.values()) {
    if (!p.enabled || !p.loaded) continue
    for (const t of p.tools.values()) out.push({ name: t.spec.name, description: t.spec.description, parameters: t.spec.parameters, dangerous: t.spec.dangerous, controlsComputer: t.spec.controlsComputer })
  }
  return out
}

/** Инструменты плагинов с привязкой к плагину — для инструмента plugins (info). */
export function pluginToolCatalog(): Array<{ plugin: string; name: string; description: string; dangerous?: boolean; controlsComputer?: boolean }> {
  const out: Array<{ plugin: string; name: string; description: string; dangerous?: boolean; controlsComputer?: boolean }> = []
  for (const p of plugins.values()) {
    if (!p.enabled || !p.loaded) continue
    for (const t of p.tools.values()) out.push({ plugin: p.manifest.id, name: t.spec.name, description: t.spec.description, dangerous: t.spec.dangerous, controlsComputer: t.spec.controlsComputer })
  }
  return out
}

/** Выполнить инструмент плагина; null — такого инструмента у плагинов нет. */
export async function pluginRunTool(name: string, args: Record<string, unknown>): Promise<string | null> {
  for (const p of plugins.values()) {
    if (!p.enabled || !p.loaded) continue
    const t = p.tools.get(name)
    if (t) return String(await t.run(args) ?? '')
  }
  return null
}

/* ---------------------------------- события ---------------------------------- */

/** Событие приложения плагинам. Ошибки обработчиков не роняют приложение. */
export function emitPluginEvent(event: string, payload: unknown): void {
  for (const p of plugins.values()) {
    if (!p.enabled || !p.loaded) continue
    if (event === 'plugin:settings' && (payload as { id?: string } | null)?.id !== p.manifest.id) continue
    const set = p.handlers.get(event)
    if (!set) continue
    for (const handler of [...set]) {
      try {
        void Promise.resolve(handler(payload)).catch(err => console.error(`[plugins] ${p.manifest.id}: обработчик ${event} упал`, err))
      } catch (err) {
        console.error(`[plugins] ${p.manifest.id}: обработчик ${event} упал`, err)
      }
    }
  }
}

/* ---------------------------------- каталог ---------------------------------- */

function resourcesRoot(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath()
}

function localCatalogPath(): string {
  return join(resourcesRoot(), 'plugins', 'catalog.json')
}

function parseCatalog(raw: string, source: 'local' | 'remote'): Map<string, CatalogEntry> {
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''))
  if (!Array.isArray(data?.plugins)) throw new Error('В каталоге нет списка plugins')
  const result = new Map<string, CatalogEntry>()
  for (const e of data.plugins) {
    if (!e || typeof e.id !== 'string' || !validPluginId(e.id) || e.builtin || builtins.has(e.id) ||
        typeof e.name !== 'string' || !e.name.trim() || typeof e.version !== 'string' || !/^[0-9][a-z0-9.+-]*$/i.test(e.version) ||
        typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url) ||
        (e.sha256 !== undefined && typeof e.sha256 !== 'string')) continue
    result.set(e.id, { ...e, source })
  }
  return result
}

async function loadLocalCatalog(): Promise<void> {
  try {
    for (const [id, entry] of parseCatalog(await fs.readFile(localCatalogPath(), 'utf8'), 'local')) localCatalog.set(id, entry)
  } catch (err) { debug('локальный каталог недоступен:', err) }
}

async function fetchBytes(url: string, maxBytes: number, timeout: number): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  const reader = response.body.getReader()
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > maxBytes) throw new Error('Превышен допустимый размер загрузки')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function loadRemoteCatalog(): Promise<void> {
  const generation = ++refreshGeneration
  const url = String(adapters?.getSetting('plugins.catalogUrl') ?? '').trim()
  if (url !== remoteUrl) { remoteCatalog.clear(); remoteError = '' }
  remoteUrl = url
  try {
    if (url) {
      const data = parseCatalog((await fetchBytes(url, 2 * 1024 * 1024, 20000)).toString('utf8'), 'remote')
      if (generation !== refreshGeneration) return
      remoteCatalog = data
    }
    remoteError = ''
  } catch (err) {
    if (generation !== refreshGeneration) return
    remoteCatalog.clear()
    remoteError = err instanceof Error ? err.message : String(err)
  }
  notifyViewChange()
}

function refreshCatalog(): void {
  void loadRemoteCatalog()
}

/** Перечитать удалённый каталог и вернуть свежий список (IPC plugins:refresh). */
export async function refreshPluginCatalog(): Promise<PluginsView> {
  await loadRemoteCatalog()
  return pluginsView()
}

/** Каталог: встроенные + локальный + удалённый (удалённый побеждает по id). */
function catalogEntries(): CatalogEntry[] {
  const out: CatalogEntry[] = []
  for (const b of builtins.values()) {
    out.push({
      id: b.manifest.id,
      name: b.manifest.name,
      version: b.manifest.version,
      description: b.manifest.description,
      aiDescription: b.manifest.aiDescription || b.manifest.description,
      author: b.manifest.author,
      homepage: b.manifest.homepage,
      minApp: b.manifest.minApp,
      builtin: true,
      source: 'builtin'
    })
  }
  for (const entry of new Map([...localCatalog, ...remoteCatalog]).values()) out.push(entry)
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
}

/* ---------------------------------- представление ---------------------------------- */

function notifyViewChange(): void {
  onViewChange?.(pluginsView())
}

function toInfo(p: PluginInstance, entry?: CatalogEntry): InstalledPluginInfo {
  const latest = entry ? entry.version : null
  const values = pluginValues(p)
  const defaults = defaultsFromSchema(p.manifest.settings)
  const modified = Object.keys(defaults).some((k) => values[k] !== defaults[k])
  return {
    id: p.manifest.id,
    name: p.manifest.name,
    version: p.manifest.version,
    description: p.manifest.description ?? '',
    aiDescription: p.manifest.aiDescription || p.manifest.description || '',
    author: p.manifest.author ?? '',
    homepage: p.manifest.homepage ?? '',
    builtin: p.builtin,
    enabled: p.enabled,
    hasUpdate: Boolean(latest && compareVersions(latest, p.manifest.version) > 0),
    latestVersion: latest,
    error: p.error,
    settings: { schema: p.manifest.settings ?? [], values, modified },
    source: p.source,
    installedAt: p.installedAt,
    updatedAt: p.updatedAt,
    hasSettingsSection: p.loaded && p.ui.sections.size > 0,
    customSettings: p.manifest.customSettings ?? ''
  }
}

export function pluginsView(): PluginsView {
  const catalog = catalogEntries()
  const entries = new Map(catalog.map(entry => [entry.id, entry]))
  return {
    installed: [...plugins.values()].map(p => toInfo(p, entries.get(p.manifest.id))).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    catalog,
    busy,
    catalogUrl: remoteUrl,
    catalogError: remoteError,
    dir: pluginsDir()
  }
}

export function setPluginsChangeListener(fn: ((view: PluginsView) => void) | null): void {
  onViewChange = fn
}

/** Статусы операций с плагинами («выключен», «установлен»…): заметка в чат для модели и пользователя. */
let onNote: ((text: string) => void) | null = null

export function setPluginsNoteListener(fn: ((text: string) => void) | null): void {
  onNote = fn
}

/** Заметка о смене состояния плагина, если изменение шло не от модели (у неё есть текст результата инструмента). */
function statusNote(silent: boolean | undefined, text: string): void {
  if (!silent && onNote) onNote(text)
}

/* ---------------------------------- операции ---------------------------------- */

/** Одна операция за раз; параллельные отклоняются с понятной ошибкой. */
async function runOp(id: string, op: PluginOp, fn: () => Promise<void>): Promise<{ ok: boolean; error?: string }> {
  if (busy) return { ok: false, error: `Сейчас выполняется «${busy.op}» для «${busy.id}» — подождите` }
  busy = { id, op }
  notifyViewChange()
  try {
    await fn()
    debug('операция', op, id, '— ok')
    return { ok: true }
  } catch (err) {
    console.error(`[plugins] ${op} ${id}:`, err)
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    busy = null
    notifyViewChange()
  }
}

/** Скачать архив каталога, проверить sha256 (если задан). */
async function downloadZip(entry: CatalogEntry): Promise<Buffer> {
  if (!entry.url) throw new Error('у записи каталога нет адреса загрузки')
  if (!entry.sha256 || !/^[A-Za-z0-9+/]{43}=$/.test(entry.sha256)) throw new Error('Для установки из каталога нужен SHA-256 архива в base64')
  const buf = await fetchBytes(entry.url, MAX_ZIP_BYTES, 120000)
  const actual = createHash('sha256').update(buf).digest('base64')
  if (actual !== entry.sha256) throw new Error('контрольная сумма архива не совпала — установка отменена')
  return buf
}

/** Файлы zip в безопасный временный каталог и вернуть папку с manifest.json (снимая один уровень, если архив с корнем-папкой). */
async function zipToDir(zipPath: string): Promise<string> {
  const tmpRoot = join(pluginsDir(), '.tmp')
  await fs.rm(tmpRoot, { recursive: true, force: true })
  await fs.mkdir(tmpRoot, { recursive: true })
  await extractPluginArchive(zipPath, tmpRoot)
  // снять один уровень, если в архиве одна папка
  const entries = await fs.readdir(tmpRoot, { withFileTypes: true })
  if (entries.length === 1 && entries[0].isDirectory()) {
    const inner = join(tmpRoot, entries[0].name)
    if (existsSync(join(inner, 'manifest.json'))) return inner
  }
  if (existsSync(join(tmpRoot, 'manifest.json'))) return tmpRoot
  throw new Error('в архиве нет manifest.json в корне')
}

async function installDir(sourceDir: string, source: 'catalog' | 'file'): Promise<string> {
  const manifest = await readManifest(sourceDir)
  if (!manifest) throw new Error('в папке нет корректного manifest.json')
  const err = validateManifest(manifest)
  if (err) throw new Error(err)
  if (builtins.has(manifest.id)) throw new Error(`«${manifest.id}» — встроенный плагин, установить так нельзя`)
  const target = join(pluginsDir(), manifest.id)
  await fs.mkdir(pluginsDir(), { recursive: true })
  const previous = plugins.get(manifest.id)
  const stored = state.entries[manifest.id]
  const removed = state.removed[manifest.id]
  if ([...plugins.keys()].some(id => id !== manifest.id && id.toLowerCase() === manifest.id.toLowerCase())) {
    throw new Error('Уже есть плагин с тем же id в другом регистре')
  }
  const now = Date.now()
  const instance: PluginInstance = {
    manifest,
    dir: target,
    enabled: previous ? previous.enabled : (stored?.enabled ?? true),
    settings: { ...(previous?.settings ?? removed?.settings ?? stored?.settings) },
    source: previous ? previous.source : source,
    installedAt: previous ? previous.installedAt : (stored?.installedAt ?? now),
    updatedAt: now,
    builtin: false,
    error: '',
    loaded: false,
    lifecycle: null,
    tools: new Map(),
    handlers: new Map(),
    ui: { widgets: new Map(), sections: new Map(), menuItems: new Map(), tabs: new Map() },
    extras: { animations: new Set(), moods: new Set(), abilities: new Set() }
  }
  // Stage a complete copy before touching the running version (also works for in-place reload).
  const root = pluginsDir()
  const stage = await fs.mkdtemp(join(root, '.stage-'))
  const next = join(stage, 'next')
  const backup = join(root, '.rollback-' + manifest.id)
  let swapped = false
  let backedUp = false
  let stopped = false
  try {
    await fs.cp(sourceDir, next, {
      recursive: true,
      filter: async file => {
        const stat = await fs.lstat(file)
        if (!stat.isFile() && !stat.isDirectory()) throw new Error('Плагин должен содержать только обычные файлы и папки')
        return true
      }
    })
    if (!(await fs.stat(join(next, manifest.main ?? 'index.js'))).isFile()) throw new Error('Нет точки входа плагина')
    if (previous) { await deactivate(previous); stopped = true }
    if (existsSync(target)) {
      await fs.rename(target, backup)
      backedUp = true
    }
    await fs.rename(next, target)
    swapped = true
    plugins.set(manifest.id, instance)
    if (instance.enabled) await instantiate(instance)
    delete state.removed[manifest.id]
    persistEntry(manifest.id)
    await stateWrites
    if (backedUp) await fs.rm(backup, { recursive: true, force: true })
    return manifest.id
  } catch (err) {
    if (swapped) {
      await deactivate(instance)
      await fs.rm(target, { recursive: true, force: true })
    }
    if (backedUp) await fs.rename(backup, target)
    if (previous) {
      plugins.set(manifest.id, previous)
      if (stopped && previous.enabled) await instantiate(previous).catch(() => undefined)
      persistEntry(manifest.id)
    } else {
      plugins.delete(manifest.id)
      if (stored) state.entries[manifest.id] = stored
      else delete state.entries[manifest.id]
      if (removed) state.removed[manifest.id] = removed
      await saveState()
    }
    throw err
  } finally {
    await fs.rm(stage, { recursive: true, force: true }).catch(err => debug('очистка временной папки:', err))
  }
}

async function installCatalogPackage(entry: CatalogEntry): Promise<void> {
  const local = localCatalog.get(entry.id)
  const packaged = join(resourcesRoot(), 'plugins', 'packages', entry.id + '-' + entry.version + '.zip')
  const zipPath = join(pluginsDir(), '.tmp-download.zip')
  const useLocal = local?.version === entry.version && local.sha256 && local.sha256 === entry.sha256 && existsSync(packaged)
  await fs.mkdir(pluginsDir(), { recursive: true })
  try {
    if (useLocal) {
      const buf = await fs.readFile(packaged)
      if (createHash('sha256').update(buf).digest('base64') !== entry.sha256) throw new Error('Контрольная сумма локального архива не совпала')
    } else {
      await fs.writeFile(zipPath, await downloadZip(entry))
    }
    const dir = await zipToDir(useLocal ? packaged : zipPath)
    const manifest = await readManifest(dir)
    if (manifest?.id !== entry.id || manifest?.version !== entry.version) throw new Error('ID или версия архива не совпадает с каталогом')
    await installDir(dir, 'catalog')
  } finally {
    await fs.rm(zipPath, { force: true })
    await fs.rm(join(pluginsDir(), '.tmp'), { recursive: true, force: true })
  }
}

export async function installFromCatalog(id: string, silent?: boolean): Promise<{ ok: boolean; error?: string }> {
  const entry = catalogEntries().find((c) => c.id === id)
  if (!entry) return { ok: false, error: 'Плагина нет в каталоге' }
  if (entry.builtin) {
    const builtin = builtins.get(id)
    if (!builtin) return { ok: false, error: 'Встроенный плагин недоступен' }
    return runOp(id, 'install', async () => {
      await installBuiltinInstance(builtin)
      statusNote(silent, `Установлен встроенный плагин «${entry.name}».`)
    })
  }
  return runOp(id, 'install', async () => {
    await installCatalogPackage(entry)
    statusNote(silent, `Установлен плагин «${entry.name}» v${entry.version}${toolsNote(plugins.get(id))}.`)
  })
}

export async function installFromPath(path: string): Promise<{ ok: boolean; error?: string }> {
  const stat = await fs.stat(path).catch(() => null)
  if (!stat) return { ok: false, error: 'Путь не найден' }
  if (stat.isDirectory()) {
    return runOp(basename(path), 'install', async () => {
      await installDir(path, 'file')
    })
  }
  if (!/\.zip$/i.test(path)) return { ok: false, error: 'Файл должен быть zip-архивом или папкой плагина' }
  return runOp(basename(path), 'install', async () => {
    try {
      const dir = await zipToDir(path)
      await installDir(dir, 'file')
    } finally {
      await fs.rm(join(pluginsDir(), '.tmp'), { recursive: true, force: true }).catch(() => undefined)
    }
  })
}

export async function updatePlugin(id: string): Promise<{ ok: boolean; error?: string }> {
  const p = plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (p.builtin) return { ok: false, error: 'Встроенные плагины обновляются вместе с Deepe' }
  const entry = catalogEntries().find((c) => c.id === id)
  if (!entry || !entry.url) return { ok: false, error: 'Обновления в каталоге нет' }
  if (compareVersions(entry.version, p.manifest.version) <= 0) return { ok: false, error: 'Установлена актуальная версия' }
  return runOp(id, 'update', () => installCatalogPackage(entry))
}

/** Инструменты плагина для заметки: «инструменты window_focus, window_click…». */
function toolsNote(p: PluginInstance | undefined): string {
  if (!p || p.tools.size === 0) return ''
  return `: инструменты ${[...p.tools.keys()].join(', ')}`
}

export async function uninstallPlugin(id: string, keepData: boolean, silent?: boolean): Promise<{ ok: boolean; error?: string }> {
  const p = plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (p.builtin) return { ok: false, error: 'Встроенный плагин удалить нельзя — его можно выключить' }
  const name = p.manifest.name
  return runOp(id, 'uninstall', async () => {
    await deactivate(p)
    if (p.dir && existsSync(p.dir)) await fs.rm(p.dir, { recursive: true, force: true })
    plugins.delete(id)
    delete state.entries[id]
    if (keepData) state.removed[id] = { settings: { ...p.settings }, ts: Date.now() }
    else delete state.removed[id]
    await saveState()
    statusNote(silent, `Плагин «${name}» удалён — его инструменты больше недоступны.`)
  })
}

export async function setPluginEnabled(id: string, enabled: boolean, silent?: boolean): Promise<{ ok: boolean; error?: string }> {
  const p = plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (!busy && p.enabled === enabled && (!enabled || p.loaded)) return { ok: true }
  return runOp(id, enabled ? 'enable' : 'disable', async () => {
    p.enabled = enabled
    persistEntry(id)
    const wasTools = [...p.tools.keys()]
    if (enabled) {
      try { await instantiate(p) }
      catch (err) { p.enabled = false; persistEntry(id); throw err }
    } else await deactivate(p)
    statusNote(
      silent,
      enabled
        ? `Плагин «${p.manifest.name}» включён${toolsNote(p)} — ${p.tools.size > 0 ? 'снова доступны' : 'готов к работе'}.`
        : `Плагин «${p.manifest.name}» выключен${wasTools.length > 0 ? `: инструменты ${wasTools.join(', ')} больше недоступны` : ''}.`
    )
  })
}

export function setPluginSetting(id: string, key: string, value: PluginValue): { ok: boolean; error?: string } {
  const p = plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  const def = p.manifest.settings?.find((f) => f.key === key)
  if (!def) return { ok: false, error: `Настройки «${key}» нет в схеме плагина` }
  p.settings[key] = coercePluginValue(def, value)
  persistEntry(id)
  emitPluginEvent('plugin:settings', { id: p.manifest.id, key, values: pluginValues(p) })
  notifyViewChange()
  return { ok: true }
}

export function resetPluginSettings(id: string): { ok: boolean; error?: string } {
  const p = plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  p.settings = {}
  persistEntry(id)
  emitPluginEvent('plugin:settings', { id: p.manifest.id, key: null, values: pluginValues(p) })
  notifyViewChange()
  return { ok: true }
}

export function openPluginFolder(id: string): { ok: boolean; error?: string } {
  const p = plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (!p.dir) return { ok: false, error: 'У встроенного плагина нет папки' }
  void shell.openPath(p.dir)
  return { ok: true }
}

export async function openPluginsRoot(): Promise<void> {
  await fs.mkdir(pluginsDir(), { recursive: true })
  await shell.openPath(pluginsDir())
}

/* ---------------------------------- встроенные ---------------------------------- */

/**
 * Зарегистрировать встроенный плагин (функция приложения, перенесённая в систему плагинов).
 * Вызывается до initPlugins; плагин сразу появляется в каталоге и списке установленных.
 */
export function registerBuiltinPlugin(manifest: PluginManifest, factory: (host: PluginHost) => unknown): void {
  builtins.set(manifest.id, { manifest: { ...manifest, builtin: true }, factory })
}

async function installBuiltinInstance(builtin: BuiltinPlugin): Promise<void> {
  const manifest = builtin.manifest
  const existing = plugins.get(manifest.id)
  if (existing) return
  const stored = state.entries[manifest.id]
  const restored = state.removed[manifest.id]?.settings
  delete state.removed[manifest.id]
  const now = Date.now()
  const instance: PluginInstance = {
    manifest,
    dir: null,
    enabled: stored?.enabled ?? true,
    settings: restored ?? stored?.settings ?? {},
    source: 'builtin',
    installedAt: stored?.installedAt ?? now,
    updatedAt: now,
    builtin: true,
    error: '',
    loaded: false,
    lifecycle: null,
    tools: new Map(),
    handlers: new Map(),
    ui: { widgets: new Map(), sections: new Map(), menuItems: new Map(), tabs: new Map() },
    extras: { animations: new Set(), moods: new Set(), abilities: new Set() }
  }
  plugins.set(manifest.id, instance)
  persistEntry(manifest.id)
  if (instance.enabled) await instantiate(instance)
}

/* ---------------------------------- инициализация ---------------------------------- */

/** Загрузить состояние, каталог и включённые плагины. Вызывается после загрузки настроек. */
export async function initPlugins(hostAdapters: PluginHostAdapters): Promise<void> {
  adapters = hostAdapters
  await loadState()
  await loadLocalCatalog()
  // внешние плагины из папки (установленные вручную или предыдущими версиями)
  await fs.mkdir(pluginsDir(), { recursive: true })
  // An interrupted swap keeps the last known working copy until activation commits.
  for (const entry of await fs.readdir(pluginsDir(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('.rollback-')) continue
    const id = entry.name.slice('.rollback-'.length)
    if (!validPluginId(id)) continue
    const target = join(pluginsDir(), id)
    await fs.rm(target, { recursive: true, force: true })
    await fs.rename(join(pluginsDir(), entry.name), target)
  }
  const dirs = await fs.readdir(pluginsDir(), { withFileTypes: true }).catch(() => [])
  for (const entry of dirs) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = join(pluginsDir(), entry.name)
    const manifest = await readManifest(dir)
    if (!manifest) {
      console.error('[plugins] папка без корректного manifest.json пропущена:', entry.name)
      continue
    }
    if (manifest.id !== entry.name || builtins.has(manifest.id)) continue
    const stored = state.entries[manifest.id]
    const instance: PluginInstance = {
      manifest,
      dir,
      enabled: stored?.enabled ?? true,
      settings: stored?.settings ?? {},
      source: stored?.source ?? 'file',
      installedAt: stored?.installedAt ?? Date.now(),
      updatedAt: stored?.updatedAt ?? Date.now(),
      builtin: false,
      error: '',
      loaded: false,
      lifecycle: null,
      tools: new Map(),
      handlers: new Map(),
      ui: { widgets: new Map(), sections: new Map(), menuItems: new Map(), tabs: new Map() },
      extras: { animations: new Set(), moods: new Set(), abilities: new Set() }
    }
    plugins.set(manifest.id, instance)
    persistEntry(manifest.id)
    if (instance.enabled) await instantiate(instance).catch(() => undefined)
  }
  // встроенные плагины
  for (const builtin of builtins.values()) await installBuiltinInstance(builtin)
  // удалённый каталог — в фоне, с повтором при недоступности
  refreshCatalog()
  if (!remoteTimer) remoteTimer = setInterval(refreshCatalog, 6 * 60 * 60 * 1000)
  notifyViewChange()
}

/** Остановить все плагины перед выходом. */
export async function stopPlugins(): Promise<void> {
  if (remoteTimer) clearInterval(remoteTimer)
  remoteTimer = null
  await Promise.all([...plugins.values()].map(deactivate))
  await stateWrites
}
