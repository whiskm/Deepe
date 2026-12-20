export type ExperienceOutcomeKind = 'success' | 'failure'

export interface ExperienceOutcomeEntry {
  eventHash?: string
  at: number
  outcome: ExperienceOutcomeKind
  /** Короткое описание условий применения или сбоя (очищено от секретов и ссылок). */
  condition?: string
}

export type StalenessSignalKind =
  | 'repeated_failures'
  | 'environment_changed'
  | 'better_alternative'
  | 'contradiction'
  | 'version_mismatch'

export interface StalenessSignal {
  kind: StalenessSignalKind
  detectedAt: number
  detail?: string
  relatedId?: string
}

export type FailureCause =
  | 'solution'
  | 'network'
  | 'api_unavailable'
  | 'permissions'
  | 'user_cancelled'
  | 'rate_limit'
  | 'environment_changed'
  | 'other_tool_error'
  | 'unknown'

export const EXTERNAL_FAILURE_CAUSES: ReadonlySet<FailureCause> = new Set<FailureCause>([
  'network',
  'api_unavailable',
  'permissions',
  'user_cancelled',
  'rate_limit',
  'environment_changed',
  'other_tool_error'
])

export const MAX_RECENT_OUTCOMES = 12
export const MAX_STALENESS_SIGNALS = 8
export const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Параметры устойчивого алгоритма оценки доверия и приоритета карточек опыта.
 *
 * Базовая оценка использует байесовское сглаживание (Beta-Binomial posterior mean):
 *   R_base = (successes + PRIOR_STRENGTH * PRIOR_MEAN) / (successes + failures + PRIOR_STRENGTH)
 *
 * Затем R_base смешивается с экспоненциально взвешенным окном последних результатов
 * (RECENCY_DECAY), учитывается мягкая ограниченная поправка пользовательских отзывов,
 * вычитаются ограниченные штрафы за обоснованные признаки устаревания,
 * пометку пересмотра и длительное отсутствие свежих подтверждений.
 */
export const SCORE_CONSTANTS = {
  /** Нейтральный априорный уровень доверия для новых карточек без наблюдений. */
  PRIOR_MEAN: 0.5,
  /** Сила сглаживания выборки (эквивалент 4 нейтральных наблюдений: 2 успеха + 2 неудачи). */
  PRIOR_STRENGTH: 4,
  /** Коэффициент затухания весов в окне последних результатов (от свежего к старому). */
  RECENCY_DECAY: 0.85,
  /** Сглаживание окна последних результатов (эквивалент 1 успеха + 1 неудачи). */
  RECENT_PRIOR_STRENGTH: 2,
  /** Максимальная доля окна последних результатов в итоговой оценке. */
  RECENT_BLEND_MAX: 0.45,
  /** Число недавних наблюдений, при котором окно получает полный вес. */
  RECENT_FULL_COUNT: 5,
  /** Сглаживание пользовательских отзывов: единичный отзыв не обрушивает проверенное решение. */
  USER_FEEDBACK_PRIOR: 6,
  /** Максимальная положительная поправка от пользовательских отзывов. */
  USER_FEEDBACK_MAX_BOOST: 0.05,
  /** Максимальная отрицательная поправка от пользовательских отзывов. */
  USER_FEEDBACK_MAX_PENALTY: 0.08,
  /** После стольких дней без свежих подтверждений включается мягкое пассивное снижение. */
  STALE_AGE_DAYS: 60,
  /** Период полураспада пассивной свежести (дней). */
  AGE_HALF_LIFE_DAYS: 180,
  /** Потолок пассивного снижения только от давности (возраст сам по себе не обнуляет карточку). */
  MAX_PASSIVE_AGE_PENALTY: 0.08,
  /** Штраф за каждый подтверждённый признак устаревания. */
  STALENESS_SIGNAL_PENALTY: 0.09,
  /** Максимальный суммарный штраф за признаки устаревания. */
  MAX_STALENESS_PENALTY: 0.30,
  /** Дополнительный штраф, если карточка помечена для пересмотра. */
  NEEDS_REVIEW_PENALTY: 0.06,
  /** Нижняя граница доверия. */
  MIN_CONFIDENCE: 0.05,
  /** Верхняя граница доверия. */
  MAX_CONFIDENCE: 0.98,
  /**
   * Масштаб поправки приоритета в поиске.
   * Значение строго < 1.0 гарантирует, что (confidence - 0.5) * scale ∈ [-0.38, +0.41],
   * поэтому высокий рейтинг никогда не перевешивает даже одно дополнительное совпадение
   * по релевантности (минимальный вес совпадения = 1).
   */
  SEARCH_PRIORITY_SCALE: 0.85,
  /** Сколько подтверждённых неудач подряд достаточно для пометки на пересмотр. */
  REPEATED_FAILURE_STREAK: 2,
  /** Сколько неудач из последних 5 наблюдений достаточно для пометки на пересмотр. */
  REPEATED_FAILURE_WINDOW_COUNT: 3,
  /** Сколько подтверждённых успехов подряд восстанавливают доверие и снимают пометку пересмотра. */
  RECOVERY_SUCCESS_STREAK: 2,
  /** Порог подтверждённых неудач после восстановления для автоархивации без альтернативы. */
  AUTO_ARCHIVE_FAILURE_STREAK: 3,
  /** Максимальный уровень доверия для автоархивации без альтернативы. */
  AUTO_ARCHIVE_MAX_CONFIDENCE: 0.30,
  /** Порог неудач подряд при наличии подтверждённой более надёжной альтернативы. */
  AUTO_ARCHIVE_WITH_ALT_STREAK: 2,
  /** Минимальное число подтверждённых успехов у альтернативы для замены. */
  ALTERNATIVE_MIN_SUCCESSES: 2,
  /** Минимальный уровень доверия у альтернативы для замены. */
  ALTERNATIVE_MIN_CONFIDENCE: 0.68,
  /** Минимальный перевес доверия альтернативы над проблемной карточкой. */
  ALTERNATIVE_MIN_GAP: 0.20
} as const

export interface ScoreableExperience {
  successes?: number
  failures?: number
  createdAt?: number
  updatedAt?: number
  lastUsedAt?: number | null
  lastSuccessAt?: number | null
  recentOutcomes?: readonly ExperienceOutcomeEntry[]
  stalenessSignals?: readonly StalenessSignal[]
  needsReview?: boolean
  restoredAt?: number | null
  /** Отдельно хранимые сводные отзывы пользователя (мягкая ограниченная поправка). */
  userFeedback?: {
    helped: number
    notHelped: number
    irrelevant: number
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000
}

/**
 * Вычисляет устойчивый уровень доверия к карточке в диапазоне [0.05, 0.98].
 * Новая карточка без наблюдений получает строго нейтральную оценку 0.5.
 * Закрепление (pinned) и ручная правка (userEdited) НЕ повышают доверие искусственно.
 */
export function computeExperienceConfidence(item: ScoreableExperience, now?: number): number {
  const successes = Math.max(0, Number(item.successes ?? 0) || 0)
  const failures = Math.max(0, Number(item.failures ?? 0) || 0)
  const priorWeight = SCORE_CONSTANTS.PRIOR_STRENGTH
  const baseRate = (successes + priorWeight * SCORE_CONSTANTS.PRIOR_MEAN) / (successes + failures + priorWeight)

  // Результаты до восстановления из архива не должны учитываться в окне свежести:
  // иначе старая серия неудач продолжает занижать доверие после restore.
  const restoredAt = item.restoredAt ?? 0
  const recent = Array.isArray(item.recentOutcomes)
    ? item.recentOutcomes.filter(outcome => outcome.at >= restoredAt)
    : []
  let combined = baseRate
  if (recent.length > 0) {
    let weightedSuccess = 0
    let weightSum = 0
    for (let i = recent.length - 1, ageIdx = 0; i >= 0; i--, ageIdx++) {
      const w = Math.pow(SCORE_CONSTANTS.RECENCY_DECAY, ageIdx)
      weightSum += w
      if (recent[i].outcome === 'success') weightedSuccess += w
    }
    const recentPrior = SCORE_CONSTANTS.RECENT_PRIOR_STRENGTH
    const recentRate = (weightedSuccess + recentPrior * SCORE_CONSTANTS.PRIOR_MEAN) / (weightSum + recentPrior)
    const blend = SCORE_CONSTANTS.RECENT_BLEND_MAX * Math.min(1, recent.length / SCORE_CONSTANTS.RECENT_FULL_COUNT)
    combined = (1 - blend) * baseRate + blend * recentRate
  }

  // Пользовательские отзывы учитываются отдельно и мягко: единичный отзыв не обрушивает проверенный метод.
  let feedbackDelta = 0
  if (item.userFeedback) {
    const helped = Math.max(0, Number(item.userFeedback.helped) || 0)
    const notHelped = Math.max(0, Number(item.userFeedback.notHelped) || 0)
    const totalFb = helped + notHelped
    if (totalFb > 0) {
      const balance = (helped - notHelped) / (totalFb + SCORE_CONSTANTS.USER_FEEDBACK_PRIOR)
      feedbackDelta = balance >= 0
        ? Math.min(SCORE_CONSTANTS.USER_FEEDBACK_MAX_BOOST, balance * SCORE_CONSTANTS.USER_FEEDBACK_MAX_BOOST)
        : Math.max(-SCORE_CONSTANTS.USER_FEEDBACK_MAX_PENALTY, balance * SCORE_CONSTANTS.USER_FEEDBACK_MAX_PENALTY)
    }
  }

  let agePenalty = 0
  if (now !== undefined && Number.isFinite(now)) {
    const anchor = item.lastSuccessAt ?? item.lastUsedAt ?? item.createdAt ?? item.updatedAt
    if (anchor !== undefined && anchor !== null && Number.isFinite(anchor) && anchor > 0 && now > anchor) {
      const days = (now - anchor) / DAY_MS
      if (days > SCORE_CONSTANTS.STALE_AGE_DAYS) {
        const excess = days - SCORE_CONSTANTS.STALE_AGE_DAYS
        agePenalty = SCORE_CONSTANTS.MAX_PASSIVE_AGE_PENALTY * (1 - Math.pow(2, -excess / SCORE_CONSTANTS.AGE_HALF_LIFE_DAYS))
      }
    }
  }

  const signals = Array.isArray(item.stalenessSignals) ? item.stalenessSignals : []
  const distinctSignals = new Set(signals.map(s => s.kind)).size
  const stalenessPenalty = Math.min(
    SCORE_CONSTANTS.MAX_STALENESS_PENALTY,
    distinctSignals * SCORE_CONSTANTS.STALENESS_SIGNAL_PENALTY
  )
  const reviewPenalty = item.needsReview ? SCORE_CONSTANTS.NEEDS_REVIEW_PENALTY : 0

  return round4(
    clamp(
      combined + feedbackDelta - agePenalty - stalenessPenalty - reviewPenalty,
      SCORE_CONSTANTS.MIN_CONFIDENCE,
      SCORE_CONSTANTS.MAX_CONFIDENCE
    )
  )
}

/**
 * Ограниченная поправка приоритета для сортировки поисковой выдачи.
 * Всегда лежит в (-0.5, +0.5), чтобы не перебивать релевантность текущей задаче.
 */
export function searchPriorityOffset(item: ScoreableExperience, now?: number): number {
  const confidence = computeExperienceConfidence(item, now)
  return (confidence - SCORE_CONSTANTS.PRIOR_MEAN) * SCORE_CONSTANTS.SEARCH_PRIORITY_SCALE
}

/** Подсчёт серии недавних результатов определённого типа (после restoredAt, если задано). */
export function countTrailingOutcomes(
  outcomes: readonly ExperienceOutcomeEntry[],
  kind: ExperienceOutcomeKind,
  sinceAt = 0
): number {
  let count = 0
  for (let i = outcomes.length - 1; i >= 0; i--) {
    if (outcomes[i].at < sinceAt) break
    if (outcomes[i].outcome === kind) count++
    else break
  }
  return count
}

/** Сколько подтверждённых неудач произошло в последних N записях (после sinceAt). */
export function countRecentFailures(
  outcomes: readonly ExperienceOutcomeEntry[],
  windowSize = 5,
  sinceAt = 0
): number {
  let seen = 0
  let failures = 0
  for (let i = outcomes.length - 1; i >= 0 && seen < windowSize; i--) {
    if (outcomes[i].at < sinceAt) break
    seen++
    if (outcomes[i].outcome === 'failure') failures++
  }
  return failures
}

/** Сколько всего подтверждённых неудач в истории recentOutcomes произошло после sinceAt. */
export function countFailuresSince(outcomes: readonly ExperienceOutcomeEntry[], sinceAt = 0): number {
  let count = 0
  for (const entry of outcomes) {
    if (entry.at >= sinceAt && entry.outcome === 'failure') count++
  }
  return count
}

// Классификация внешних сбоев, за которые нельзя наказывать карточку опыта.
// Коды ошибок только целым словом: ModuleNotFoundError содержит eNotFound.
const NETWORK_ERR = /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ERR_NETWORK|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|UND_ERR_CONNECT_TIMEOUT)\b|getaddrinfo|socket hang up|fetch failed|network error|timed? ?out|нет подключения к интернету|нет сети|сетевой сбой|тайм-?аут|время ожидания истекло|связь(?: с api)? прервалась/iu
const API_ERR = /\bHTTP\s*(?:502|503|504)\b|\b(?:502\s+bad gateway|503\s+service unavailable|504\s+gateway timeout)\b|service unavailable|bad gateway|gateway timeout|сервис временно недоступен|api недоступн/iu
const RATE_LIMIT_ERR = /\bHTTP\s*429\b|\b429\s+too many requests\b|rate limit|too many requests|quota exceeded|исчерпан(?:а|ы)? (?:лимит|квота|бюджет)|превышен лимит/iu
const PERMISSION_ERR = /\b(?:EACCES|EPERM)\b|access(?: is)? denied|permission denied|отказано в доступе|недостаточно прав|требуются права администратора|запрещено политикой|доступ запрещён/iu
const CANCELLED_ERR = /пользователь (?:отклонил|отменил|прервал|вернул)|отменено пользователем|операция отменена|прервано пользователем|\baborted by user\b|\bcancell?ed by user\b/iu
const ENV_CHANGED_ERR = /не является внутренней или внешней командой|command not found|is not recognized as an internal or external command|unsupported (?:os|platform|version)|не поддерживается в (?:этой|данной) версии/iu

/**
 * Определяет, вызван ли сбой инструмента внешними обстоятельствами,
 * не связанными с качеством самого сохранённого решения.
 */
export function classifyExternalFailure(output: string): FailureCause | null {
  if (!output || !output.trim()) return null
  if (CANCELLED_ERR.test(output)) return 'user_cancelled'
  if (RATE_LIMIT_ERR.test(output)) return 'rate_limit'
  if (API_ERR.test(output)) return 'api_unavailable'
  if (NETWORK_ERR.test(output)) return 'network'
  if (PERMISSION_ERR.test(output)) return 'permissions'
  if (ENV_CHANGED_ERR.test(output)) return 'environment_changed'
  return null
}

export function isExternalFailureCause(cause: FailureCause): boolean {
  return EXTERNAL_FAILURE_CAUSES.has(cause)
}
