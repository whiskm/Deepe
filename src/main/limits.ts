/**
 * Лимиты трат (src/shared/limits.ts): обычный чат за N часов, общий недельный, «Погружение».
 *
 * Траты берутся из ledger. Окна «с первого запроса» открывает первая запись расхода после того,
 * как прошлое окно закончилось (или лимит сбросили): время начала хранится в limits/state.json.
 * Сброс паролем — для одного лимита или для всех: траты до сброса в лимит больше не входят,
 * история в статистике остаётся. Если пароль задан, лимиты меняются только после ввода пароля
 * (разблокировка на 10 минут); Дипи менять их не может.
 */
import { app } from 'electron'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get, getValues } from './settings'
import { entriesSince, onSpend, type SpendEntry } from './ledger'
import { getImmersionConfig } from './immersionStore'
import {
  LIMIT_IDS,
  LIMIT_TITLES,
  countsToward,
  currentWindow,
  limitConfig,
  limitText,
  limitsFor,
  resetText,
  strictest,
  windowMs,
  windowText,
  type LimitId,
  type LimitInfo,
  type LimitMode
} from '../shared/limits'
import type { LimitState } from '../shared/api'

export type { LimitState }

interface LimitsRuntime {
  /** сброс всех лимитов до версии с отдельными лимитами */
  resetAt: number
  /** сброс каждого лимита */
  resets: Partial<Record<LimitId, number>>
  /** начало окна «с первого запроса» */
  starts: Partial<Record<LimitId, number>>
}

function limitsDir(): string {
  const dir = join(app.getPath('userData'), 'limits')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function runtimePath(): string {
  return join(limitsDir(), 'state.json')
}

let runtime: LimitsRuntime | null = null

function readRuntime(): LimitsRuntime {
  if (runtime) return runtime
  const empty: LimitsRuntime = { resetAt: 0, resets: {}, starts: {} }
  try {
    if (existsSync(runtimePath())) {
      const parsed = JSON.parse(readFileSync(runtimePath(), 'utf8').replace(/^﻿/, '')) as Partial<LimitsRuntime>
      const pick = (raw: unknown): Partial<Record<LimitId, number>> => {
        const out: Partial<Record<LimitId, number>> = {}
        if (raw && typeof raw === 'object') {
          for (const id of LIMIT_IDS) {
            const n = Number((raw as Record<string, unknown>)[id])
            if (Number.isFinite(n) && n > 0) out[id] = n
          }
        }
        return out
      }
      runtime = { resetAt: Number(parsed.resetAt ?? 0) || 0, resets: pick(parsed.resets), starts: pick(parsed.starts) }
      return runtime
    }
  } catch {
    /* ignore */
  }
  runtime = empty
  return runtime
}

function writeRuntime(next: LimitsRuntime): void {
  runtime = next
  try {
    writeFileSync(runtimePath(), JSON.stringify(next, null, 2), 'utf8')
  } catch (err) {
    console.error('[limits] cannot write runtime', err)
  }
}

function audit(line: Record<string, unknown>): void {
  try {
    writeFileSync(join(limitsDir(), 'audit.jsonl'), `${JSON.stringify({ ts: Date.now(), ...line })}\n`, { encoding: 'utf8', flag: 'a' })
  } catch {
    /* ignore */
  }
}

export function limitsEnabled(): boolean {
  return Boolean(get<boolean>('limits.enabled'))
}

/** Сброс лимита: общий старый resetAt и свой. */
function resetOf(id: LimitId): number {
  const rt = readRuntime()
  return Math.max(rt.resetAt, rt.resets[id] ?? 0)
}

/**
 * Новая запись расхода открывает окно «с первого запроса», если прошлое закончилось.
 * Окно открывается и у выключенного лимита: так включённый посреди дня лимит считает верно.
 */
function onEntry(entry: SpendEntry): void {
  const rt = readRuntime()
  const values = getValues()
  let changed = false
  const starts = { ...rt.starts }
  for (const id of LIMIT_IDS) {
    if (!countsToward(id, entry.mode)) continue
    const cfg = limitConfig(id, values)
    if (cfg.kind !== 'session') continue
    const start = starts[id]
    if (start === undefined || entry.ts >= start + windowMs(cfg) || start < resetOf(id)) {
      starts[id] = entry.ts
      changed = true
    }
  }
  if (changed) writeRuntime({ ...rt, starts })
}

let initialized = false
export function initLimits(): void {
  if (initialized) return
  initialized = true
  onSpend(onEntry)
}

/** Состояние каждого лимита сейчас. */
export function limitInfos(now = Date.now()): LimitInfo[] {
  const values = getValues()
  const rt = readRuntime()
  const configs = LIMIT_IDS.map((id) => limitConfig(id, values))
  const windows = configs.map((cfg) => currentWindow(cfg, now, rt.starts[cfg.id] ?? null, resetOf(cfg.id)))
  const earliest = Math.min(...windows.map((w) => w.since))
  const entries = entriesSince(earliest)
  return configs.map((cfg, i) => {
    const w = windows[i]
    let spent = 0
    if (!w.idle) for (const e of entries) if (e.ts >= w.since && countsToward(cfg.id, e.mode)) spent += e.costUsd
    spent = Number(spent.toFixed(6))
    return {
      id: cfg.id,
      title: LIMIT_TITLES[cfg.id],
      enabled: cfg.enabled,
      usd: cfg.usd,
      spent,
      percent: Math.max(0, Math.min(100, ((cfg.usd - spent) / cfg.usd) * 100)),
      exceeded: spent >= cfg.usd,
      mode: cfg.mode,
      kind: cfg.kind,
      windowText: windowText(cfg),
      since: w.since,
      resetsAt: w.resetsAt,
      idle: w.idle,
      taskUsd: cfg.taskUsd
    }
  })
}

/** Какие лимиты сейчас действуют для запроса: главный выключатель и свой флажок. */
function active(infos: LimitInfo[], scope: 'chat' | 'immersion'): LimitInfo[] {
  if (!limitsEnabled()) return []
  const ids = limitsFor(scope)
  return infos.filter((i) => i.enabled && ids.includes(i.id))
}

// Не гасим предупреждения основного чата во время фоновой проверки.
export function backgroundBudget(scope: 'chat' | 'immersion', reserveUsd: number): { allowed: boolean } {
  return { allowed: active(limitInfos(), scope).every(i =>
    (i.mode !== 'hard' && i.mode !== 'soft') || i.spent + reserveUsd <= i.usd
  ) }
}

/** Режим индикатора у Дипи: при включённом «Погружении» — его лимиты. */
function currentScope(): 'chat' | 'immersion' {
  try {
    return getImmersionConfig().enabled ? 'immersion' : 'chat'
  } catch {
    return 'chat'
  }
}

let unlockedUntil = 0

export function computeState(scope: 'chat' | 'immersion' = currentScope()): LimitState {
  const limits = limitInfos()
  const relevant = active(limits, scope)
  const tightest = relevant.reduce<LimitInfo | null>((min, i) => (min === null || i.percent < min.percent ? i : min), null)
  return {
    enabled: limitsEnabled(),
    limits,
    percent: tightest ? tightest.percent : null,
    gauge: tightest ? tightest.id : null,
    exceeded: relevant.some((i) => i.exceeded),
    hasPassword: hasPassword(),
    unlockedUntil: hasPassword() && Date.now() < unlockedUntil ? unlockedUntil : 0
  }
}

export interface BudgetCheck {
  allowed: boolean
  /** режим soft: лимит исчерпан, нужно спросить пользователя */
  needsApproval?: boolean
  warning?: string
  state: LimitState
}

/** «лимит «Обычный чат» ($0.10 за 2 ч), обнулится в 14:30» */
export function exceededText(info: LimitInfo): string {
  const when = info.kind === 'rolling' ? '' : resetText(info.resetsAt)
  return `лимит «${info.title}» (${limitText(info)})${when ? `, обнулится ${when}` : ''}`
}

// пороги предупреждений: сколько процентов бюджета израсходовано
const THRESHOLDS = [50, 80, 95]
/** лимит и его окно → самый высокий порог, о котором уже предупредили */
const announced = new Map<string, number>()

/**
 * Одно предупреждение на каждый порог в окне лимита. У скользящего окна начало сдвигается с каждой проверкой,
 * поэтому оно в ключ не входит: порог объявляется снова, только когда расход опустился ниже него и поднялся опять.
 */
function thresholdWarning(list: LimitInfo[]): string | undefined {
  let message: string | undefined
  for (const info of list) {
    const used = 100 - info.percent
    const key = `${info.id}:${info.kind === 'rolling' ? 'rolling' : info.since}:${resetOf(info.id)}`
    const passed = THRESHOLDS.filter((t) => used >= t).pop() ?? 0
    const before = announced.get(key) ?? 0
    if (passed > before) message = `Израсходовано ${Math.round(used)}% лимита «${info.title}» (${limitText(info)}).`
    if (passed !== before) announced.set(key, passed)
  }
  return message
}

/** Проверка перед обычным запросом: лимит чата и недельный. */
export function checkBudget(scope: 'chat' | 'immersion' = 'chat'): BudgetCheck {
  const state = computeState(scope)
  const relevant = active(state.limits, scope)
  if (relevant.length === 0) return { allowed: true, state }
  const hit = relevant.filter((i) => i.exceeded)
  if (hit.length === 0) return { allowed: true, warning: thresholdWarning(relevant), state }
  const mode = strictest(hit.map((i) => i.mode)) as LimitMode
  const first = hit.find((i) => i.mode === mode) ?? hit[0]
  const text = exceededText(first)
  if (mode === 'hard') return { allowed: false, warning: `Исчерпан ${text}. Сбросить можно паролем: Настройки → Лимиты.`, state }
  if (mode === 'soft') return { allowed: true, needsApproval: true, warning: `Исчерпан ${text}. Продолжить этот запрос?`, state }
  return { allowed: true, warning: `Исчерпан ${text}, но выбрано «Только предупреждать»: продолжаю.`, state }
}

/** Пользователь разрешил превысить лимит в режиме soft: пишем в журнал. */
export function auditOverride(): void {
  audit({ event: 'soft-override' })
}

/* ------------------------- пароль ------------------------- */

const MAX_ATTEMPTS = 3
const LOCK_MS = 5 * 60_000
const UNLOCK_MS = 10 * 60_000
let attempts = 0
let lockedUntil = 0

function passwordFile(): string {
  return join(limitsDir(), 'password.txt')
}

export function hasPassword(): boolean {
  return existsSync(passwordFile())
}

/** Пароль не задан или введён в последние 10 минут: лимиты можно менять. */
export function limitsEditable(): boolean {
  return !hasPassword() || Date.now() < unlockedUntil
}

/** Общая проверка пароля со счётчиком попыток: 3 ошибки — блокировка на 5 минут. */
function checkPassword(password: string | undefined, event: string): string | null {
  const now = Date.now()
  if (now < lockedUntil) return `Слишком много попыток. Подожди ${Math.ceil((lockedUntil - now) / 1000)} с.`
  if (password !== undefined && verifyPassword(password)) {
    attempts = 0
    return null
  }
  attempts += 1
  if (attempts >= MAX_ATTEMPTS) {
    lockedUntil = now + LOCK_MS
    attempts = 0
    audit({ event: `${event}-locked` })
    return 'Неверный пароль. Попытки заблокированы на 5 минут.'
  }
  audit({ event: `${event}-failed`, attempts })
  return `Неверный пароль. Осталось попыток: ${MAX_ATTEMPTS - attempts}.`
}

/**
 * Задать пароль сброса. Если пароль уже есть, нужен текущий (иначе любой мог бы его подменить
 * и сбросить лимиты) — с тем же счётчиком попыток, что и у сброса.
 */
export function setPassword(password: string, current?: string): { ok: boolean; error?: string } {
  if (hasPassword()) {
    const error = checkPassword(current, 'password-change')
    if (error) return { ok: false, error: error.replace('Неверный пароль', 'Неверный текущий пароль') }
  }
  if (password.trim().length < 4) return { ok: false, error: 'Пароль слишком короткий (минимум 4 символа).' }
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password.trim(), salt, 64).toString('hex')
  try {
    writeFileSync(passwordFile(), `scrypt:${salt}:${hash}`, 'utf8')
    attempts = 0
    lockedUntil = 0
    audit({ event: 'password-set' })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function verifyPassword(password: string): boolean {
  try {
    const raw = readFileSync(passwordFile(), 'utf8').trim()
    const [, salt, hash] = raw.split(':')
    if (!salt || !hash) return false
    const candidate = scryptSync(password.trim(), salt, 64)
    const expected = Buffer.from(hash, 'hex')
    return candidate.length === expected.length && timingSafeEqual(candidate, expected)
  } catch {
    return false
  }
}

/** Разблокировать изменение лимитов на 10 минут; null — заблокировать сразу. */
export function unlockLimits(password: string | null): { ok: boolean; error?: string; state: LimitState } {
  if (password === null) {
    unlockedUntil = 0
    return { ok: true, state: computeState() }
  }
  if (!hasPassword()) return { ok: true, state: computeState() }
  const error = checkPassword(password, 'unlock')
  if (error) return { ok: false, error, state: computeState() }
  unlockedUntil = Date.now() + UNLOCK_MS
  audit({ event: 'unlock' })
  return { ok: true, state: computeState() }
}

/** Сбросить один лимит или все. Траты до сброса в лимит больше не входят, окно «с первого запроса» закрывается. */
export function resetCounters(password: string, what: LimitId | 'all' = 'all'): { ok: boolean; error?: string; state: LimitState } {
  if (!hasPassword()) return { ok: false, error: 'Сначала задай пароль сброса (Настройки → Лимиты).', state: computeState() }
  // пароль уже введён для разблокировки (10 минут): второй раз не спрашиваем
  if (Date.now() >= unlockedUntil) {
    const error = checkPassword(password, 'reset')
    if (error) return { ok: false, error, state: computeState() }
  }
  const rt = readRuntime()
  const now = Date.now()
  const ids = what === 'all' ? LIMIT_IDS : LIMIT_IDS.filter((id) => id === what)
  const resets = { ...rt.resets }
  const starts = { ...rt.starts }
  for (const id of ids) {
    resets[id] = now
    delete starts[id]
  }
  writeRuntime({ ...rt, resets, starts })
  audit({ event: 'reset-ok', what })
  return { ok: true, state: computeState() }
}
