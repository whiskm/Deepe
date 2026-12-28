/**
 * Общее состояние системы плагинов: установленные плагины, адаптеры приложения и слушатели.
 * Менеджер (manager.ts), хост (host.ts) и песочница (sandbox.ts) работают с одним и тем же реестром.
 */
import type { JsonValue, PluginLifecycle, PluginPermission, RemoteFileRef, RemotePanelBundle, ToolRun, ToolSpec, UiControl } from '../../shared/plugin-api'
import type { PluginManifest, PluginTrust, PluginValue, PluginsView } from '../../shared/plugins'

/** Окно, результат или ошибка хелпера для плагинов: ядро отдаёт сырые данные, текст пишет плагин. */
export interface HelperWindow {
  missing?: boolean
  ok: boolean
  name: string
  rect?: [number, number, number, number]
  client?: [number, number, number, number]
  focused?: boolean
  reason?: string
}

export interface HelperElements {
  missing?: boolean
  ok: boolean
  reason?: string
  elements: Array<{ type: string; name: string; x: number; y: number; w: number; h: number; p?: string }>
  calib?: [number, number]
}

export interface HelperClick {
  missing?: boolean
  ok: boolean
  reason?: string
  message?: string
  changed?: boolean
  element?: string
  elementType?: string
  elementRect?: [number, number, number, number]
  invoked?: boolean
  method?: string
  point?: [number, number]
  /** drag: реакция у точки нажатия и сама точка на экране */
  changedFrom?: boolean
  from?: [number, number]
  /** описание доставки ввода, как у ui_click */
  summary: string
}

/** Возможности приложения, которые хост плагинов передаёт плагинам. Подключает main/index.ts. */
export interface PluginHostAdapters {
  canAsk(): boolean
  send(text: string): boolean
  capture(): Promise<{ data: Buffer; mime: string; width?: number; height?: number } | null>
  /** настройка приложения; trust local: только ключи, которые может менять Дипи, без секретов */
  getSetting(key: string, trust?: PluginTrust): PluginValue | undefined
  setSetting(key: string, value: PluginValue, trust?: PluginTrust): void
  getStoredSetting?(key: string): PluginValue | undefined
  memoryFacts?(n: number): string[]
  idleSeconds?(): number
  windowFocus?(query: string): Promise<HelperWindow>
  windowRect?(query: string): Promise<HelperWindow>
  windowElements?(query: string, depth: number, wake: boolean): Promise<HelperElements>
  windowClickElement?(query: string, kind: 'name' | 'type', needle: string, button: 'left' | 'right', force: boolean, wake: boolean): Promise<HelperClick>
  windowClick?(query: string, x: number, y: number, button: 'left' | 'right', count: number, force: boolean): Promise<HelperClick>
  windowDrag?(query: string, x1: number, y1: number, x2: number, y2: number, button: 'left' | 'right', force: boolean): Promise<HelperClick>
  pilotActive?(): boolean
  pilotEnsure?(): Promise<boolean>
  clickGuard?(x: number, y: number, force: boolean): string | null
  clickRemember?(x: number, y: number, changed: boolean | undefined): void
  chatRecent?(n: number): Array<{ role: string; text: string }>
  windowForeground?(): { title: string; fullscreen?: boolean } | null
  llmComplete?(opts: {
    system: string
    user: string
    image?: { data: string; mime: string }
    model?: string
    maxTokens?: number
    temperature?: number
    thinking?: boolean
    label?: string
    kind?: 'chat' | 'vision'
  }): Promise<string | null>
  turnDelegate?(armed: boolean): void
  immersionConfig?(): { enabled: boolean; profiles: Array<{ id: string; name: string }> }
  immersionSetEnabled?(enabled: boolean): Promise<{ enabled: boolean; profiles: Array<{ id: string; name: string }> }>
  immersionRecover?(): number
  /** Настройки плагина сброшены к значениям по умолчанию: движок плагина (например, профили «Погружения») тоже возвращается к исходным. */
  pluginSettingsReset?(id: string): void
  /** «Расширенные возможности»: движок в приложении, включает только официальный плагин */
  extendedArm?(settings: Record<string, string | number | boolean>): boolean
  extendedDisarm?(): void
  extendedConfigure?(settings: Record<string, string | number | boolean>): void
  setUserInterceptor?(next: ((ctx: { sessionId: string; text: string; attachment: unknown; signal: AbortSignal }) => Promise<string | null>) | null): void
  addSystemExtension?(id: string, text: string): void
  removeSystemExtension?(id: string): void
  runTool?(name: string, args: Record<string, unknown>): Promise<string>
  runAbility?(action: string, args: Record<string, unknown>): Promise<string>
  /** интерфейс плагинов изменился: окна перерисуют блоки */
  pluginsUiChanged?(): void
  /** сообщение HTML-окнам плагина */
  pluginsViewMessage?(pluginId: string, view: string | null, message: JsonValue): void
  /** отдельное окно для HTML-окна плагина со слотом window */
  pluginWindowOpen?(view: { pluginId: string; viewId: string; title: string }, options: { width: number; height: number; onTop: boolean }): boolean
  /** закрыть окна плагина: одно (viewId) или все (null) */
  pluginWindowClose?(pluginId: string, viewId: string | null): void
  chibiMode?(mode: string): void
  chibiShowcase?(names: string[], seconds: number): string
  chibiAnimAdd?(info: { name: string; kind: 'reaction' | 'loop' | 'effect'; dur?: number; ru: string; css?: string }): boolean
  chibiAnimRemove?(name: string): void
  moodRegister?(mood: { name: string; ru: string; reaction: string }): boolean
  moodUnregister?(name: string): void
  abilityRegister?(def: { name: string; title: string; description: string; tier?: string; params?: string[]; phrases?: Array<{ re: string; args?: (m: string[]) => Record<string, unknown> }> }): boolean
  abilityUnregister?(name: string): void
  /** плагины включились или выключились: скины, вкладки и меню пересобираются */
  pluginsChanged?(): void
  /** вызов канала панели с телефона (apiRoutes.callRoute): via это id плагина-посредника */
  remoteCall?(channel: string, args: unknown[], device: { id: string; name: string }, via: string): Promise<unknown>
  remoteBundle?(): Promise<RemotePanelBundle>
  remoteFilePath?(ref: RemoteFileRef): Promise<string | null>
  remoteInbox?(): Promise<string>
  /** пути только из папки входящих; ответ: что не прикрепилось */
  remoteAttach?(paths: string[]): Promise<string[]>
}

export interface PluginMenuItem {
  label: string
  icon?: string
  run(): void | string | Promise<void | string>
}

export interface PluginUiBlock {
  title: string
  controls: Map<string, UiControl>
}

export type EventHandler = (payload: unknown) => void | Promise<void>

/** Запущенный в песочнице плагин (sandbox.ts). */
export interface SandboxHandle {
  stop(): Promise<void>
  /** вызвать lifecycle.deactivate внутри песочницы */
  deactivate(): Promise<void>
}

export interface PluginInstance {
  manifest: PluginManifest
  dir: string | null
  enabled: boolean
  settings: Record<string, PluginValue>
  source: 'builtin' | 'catalog' | 'file'
  trust: PluginTrust
  /** выданные разрешения */
  granted: Set<PluginPermission>
  installedAt: number
  updatedAt: number
  builtin: boolean
  error: string
  loaded: boolean
  lifecycle: PluginLifecycle | null
  sandbox: SandboxHandle | null
  activation?: AbortController
  tools: Map<string, { spec: ToolSpec; run: ToolRun }>
  handlers: Map<string, Set<EventHandler>>
  /** обработчики вызовов из HTML-окон (host.ui.handle) */
  viewHandlers: Map<string, (data: JsonValue, view: string) => JsonValue | void | Promise<JsonValue | void>>
  ui: { widgets: Map<string, PluginUiBlock>; sections: Map<string, PluginUiBlock>; menuItems: Map<string, PluginMenuItem>; tabs: Map<string, PluginUiBlock> }
  extras: { animations: Set<string>; moods: Set<string>; abilities: Set<string> }
  /** слушатели событий окон панели (host.remote.onEvent) */
  remoteHandlers: Set<RemoteEventHandler>
}

export type RemoteEventHandler = (channel: string, args: JsonValue[]) => void

export const registry = {
  plugins: new Map<string, PluginInstance>(),
  adapters: null as PluginHostAdapters | null,
  /** плагин, владеющий перехватом хода чата: один на приложение */
  turnOwner: null as PluginInstance | null,
  /** плагин, включивший движок «Расширенных возможностей» */
  extendedOwner: null as PluginInstance | null,
  reservedToolNames: new Set<string>(),
  onViewChange: null as ((view: PluginsView) => void) | null,
  /** пересчитать представление (подключает manager.ts, чтобы хост не зависел от менеджера) */
  view: null as (() => PluginsView) | null
}

export function debug(...args: unknown[]): void {
  // stderr: у GUI-приложения stdout часто не подключён к консоли
  if (process.env['DEEPE_DEBUG_PLUGINS']) console.error('[plugins]', ...args)
}

export function notifyViewChange(): void {
  if (registry.view && registry.onViewChange) registry.onViewChange(registry.view())
}

export function newInstance(manifest: PluginManifest, init: Pick<PluginInstance, 'dir' | 'enabled' | 'settings' | 'source' | 'trust' | 'granted' | 'installedAt' | 'updatedAt' | 'builtin'>): PluginInstance {
  return {
    manifest,
    ...init,
    error: '',
    loaded: false,
    lifecycle: null,
    sandbox: null,
    tools: new Map(),
    handlers: new Map(),
    viewHandlers: new Map(),
    ui: { widgets: new Map(), sections: new Map(), menuItems: new Map(), tabs: new Map() },
    extras: { animations: new Set(), moods: new Set(), abilities: new Set() },
    remoteHandlers: new Set()
  }
}

/** Плагин работает и показывает свой вклад. */
export function isActive(p: PluginInstance): boolean {
  return p.enabled && p.loaded
}
