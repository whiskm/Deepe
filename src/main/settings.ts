import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SettingsBundle } from '../shared/api'
import { SCHEMA, defaultsFromSchema, fieldByKey } from '../shared/schema'
import { hasApiKey, getUpdateToken, saveApiKey, saveUpdateToken } from './secrets'

export const API_KEY_MASK = '••••••••'

type Value = string | number | boolean
type Values = Record<string, Value>

const SETTINGS_VERSION = 2

/**
 * Миграции сохранённых значений.
 * v2: старые умолчания, которые на деле не работали (тень не рисовалась, снимок «активного окна»
 * ломал координаты мыши), приводим к новым.
 */
function migrate(stored: Values, fromVersion: number): Values {
  const out = { ...stored }
  if (fromVersion < 2) {
    if (out['vision.captureMode'] === 'active-window' || out['vision.captureMode'] === 'region') out['vision.captureMode'] = 'full-screen'
    if (out['character.shadow'] === true) out['character.shadow'] = false
  }
  return out
}

let values: Values = {}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function coerce(key: string, raw: unknown): Value {
  const def = fieldByKey(key)
  if (!def) return typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw ?? '')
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
    case 'password':
    case 'text':
    case 'textarea': {
      const s = String(raw ?? '')
      return s.length > 20000 ? s.slice(0, 20000) : s
    }
    default:
      return String(raw ?? '')
  }
}

export function loadSettings(): Values {
  const defaults = defaultsFromSchema()
  let stored: Values = {}
  let storedVersion = SETTINGS_VERSION
  const existed = existsSync(settingsPath())
  try {
    if (existed) {
      const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8').replace(/^\uFEFF/, ''))
      if (parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object') {
        stored = parsed.values as Values
        storedVersion = Number(parsed.version ?? 1) || 1
      }
    }
  } catch (err) {
    console.error('[settings] cannot read settings, using defaults', err)
  }
  if (storedVersion < SETTINGS_VERSION) stored = migrate(stored, storedVersion)
  values = {}
  for (const key of Object.keys(defaults)) {
    values[key] = key in stored ? coerce(key, stored[key]) : defaults[key]
  }
  if (!existed || storedVersion < SETTINGS_VERSION) saveSettings()
  return values
}

/**
 * \u0418\u043C\u043F\u043E\u0440\u0442 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u0438\u0437 \u0444\u0430\u0439\u043B\u0430 \u044D\u043A\u0441\u043F\u043E\u0440\u0442\u0430. \u0421\u0435\u043A\u0440\u0435\u0442\u044B (\u043A\u043B\u044E\u0447 API, \u0442\u043E\u043A\u0435\u043D) \u043D\u0435 \u0438\u043C\u043F\u043E\u0440\u0442\u0438\u0440\u0443\u044E\u0442\u0441\u044F.
 * \u0412\u043E\u0437\u0432\u0440\u0430\u0449\u0430\u0435\u0442 \u0447\u0438\u0441\u043B\u043E \u043F\u0440\u0438\u043C\u0435\u043D\u0451\u043D\u043D\u044B\u0445 \u0437\u043D\u0430\u0447\u0435\u043D\u0438\u0439.
 */
export function importValues(raw: unknown): number {
  const source =
    raw && typeof raw === 'object' && 'values' in (raw as Record<string, unknown>)
      ? (raw as { values: unknown }).values
      : raw
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('\u0412 \u0444\u0430\u0439\u043B\u0435 \u043D\u0435\u0442 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A Deepe')
  }
  const version = Number((raw as { version?: unknown }).version ?? 1) || 1
  const incoming = migrate(source as Values, version)
  let applied = 0
  for (const [key, value] of Object.entries(incoming)) {
    const def = fieldByKey(key)
    if (!def || def.type === 'password') continue
    values[key] = coerce(key, value)
    applied += 1
  }
  if (applied === 0) throw new Error('\u0412 \u0444\u0430\u0439\u043B\u0435 \u043D\u0435\u0442 \u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0445 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A Deepe')
  saveSettings()
  return applied
}

export function saveSettings(): void {
  try {
    mkdirSync(dirname(settingsPath()), { recursive: true })
    writeFileSync(settingsPath(), JSON.stringify({ version: SETTINGS_VERSION, values }, null, 2), 'utf8')
  } catch (err) {
    console.error('[settings] cannot write settings', err)
  }
}

export function getValues(): Values {
  return { ...values }
}

export function get<K extends Value>(key: string): K {
  return values[key] as K
}

export function setValue(key: string, raw: unknown): Values {
  if (!fieldByKey(key)) return getValues()
  if (key === 'model.apiKey') {
    const value = String(raw ?? '')
    if (value !== API_KEY_MASK) saveApiKey(value)
    return getValues()
  }
  if (key === 'system.updateToken') {
    const value = String(raw ?? '')
    if (value !== API_KEY_MASK) saveUpdateToken(value)
    return getValues()
  }
  values[key] = coerce(key, raw)
  saveSettings()
  return getValues()
}

export function resetAll(): Values {
  values = defaultsFromSchema()
  saveSettings()
  return getValues()
}

export function bundle(): SettingsBundle {
  const current = getValues()
  current['model.apiKey'] = hasApiKey() ? API_KEY_MASK : ''
  current['system.updateToken'] = getUpdateToken() ? API_KEY_MASK : ''
  return { sections: SCHEMA, values: current, version: app.getVersion() }
}

