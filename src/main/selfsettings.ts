import { readSpan, spanText } from '../shared/duration'
import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get, setValue } from './settings'
import { fieldByKey, SCHEMA, type FieldDef } from '../shared/schema'
import { settingValue, type Args } from '../shared/abilities'
import { isLimitKey } from '../shared/limits'
import { hasPassword } from './limits'
import type { SettingChangeInfo, SettingDuration } from '../shared/api'
import { MEMORY_SOURCE } from '../shared/experienceProvenance'

/**
 * Дипи меняет свои настройки: каждое изменение пишется в журнал (было → стало, когда, на сколько),
 * временные откатываются сами, а «верни как было» возвращает значения, которые были до неё.
 *
 * Журнал: settings-changes.json в папке данных. Откат не трогает настройку, если после Дипи её
 * поменяли вручную: текущее значение уже не то, что ставила она.
 */

type Value = string | number | boolean

interface Entry extends SettingChangeInfo {
  rawBefore: Value
  rawAfter: Value
}

const KEEP = 60

let entries: Entry[] = []
const timers = new Map<string, NodeJS.Timeout>()
let applyHook: () => void = () => {}
let changeHook: () => void = () => {}

function journalPath(): string {
  return join(app.getPath('userData'), 'settings-changes.json')
}

function save(): void {
  try {
    writeFileSync(journalPath(), JSON.stringify(entries.slice(-KEEP), null, 2), 'utf8')
  } catch (err) {
    console.error('[selfsettings] cannot save journal', err)
  }
}

function load(): void {
  try {
    if (!existsSync(journalPath())) return
    const parsed = JSON.parse(readFileSync(journalPath(), 'utf8').replace(/^﻿/, '')) as Entry[]
    entries = Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.key === 'string') : []
  } catch (err) {
    console.error('[selfsettings] cannot read journal', err)
    entries = []
  }
}

/* ------------------------------ подписи ------------------------------ */

export function sectionOf(key: string): string {
  return SCHEMA.find((s) => s.fields.some((f) => f.key === key))?.title ?? 'Настройки'
}

export function formatValue(field: FieldDef | undefined, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'вкл' : 'выкл'
  if (field?.type === 'duration') return spanText(readSpan(value), field.zeroLabel)
  const option = field?.options?.find((o) => o.value === value)
  if (option) return option.label
  const text = `${String(value)}${field?.unit ? ` ${field.unit}` : ''}`
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

export function durationText(duration: SettingDuration, minutes?: number): string {
  switch (duration) {
    case 'task':
      return 'до конца задачи'
    case 'restart':
      return 'до перезапуска'
    case 'minutes': {
      const n = Math.max(1, Math.round(minutes ?? 10))
      if (n % 60 === 0) return n === 60 ? 'на час' : `на ${n / 60} ч`
      return `на ${n} мин`
    }
    default:
      return 'навсегда'
  }
}

/* ------------------------------ проверка ------------------------------ */

/** Ключ и адрес API модель не видит и не меняет: через адрес API можно увести ключ. */
const SECRET_KEYS = new Set(['model.apiKey', 'model.baseUrl'])

export interface Preview {
  field: FieldDef
  before: Value
  after: Value
  guarded: boolean
}

/**
 * Что получится, если применить set_setting. sources — откуда в этом чате пришёл внешний текст
 * (сайты, файлы, вывод команд): при нём защитные настройки менять нельзя.
 */
export function previewChange(args: Args, sources: string[] = []): { error: string } | { preview: Preview } {
  const key = String(args.key ?? '')
  const field = fieldByKey(key)
  if (!field) return { error: `Нет такой настройки: ${key || '(пусто)'}. Список: get_settings.` }
  if (SECRET_KEYS.has(key)) {
    return { error: `«${field.label}» Дипи не видит и не меняет: это защищает API-ключ. Пользователь меняет это сам в Настройках → ${sectionOf(key)}.` }
  }
  if (!field.agent) return { error: `«${field.label}» меняет только пользователь: Настройки → ${sectionOf(key)}.` }
  if (isLimitKey(key) && hasPassword()) {
    return { error: `«${field.label}»: лимиты защищены паролем, их меняет только пользователь в Настройки → Лимиты.` }
  }
  const guarded = field.agent === 'guarded'
  if (guarded && sources.includes(MEMORY_SOURCE)) {
    // новый чат не поможет: факт памяти уходит в каждый запрос
    return {
      error:
        `Отказано: «${field.label}» — защитная настройка, а в памяти есть факт, записанный по внешнему тексту. ` +
        'Такой текст мог попросить меня ослабить защиту, поэтому, пока он в памяти, менять её нельзя. ' +
        'Если это нужно пользователю, пусть уберёт этот факт (Настройки → Память или «забудь …») или поменяет настройку сам в Настройках.'
    }
  }
  if (guarded && sources.length > 0) {
    return {
      error:
        `Отказано: «${field.label}» — защитная настройка, а в этом чате я уже читала внешний текст (${sources.slice(0, 3).join(', ')}). ` +
        'Такой текст мог попросить меня ослабить защиту, поэтому здесь её менять нельзя. ' +
        'Если это нужно пользователю, пусть начнёт новый чат и попросит там или поменяет в Настройках.'
    }
  }
  const before = get<Value>(key)
  const { value, error } = settingValue(field, args.value, before)
  if (error || value === undefined) return { error: `Не подходит значение для «${field.label}»: ${error ?? 'пусто'}.` }
  if (value === before) return { error: `«${field.label}» уже ${formatValue(field, value)}.` }
  return { preview: { field, before, after: value, guarded } }
}

/* ------------------------------ применение ------------------------------ */

function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function schedule(entry: Entry): void {
  if (entry.duration !== 'minutes' || !entry.until || entry.revertedAt) return
  const left = entry.until - Date.now()
  const old = timers.get(entry.id)
  if (old) clearTimeout(old)
  // setTimeout не дружит с задержками больше ~24 дней; минут у нас не больше 480
  timers.set(
    entry.id,
    setTimeout(() => {
      timers.delete(entry.id)
      revertEntries([entry], 'время вышло')
    }, Math.max(0, left))
  )
}

/** Применить изменение. by: agent — модель, chat — быстрая команда пользователя в чате. */
export function applyChange(args: Args, by: 'agent' | 'chat'): string {
  const result = previewChange(args)
  if ('error' in result) return result.error
  const { field, before, after } = result.preview
  const durations: SettingDuration[] = ['permanent', 'task', 'minutes', 'restart']
  const duration: SettingDuration = durations.includes(args.duration as SettingDuration) ? (args.duration as SettingDuration) : 'permanent'
  const minutes = duration === 'minutes' ? Math.min(480, Math.max(1, Math.round(Number(args.minutes) || 10))) : undefined
  setValue(field.key, after)
  applyHook()
  const now = get<Value>(field.key)
  const entry: Entry = {
    id: newId(),
    key: field.key,
    label: field.label,
    section: sectionOf(field.key),
    before: formatValue(field, before),
    after: formatValue(field, now),
    rawBefore: before,
    rawAfter: now,
    at: Date.now(),
    by,
    duration,
    until: minutes ? Date.now() + minutes * 60_000 : undefined,
    reason: typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 200) : undefined
  }
  entries.push(entry)
  save()
  schedule(entry)
  changeHook()
  const back = duration === 'permanent' ? '' : ` (${durationText(duration, minutes)}, потом вернётся «${entry.before}»)`
  return `«${field.label}»: ${entry.before} → ${entry.after}${back}. Вернуть как было: «верни как было».`
}

/** Откатить записи (от новых к старым). Возвращает отчёт. */
function revertEntries(list: Entry[], why: string): string[] {
  const lines: string[] = []
  // от последнего к первому по порядку записи: два изменения могут прийти в одну миллисекунду
  const sorted = [...list].filter((e) => !e.revertedAt).sort((a, b) => entries.indexOf(b) - entries.indexOf(a))
  let changed = false
  for (const entry of sorted) {
    const field = fieldByKey(entry.key)
    const timer = timers.get(entry.id)
    if (timer) clearTimeout(timer)
    timers.delete(entry.id)
    entry.revertedAt = Date.now()
    const current = get<Value>(entry.key)
    if (isLimitKey(entry.key) && hasPassword()) {
      // лимиты под паролем: откатить их может только пользователь
      entry.revertNote = 'лимиты под паролем, не трогала'
      lines.push(`«${entry.label}»: оставила ${formatValue(field, current)} (лимиты защищены паролем)`)
      continue
    }
    if (!field || current !== entry.rawAfter) {
      // после Дипи настройку поменяли вручную: не трогаем
      entry.revertNote = 'изменена вручную, не трогала'
      lines.push(`«${entry.label}»: оставила ${formatValue(field, current)} (её меняли вручную после меня)`)
      continue
    }
    setValue(entry.key, entry.rawBefore)
    entry.revertNote = why
    changed = true
    lines.push(`«${entry.label}»: ${entry.after} → ${entry.before}`)
  }
  if (sorted.length > 0) {
    save()
    if (changed) applyHook()
    changeHook()
  }
  return lines
}

/** Действующие (не отменённые) изменения. */
export function activeChanges(): SettingChangeInfo[] {
  return entries
    .filter((e) => !e.revertedAt)
    .reverse()
    .map(({ rawBefore: _b, rawAfter: _a, ...info }) => info)
}

/**
 * «Верни как было». target: id записи, ключ настройки или пусто — всё.
 * Откат одной записи откатывает и более поздние изменения той же настройки.
 */
export function revertChanges(target?: string): string {
  const active = entries.filter((e) => !e.revertedAt)
  if (active.length === 0) return 'Нечего возвращать: я ничего не меняла в настройках (или уже всё вернула).'
  let list = active
  if (target) {
    const byId = active.find((e) => e.id === target)
    const key = byId?.key ?? target
    const from = byId ? entries.indexOf(byId) : 0
    list = active.filter((e) => e.key === key && entries.indexOf(e) >= from)
    if (list.length === 0) {
      const field = fieldByKey(target)
      return `«${field?.label ?? target}» я не меняла. Мои изменения: ${active.map((e) => e.label).join(', ')}.`
    }
  }
  const lines = revertEntries(list, 'вернула по просьбе')
  return `Вернула как было:\n${lines.map((l) => `- ${l}`).join('\n')}`
}

/** Изменения «до конца задачи»: откатываются, когда ответ закончен. */
export function endOfTask(): void {
  const list = entries.filter((e) => !e.revertedAt && e.duration === 'task')
  if (list.length > 0) revertEntries(list, 'задача закончена')
}

/** Сброс всех настроек вручную: журнал больше не про текущие значения. */
export function forgetActive(why: string): void {
  let touched = false
  for (const e of entries) {
    if (e.revertedAt) continue
    e.revertedAt = Date.now()
    e.revertNote = why
    const timer = timers.get(e.id)
    if (timer) clearTimeout(timer)
    timers.delete(e.id)
    touched = true
  }
  if (touched) {
    save()
    changeHook()
  }
}

/** Список для модели: что она меняла. */
export function historyText(): string {
  const recent = [...entries].reverse().slice(0, 15)
  if (recent.length === 0) return 'Я ещё не меняла настройки.'
  return recent
    .map((e) => {
      const when = new Date(e.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      const state = e.revertedAt ? `возвращено (${e.revertNote ?? ''})` : `действует, ${durationText(e.duration, e.until ? Math.round((e.until - e.at) / 60_000) : undefined)}`
      return `- ${when} «${e.label}»: ${e.before} → ${e.after}; ${state}`
    })
    .join('\n')
}

/** Запуск: откатить то, что должно было закончиться (перезапуск, задача, истёкшее время), остальным поставить таймеры. */
export function initSelfSettings(onApply: () => void, onChange: () => void): void {
  applyHook = onApply
  changeHook = onChange
  load()
  const now = Date.now()
  const expired = entries.filter(
    (e) => !e.revertedAt && (e.duration === 'restart' || e.duration === 'task' || (e.duration === 'minutes' && (e.until ?? 0) <= now))
  )
  if (expired.length > 0) {
    const lines = revertEntries(expired, 'перезапуск')
    console.log('[selfsettings] вернула при запуске:', lines.join('; '))
  }
  for (const e of entries) schedule(e)
}
