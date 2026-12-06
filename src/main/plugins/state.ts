/**
 * Файл состояния плагинов `userData/plugins/state.json`: включён ли плагин, его настройки,
 * откуда он установлен, насколько ему доверяют и какие разрешения выданы.
 * Настройки удалённых плагинов хранятся в `removed`, чтобы вернуться при повторной установке.
 */
import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { isPermission, type PluginPermission } from '../../shared/plugin-api'
import type { PluginFieldDef, PluginTrust, PluginValue } from '../../shared/plugins'
import { registry, type PluginInstance } from './registry'

export interface StoredEntry {
  enabled: boolean
  settings: Record<string, PluginValue>
  source: 'builtin' | 'catalog' | 'file'
  installedAt: number
  updatedAt: number
  /** нет в файлах до 0.20: выводится из source */
  trust?: PluginTrust
  /** выданные разрешения; у официальных плагинов пересчитываются из манифеста при каждом запуске */
  granted?: PluginPermission[]
}

interface PluginStateFile {
  version: 1
  entries: Record<string, StoredEntry>
  removed: Record<string, { settings: Record<string, PluginValue>; ts: number }>
}

export const state: PluginStateFile = { version: 1, entries: {}, removed: {} }

export function pluginsDir(): string {
  return join(app.getPath('userData'), 'plugins')
}

/** Данные плагина вне его папки: переживают обновление плагина. */
export function pluginDataDir(id: string): string {
  return join(app.getPath('userData'), 'plugin-data', id)
}

function statePath(): string {
  return join(pluginsDir(), 'state.json')
}

export async function loadState(): Promise<void> {
  try {
    const raw = await fs.readFile(statePath(), 'utf8')
    const parsed = JSON.parse(raw.replace(/^﻿/, '')) as Partial<PluginStateFile>
    if (!parsed || parsed.version !== 1 || !parsed.entries || Array.isArray(parsed.entries) || typeof parsed.entries !== 'object') throw new Error('Повреждён файл состояния плагинов')
    state.entries = parsed.entries
    if (parsed.removed && typeof parsed.removed === 'object') state.removed = parsed.removed
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

let generation = 0
export let stateWrites: Promise<void> = Promise.resolve()

export function saveState(): Promise<void> {
  const mine = ++generation
  stateWrites = stateWrites.then(async () => {
    if (mine !== generation) return
    const snapshot = JSON.stringify(state, null, 2)
    const file = statePath()
    await fs.mkdir(pluginsDir(), { recursive: true })
    await fs.writeFile(file + '.tmp', snapshot, 'utf8')
    await fs.rename(file + '.tmp', file)
  }).catch(err => console.error('[plugins] cannot write state', err))
  return stateWrites
}

export function persistEntry(id: string): void {
  const p = registry.plugins.get(id)
  if (!p) return
  state.entries[id] = {
    enabled: p.enabled,
    settings: { ...p.settings },
    source: p.source,
    installedAt: p.installedAt,
    updatedAt: p.updatedAt,
    trust: p.trust,
    granted: [...p.granted]
  }
  void saveState()
}

/** Доверие из старой записи: каталог — официальный, файл — локальный. */
export function storedTrust(entry: StoredEntry | undefined, fallback: PluginTrust): PluginTrust {
  if (entry?.trust === 'official' || entry?.trust === 'local') return entry.trust
  if (entry?.source === 'catalog' || entry?.source === 'builtin') return 'official'
  if (entry?.source === 'file') return 'local'
  return fallback
}

export function storedGrants(entry: StoredEntry | undefined): Set<PluginPermission> {
  return new Set((entry?.granted ?? []).filter(isPermission))
}

/* ------------------------------ значения настроек ------------------------------ */

export function coercePluginValue(def: PluginFieldDef, raw: unknown): PluginValue {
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

export function defaultsFromSchema(schema: PluginFieldDef[] | undefined): Record<string, PluginValue> {
  const out: Record<string, PluginValue> = {}
  for (const f of schema ?? []) out[f.key] = coercePluginValue(f, f.default)
  return out
}

/** Значения настроек: сохранённые, дополненные умолчаниями схемы. */
export function pluginValues(p: PluginInstance): Record<string, PluginValue> {
  const values: Record<string, PluginValue> = {}
  for (const field of p.manifest.settings ?? []) {
    values[field.key] = coercePluginValue(field, p.settings[field.key] ?? field.default)
  }
  return values
}
