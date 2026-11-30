import { app } from 'electron'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import { dayStart, inSharedBudget, totalsSince, weekStart } from './ledger'
import type { LimitState } from '../shared/api'

export type { LimitState }

interface LimitsRuntime {
  resetAt: number
}

function runtimePath(): string {
  const dir = join(app.getPath('userData'), 'limits')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, 'state.json')
}

function readRuntime(): LimitsRuntime {
  try {
    if (existsSync(runtimePath())) {
      const parsed = JSON.parse(readFileSync(runtimePath(), 'utf8').replace(/^\uFEFF/, '')) as LimitsRuntime
      return { resetAt: Number(parsed.resetAt ?? 0) }
    }
  } catch {
    /* ignore */
  }
  return { resetAt: 0 }
}

function writeRuntime(state: LimitsRuntime): void {
  try {
    writeFileSync(runtimePath(), JSON.stringify(state, null, 2), 'utf8')
  } catch (err) {
    console.error('[limits] cannot write runtime', err)
  }
}

function audit(line: Record<string, unknown>): void {
  try {
    const dir = join(app.getPath('userData'), 'limits')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const file = join(dir, 'audit.jsonl')
    writeFileSync(file, `${JSON.stringify({ ts: Date.now(), ...line })}\n`, { encoding: 'utf8', flag: 'a' })
  } catch {
    /* ignore */
  }
}

export function getResetAt(): number {
  return readRuntime().resetAt
}

export function limitsEnabled(): boolean {
  return Boolean(get<boolean>('limits.enabled'))
}

function num(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function computeState(): LimitState {
  const enabled = limitsEnabled()
  const resetAt = getResetAt()
  const dayLimit = num(get<number>('limits.dailyUsd'))
  const weekLimit = num(get<number>('limits.weeklyUsd'))
  // календарное окно: с 00:00 / с понедельника; скользящее: последние 24 ч / 7 дней
  const rolling = String(get<string>('limits.windowKind') ?? 'calendar') === 'rolling'
  const now = Date.now()
  const startDay = Math.max(rolling ? now - 86_400_000 : dayStart(), resetAt)
  const startWeek = Math.max(rolling ? now - 7 * 86_400_000 : weekStart(), resetAt)
  // общий бюджет: обычный чат и «Погружение» с общим профилем; свой бюджет и безлимит считаются отдельно
  const spentToday = totalsSince(startDay, inSharedBudget).cost
  const spentWeek = totalsSince(startWeek, inSharedBudget).cost
  const percentDay = dayLimit ? Math.max(0, Math.min(100, ((dayLimit - spentToday) / dayLimit) * 100)) : null
  const percentWeek = weekLimit ? Math.max(0, Math.min(100, ((weekLimit - spentWeek) / weekLimit) * 100)) : null

  let percent: number | null = null
  let window: 'day' | 'week' | null = null
  if (percentDay !== null && (percentWeek === null || percentDay <= percentWeek)) {
    percent = percentDay
    window = 'day'
  } else if (percentWeek !== null) {
    percent = percentWeek
    window = 'week'
  }

  const exceeded =
    Boolean(dayLimit && spentToday >= dayLimit) || Boolean(weekLimit && spentWeek >= weekLimit)

  return {
    enabled,
    dayLimit,
    weekLimit,
    spentToday,
    spentWeek,
    percentDay,
    percentWeek,
    percent,
    window,
    mode: String(get<string>('limits.mode') ?? 'hard'),
    exceeded,
    resetAt,
    hasPassword: hasPassword()
  }
}

export interface BudgetCheck {
  allowed: boolean
  /** режим soft: лимит исчерпан, нужно спросить пользователя */
  needsApproval?: boolean
  warning?: string
  state: LimitState
}

// пороги предупреждений: сколько процентов бюджета израсходовано
const THRESHOLDS = [50, 80, 95]
const announced = new Set<string>()

/** Одно предупреждение на каждый порог в текущем окне лимита. */
function thresholdWarning(state: LimitState): string | undefined {
  if (state.percent === null || state.window === null) return undefined
  const used = 100 - state.percent
  const windowStart = state.window === 'day' ? dayStart() : weekStart()
  let message: string | undefined
  for (const threshold of THRESHOLDS) {
    if (used < threshold) continue
    const key = `${state.window}:${windowStart}:${state.resetAt}:${threshold}`
    if (announced.has(key)) continue
    announced.add(key)
    const label = state.window === 'day' ? 'дневного' : 'недельного'
    message = `Израсходовано ${Math.round(used)}% ${label} лимита.`
  }
  return message
}

export function checkBudget(): BudgetCheck {
  const state = computeState()
  if (!state.enabled) return { allowed: true, state }
  if (!state.exceeded) return { allowed: true, warning: thresholdWarning(state), state }
  const limitText =
    state.dayLimit && state.spentToday >= state.dayLimit
      ? `дневной лимит $${state.dayLimit.toFixed(2)}`
      : `недельный лимит $${state.weekLimit?.toFixed(2)}`
  if (state.mode === 'hard') {
    return { allowed: false, warning: `Исчерпан ${limitText}. Сбросить можно паролем: Статистика → Лимиты.`, state }
  }
  if (state.mode === 'soft') {
    return { allowed: true, needsApproval: true, warning: `Исчерпан ${limitText}. Продолжить этот запрос?`, state }
  }
  return { allowed: true, warning: `Исчерпан ${limitText}, но режим «только предупреждать» позволяет продолжать.`, state }
}

/** Пользователь разрешил превысить лимит в режиме soft: пишем в журнал. */
export function auditOverride(): void {
  audit({ event: 'soft-override' })
}

/* ------------------------- пароль сброса ------------------------- */

const MAX_ATTEMPTS = 3
const LOCK_MS = 5 * 60_000
let attempts = 0
let lockedUntil = 0

function hashesFile(): string {
  const dir = join(app.getPath('userData'), 'limits')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, 'password.txt')
}

export function hasPassword(): boolean {
  return existsSync(hashesFile())
}

/**
 * Задать пароль сброса. Если пароль уже есть, нужен текущий (иначе любой мог бы его подменить
 * и сбросить лимиты) — с тем же счётчиком попыток, что и у сброса.
 */
export function setPassword(password: string, current?: string): { ok: boolean; error?: string } {
  if (hasPassword()) {
    const now = Date.now()
    if (now < lockedUntil) {
      return { ok: false, error: `Слишком много попыток. Подожди ${Math.ceil((lockedUntil - now) / 1000)} с.` }
    }
    if (current === undefined || !verifyPassword(current)) {
      attempts += 1
      if (attempts >= MAX_ATTEMPTS) {
        lockedUntil = now + LOCK_MS
        attempts = 0
        audit({ event: 'password-change-locked' })
        return { ok: false, error: 'Неверный текущий пароль. Попытки заблокированы на 5 минут.' }
      }
      audit({ event: 'password-change-failed', attempts })
      return { ok: false, error: `Неверный текущий пароль. Осталось попыток: ${MAX_ATTEMPTS - attempts}.` }
    }
  }
  if (password.trim().length < 4) return { ok: false, error: 'Пароль слишком короткий (минимум 4 символа).' }
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password.trim(), salt, 64).toString('hex')
  try {
    writeFileSync(hashesFile(), `scrypt:${salt}:${hash}`, 'utf8')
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
    const raw = readFileSync(hashesFile(), 'utf8').trim()
    const [, salt, hash] = raw.split(':')
    if (!salt || !hash) return false
    const candidate = scryptSync(password.trim(), salt, 64)
    const expected = Buffer.from(hash, 'hex')
    return candidate.length === expected.length && timingSafeEqual(candidate, expected)
  } catch {
    return false
  }
}

export function resetCounters(password: string): { ok: boolean; error?: string; state: LimitState } {
  const now = Date.now()
  if (now < lockedUntil) {
    const left = Math.ceil((lockedUntil - now) / 1000)
    return { ok: false, error: `Слишком много попыток. Подожди ${left} с.`, state: computeState() }
  }
  if (!hasPassword()) {
    return { ok: false, error: 'Сначала задай пароль сброса в настройках.', state: computeState() }
  }
  if (!verifyPassword(password)) {
    attempts += 1
    if (attempts >= MAX_ATTEMPTS) {
      lockedUntil = now + LOCK_MS
      attempts = 0
      audit({ event: 'reset-locked' })
      return { ok: false, error: 'Неверный пароль. Сброс заблокирован на 5 минут.', state: computeState() }
    }
    audit({ event: 'reset-failed', attempts })
    return { ok: false, error: `Неверный пароль. Осталось попыток: ${MAX_ATTEMPTS - attempts}.`, state: computeState() }
  }
  writeRuntime({ resetAt: Date.now() })
  attempts = 0
  audit({ event: 'reset-ok' })
  return { ok: true, state: computeState() }
}
