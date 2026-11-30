/**
 * Расходы «Погружения» (ТЗ, раздел 2 «Лимиты» и раздел 4 «Резерв бюджета»).
 *
 * Запрос режима проверяет два лимита приложения (src/main/limits.ts): общий недельный и лимит
 * «Погружения» (окно в часах или днях и, если задан, предел на одну задачу). Лимит обычного чата
 * режим не трогает.
 *
 * Резерв: перед каждым платным вызовом резервируется средняя фактическая стоимость прошлых вызовов
 * той же модели с тем же уровнем размышления. Пачка участников идёт параллельно, только если остатка
 * хватает на сумму резервов; иначе и без истории — по одному с проверкой остатка перед каждым.
 * Поэтому жёсткий порог может быть превышен не больше чем на один вызов.
 */
import { get } from './settings'
import { computeState, exceededText } from './limits'
import { entriesSince, type SpendEntry } from './ledger'
import { limitText, strictest, usd, type LimitMode } from '../shared/limits'

export type BudgetMode = LimitMode | 'none'

export interface BudgetView {
  /** остаток до ближайшего порога с учётом резервов; Infinity — порогов нет */
  remaining: number
  /** сработавший порог словами («лимит «Погружение» ($1.00 за 24 ч)»); null — не исчерпан */
  exceeded: string | null
  /** применимые пороги для строки статуса */
  threshold?: string
  /** реакция сработавшего порога; без исчерпания — самая строгая из действующих */
  mode: BudgetMode
}

/** Резервы вызовов «Погружения», которые сейчас идут. */
let reserved = 0

export function budgetView(taskSpent: number): BudgetView {
  const state = computeState('immersion')
  if (!state.enabled) return { remaining: Infinity, exceeded: null, mode: 'none' }
  const rows: Array<{ rest: number; text: string; label: string; mode: LimitMode }> = []
  for (const info of state.limits) {
    if (!info.enabled || info.id === 'chat') continue
    rows.push({ rest: info.usd - info.spent, text: exceededText(info), label: `${info.id === 'week' ? 'неделя' : '«Погружение»'} ${limitText(info)}`, mode: info.mode })
    if (info.id === 'immersion' && info.taskUsd) {
      rows.push({ rest: info.taskUsd - taskSpent, text: `предел ${usd(info.taskUsd)} на задачу «Погружения»`, label: `${usd(info.taskUsd)} на задачу`, mode: info.mode })
    }
  }
  if (rows.length === 0) return { remaining: Infinity, exceeded: null, mode: 'none' }
  const threshold = rows.map((r) => r.label).join(', ')
  const hits = rows.filter((r) => r.rest <= 1e-9)
  const remaining = Math.min(...rows.map((r) => r.rest)) - reserved
  if (hits.length > 0) {
    const mode = strictest(hits.map((r) => r.mode)) as LimitMode
    const hit = hits.find((r) => r.mode === mode) ?? hits[0]
    return { remaining, exceeded: hit.text, threshold, mode }
  }
  return { remaining, exceeded: null, threshold, mode: strictest(rows.map((r) => r.mode)) ?? 'none' }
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

export function reserve(amount: number): () => void {
  if (amount <= 0) return () => {}
  reserved += amount
  let released = false
  return () => {
    if (released) return
    released = true
    reserved = Math.max(0, reserved - amount)
  }
}

/** Уровень размышления в записях ledger обычного чата (для оценки резерва). */
export function chatEffortTag(hasImages: boolean): string {
  if (!get<boolean>('model.thinking')) return 'none'
  const text = String(get<string>('model.reasoningEffort') ?? 'high')
  const vision = String(get<string>('model.visionEffort') ?? 'same')
  return hasImages && vision !== 'same' ? vision : text
}
