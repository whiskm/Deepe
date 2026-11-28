import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SettingsBundle } from '../shared/api'
import { SCHEMA, defaultsFromSchema, fieldByKey } from '../shared/schema'
import { hasApiKey, getUpdateToken, saveApiKey, saveUpdateToken } from './secrets'

export const API_KEY_MASK = '••••••••'

type Value = string | number | boolean
type Values = Record<string, Value>

const SETTINGS_VERSION = 1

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
  const existed = existsSync(settingsPath())
  try {
    if (existed) {
      const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8').replace(/^\uFEFF/, ''))
      if (parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object') {
        stored = parsed.values as Values
      }
    }
  } catch (err) {
    console.error('[settings] cannot read settings, using defaults', err)
  }
  values = {}
  for (const key of Object.keys(defaults)) {
    values[key] = key in stored ? coerce(key, stored[key]) : defaults[key]
  }
  if (!existed) saveSettings()
  return values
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

