/**
 * Расходы «Погружения» (ТЗ, раздел 2 «Лимиты» и раздел 4 «Резерв бюджета»).
 *
 * Профили: shared — общий бюджет приложения (limits.*), own — свой бюджет режима (на задачу, сутки, неделю),
 * none — без денежного лимита (расход только учитывается). Записи ledger помечены профилем, поэтому
 * остатки считаются раздельно: общий — обычный чат и shared, свой — только own.
 *
 * Резерв: перед каждым платным вызовом резервируется средняя фактическая стоимость прошлых вызовов
 * той же модели с тем же уровнем размышления. Пачка участников идёт параллельно, только если остатка
 * хватает на сумму резервов; иначе и без истории — по одному с проверкой остатка перед каждым.
 * Поэтому жёсткий порог может быть превышен не больше чем на один вызов.
 */
import { get } from './settings'
import { computeState } from './limits'
import { dayStart, entriesSince, weekStart, type SpendEntry } from './ledger'
import type { OwnBudget, SpendProfile } from '../shared/immersion'

export type BudgetMode = 'hard' | 'soft' | 'warn' | 'none'

export interface BudgetView {
  /** остаток до ближайшего порога с учётом резервов; Infinity — порогов нет */
  remaining: number
  /** сработавший порог словами («$0.50 на задачу»); null — не исчерпан */
  exceeded: string | null
  /** применимые пороги для строки статуса */
  threshold?: string
  mode: BudgetMode
}

/** $0.50, $1.00; мелкие пороги — с четырьмя знаками ($0.0040). */
function usd(v: number): string {
  return `$${v >= 0.01 ? v.toFixed(2) : v.toFixed(4)}`
}

/** Резервы вызовов, которые сейчас идут: отдельно для общего и своего бюджета. */
const reserved: Record<'shared' | 'own', number> = { shared: 0, own: 0 }

function ownSpentSince(since: number): number {
  let sum = 0
  for (const e of entriesSince(since)) if (e.profile === 'own') sum += e.costUsd
  return sum
}

export function budgetView(profile: SpendProfile, own: OwnBudget, taskSpent: number): BudgetView {
  if (profile === 'none') return { remaining: Infinity, exceeded: null, mode: 'none' }
  if (profile === 'shared') {
    const state = computeState()
    if (!state.enabled) return { remaining: Infinity, exceeded: null, mode: 'none' }
    const left: Array<[number, string]> = []
    if (state.dayLimit) left.push([state.dayLimit - state.spentToday, `дневной лимит ${usd(state.dayLimit)}`])
    if (state.weekLimit) left.push([state.weekLimit - state.spentWeek, `недельный лимит ${usd(state.weekLimit)}`])
    return view(left, reserved.shared, state.mode as BudgetMode, [state.dayLimit ? `${usd(state.dayLimit)} в сутки` : '', state.weekLimit ? `${usd(state.weekLimit)} в неделю` : ''])
  }
  const rolling = own.windowKind === 'rolling'
  const now = Date.now()
  const left: Array<[number, string]> = []
  if (own.taskUsd) left.push([own.taskUsd - taskSpent, `порог ${usd(own.taskUsd)} на задачу`])
  if (own.dayUsd) left.push([own.dayUsd - ownSpentSince(rolling ? now - 86_400_000 : dayStart()), `порог ${usd(own.dayUsd)} в сутки`])
  if (own.weekUsd) left.push([own.weekUsd - ownSpentSince(rolling ? now - 7 * 86_400_000 : weekStart()), `порог ${usd(own.weekUsd)} в неделю`])
  return view(left, reserved.own, own.mode, [
    own.taskUsd ? `${usd(own.taskUsd)} на задачу` : '',
    own.dayUsd ? `${usd(own.dayUsd)} в сутки` : '',
    own.weekUsd ? `${usd(own.weekUsd)} в неделю` : ''
  ])
}

function view(left: Array<[number, string]>, inFlight: number, mode: BudgetMode, labels: string[]): BudgetView {
  const threshold = labels.filter(Boolean).join(', ') || undefined
  if (left.length === 0) return { remaining: Infinity, exceeded: null, threshold, mode }
  const hit = left.find(([rest]) => rest <= 1e-9)
  const remaining = Math.min(...left.map(([rest]) => rest)) - inFlight
  return { remaining, exceeded: hit ? hit[1] : null, threshold, mode }
}

/**
 * Средняя фактическая стоимость вызова этой модели с этим уровнем размышления по ledger
 * (последние 60 дней, до 50 вызовов). null — истории нет.
 */
export function estimateCall(model: string, effort: string): number | null {
  const since = Date.now() - 60 * 86_400_000
  const same: SpendEntry[] = []
  for (const e of entriesSince(since)) if (e.model === model && e.effort === effort && e.costUsd > 0) same.push(e)
  if (same.length === 0) return null
  const last = same.slice(-50)
  return last.reduce((s, e) => s + e.costUsd, 0) / last.length
}

export function reserve(profile: SpendProfile, amount: number): () => void {
  if (profile === 'none' || amount <= 0) return () => {}
  const key = profile === 'own' ? 'own' : 'shared'
  reserved[key] += amount
  let released = false
  return () => {
    if (released) return
    released = true
    reserved[key] = Math.max(0, reserved[key] - amount)
  }
}

/** Уровень размышления в записях ledger обычного чата (для оценки резерва). */
export function chatEffortTag(hasImages: boolean): string {
  if (!get<boolean>('model.thinking')) return 'none'
  const text = String(get<string>('model.reasoningEffort') ?? 'high')
  const vision = String(get<string>('model.visionEffort') ?? 'same')
  return hasImages && vision !== 'same' ? vision : text
}
