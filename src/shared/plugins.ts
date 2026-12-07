/**
 * Плагины Deepe (shared-типы).
 *
 * Плагин: папка `plugins/<id>/` в userData с `manifest.json` и, если нужен код, CommonJS-модулем
 * `index.js`. Официальные плагины (из каталога Deepe) работают в главном процессе. Локальные
 * (из файла или чужого каталога) работают в изолированном окне без Node и получают только
 * разрешения, которые выдал пользователь. API хоста: src/shared/plugin-api.ts.
 *
 * Всё управление — через IPC `plugins:*` (src/preload/index.ts, src/main/index.ts).
 */
import type { JsonValue, PluginContributes, PluginPermission, PluginViewSlot, PermissionRisk } from './plugin-api'

/** Типы полей настроек плагина (подмножество полей приложения). */
export type PluginFieldType = 'text' | 'textarea' | 'password' | 'number' | 'range' | 'boolean' | 'select' | 'color'

export type PluginValue = string | number | boolean

export interface PluginFieldDef {
  key: string
  label: string
  type: PluginFieldType
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: Array<{ value: string; label: string }>
  help?: string
  placeholder?: string
  /** служебное поле: не показывается в диалоге настроек (миграции, внутренние флаги) */
  hidden?: boolean
  default: PluginValue
}

/** Интерфейс плагина для рендера: значения и списки уже раскрыты в главном процессе. */
export interface PluginUiView {
  widgets: Array<{
    pluginId: string
    pluginName: string
    id: string
    title: string
    controls: Array<{ id: string; kind: string; label: string; hint?: string; value: string | boolean; options?: Array<{ value: string; label: string }> }>
  }>
  sections: Array<{
    pluginId: string
    pluginName: string
    id: string
    title: string
    controls: Array<{ id: string; kind: string; label: string; hint?: string; value: string | boolean; options?: Array<{ value: string; label: string }> }>
  }>
  menuItems: Array<{ pluginId: string; id: string; label: string; icon?: string }>
  /** вкладки панели от плагинов (host.ui.panelTab) */
  tabs: Array<{
    pluginId: string
    pluginName: string
    id: string
    title: string
    controls: Array<{ id: string; kind: string; label: string; hint?: string; value: string | boolean; options?: Array<{ value: string; label: string }> }>
  }>
  /** HTML-окна плагинов (manifest.contributes.views) */
  views: PluginViewInfo[]
}

export interface PluginViewInfo {
  pluginId: string
  pluginName: string
  id: string
  title: string
  slot: PluginViewSlot
  /** deepe-plugin://<id>/<html> */
  url: string
  height: number
}

/** Сообщения между HTML-окном плагина и окном Deepe (postMessage). */
export type PluginViewToHost =
  | { deepe: 'call'; seq: number; method: string; data: JsonValue }
  | { deepe: 'height'; height: number }
  | { deepe: 'ready' }

export type PluginViewFromHost =
  | { deepe: 'reply'; seq: number; ok: boolean; data?: JsonValue; error?: string }
  | { deepe: 'message'; data: JsonValue }
  | { deepe: 'theme'; mode: 'dark' | 'light'; vars: Record<string, string> }
  | { deepe: 'init'; plugin: string; view: string; slot: PluginViewSlot }

/** Манифест плагина: `manifest.json` в корне папки плагина. */
export interface PluginManifest {
  /** версия API хоста: 2. Плагины api 1 загружаются только официальные, до обновления из каталога */
  api: 1 | 2
  /** уникальный id: строчные буквы, цифры, точка, дефис, подчёркивание */
  id: string
  name: string
  /** semver, например 1.2.0 */
  version: string
  description?: string
  /**
   * Подробное описание для Дипи: что плагин делает, когда и как пользоваться его инструментами.
   * Показывается инструментом plugins (list/catalog/info). Если нет — берётся description.
   */
  aiDescription?: string
  author?: string
  homepage?: string
  /** минимальная версия Deepe; пустая — любая */
  minApp?: string
  /** файл точки входа относительно папки плагина; по умолчанию index.js, если он есть. Без кода: только contributes */
  main?: string
  /** что плагин просит: см. PERMISSIONS в src/shared/plugin-api.ts */
  permissions?: PluginPermission[]
  /** HTML-окна, скины, анимации и эмоции без кода */
  contributes?: PluginContributes
  /** встроенный плагин: поставляется с приложением, не удаляется (только выключается) */
  builtin?: boolean
  /** настройки плагина; без массива настройки не нужны */
  settings?: PluginFieldDef[]
  /**
   * Встроенный расширенный редактор настроек плагина (для настроек сложнее полей манифеста —
   * например «Погружение» с профилями и лимитами). Рендер живёт в приложении, но показывается
   * только на карточке этого плагина. Сейчас поддерживается: "immersion".
   */
  customSettings?: string
}

export type PluginOp = 'install' | 'update' | 'uninstall' | 'enable' | 'disable' | 'refresh'

/** Запись каталога: откуда ставить и обновлять плагин. */
export interface CatalogEntry {
  id: string
  name: string
  version: string
  description?: string
  /** подробное описание для Дипи (как в манифесте) */
  aiDescription?: string
  author?: string
  homepage?: string
  /** прямой адрес zip-архива */
  url?: string
  /** sha256 архива, base64 — проверяется перед распаковкой */
  sha256?: string
  /** минимальная версия Deepe для этой версии плагина */
  minApp?: string
  /** заполняет менеджер: minApp, если установленная Deepe старее (установка и обновление недоступны) */
  needsApp?: string
  /** встроенный плагин: «переустановить» восстанавливает версию из приложения */
  builtin?: boolean
  /** откуда запись: локальный каталог приложения, удалённый или встроенный */
  source: 'builtin' | 'local' | 'remote'
  /** каким плагин станет после установки */
  trust?: PluginTrust
  /** разрешения из манифеста: показываются до установки */
  permissions?: PluginPermission[]
}

export interface PluginSettingsBundle {
  schema: PluginFieldDef[]
  values: Record<string, PluginValue>
  /** true — значения отличаются от умолчаний */
  modified: boolean
}

export interface InstalledPluginInfo {
  id: string
  name: string
  version: string
  description: string
  /** подробное описание для Дипи (манифест aiDescription, иначе description) */
  aiDescription: string
  author: string
  homepage: string
  builtin: boolean
  enabled: boolean
  /** в каталоге есть более новая версия */
  hasUpdate: boolean
  latestVersion: string | null
  /** обновлению нужна более новая Deepe: её версия, иначе null */
  updateNeedsApp: string | null
  /** ошибка загрузки плагина (напр. несовместимый api) */
  error: string
  settings: PluginSettingsBundle
  source: 'builtin' | 'catalog' | 'file'
  installedAt: number
  updatedAt: number
  /** встроенный расширенный редактор настроек (см. PluginManifest.customSettings) */
  hasSettingsSection: boolean
  customSettings: string
  /** official: из каталога Deepe, работает в главном процессе; local: в песочнице */
  trust: PluginTrust
  /** запрошенные разрешения и выданы ли они */
  permissions: Array<{ id: PluginPermission; label: string; detail: string; risk: PermissionRisk; granted: boolean; officialOnly: boolean }>
  /** HTML-окна плагина */
  views: Array<{ id: string; title: string; slot: PluginViewSlot }>
  /** скины персонажа */
  skins: Array<{ id: string; name: string }>
}

export type PluginTrust = 'official' | 'local'

/** Скин персонажа от включённого плагина. value: значение настройки character.skin. */
export interface SkinOption {
  value: string
  name: string
  pluginName: string
  /** адрес папки скина: deepe-plugin://<id>/<path>/ */
  base: string
  preview: string | null
}

/** Плагин из файла перед установкой: что он просит. Установка завершается plugins:installStaged. */
export interface StagedPlugin {
  token: string
  id: string
  name: string
  version: string
  description: string
  author: string
  /** уже установлен: установка обновит его */
  replaces: string | null
  permissions: InstalledPluginInfo['permissions']
  hasCode: boolean
}

export interface PluginsView {
  installed: InstalledPluginInfo[]
  catalog: CatalogEntry[]
  /** идёт операция над плагином */
  busy: { id: string; op: PluginOp } | null
  /** адрес удалённого каталога (пустая строка — только локальный) */
  catalogUrl: string
  /** ошибка обновления каталога */
  catalogError: string
  /** папка плагинов (для справки) */
  dir: string
  /** адрес каталога: официальный каталог Deepe: его плагины ставятся как официальные */
  catalogOfficial: boolean
  /** скины включённых плагинов */
  skins: SkinOption[]
}

/** Официальный каталог Deepe: плагины из него работают с полными правами в главном процессе. */
export const OFFICIAL_CATALOG_URL = 'https://raw.githubusercontent.com/whiskm/deepe/main/plugins/catalog.json'

export interface PluginOpResult {
  ok: boolean
  error?: string
  view: PluginsView
  /** выбор файла отменён */
  canceled?: boolean
  /** установка из файла: плагин распакован и ждёт выбора разрешений */
  staged?: StagedPlugin
}

/** Разрешённые id плагинов: латиница, цифры, точка, дефис, подчёркивание. */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i

/** Сравнение semver: -1 a<b, 0 равны, 1 a>b. Нестрогие версии типа «1.0» дополняются нулями. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const match = /^([0-9.]+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v).trim())
    return { core: (match?.[1] ?? '0').split('.').map(Number), pre: match?.[2]?.split('.') }
  }
  const x = split(a), y = split(b)
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const l = x.core[i] ?? 0, r = y.core[i] ?? 0
    if (l !== r) return l < r ? -1 : 1
  }
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const l = x.pre[i], r = y.pre[i]
    if (l === r) continue
    const ln = /^\d+$/.test(l), rn = /^\d+$/.test(r)
    if (ln && rn) return BigInt(l) < BigInt(r) ? -1 : 1
    if (ln !== rn) return ln ? -1 : 1
    return l < r ? -1 : 1
  }
  return Math.sign(x.pre.length - y.pre.length)
}
