/**
 * Менеджер плагинов Deepe: установка, обновление, включение, разрешения, каталог и интерфейс.
 *
 * Плагины живут в `userData/plugins/<id>/`: `manifest.json`, код (`index.js`) и файлы окон и скинов.
 * Официальные плагины (каталог Deepe) работают в главном процессе с полными правами, как
 * расширения VS Code. Локальные (из файла или чужого каталога) работают в песочнице (sandbox.ts)
 * и получают только разрешения, которые пользователь выдал на карточке плагина.
 *
 * Каталог: встроенные записи + `resources/plugins/catalog.json` + удалённый каталог
 * (настройка `plugins.catalogUrl`). Удалённые записи заменяют локальные по id.
 */
import { app, shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  isPermission,
  PERMISSIONS,
  type DeepeHost,
  type JsonValue,
  type PluginContributes,
  type PluginLifecycle,
  type PluginPermission,
  type UiControl
} from '../../shared/plugin-api'
import {
  compareVersions,
  OFFICIAL_CATALOG_URL,
  PLUGIN_ID_RE,
  type CatalogEntry,
  type InstalledPluginInfo,
  type PluginManifest,
  type PluginOp,
  type PluginTrust,
  type PluginUiView,
  type PluginValue,
  type PluginsView,
  type SkinOption,
  type StagedPlugin
} from '../../shared/plugins'
import { extractPluginArchive, MAX_ZIP_BYTES } from './archive'
import { addAnimation, addMood, dropPluginData, emitPluginEvent, makeHost, unregisterAll } from './host'
import { pluginUrl } from './protocol'
import { debug, isActive, newInstance, notifyViewChange, registry, type PluginHostAdapters, type PluginInstance, type PluginUiBlock } from './registry'
import { startSandbox } from './sandbox'
import { coercePluginValue, defaultsFromSchema, loadState, persistEntry, pluginsDir, pluginValues, saveState, state, stateWrites, storedGrants, storedTrust } from './state'

export { emitPluginEvent, emitRemoteEvent, resetPluginSettings, setPluginSetting } from './host'
export type { PluginHostAdapters } from './registry'

/* ---------------------------------- состояние ---------------------------------- */

interface BuiltinPlugin {
  manifest: PluginManifest
  factory: (host: DeepeHost) => unknown
}

const builtins = new Map<string, BuiltinPlugin>()
const localCatalog = new Map<string, CatalogEntry>()
let remoteCatalog = new Map<string, CatalogEntry>()
let refreshGeneration = 0
let busy: { id: string; op: PluginOp } | null = null
let remoteError = ''
let remoteUrl = ''
let remoteTimer: NodeJS.Timeout | null = null

registry.view = () => pluginsView()

/* ---------------------------------- проверки ---------------------------------- */

function validPluginId(id: string): boolean {
  return PLUGIN_ID_RE.test(id) && !id.endsWith('.') && !Object.hasOwn(Object.prototype, id) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|^state\.json(?:\.tmp)?$/i.test(id)
}

/** Путь внутри плагина: без «..», абсолютных путей и служебной папки __deepe__. */
function safeRelative(path: unknown): path is string {
  if (typeof path !== 'string' || !path || path.length > 200) return false
  const parts = path.replace(/\\/g, '/').split('/')
  return !/^[a-z]:|^\//i.test(path) && parts.every(part => part && part !== '.' && part !== '..' && !part.startsWith('.') && !/[:*?"<>|]/.test(part)) && parts[0] !== '__deepe__'
}

const CONTRIB_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i

function validateContributes(c: PluginContributes | undefined): string | null {
  if (c === undefined) return null
  if (!c || typeof c !== 'object' || Array.isArray(c)) return 'contributes должен быть объектом'
  const views = c.views ?? []
  if (!Array.isArray(views)) return 'contributes.views должен быть массивом'
  const viewIds = new Set<string>()
  for (const v of views) {
    if (!v || !CONTRIB_ID.test(String(v.id)) || viewIds.has(v.id)) return 'Неверный или повторяющийся id окна в contributes.views'
    viewIds.add(v.id)
    if (typeof v.title !== 'string' || !v.title.trim()) return `У окна ${v.id} нет title`
    if (!['tab', 'settings', 'composer', 'window'].includes(v.slot)) return `У окна ${v.id} неверный slot (tab, settings, composer или window)`
    if (!safeRelative(v.html) || !/\.html?$/i.test(v.html)) return `У окна ${v.id} неверный путь html`
  }
  const skins = c.skins ?? []
  if (!Array.isArray(skins)) return 'contributes.skins должен быть массивом'
  const skinIds = new Set<string>()
  for (const s of skins) {
    if (!s || !CONTRIB_ID.test(String(s.id)) || skinIds.has(s.id)) return 'Неверный или повторяющийся id скина'
    skinIds.add(s.id)
    if (typeof s.name !== 'string' || !s.name.trim()) return `У скина ${s.id} нет name`
    if (!safeRelative(s.path)) return `У скина ${s.id} неверный path`
    if (s.preview !== undefined && !safeRelative(s.preview)) return `У скина ${s.id} неверный preview`
  }
  for (const a of c.animations ?? []) {
    if (!a || !/^[a-z0-9_-]{1,40}$/i.test(String(a.name)) || !['reaction', 'loop', 'effect'].includes(a.kind) || typeof a.ru !== 'string') return 'Неверная анимация в contributes.animations'
  }
  for (const m of c.moods ?? []) {
    if (!m || !/^[a-z0-9_-]{1,40}$/i.test(String(m.name)) || typeof m.ru !== 'string' || typeof m.reaction !== 'string') return 'Неверная эмоция в contributes.moods'
  }
  return null
}

function validateManifest(m: Partial<PluginManifest> | null | undefined): string | null {
  if (!m || typeof m !== 'object') return 'нет manifest.json'
  if (m.api !== 1 && m.api !== 2) return `неподдерживаемый api плагина: ${String(m.api)} (нужен 2)`
  if (typeof m.id !== 'string' || !PLUGIN_ID_RE.test(m.id)) return 'неверный id плагина (латиница, цифры, точка, дефис)'
  if (typeof m.name !== 'string' || !m.name.trim()) return 'нет имени'
  if (typeof m.version !== 'string' || !/^[0-9][a-z0-9.+-]*$/i.test(m.version)) return 'нет версии'
  const needs = requiredApp(m.minApp === undefined ? undefined : String(m.minApp))
  if (needs) return needsAppError(needs)
  if (m.main !== undefined && (typeof m.main !== 'string' || !m.main || /[:*?\x22<>|]/.test(m.main) || m.main.includes('..') || m.main.includes('/') || m.main.includes('\\'))) return 'main должен быть именем файла в папке плагина'
  if (!validPluginId(m.id)) return 'id зарезервирован Windows или менеджером плагинов'
  if (m.permissions !== undefined) {
    const list: unknown = m.permissions
    if (!Array.isArray(list)) return 'permissions должен быть массивом'
    const unknownPerms = list.filter(x => !isPermission(x))
    if (unknownPerms.length > 0) return `неизвестное разрешение: ${unknownPerms.map(String).join(', ')}`
  }
  const contributes = validateContributes(m.contributes)
  if (contributes) return contributes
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

/** Версия Deepe из minApp, если установленная старее; иначе null. */
function requiredApp(minApp: string | undefined): string | null {
  return minApp && compareVersions(app.getVersion(), minApp) < 0 ? minApp : null
}

function needsAppError(version: string): string {
  return `Нужна Deepe ${version} (установлена ${app.getVersion()}). Обновите Deepe`
}

/** Прочитать и проверить manifest.json. Ошибка называет причину: нет файла, битый JSON или поле. */
async function loadManifest(dir: string): Promise<PluginManifest> {
  let text: string
  try {
    text = await fs.readFile(join(dir, 'manifest.json'), 'utf8')
  } catch {
    throw new Error('нет manifest.json')
  }
  let parsed: Partial<PluginManifest> | null
  try {
    parsed = JSON.parse(text.replace(/^﻿/, '')) as Partial<PluginManifest> | null
  } catch (err) {
    throw new Error(`manifest.json не разобран: ${err instanceof Error ? err.message : String(err)}`)
  }
  const problem = validateManifest(parsed)
  if (problem) throw new Error(problem)
  return parsed as PluginManifest
}

/** Файл кода плагина или null, если плагин только с contributes (скин, эмоции). */
function entryFile(p: PluginInstance): string | null {
  if (!p.dir) return null
  const file = join(p.dir, p.manifest.main ?? 'index.js')
  if (existsSync(file)) return file
  if (p.manifest.main) throw new Error(`нет файла ${p.manifest.main}`)
  return null
}

/* ---------------------------------- разрешения ---------------------------------- */

function requested(manifest: PluginManifest): PluginPermission[] {
  return [...new Set((manifest.permissions ?? []).filter(isPermission))]
}

/** Официальным: всё, что просит манифест. Локальным: только выданное и разрешённое им. */
function effectiveGrants(manifest: PluginManifest, trust: PluginTrust, wanted: Iterable<PluginPermission>): Set<PluginPermission> {
  const asked = requested(manifest)
  if (trust === 'official') return new Set(asked)
  const chosen = new Set(wanted)
  return new Set(asked.filter(perm => chosen.has(perm) && !PERMISSIONS[perm].officialOnly))
}

function permissionList(manifest: PluginManifest, granted: Set<PluginPermission>): InstalledPluginInfo['permissions'] {
  return requested(manifest).map(id => ({
    id,
    label: PERMISSIONS[id].label,
    detail: PERMISSIONS[id].detail,
    risk: PERMISSIONS[id].risk,
    granted: granted.has(id),
    officialOnly: PERMISSIONS[id].officialOnly === true
  }))
}

/* ---------------------------------- запуск ---------------------------------- */

async function maybeLifecycle(exported: unknown, host: DeepeHost): Promise<PluginLifecycle | null> {
  const entry = typeof exported === 'function' ? exported : (exported && typeof exported === 'object' && typeof (exported as { default?: unknown }).default === 'function' ? (exported as { default: unknown }).default : null)
  if (typeof entry !== 'function') throw new Error('index.js должен экспортировать функцию: module.exports = async (host) => ({ deactivate })')
  const result: unknown = await Promise.resolve(Reflect.apply(entry, undefined, [host]))
  return result && typeof result === 'object' ? (result as PluginLifecycle) : null
}

/** Анимации и эмоции из manifest.contributes: работают и у плагинов без кода. */
function applyContributions(p: PluginInstance): void {
  const c = p.manifest.contributes
  for (const a of c?.animations ?? []) if (!addAnimation(p, a)) console.error(`[plugins] ${p.manifest.id}: анимация ${a.name} не добавлена (имя занято?)`)
  for (const m of c?.moods ?? []) if (!addMood(p, m)) console.error(`[plugins] ${p.manifest.id}: эмоция ${m.name} не добавлена (имя занято?)`)
}

function crashed(p: PluginInstance, reason: string): void {
  console.error(`[plugins] ${p.manifest.id}: песочница упала (${reason})`)
  p.activation?.abort()
  unregisterAll(p)
  p.sandbox = null
  p.loaded = false
  p.error = `Плагин аварийно остановился (${reason}). Выключите и включите его снова.`
  registry.adapters?.pluginsChanged?.()
  notifyViewChange()
}

async function instantiate(p: PluginInstance): Promise<void> {
  if (p.manifest.api !== 2) {
    p.error = 'Плагин написан для старого API 1. Обновите его из каталога или пересоберите под API 2 (docs/PLUGINS-DEV.md).'
    throw new Error(p.error)
  }
  const activation = new AbortController()
  p.activation = activation
  const host = makeHost(p, activation.signal)
  try {
    applyContributions(p)
    if (p.builtin) {
      const builtin = builtins.get(p.manifest.id)
      if (!builtin) throw new Error('встроенный плагин не зарегистрирован')
      p.lifecycle = await maybeLifecycle(builtin.factory, host)
    } else {
      const entry = entryFile(p)
      if (entry && p.trust === 'official') {
        const req = createRequire(entry)
        const prefix = resolve(p.dir ?? '') + sep
        for (const file of Object.keys(req.cache)) {
          if (file.startsWith(prefix) && !file.endsWith('.node')) delete req.cache[file]
        }
        p.lifecycle = await maybeLifecycle(req(entry) as unknown, host)
      } else if (entry) {
        p.sandbox = await startSandbox(p, host, reason => crashed(p, reason))
      }
    }
    p.loaded = true
    p.error = ''
    debug('плагин загружен', p.manifest.id, p.manifest.version, p.trust)
  } catch (err) {
    activation.abort()
    p.error = err instanceof Error ? err.message : String(err)
    console.error(`[plugins] ${p.manifest.id}: не загрузился:`, err)
    unregisterAll(p)
    if (p.sandbox) await p.sandbox.stop()
    p.sandbox = null
    p.loaded = false
    p.lifecycle = null
    throw err
  } finally {
    registry.adapters?.pluginsChanged?.()
  }
}

async function deactivate(p: PluginInstance): Promise<void> {
  if (!p.loaded) return
  p.loaded = false
  p.activation?.abort()
  let timer: NodeJS.Timeout | undefined
  try {
    const stopping = p.sandbox ? p.sandbox.deactivate() : Promise.resolve(p.lifecycle?.deactivate?.())
    await Promise.race([stopping, new Promise((r) => { timer = setTimeout(r, 3000) })])
  } catch (err) {
    console.error(`[plugins] ${p.manifest.id}: deactivate failed`, err)
  } finally {
    clearTimeout(timer)
  }
  unregisterAll(p)
  if (p.sandbox) await p.sandbox.stop()
  p.sandbox = null
  p.lifecycle = null
  registry.adapters?.pluginsChanged?.()
}

/* ------------------------------ декларативный интерфейс ------------------------------ */

type SerializedControl = PluginUiView['widgets'][number]['controls'][number]

/** Значение контрола: у плагина в песочнице это вызов через IPC, поэтому с пределом по времени. */
async function settle<T>(fn: () => T | Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([Promise.resolve().then(fn), new Promise<T>(r => { timer = setTimeout(() => r(fallback), 1500) })])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

async function serializeControl(id: string, control: UiControl): Promise<SerializedControl> {
  switch (control.kind) {
    case 'toggle':
      return { id, kind: 'toggle', label: String(control.label), hint: control.hint ? String(control.hint) : undefined, value: Boolean(await settle(() => control.get(), false)) }
    case 'select':
      return {
        id,
        kind: 'select',
        label: String(control.label),
        options: (await settle(() => control.options(), [])).map(o => ({ value: String(o.value), label: String(o.label) })),
        value: String(await settle(() => control.get(), ''))
      }
    case 'status':
    case 'text':
      return { id, kind: control.kind, label: String(control.label ?? ''), value: String(await settle(() => control.text(), '')) }
    case 'button':
      return { id, kind: 'button', label: String(control.label), value: '' }
    default:
      return { id, kind: 'text', label: '', value: '' }
  }
}

async function serializeBlock(p: PluginInstance, id: string, block: PluginUiBlock): Promise<PluginUiView['widgets'][number]> {
  return {
    pluginId: p.manifest.id,
    pluginName: p.manifest.name,
    id,
    title: block.title,
    controls: await Promise.all([...block.controls].map(([cid, c]) => serializeControl(cid, c)))
  }
}

/** Весь интерфейс активных плагинов для окон: блоки и HTML-окна. */
export async function pluginsUiView(): Promise<PluginUiView> {
  const view: PluginUiView = { widgets: [], sections: [], menuItems: [], tabs: [], views: [] }
  for (const p of registry.plugins.values()) {
    if (!isActive(p)) continue
    for (const [id, block] of p.ui.widgets) view.widgets.push(await serializeBlock(p, id, block))
    for (const [id, block] of p.ui.sections) view.sections.push(await serializeBlock(p, id, block))
    for (const [id, block] of p.ui.tabs) view.tabs.push(await serializeBlock(p, id, block))
    for (const [id, item] of p.ui.menuItems) view.menuItems.push({ pluginId: p.manifest.id, id, label: item.label, icon: item.icon })
    if (!p.dir) continue
    for (const v of p.manifest.contributes?.views ?? []) {
      view.views.push({
        pluginId: p.manifest.id,
        pluginName: p.manifest.name,
        id: v.id,
        title: v.title,
        slot: v.slot,
        url: pluginUrl(p.manifest.id, v.html),
        height: Math.max(24, Math.min(900, Math.round(Number(v.height) || (v.slot === 'composer' ? 40 : 160))))
      })
    }
  }
  return view
}

/** Вызов контрола плагина из окна: set: значение, run: кнопка. */
export async function pluginUiCall(pluginId: string, controlId: string, op: 'set' | 'run', value?: PluginValue): Promise<{ ok: boolean; error?: string; value?: PluginValue }> {
  const p = registry.plugins.get(String(pluginId))
  if (!p || !isActive(p)) return { ok: false, error: 'Плагин не активен' }
  for (const block of [...p.ui.widgets.values(), ...p.ui.sections.values(), ...p.ui.tabs.values()]) {
    const control = block.controls.get(String(controlId))
    if (!control) continue
    try {
      if (op === 'set') {
        if (control.kind === 'toggle') await control.set(Boolean(value))
        else if (control.kind === 'select') await control.set(String(value ?? ''))
        else return { ok: false, error: 'У контрола нет значения' }
        registry.adapters?.pluginsUiChanged?.()
        return { ok: true, value }
      }
      if (op === 'run' && control.kind === 'button') {
        const result = await control.run()
        registry.adapters?.pluginsUiChanged?.()
        return { ok: true, value: typeof result === 'string' ? result : '' }
      }
      return { ok: false, error: 'Операция не подходит контролу' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  return { ok: false, error: 'Контрол не найден' }
}

/** Вызов `deepe.call(method, data)` из HTML-окна плагина. */
export async function pluginViewCall(pluginId: string, viewId: string, method: string, data: JsonValue): Promise<{ ok: boolean; error?: string; data?: JsonValue }> {
  const p = registry.plugins.get(String(pluginId))
  if (!p || !isActive(p)) return { ok: false, error: 'Плагин не активен' }
  if (!(p.manifest.contributes?.views ?? []).some(v => v.id === viewId)) return { ok: false, error: 'Нет такого окна у плагина' }
  const handler = p.viewHandlers.get(String(method))
  if (!handler) return { ok: false, error: `Плагин не обрабатывает «${method}» (host.ui.handle)` }
  try {
    const result = await handler(data, viewId)
    return { ok: true, data: result === undefined ? null : (JSON.parse(JSON.stringify(result)) as JsonValue) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Пункт меню Дипи от плагина. */
export async function pluginMenuRun(pluginId: string, id: string): Promise<{ ok: boolean; error?: string; value?: string }> {
  const p = registry.plugins.get(String(pluginId))
  if (!p || !isActive(p)) return { ok: false, error: 'Плагин не активен' }
  const item = p.ui.menuItems.get(String(id))
  if (!item) return { ok: false, error: 'Пункт не найден' }
  try {
    const result = await item.run()
    return { ok: true, value: typeof result === 'string' ? result : '' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Пункты меню Дипи от плагинов: {id: «plugin:<pluginId>:<id>»}. */
export function pluginMenuEntries(): Array<{ id: string; label: string; icon?: string; run: () => void }> {
  const out: Array<{ id: string; label: string; icon?: string; run: () => void }> = []
  for (const p of registry.plugins.values()) {
    if (!isActive(p)) continue
    for (const [id, item] of p.ui.menuItems) {
      out.push({ id: `plugin:${p.manifest.id}:${id}`, label: item.label, icon: item.icon, run: () => void pluginMenuRun(p.manifest.id, id) })
    }
  }
  return out
}

/* ---------------------------------- скины ---------------------------------- */

/** Скины включённых плагинов. Значение настройки character.skin: «<id плагина>:<id скина>». */
export function skinOptions(): SkinOption[] {
  const out: SkinOption[] = []
  for (const p of registry.plugins.values()) {
    if (!isActive(p) || !p.dir) continue
    for (const s of p.manifest.contributes?.skins ?? []) {
      out.push({
        value: `${p.manifest.id}:${s.id}`,
        name: s.name,
        pluginName: p.manifest.name,
        base: pluginUrl(p.manifest.id, s.path.replace(/\/*$/, '/')),
        preview: s.preview ? pluginUrl(p.manifest.id, s.preview) : null
      })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
}

/* ------------------------------ инструменты модели ------------------------------ */

/** Зарезервировать имена инструментов ядра: плагин не может их переопределить. Вызывается из tools.ts. */
export function reserveToolNames(names: Iterable<string>): void {
  for (const n of names) registry.reservedToolNames.add(n)
}

type ToolInfo = { name: string; description: string; parameters: Record<string, unknown>; dangerous?: boolean; controlsComputer?: boolean }

/** Инструменты активных плагинов: добавляются к TOOLS (src/main/tools.ts). */
export function pluginTools(): ToolInfo[] {
  const out: ToolInfo[] = []
  for (const p of registry.plugins.values()) {
    if (!isActive(p)) continue
    for (const t of p.tools.values()) out.push({ ...t.spec })
  }
  return out
}

/** Инструменты плагинов с привязкой к плагину: для инструмента plugins (info). */
export function pluginToolCatalog(): Array<ToolInfo & { plugin: string }> {
  const out: Array<ToolInfo & { plugin: string }> = []
  for (const p of registry.plugins.values()) {
    if (!isActive(p)) continue
    for (const t of p.tools.values()) out.push({ plugin: p.manifest.id, ...t.spec })
  }
  return out
}

/** Выполнить инструмент плагина; null: такого инструмента у плагинов нет. */
export async function pluginRunTool(name: string, args: Record<string, unknown>): Promise<string | null> {
  for (const p of registry.plugins.values()) {
    if (!isActive(p)) continue
    const t = p.tools.get(name)
    if (t) return String((await t.run(args)) ?? '')
  }
  return null
}

/* ---------------------------------- каталог ---------------------------------- */

function resourcesRoot(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath()
}

function localCatalogPath(): string {
  return join(resourcesRoot(), 'plugins', 'catalog.json')
}

function remoteIsOfficial(): boolean {
  return remoteUrl === OFFICIAL_CATALOG_URL
}

function entryTrust(entry: CatalogEntry): PluginTrust {
  if (entry.source === 'builtin' || entry.source === 'local') return 'official'
  return remoteIsOfficial() ? 'official' : 'local'
}

function parseCatalog(raw: string, source: 'local' | 'remote'): Map<string, CatalogEntry> {
  const data = JSON.parse(raw.replace(/^﻿/, '')) as { plugins?: unknown }
  if (!Array.isArray(data?.plugins)) throw new Error('В каталоге нет списка plugins')
  const result = new Map<string, CatalogEntry>()
  for (const raw of data.plugins as unknown[]) {
    const e = raw as Partial<CatalogEntry> | null
    if (!e || typeof e.id !== 'string' || !validPluginId(e.id) || e.builtin || builtins.has(e.id) ||
        typeof e.name !== 'string' || !e.name.trim() || typeof e.version !== 'string' || !/^[0-9][a-z0-9.+-]*$/i.test(e.version) ||
        typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url) ||
        (e.sha256 !== undefined && typeof e.sha256 !== 'string')) continue
    const permissions = Array.isArray(e.permissions) ? [...new Set(e.permissions.filter(isPermission))] : undefined
    const entry: CatalogEntry = { ...(e as CatalogEntry), permissions, source }
    if (typeof entry.minApp !== 'string') delete entry.minApp
    delete entry.needsApp
    result.set(e.id, entry)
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
    await reader.cancel().catch(err => debug('загрузка: не закрылся поток', err))
  }
}

async function loadRemoteCatalog(): Promise<void> {
  const generation = ++refreshGeneration
  const url = String(registry.adapters?.getSetting('plugins.catalogUrl') ?? '').trim()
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
      source: 'builtin',
      trust: 'official'
    })
  }
  for (const entry of new Map([...localCatalog, ...remoteCatalog]).values()) {
    const needs = requiredApp(entry.minApp)
    out.push(needs ? { ...entry, trust: entryTrust(entry), needsApp: needs } : { ...entry, trust: entryTrust(entry) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
}

/* ---------------------------------- представление ---------------------------------- */

function toInfo(p: PluginInstance, entry?: CatalogEntry): InstalledPluginInfo {
  const latest = entry ? entry.version : null
  const hasUpdate = Boolean(latest && compareVersions(latest, p.manifest.version) > 0)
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
    hasUpdate,
    latestVersion: latest,
    updateNeedsApp: hasUpdate ? entry?.needsApp ?? null : null,
    error: p.error,
    settings: { schema: p.manifest.settings ?? [], values, modified },
    source: p.source,
    installedAt: p.installedAt,
    updatedAt: p.updatedAt,
    hasSettingsSection: p.loaded && (p.ui.sections.size > 0 || (p.manifest.contributes?.views ?? []).some(v => v.slot === 'settings')),
    customSettings: p.manifest.customSettings ?? '',
    trust: p.trust,
    permissions: permissionList(p.manifest, p.granted),
    views: (p.manifest.contributes?.views ?? []).map(v => ({ id: v.id, title: v.title, slot: v.slot })),
    skins: (p.manifest.contributes?.skins ?? []).map(s => ({ id: s.id, name: s.name }))
  }
}

export function pluginsView(): PluginsView {
  const catalog = catalogEntries()
  const entries = new Map(catalog.map(entry => [entry.id, entry]))
  return {
    installed: [...registry.plugins.values()].map(p => toInfo(p, entries.get(p.manifest.id))).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    catalog,
    busy,
    catalogUrl: remoteUrl,
    catalogError: remoteError,
    dir: pluginsDir(),
    catalogOfficial: !remoteUrl || remoteIsOfficial(),
    skins: skinOptions()
  }
}

export function setPluginsChangeListener(fn: ((view: PluginsView) => void) | null): void {
  registry.onViewChange = fn
}

/** Статусы операций с плагинами («выключен», «установлен»…): заметка в чат для модели и пользователя. */
let onNote: ((text: string) => void) | null = null

export function setPluginsNoteListener(fn: ((text: string) => void) | null): void {
  onNote = fn
}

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

/** Скачать архив каталога и проверить sha256. */
async function downloadZip(entry: CatalogEntry): Promise<Buffer> {
  if (!entry.url) throw new Error('у записи каталога нет адреса загрузки')
  if (!entry.sha256 || !/^[A-Za-z0-9+/]{43}=$/.test(entry.sha256)) throw new Error('Для установки из каталога нужен SHA-256 архива в base64')
  const buf = await fetchBytes(entry.url, MAX_ZIP_BYTES, 120000)
  const actual = createHash('sha256').update(buf).digest('base64')
  if (actual !== entry.sha256) throw new Error('контрольная сумма архива не совпала — установка отменена')
  return buf
}

/** Распаковать zip в новую папку и вернуть папку с manifest.json (снимая один уровень, если в архиве одна папка). */
async function zipToDir(zipPath: string, into: string): Promise<string> {
  await fs.rm(into, { recursive: true, force: true })
  await fs.mkdir(into, { recursive: true })
  await extractPluginArchive(zipPath, into)
  const entries = await fs.readdir(into, { withFileTypes: true })
  if (entries.length === 1 && entries[0].isDirectory()) {
    const inner = join(into, entries[0].name)
    if (existsSync(join(inner, 'manifest.json'))) return inner
  }
  if (existsSync(join(into, 'manifest.json'))) return into
  throw new Error('в архиве нет manifest.json в корне')
}

interface InstallOptions {
  source: 'catalog' | 'file'
  trust: PluginTrust
  /** выданные разрешения для локального плагина; без поля: как у прежней версии */
  grants?: PluginPermission[]
  /** включить после установки; без поля: как у прежней версии, новый: включён */
  enable?: boolean
}

async function installDir(sourceDir: string, options: InstallOptions): Promise<string> {
  const manifest = await loadManifest(sourceDir)
  if (manifest.api !== 2) throw new Error('Плагин написан для старого API 1: нужен "api": 2 (docs/PLUGINS-DEV.md)')
  if (builtins.has(manifest.id)) throw new Error(`«${manifest.id}» — встроенный плагин, установить так нельзя`)
  if ([...registry.plugins.keys()].some(id => id !== manifest.id && id.toLowerCase() === manifest.id.toLowerCase())) {
    throw new Error('Уже есть плагин с тем же id в другом регистре')
  }
  const target = join(pluginsDir(), manifest.id)
  await fs.mkdir(pluginsDir(), { recursive: true })
  const previous = registry.plugins.get(manifest.id)
  const stored = state.entries[manifest.id]
  const removed = state.removed[manifest.id]
  const now = Date.now()
  // разрешения локального плагина: выбранные сейчас или выданные прежней локальной версии
  const keptGrants = previous && previous.trust === 'local' ? previous.granted : (stored && storedTrust(stored, 'local') === 'local' ? storedGrants(stored) : new Set<PluginPermission>())
  const instance = newInstance(manifest, {
    dir: target,
    enabled: options.enable ?? (previous ? previous.enabled : (stored?.enabled ?? true)),
    settings: { ...(previous?.settings ?? removed?.settings ?? stored?.settings) },
    source: previous?.source === 'catalog' && options.source === 'file' ? 'file' : options.source,
    trust: options.trust,
    granted: effectiveGrants(manifest, options.trust, options.grants ?? keptGrants),
    installedAt: previous ? previous.installedAt : (stored?.installedAt ?? now),
    updatedAt: now,
    builtin: false
  })
  // Полная копия рядом, прежде чем трогать работающую версию (откат при ошибке).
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
    if (manifest.main && !(await fs.stat(join(next, manifest.main))).isFile()) throw new Error('Нет точки входа плагина')
    if (previous) { await deactivate(previous); stopped = true }
    if (existsSync(target)) {
      await fs.rename(target, backup)
      backedUp = true
    }
    await fs.rename(next, target)
    swapped = true
    registry.plugins.set(manifest.id, instance)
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
      registry.plugins.set(manifest.id, previous)
      if (stopped && previous.enabled) {
        await instantiate(previous).catch(e => console.error(`[plugins] ${manifest.id}: прежняя версия не запустилась после отката`, e))
      }
      persistEntry(manifest.id)
    } else {
      registry.plugins.delete(manifest.id)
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
  const tmp = join(pluginsDir(), '.tmp')
  const useLocal = local?.version === entry.version && local.sha256 && local.sha256 === entry.sha256 && existsSync(packaged)
  // до скачивания: архив для новой Deepe всё равно не пройдёт проверку манифеста
  const needs = requiredApp(entry.minApp)
  if (needs) throw new Error(needsAppError(needs))
  await fs.mkdir(pluginsDir(), { recursive: true })
  try {
    if (useLocal) {
      const buf = await fs.readFile(packaged)
      if (createHash('sha256').update(buf).digest('base64') !== entry.sha256) throw new Error('Контрольная сумма локального архива не совпала')
    } else {
      await fs.writeFile(zipPath, await downloadZip(entry))
    }
    const dir = await zipToDir(useLocal ? packaged : zipPath, tmp)
    const manifest = await loadManifest(dir)
    if (manifest.id !== entry.id || manifest.version !== entry.version) {
      throw new Error(`В архиве ${manifest.id} v${manifest.version}, а в каталоге ${entry.id} v${entry.version}`)
    }
    const trust = entryTrust(entry)
    const previous = registry.plugins.get(entry.id)
    // локальному плагину из чужого каталога разрешения выдаёт пользователь: до этого он выключен
    const needsGrants = trust === 'local' && requested(manifest).length > 0 && !(previous && previous.trust === 'local')
    await installDir(dir, { source: 'catalog', trust, enable: needsGrants ? false : undefined })
  } finally {
    await fs.rm(zipPath, { force: true })
    await fs.rm(tmp, { recursive: true, force: true })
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
  if (entry.needsApp) return { ok: false, error: needsAppError(entry.needsApp) }
  return runOp(id, 'install', async () => {
    await installCatalogPackage(entry)
    const p = registry.plugins.get(id)
    const waiting = p && !p.enabled && p.trust === 'local' ? ' Он из стороннего каталога: выдайте разрешения на карточке плагина и включите его.' : ''
    statusNote(silent, `Установлен плагин «${entry.name}» v${entry.version}${toolsNote(p)}.${waiting}`)
  })
}

/* ------------------------------ установка из файла ------------------------------ */

const staged = new Map<string, { dir: string; root: string; manifest: PluginManifest; at: number }>()

async function dropStage(token: string): Promise<void> {
  const s = staged.get(token)
  staged.delete(token)
  if (s) await fs.rm(s.root, { recursive: true, force: true }).catch(err => debug('очистка распаковки:', err))
}

/**
 * Первый шаг установки из файла: распаковать и прочитать манифест. Окно показывает, какие
 * разрешения просит плагин, и завершает установку installStaged с выбранными разрешениями.
 */
/** id плагина, подготовленного к установке по токену; null, если токена нет. */
export function stagedPluginId(token: string): string | null {
  return staged.get(String(token ?? ''))?.manifest.id ?? null
}

export async function stagePluginFile(path: string): Promise<{ ok: true; staged: StagedPlugin } | { ok: false; error: string }> {
  for (const [token, s] of staged) if (Date.now() - s.at > 10 * 60 * 1000) await dropStage(token)
  const stat = await fs.stat(path).catch(() => null)
  if (!stat) return { ok: false, error: 'Путь не найден' }
  const token = randomUUID()
  const root = join(pluginsDir(), `.staged-${token}`)
  try {
    let dir: string
    if (stat.isDirectory()) {
      dir = path
    } else if (/\.zip$/i.test(path)) {
      dir = await zipToDir(path, root)
    } else {
      return { ok: false, error: 'Файл должен быть zip-архивом или папкой плагина' }
    }
    const manifest = await loadManifest(dir)
    if (manifest.api !== 2) throw new Error('Плагин написан для старого API 1: нужен "api": 2 (docs/PLUGINS-DEV.md)')
    staged.set(token, { dir, root, manifest, at: Date.now() })
    const previous = registry.plugins.get(manifest.id)
    const kept = previous && previous.trust === 'local' ? previous.granted : new Set<PluginPermission>()
    return {
      ok: true,
      staged: {
        token,
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description ?? '',
        author: manifest.author ?? '',
        replaces: previous ? previous.manifest.version : null,
        permissions: permissionList(manifest, kept),
        hasCode: Boolean(manifest.main) || existsSync(join(dir, 'index.js'))
      }
    }
  } catch (err) {
    await fs.rm(root, { recursive: true, force: true }).catch(e => debug('очистка распаковки:', e))
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Второй шаг установки из файла: установить с выбранными разрешениями. */
export async function installStaged(token: string, grants: unknown[]): Promise<{ ok: boolean; error?: string }> {
  return finishStaged(token, grants, 'local')
}

async function finishStaged(token: string, grants: unknown[], trust: PluginTrust): Promise<{ ok: boolean; error?: string }> {
  const s = staged.get(String(token))
  if (!s) return { ok: false, error: 'Установка устарела, выберите файл ещё раз' }
  const chosen = grants.filter(isPermission)
  const result = await runOp(s.manifest.id, 'install', async () => {
    await installDir(s.dir, { source: 'file', trust, grants: chosen, enable: true })
    const kind = trust === 'official' ? 'плагин' : 'локальный плагин'
    statusNote(false, `Установлен ${kind} «${s.manifest.name}» v${s.manifest.version}${toolsNote(registry.plugins.get(s.manifest.id))}.`)
  })
  await dropStage(String(token))
  return result
}

export async function discardStaged(token: string): Promise<void> {
  await dropStage(String(token))
}

/**
 * Установка папки или zip без вопросов: для тестов и разработки, в окна не выведена.
 * По умолчанию плагин локальный с переданными разрешениями; trust official: проверки кода главного процесса.
 */
export async function installFromPath(path: string, options: { grants?: PluginPermission[]; trust?: PluginTrust } = {}): Promise<{ ok: boolean; error?: string }> {
  const s = await stagePluginFile(path)
  if (!s.ok) return { ok: false, error: s.error }
  return finishStaged(s.staged.token, options.grants ?? [], options.trust ?? 'local')
}

export async function updatePlugin(id: string): Promise<{ ok: boolean; error?: string }> {
  const p = registry.plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (p.builtin) return { ok: false, error: 'Встроенные плагины обновляются вместе с Deepe' }
  const entry = catalogEntries().find((c) => c.id === id)
  if (!entry || !entry.url) return { ok: false, error: 'Обновления в каталоге нет' }
  if (compareVersions(entry.version, p.manifest.version) <= 0) return { ok: false, error: 'Установлена актуальная версия' }
  if (entry.needsApp) return { ok: false, error: needsAppError(entry.needsApp) }
  return runOp(id, 'update', () => installCatalogPackage(entry))
}

/** Инструменты плагина для заметки: «инструменты window_focus, window_click…». */
function toolsNote(p: PluginInstance | undefined): string {
  if (!p || p.tools.size === 0) return ''
  return `: инструменты ${[...p.tools.keys()].join(', ')}`
}

export async function uninstallPlugin(id: string, keepData: boolean, silent?: boolean): Promise<{ ok: boolean; error?: string }> {
  const p = registry.plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (p.builtin) return { ok: false, error: 'Встроенный плагин удалить нельзя — его можно выключить' }
  const name = p.manifest.name
  return runOp(id, 'uninstall', async () => {
    await deactivate(p)
    if (p.dir && existsSync(p.dir)) await fs.rm(p.dir, { recursive: true, force: true })
    registry.plugins.delete(id)
    delete state.entries[id]
    if (keepData) state.removed[id] = { settings: { ...p.settings }, ts: Date.now() }
    else {
      delete state.removed[id]
      await dropPluginData(id)
    }
    await saveState()
    statusNote(silent, `Плагин «${name}» удалён — его инструменты больше недоступны.`)
  })
}

export async function setPluginEnabled(id: string, enabled: boolean, silent?: boolean): Promise<{ ok: boolean; error?: string }> {
  const p = registry.plugins.get(id)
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

/** Выдать или забрать разрешение у локального плагина. Работающий плагин перезапускается. */
export async function setPluginPermission(id: string, permission: string, granted: boolean): Promise<{ ok: boolean; error?: string }> {
  const p = registry.plugins.get(id)
  if (!p) return { ok: false, error: 'Плагин не установлен' }
  if (p.trust === 'official') return { ok: false, error: 'Официальному плагину разрешения выдаются по манифесту' }
  if (!isPermission(permission) || !requested(p.manifest).includes(permission)) return { ok: false, error: 'Плагин не просит такого разрешения' }
  if (granted && PERMISSIONS[permission].officialOnly) return { ok: false, error: `«${PERMISSIONS[permission].label}» доступно только официальным плагинам` }
  if (p.granted.has(permission) === granted) return { ok: true }
  return runOp(id, 'refresh', async () => {
    const running = p.loaded
    if (running) await deactivate(p)
    if (granted) p.granted.add(permission)
    else p.granted.delete(permission)
    persistEntry(id)
    if (running && p.enabled) await instantiate(p)
  })
}

/* ------------------------------ полный экспорт настроек ------------------------------ */

export interface PluginSettingsBackup {
  version: 1
  entries: Record<string, { enabled?: boolean; settings: Record<string, PluginValue> }>
  removed?: Record<string, { settings: Record<string, PluginValue> }>
}

function backupValue(raw: unknown): PluginValue | null {
  if (typeof raw === 'string') return raw.length > 20000 ? raw.slice(0, 20000) : raw
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'boolean') return raw
  return null
}

/**
 * Настройки плагинов для полного файла: значения и включённость каждого плагина (без кода плагина,
 * его хранилища и выданных разрешений: разрешения выдаёт пользователь при установке).
 */
export function pluginSettingsExport(): PluginSettingsBackup {
  const entries: PluginSettingsBackup['entries'] = {}
  for (const [id, e] of Object.entries(state.entries)) entries[id] = { enabled: e.enabled, settings: { ...e.settings } }
  const removed: Record<string, { settings: Record<string, PluginValue> }> = {}
  for (const [id, e] of Object.entries(state.removed)) removed[id] = { settings: { ...e.settings } }
  return { version: 1, entries, removed }
}

/** Импорт настроек плагинов: установленным применить значения и включённость, остальным сохранить до установки. */
export async function pluginSettingsImport(raw: unknown): Promise<{ ok: boolean; count?: number; skipped?: number; error?: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'В файле нет настроек плагинов' }
  const source = (raw as { entries?: unknown }).entries
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { ok: false, error: 'В файле нет настроек плагинов' }
  let applied = 0
  let skipped = 0
  const toggle: Array<[string, boolean]> = []
  for (const [id, value] of Object.entries(source as Record<string, unknown>)) {
    if (!validPluginId(id) || !value || typeof value !== 'object' || Array.isArray(value)) {
      skipped += 1
      continue
    }
    const item = value as { enabled?: unknown; settings?: unknown }
    const rawSettings =
      item.settings && typeof item.settings === 'object' && !Array.isArray(item.settings)
        ? (item.settings as Record<string, unknown>)
        : {}
    const p = registry.plugins.get(id)
    if (p) {
      let changed = false
      for (const field of p.manifest.settings ?? []) {
        if (!(field.key in rawSettings)) continue
        p.settings[field.key] = coercePluginValue(field, rawSettings[field.key])
        changed = true
      }
      if (changed) {
        persistEntry(id)
        emitPluginEvent('plugin:settings', { id, key: null, values: pluginValues(p) })
      }
      if (typeof item.enabled === 'boolean' && item.enabled !== p.enabled) toggle.push([id, item.enabled])
      applied += 1
      continue
    }
    // плагина сейчас нет: значения сохраняются в state.entries и подхватятся при установке
    const now = Date.now()
    const stored = state.entries[id] ?? { enabled: true, settings: {}, source: 'catalog' as const, installedAt: now, updatedAt: now }
    const settings: Record<string, PluginValue> = { ...stored.settings }
    for (const [key, val] of Object.entries(rawSettings)) {
      const clean = backupValue(val)
      if (clean !== null && key.length <= 100) settings[key] = clean
    }
    state.entries[id] = {
      ...stored,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : stored.enabled,
      settings,
      updatedAt: now
    }
    applied += 1
  }
  const removed = (raw as { removed?: unknown }).removed
  if (removed && typeof removed === 'object' && !Array.isArray(removed)) {
    for (const [id, value] of Object.entries(removed as Record<string, unknown>)) {
      if (!validPluginId(id) || registry.plugins.has(id) || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const rs = (value as { settings?: unknown }).settings
      if (!rs || typeof rs !== 'object' || Array.isArray(rs)) continue
      const settings: Record<string, PluginValue> = {}
      for (const [key, val] of Object.entries(rs as Record<string, unknown>)) {
        const clean = backupValue(val)
        if (clean !== null && key.length <= 100) settings[key] = clean
      }
      state.removed[id] = { settings, ts: Date.now() }
    }
  }
  await saveState()
  for (const [id, enabled] of toggle) {
    const res = await setPluginEnabled(id, enabled, true)
    if (!res.ok) skipped += 1
  }
  notifyViewChange()
  return applied > 0 ? { ok: true, count: applied, skipped } : { ok: false, error: 'В файле нет известных плагинов' }
}

export function openPluginFolder(id: string): { ok: boolean; error?: string } {
  const p = registry.plugins.get(id)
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

/** Зарегистрировать встроенный плагин (официальный, поставляется в коде приложения). Вызывается до initPlugins. */
export function registerBuiltinPlugin(manifest: PluginManifest, factory: (host: DeepeHost) => unknown): void {
  builtins.set(manifest.id, { manifest: { ...manifest, builtin: true }, factory })
}

async function installBuiltinInstance(builtin: BuiltinPlugin): Promise<void> {
  const manifest = builtin.manifest
  if (registry.plugins.has(manifest.id)) return
  const stored = state.entries[manifest.id]
  const restored = state.removed[manifest.id]?.settings
  delete state.removed[manifest.id]
  const now = Date.now()
  const instance = newInstance(manifest, {
    dir: null,
    enabled: stored?.enabled ?? true,
    settings: restored ?? stored?.settings ?? {},
    source: 'builtin',
    trust: 'official',
    granted: effectiveGrants(manifest, 'official', []),
    installedAt: stored?.installedAt ?? now,
    updatedAt: now,
    builtin: true
  })
  registry.plugins.set(manifest.id, instance)
  persistEntry(manifest.id)
  if (instance.enabled) await instantiate(instance)
}

/* ---------------------------------- инициализация ---------------------------------- */

/** Официальный плагин старее версии, которая лежит в приложении: обновить до запуска. */
function bundledUpdate(p: PluginInstance): CatalogEntry | null {
  if (p.trust !== 'official' || p.builtin) return null
  const entry = localCatalog.get(p.manifest.id)
  if (!entry) return null
  return p.manifest.api !== 2 || compareVersions(entry.version, p.manifest.version) > 0 ? entry : null
}

/** Загрузить состояние, каталог и включённые плагины. Вызывается после загрузки настроек. */
export async function initPlugins(hostAdapters: PluginHostAdapters): Promise<void> {
  registry.adapters = hostAdapters
  await loadState()
  await loadLocalCatalog()
  await fs.mkdir(pluginsDir(), { recursive: true })
  // прерванная замена версии: вернуть последнюю рабочую копию
  for (const entry of await fs.readdir(pluginsDir(), { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('.staged-')) {
      await fs.rm(join(pluginsDir(), entry.name), { recursive: true, force: true })
      continue
    }
    if (!entry.isDirectory() || !entry.name.startsWith('.rollback-')) continue
    const id = entry.name.slice('.rollback-'.length)
    if (!validPluginId(id)) continue
    const target = join(pluginsDir(), id)
    await fs.rm(target, { recursive: true, force: true })
    await fs.rename(join(pluginsDir(), entry.name), target)
  }
  const updates: CatalogEntry[] = []
  const dirs = await fs.readdir(pluginsDir(), { withFileTypes: true }).catch(() => [])
  for (const entry of dirs) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = join(pluginsDir(), entry.name)
    let manifest: PluginManifest
    try {
      manifest = await loadManifest(dir)
    } catch (err) {
      console.error('[plugins] папка пропущена:', entry.name, err instanceof Error ? err.message : err)
      continue
    }
    if (manifest.id !== entry.name || builtins.has(manifest.id)) continue
    const stored = state.entries[manifest.id]
    const trust = storedTrust(stored, 'local')
    const instance = newInstance(manifest, {
      dir,
      enabled: stored?.enabled ?? true,
      settings: stored?.settings ?? {},
      source: stored?.source ?? 'file',
      trust,
      granted: effectiveGrants(manifest, trust, storedGrants(stored)),
      installedAt: stored?.installedAt ?? Date.now(),
      updatedAt: stored?.updatedAt ?? Date.now(),
      builtin: false
    })
    registry.plugins.set(manifest.id, instance)
    persistEntry(manifest.id)
    const update = bundledUpdate(instance)
    if (update) {
      updates.push(update)
      continue
    }
    if (instance.enabled) await instantiate(instance).catch(err => debug('плагин не запустился при старте:', manifest.id, err))
  }
  // официальные плагины старых версий обновляются из приложения (api 1 → 2 и новее)
  for (const entry of updates) {
    try {
      await installCatalogPackage({ ...entry, trust: 'official' })
      debug('официальный плагин обновлён из приложения:', entry.id, entry.version)
    } catch (err) {
      console.error(`[plugins] ${entry.id}: не обновился из приложения`, err)
      const p = registry.plugins.get(entry.id)
      if (p) p.error = `Не обновился до ${entry.version}: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  for (const builtin of builtins.values()) await installBuiltinInstance(builtin)
  // удалённый каталог: в фоне, с повтором раз в 6 часов
  void loadRemoteCatalog()
  if (!remoteTimer) remoteTimer = setInterval(() => void loadRemoteCatalog(), 6 * 60 * 60 * 1000)
  notifyViewChange()
}

/** Остановить все плагины перед выходом. */
export async function stopPlugins(): Promise<void> {
  if (remoteTimer) clearInterval(remoteTimer)
  remoteTimer = null
  await Promise.all([...registry.plugins.values()].map(deactivate))
  for (const token of [...staged.keys()]) await dropStage(token)
  await stateWrites
}
