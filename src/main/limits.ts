import { app } from 'electron'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import { dayStart, totalsSince, weekStart } from './ledger'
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
  const startDay = Math.max(dayStart(), resetAt)
  const startWeek = Math.max(weekStart(), resetAt)
  const spentToday = totalsSince(startDay).cost
  const spentWeek = totalsSince(startWeek).cost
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

export function checkBudget(): { allowed: boolean; warning?: string; state: LimitState } {
  const state = computeState()
  if (!state.enabled) return { allowed: true, state }
  if (!state.exceeded) return { allowed: true, state }
  const limitText =
    state.dayLimit && state.spentToday >= state.dayLimit
      ? `дневной лимит $${state.dayLimit.toFixed(2)}`
      : `недельный лимит $${state.weekLimit?.toFixed(2)}`
  if (state.mode === 'hard') {
    return { allowed: false, warning: `Исчерпан ${limitText}. Сбросить можно паролем в Настройках → Лимиты.`, state }
  }
  return { allowed: true, warning: `Исчерпан ${limitText}, но режим позволяет продолжать.`, state }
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

export function setPassword(password: string): { ok: boolean; error?: string } {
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
