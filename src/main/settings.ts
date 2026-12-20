import type { VoiceSettings } from '../shared/voice'
import { clampSpan, pickSeconds, readSpan, writeSpan, type Span } from '../shared/duration'
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { renameSync, unlinkSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SettingsBundle } from '../shared/api'
import { SCHEMA, allFields, defaultsFromSchema, fieldByKey } from '../shared/schema'
import { TEXT_SCALE_KEY, migrateTextScale } from '../shared/text-size'
import { hasApiKey, saveApiKey } from './secrets'

export const API_KEY_MASK = '••••••••'

type Value = string | number | boolean
type Values = Record<string, Value>

export const SETTINGS_VERSION = 6

/**
 * Миграции сохранённых значений.
 * v2: старые умолчания, которые на деле не работали (тень не рисовалась, снимок «активного окна»
 * ломал координаты мыши), приводим к новым.
 * v3: лимиты «в сутки / в неделю» стали тремя лимитами. Дневной — лимит обычного чата за 24 ч
 * с той же суммой и тем же отсчётом (календарный или скользящий), недельный — общий за 7 дней.
 * Реакция на исчерпание у обоих прежняя. Прежний файл копируется рядом (settings.v2.backup.json).
 * v4: «Засыпать через, мин» и «Гулять примерно раз в, мин» стали полями «время» в секундах. Прогулки
 * получили диапазон, равный прежнему скрытому разбросу ±40%: 5 мин стали «от 3 до 7 мин».
 * v5: «Роль Дипи» и «Своя роль» убраны, характер задаёт только model.systemPrompt. Текст своей роли
 * остаётся в settings.v4.backup.json: его можно перенести в «Характер» вручную.
 * v6: «Размер текста» в процентах (80…150) стал общим множителем (0.05…2): 125% теперь 1.25.
 */
function migrate(stored: Values, fromVersion: number): Values {
  const out = { ...stored }
  if (fromVersion < 6) {
    const scale = migrateTextScale(out[TEXT_SCALE_KEY])
    if (scale !== null) out[TEXT_SCALE_KEY] = scale
  }
  if (fromVersion < 5) {
    delete out['character.role']
    delete out['character.roleText']
  }
  if (fromVersion < 4) {
    const sleepMin = Number(out['presence.sleepTimeoutMin'])
    if (Number.isFinite(sleepMin) && sleepMin > 0) out['presence.sleepAfter'] = String(Math.round(sleepMin * 60))
    const wanderMin = Number(out['walk.wanderMinutes'])
    if (Number.isFinite(wanderMin) && wanderMin > 0) out['walk.wanderEvery'] = `${Math.round(wanderMin * 36)}-${Math.round(wanderMin * 84)}`
    delete out['presence.sleepTimeoutMin']
    delete out['walk.wanderMinutes']
  }
  if (fromVersion < 2) {
    if (out['vision.captureMode'] === 'active-window' || out['vision.captureMode'] === 'region') out['vision.captureMode'] = 'full-screen'
    if (out['character.shadow'] === true) out['character.shadow'] = false
  }
  if (fromVersion < 3) {
    const kind = out['limits.windowKind'] === 'rolling' ? 'rolling' : 'calendar'
    if ('limits.dailyUsd' in out || 'limits.windowKind' in out || 'limits.mode' in out) {
      out['limits.chat.enabled'] = true
      out['limits.chat.hours'] = 24
      out['limits.chat.window'] = kind
    }
    if ('limits.dailyUsd' in out) out['limits.chat.usd'] = out['limits.dailyUsd']
    if ('limits.weeklyUsd' in out || 'limits.windowKind' in out || 'limits.mode' in out) {
      out['limits.week.enabled'] = true
      out['limits.week.days'] = 7
      out['limits.week.window'] = kind
    }
    if ('limits.weeklyUsd' in out) out['limits.week.usd'] = out['limits.weeklyUsd']
    if (typeof out['limits.mode'] === 'string') {
      out['limits.chat.mode'] = out['limits.mode']
      out['limits.week.mode'] = out['limits.mode']
      out['limits.immersion.mode'] = out['limits.mode']
    }
    // старые «Обычное / Максимум» остаются как есть: high и max — те же значения
    for (const key of ['limits.dailyUsd', 'limits.weeklyUsd', 'limits.windowKind', 'limits.mode']) delete out[key]
  }
  return out
}

let values: Values = {}

// Старый ключ не входит в схему, bundle, экспорт или настройки плагинов.
// Пока не проверена зашифрованная копия, обычное сохранение обязано сохранять исходник.
const LEGACY_KEY = 'memory.lessons'
let pendingLessons = ''

export function legacyLessons(): string {
  return pendingLessons
}

export function replaceLegacyLessons(expected: string, remaining: string): boolean {
  if (pendingLessons !== expected) return false
  if (expected === remaining) return true
  if (!writeSettings(remaining)) return false
  pendingLessons = remaining
  return true
}

const changeListeners: Array<(key: string | null) => void> = []

export function onSettingsChange(cb: (key: string | null) => void): () => void {
  changeListeners.push(cb)
  return () => {
    const idx = changeListeners.indexOf(cb)
    if (idx >= 0) changeListeners.splice(idx, 1)
  }
}

function notifySettingsChange(key: string | null): void {
  for (const cb of [...changeListeners]) {
    try {
      cb(key)
    } catch (err) {
      console.error('[settings] listener failed', err)
    }
  }
}

/** Время из настройки-«времени» (секунды, src/shared/duration.ts): точное или диапазон. */
export function getSpan(key: string): Span {
  const def = fieldByKey(key)
  return readSpan(values[key]) ?? readSpan(def?.default) ?? { min: 60, max: 60 }
}

/** Сколько секунд ждать на этот раз: точное время или случайное из диапазона настройки. */
export function spanSeconds(key: string): number {
  return pickSeconds(getSpan(key))
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function coerce(key: string, raw: unknown): Value {
  const def = fieldByKey(key)
  if (!def) return typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw ?? '')
  switch (def.type) {
    case 'number':
    case 'range': {
      const text = typeof raw === 'number' ? '' : String(raw ?? '').trim()
      let n = typeof raw === 'number' ? raw : text === '' ? NaN : Number(text.replace(',', '.'))
      if (!Number.isFinite(n)) n = Number(def.default)
      if (typeof def.min === 'number') n = Math.max(def.min, n)
      if (typeof def.max === 'number') n = Math.min(def.max, n)
      return n
    }
    case 'duration': {
      const span = readSpan(raw) ?? readSpan(def.default)
      return span ? writeSpan(clampSpan(def.range ? span : { min: span.min, max: span.min }, def.min ?? 1, def.max ?? 86400, Boolean(def.zeroLabel))) : String(def.default)
    }
    case 'boolean': {
      // из JSON-файла или руками можно вписать «false» строкой: Boolean('false') дал бы true
      if (typeof raw === 'string') {
        const s = raw.trim().toLowerCase()
        return s !== '' && s !== 'false' && s !== '0' && s !== 'off' && s !== 'no' && s !== 'нет'
      }
      return Boolean(raw)
    }
    case 'color': {
      const s = String(raw ?? '')
      return /^#[0-9a-fA-F]{6}$/.test(s) ? s : String(def.default)
    }
    case 'select': {
      const s = String(raw ?? '')
      if (def.options?.some((o) => o.value === s)) return s
      // скин выключенного плагина: значение «<id плагина>:<id скина>» хранится до его включения
      if (def.dynamic && /^[a-z0-9][a-z0-9._-]{1,63}:[a-z0-9][a-z0-9_-]{0,39}$/i.test(s)) return s
      return String(def.default)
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
  const legacy = stored[LEGACY_KEY]
  pendingLessons = typeof legacy === 'string' ? legacy : ''
  if (storedVersion < SETTINGS_VERSION) {
    // прежний файл — рядом, до перезаписи: так значения можно вернуть вручную
    if (existed) keepBackup(storedVersion)
    stored = migrate(stored, storedVersion)
  }
  values = {}
  for (const key of Object.keys(defaults)) {
    values[key] = key in stored ? coerce(key, stored[key]) : defaults[key]
  }
  if (!existed || storedVersion < SETTINGS_VERSION) saveSettings()
  return values
}

/**
 * \u0418\u043C\u043F\u043E\u0440\u0442 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u0438\u0437 \u0444\u0430\u0439\u043B\u0430 \u044D\u043A\u0441\u043F\u043E\u0440\u0442\u0430. \u0421\u0435\u043A\u0440\u0435\u0442\u044B (\u043A\u043B\u044E\u0447 API, \u0442\u043E\u043A\u0435\u043D) \u043D\u0435 \u0438\u043C\u043F\u043E\u0440\u0442\u0438\u0440\u0443\u044E\u0442\u0441\u044F.
 * Возвращает число применённых значений и число пропущенных защищённых. skip — ключи,
 * которые сейчас менять нельзя (лимиты под паролем).
 */
export interface ImportResult {
  /** Сколько значений применено. */
  count: number
  /** Сколько защищённых значений пропущено (парольные поля, лимиты под паролем). */
  skipped: number
}

export function importValues(raw: unknown, skip?: (key: string) => boolean): ImportResult {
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
  let skipped = 0
  const legacy = incoming[LEGACY_KEY]
  if (typeof legacy === 'string' && legacy.trim() && !skip?.(LEGACY_KEY)) {
    pendingLessons = [...new Set([pendingLessons, legacy].join('\n').split(/\r?\n/).filter(Boolean))].join('\n')
    applied++
  }
  for (const [key, value] of Object.entries(incoming)) {
    const def = fieldByKey(key)
    if (!def) continue
    if (skip?.(key)) {
      skipped += 1
      continue
    }
    if (def.type === 'password') {
      if (value !== '' && value !== API_KEY_MASK) skipped += 1
      continue
    }
    values[key] = coerce(key, value)
    applied += 1
  }
  if (applied === 0 && skipped > 0) {
    throw new Error('В файле только защищённые настройки (ключ API или лимиты под паролем): их импорт не меняет')
  }
  if (applied === 0) throw new Error('\u0412 \u0444\u0430\u0439\u043B\u0435 \u043D\u0435\u0442 \u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0445 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A Deepe')
  saveSettings()
  notifySettingsChange(null)
  return { count: applied, skipped }
}

function keepBackup(version: number): void {
  const target = join(dirname(settingsPath()), `settings.v${version}.backup.json`)
  if (existsSync(target)) return
  try {
    copyFileSync(settingsPath(), target)
  } catch (err) {
    console.error('[settings] cannot keep a backup', err)
  }
}

function writeSettings(legacy: string): boolean {
  const path = settingsPath()
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    const stored = legacy ? { ...values, [LEGACY_KEY]: legacy } : values
    writeFileSync(tmp, JSON.stringify({ version: SETTINGS_VERSION, values: stored }, null, 2),
      { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    renameSync(tmp, path)
    return true
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* сбой до создания файла */ }
    console.error('[settings] cannot write settings', err)
    return false
  }
}

export function saveSettings(): void {
  writeSettings(pendingLessons)
}

export function getValues(): Values {
  return { ...values }
}

/**
 * Данные файла экспорта: все поля схемы, кроме парольных (ключ API и т.п.).
 * version — версия схемы настроек: по ней импорт понимает, какие миграции применить.
 */
export function exportSnapshot(): { app: 'deepe'; version: number; values: Values } {
  const snapshot = getValues()
  for (const field of allFields()) if (field.type === 'password') delete snapshot[field.key]
  return { app: 'deepe', version: SETTINGS_VERSION, values: snapshot }
}

/** Сырое значение из файла настроек, даже если ключа уже нет в схеме — для миграции старых ключей (плагины). */
export function rawStored(key: string): unknown {
  try {
    const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8').replace(/^\uFEFF/, '')) as { values?: Record<string, unknown> }
    return parsed?.values?.[key]
  } catch {
    return undefined
  }
}

export function get<K extends Value>(key: string): K {
  return values[key] as K
}

export function setValue(key: string, raw: unknown): Values {
  if (!fieldByKey(key)) return getValues()
  if (key === 'model.apiKey') {
    const value = String(raw ?? '')
    if (value !== API_KEY_MASK) {
      saveApiKey(value)
      notifySettingsChange(key)
    }
    return getValues()
  }
  values[key] = coerce(key, raw)
  saveSettings()
  notifySettingsChange(key)
  return getValues()
}

export function resetAll(): Values {
  values = defaultsFromSchema()
  saveSettings()
  notifySettingsChange(null)
  return getValues()
}

export function bundle(): SettingsBundle {
  const current = getValues()
  current['model.apiKey'] = hasApiKey() ? API_KEY_MASK : ''
  return { sections: SCHEMA, values: current, version: app.getVersion() }
}


export function voiceSettings(): VoiceSettings {
  const gain = Number(get('voice.gain'))
  return {
    enabled: get('voice.enabled'), hotkey: get('voice.hotkey'),
    model: get('voice.model'), language: get('voice.language'),
    silenceStop: get('voice.silenceStop'), silenceMs: get('voice.silenceMs'),
    autoSend: get('voice.autoSend'),
    micId: String(get('voice.micId') ?? ''),
    gain: Number.isFinite(gain) ? Math.min(3, Math.max(0.5, gain / 100)) : 1,
    noiseSuppression: get('voice.noiseSuppression'),
    echoCancellation: get('voice.echoCancellation'),
    highpass: get('voice.highpass'),
    autoLevel: get('voice.autoLevel'),
    accurate: get('voice.accurate')
  }
}
