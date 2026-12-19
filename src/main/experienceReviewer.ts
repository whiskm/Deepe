import { randomUUID } from 'node:crypto'
import {
  ExperienceError,
  type Experience,
  type ExperienceDraft,
  type StalenessSignal
} from '../shared/experience'
import {
  buildReviewBatchPrompt,
  compactReviewReport,
  MAX_REVIEW_LLM_BATCHES,
  MAX_REVIEW_PROPOSALS,
  MAX_REVIEW_REPORTS,
  parseReviewBatchResponse,
  REVIEW_BATCH_SIZE,
  runLocalReviewAnalysis,
  WEEKLY_REVIEW_INTERVAL_MS,
  type ExperienceProposal,
  type ExperienceReviewReport,
  type ExperienceReviewState,
  type ProposalStatus,
  type ReviewCandidatePair,
  type ReviewPairFinding
} from '../shared/experienceReview'
import { isUnsafeExperienceCard } from '../shared/experienceLearn'
import type { ExperienceReviewProgress } from '../shared/experienceUi'
import type { ExperienceStore } from './experienceStore'
import type { SpendEntry } from './ledger'
import { incompleteReason, streamCompletion, type CompletionResult, type StreamOptions } from './llm'
import { estimateCost, PRICES } from './pricing'

const META_KEY_STATE = 'review_state'
const META_KEY_REPORTS = 'review_reports'
const META_KEY_PROPOSALS = 'review_proposals'

const DEFAULT_MODEL = 'deepseek-flash'
const DEFAULT_TIMEOUT_MS = 25_000
const MAX_TOKENS = 1100
const DEFAULT_STARTUP_DELAY_MS = 60_000
const DEFAULT_CHECK_INTERVAL_MS = 60 * 60 * 1000
const BASE_RETRY_BACKOFF_MS = 60 * 60 * 1000
const MAX_RETRY_BACKOFF_MS = 24 * 60 * 60 * 1000
const REPORTS_META_BUDGET_BYTES = 480 * 1024

function retryBackoffMs(failures: number): number {
  return Math.min(MAX_RETRY_BACKOFF_MS, BASE_RETRY_BACKOFF_MS * Math.pow(2, Math.max(0, failures - 1)))
}

export interface ExperienceReviewerOptions {
  store: ExperienceStore
  /** Включены ли память и обучение (доступ к хранилищу опыта). */
  storeEnabled: () => boolean
  /** Включено ли автоматическое обучение (разрешает платные фоновые запросы к DeepSeek). */
  autoLearnEnabled: () => boolean
  /** Включена ли автоматическая еженедельная ревизия по расписанию. */
  weeklyReviewEnabled?: () => boolean
  apiConfig: () => { apiKey: string; baseUrl: string } | null
  checkMainBudget: (scope: 'chat' | 'immersion', reserveUsd: number) => { allowed: boolean; needsApproval?: boolean }
  dailyBudgetUsd: () => number
  spentTodayUsd: () => number
  recordSpend: (entry: SpendEntry) => void
  onLimitsUpdated?: () => void
  onProgress?: (progress: ExperienceReviewProgress) => void
  isBusy?: () => boolean
  complete?: (opts: StreamOptions) => Promise<CompletionResult>
  model?: () => string
  timeoutMs?: number
  /** Управляемый источник времени для детерминированного тестирования. */
  now?: () => number
  startupDelayMs?: number
  checkIntervalMs?: number
}

export interface ReviewRunOutcome {
  status: 'completed' | 'partial' | 'skipped' | 'aborted' | 'already_running' | 'error'
  reason: string
  report: ExperienceReviewReport | null
}

export interface AcceptProposalResult {
  status: 'applied' | 'conflict' | 'missing' | 'invalid'
  proposal?: ExperienceProposal
  resultCard?: Experience
}

function defaultState(): ExperienceReviewState {
  return {
    lastSuccessAt: null,
    lastAttemptAt: null,
    consecutiveFailures: 0,
    nextRetryAt: null,
    inProgressSince: null
  }
}

function idleProgress(): ExperienceReviewProgress {
  return { running: false, phase: 'idle', detail: '', startedAt: null }
}

function yieldEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

function mergeDraftHeuristic(primary: Experience, secondary: Experience): ExperienceDraft {
  const tags = [...new Set([...primary.tags, ...secondary.tags])].slice(0, 6)
  const attempts = primary.kind === 'repair'
    ? [...new Set([...primary.attempts, ...secondary.attempts])].slice(0, 5)
    : []
  return {
    kind: primary.kind,
    title: primary.title,
    situation: primary.situation.length >= secondary.situation.length ? primary.situation : secondary.situation,
    error: primary.kind === 'repair' ? (primary.error || secondary.error) : '',
    cause: primary.kind === 'repair' ? (primary.cause || secondary.cause) : '',
    attempts,
    fix: primary.fix,
    check: primary.check || secondary.check,
    tags
  }
}

function pickPreferredTarget(a: Experience, b: Experience): [Experience, Experience] {
  // Закреплённая карточка всегда остаётся основной и не может быть поглощена при слиянии.
  if (a.pinned !== b.pinned) return a.pinned ? [a, b] : [b, a]
  if (b.confidence !== a.confidence) return b.confidence > a.confidence ? [b, a] : [a, b]
  if (b.successes !== a.successes) return b.successes > a.successes ? [b, a] : [a, b]
  return b.updatedAt > a.updatedAt ? [b, a] : [a, b]
}

function proposalSignature(p: Pick<ExperienceProposal, 'kind' | 'cardIds'>): string {
  return `${p.kind}:${[...p.cardIds].sort().join(',')}`
}

/**
 * Еженедельный фоновый ревизор накопленного опыта Дипи.
 *
 * Сначала выполняет быстрый локальный анализ всей активной базы (инвертированный индекс,
 * маркеры версий/ОС/кодов ошибок, статистика отказов, поиск альтернатив), а затем при
 * включённом автообучении и наличии бюджета уточняет отобранные пары небольшими пакетами
 * через DeepSeek. Никогда не отправляет базу целиком, не перезаписывает правки пользователя
 * и не архивирует/объединяет закреплённые карточки автоматически.
 */
export class ExperienceReviewer {
  private epoch = 0
  private stopped = false
  private startupTimer: NodeJS.Timeout | null = null
  private intervalTimer: NodeJS.Timeout | null = null
  private progress: ExperienceReviewProgress = idleProgress()
  private activeRun: {
    epoch: number
    controller: AbortController
    promise: Promise<ReviewRunOutcome>
  } | null = null
  /** Сериализация чтения-изменения-записи experience_meta между ревизией и предложениями. */
  private metaQueue: Promise<void> = Promise.resolve()

  private serialMeta<T>(run: () => Promise<T>): Promise<T> {
    const result = this.metaQueue.then(run, run)
    this.metaQueue = result.then(() => {}, () => {})
    return result
  }

  /** Контекст для записи метаданных: отменяется очисткой памяти/сменой epoch и отключением. */
  private metaCtx(runEpoch: number): { sources: () => string[] } {
    return {
      sources: () => {
        if (runEpoch !== this.epoch || this.stopped || !this.options.storeEnabled()) {
          throw new ExperienceError('untrusted')
        }
        return []
      }
    }
  }

  constructor(private readonly options: ExperienceReviewerOptions) {}

  private now(): number {
    return this.options.now ? this.options.now() : Date.now()
  }

  private setProgress(phase: ExperienceReviewProgress['phase'], detail: string, startedAt: number | null): void {
    this.progress = {
      running: phase !== 'idle',
      phase,
      detail,
      startedAt
    }
    try {
      this.options.onProgress?.({ ...this.progress })
    } catch {
      // Ошибка слушателя UI не должна прерывать ревизию.
    }
  }

  getProgress(): ExperienceReviewProgress {
    return { ...this.progress }
  }

  private alive(runEpoch: number, signal: AbortSignal): string | null {
    if (this.stopped) return 'shutdown'
    if (runEpoch !== this.epoch) return 'invalidated'
    if (signal.aborted) return 'aborted'
    if (!this.options.storeEnabled()) return 'disabled'
    return null
  }

  /** Запустить фоновый планировщик еженедельной ревизии. */
  start(): void {
    if (this.stopped) return
    if (this.startupTimer || this.intervalTimer) return
    const startupDelay = this.options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS
    const checkInterval = this.options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS

    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      void this.checkScheduled()
    }, startupDelay)
    this.startupTimer.unref?.()

    this.intervalTimer = setInterval(() => {
      void this.checkScheduled()
    }, checkInterval)
    this.intervalTimer.unref?.()
  }

  /** Остановить таймеры и отменить активную ревизию (без запрета ручного запуска). */
  cancel(): void {
    if (this.activeRun) {
      this.activeRun.controller.abort()
    }
  }

  /** Инвалидировать активную ревизию (при очистке памяти или отключении обучения). */
  invalidate(): void {
    this.epoch++
    this.cancel()
  }

  /** Корректная остановка планировщика и активной ревизии при закрытии приложения. */
  async shutdown(): Promise<void> {
    this.stopped = true
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer)
      this.intervalTimer = null
    }
    this.cancel()
    if (this.activeRun) {
      await this.activeRun.promise.catch(() => {})
    }
  }

  isRunning(): boolean {
    return this.activeRun !== null
  }

  /** Проверяет, пора ли выполнить плановую еженедельную ревизию (одна пропущенная после долгого перерыва). */
  async checkScheduled(): Promise<ReviewRunOutcome> {
    if (this.stopped) return { status: 'skipped', reason: 'shutdown', report: null }
    if (!this.options.storeEnabled()) return { status: 'skipped', reason: 'disabled', report: null }
    if (this.options.weeklyReviewEnabled && !this.options.weeklyReviewEnabled()) {
      return { status: 'skipped', reason: 'weekly_disabled', report: null }
    }
    if (this.activeRun) return { status: 'already_running', reason: 'already_running', report: null }
    if (this.options.isBusy?.()) return { status: 'skipped', reason: 'busy', report: null }
    if (!this.options.store.hasDatabase()) return { status: 'skipped', reason: 'no_database', report: null }

    let state: ExperienceReviewState
    try {
      state = await this.getState()
    } catch (err) {
      return {
        status: 'error',
        reason: err instanceof ExperienceError ? err.code : 'storage',
        report: null
      }
    }
    const currentNow = this.now()
    // inProgressSince без активного прогона — след прошлого аварийного завершения.
    // Такую ревизию нужно восстановить, даже если прежний успешный прогон был недавно.
    const interrupted = state.inProgressSince !== null

    if (!interrupted && state.nextRetryAt !== null && currentNow < state.nextRetryAt) {
      return { status: 'skipped', reason: 'backoff', report: null }
    }

    if (!interrupted && state.lastSuccessAt !== null && currentNow - state.lastSuccessAt < WEEKLY_REVIEW_INTERVAL_MS) {
      return { status: 'skipped', reason: 'not_due', report: null }
    }

    return this.runReview({ force: false })
  }

  /** Запустить ревизию (вручную или по расписанию). Параллельный запуск исключён. */
  runReview(opts: { force?: boolean } = {}): Promise<ReviewRunOutcome> {
    if (this.stopped) return Promise.resolve({ status: 'aborted', reason: 'shutdown', report: null })
    if (!this.options.storeEnabled()) return Promise.resolve({ status: 'skipped', reason: 'disabled', report: null })
    if (this.activeRun) return Promise.resolve({ status: 'already_running', reason: 'already_running', report: null })
    if (!opts.force && this.options.isBusy?.()) {
      return Promise.resolve({ status: 'skipped', reason: 'busy', report: null })
    }

    const runEpoch = this.epoch
    const controller = new AbortController()
    const promise = this.executeRun(runEpoch, controller, Boolean(opts.force))
      .catch((): ReviewRunOutcome => ({ status: 'error', reason: 'review_failed', report: null }))
      .finally(() => {
        if (this.activeRun?.controller === controller) {
          this.activeRun = null
        }
        this.setProgress('idle', '', null)
      })

    this.activeRun = { epoch: runEpoch, controller, promise }
    return promise
  }

  private makeCtx(runEpoch: number, signal: AbortSignal) {
    return {
      sources: () => {
        if (this.alive(runEpoch, signal)) throw new ExperienceError('untrusted')
        return []
      }
    }
  }

  private async executeRun(
    runEpoch: number,
    controller: AbortController,
    force: boolean
  ): Promise<ReviewRunOutcome> {
    const startedAt = this.now()
    const stop0 = this.alive(runEpoch, controller.signal)
    if (stop0) return { status: stop0 === 'disabled' ? 'skipped' : 'aborted', reason: stop0, report: null }

    if (!this.options.store.hasDatabase()) {
      return { status: 'skipped', reason: 'no_database', report: null }
    }
    if (!await this.options.store.canEncrypt()) {
      return { status: 'skipped', reason: 'encryption', report: null }
    }

    const ctx = this.makeCtx(runEpoch, controller.signal)
    let state: ExperienceReviewState
    try {
      state = await this.getState()
    } catch (err) {
      return { status: 'error', reason: err instanceof ExperienceError ? err.code : 'storage', report: null }
    }

    const interrupted = state.inProgressSince !== null
    if (!force && !interrupted && state.nextRetryAt !== null && startedAt < state.nextRetryAt) {
      return { status: 'skipped', reason: 'backoff', report: null }
    }
    if (!force && !interrupted && state.lastSuccessAt !== null && startedAt - state.lastSuccessAt < WEEKLY_REVIEW_INTERVAL_MS) {
      return { status: 'skipped', reason: 'not_due', report: null }
    }

    this.setProgress('local', 'Подготовка и загрузка активных записей…', startedAt)

    // Фиксируем начало попытки (для восстановления после аварийного прерывания).
    const attemptState: ExperienceReviewState = {
      ...state,
      lastAttemptAt: startedAt,
      inProgressSince: startedAt
    }
    try {
      await this.options.store.writeMeta(ctx, META_KEY_STATE, attemptState)
    } catch (err) {
      const stop = this.alive(runEpoch, controller.signal)
      if (stop) return { status: stop === 'disabled' ? 'skipped' : 'aborted', reason: stop, report: null }
      return { status: 'error', reason: err instanceof ExperienceError ? err.code : 'storage', report: null }
    }

    const report: ExperienceReviewReport = {
      id: 'rev-' + randomUUID().replaceAll('-', '').slice(0, 16),
      startedAt,
      finishedAt: startedAt,
      status: 'completed',
      checkedCount: 0,
      duplicates: [],
      contradictions: [],
      differentContexts: [],
      staleIds: [],
      priorityChanges: [],
      archived: [],
      repeatedFailureIds: [],
      proposalIds: [],
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      usedLlm: false,
      errors: []
    }

    const pushDuplicateProposal = (
      a: Experience,
      b: Experience,
      relation: 'exact_duplicate' | 'semantic_duplicate',
      reason: string,
      source: 'local' | 'llm',
      mergedDraft?: ExperienceDraft
    ): ExperienceProposal => {
      const [target, secondary] = pickPreferredTarget(a, b)
      report.duplicates.push({ cardIds: [a.id, b.id], relation, reason })
      if (secondary.pinned) {
        // Обе карточки закреплены: объединять автоматически нельзя, создаём предложение на ручной пересмотр.
        return {
          id: 'prop-' + randomUUID().replaceAll('-', '').slice(0, 16),
          kind: 'review',
          status: 'pending',
          createdAt: startedAt,
          resolvedAt: null,
          cardIds: [target.id, secondary.id],
          cardRevisions: { [target.id]: target.revision, [secondary.id]: secondary.revision },
          targetId: target.id,
          reason: `${reason} Обе записи закреплены — сравните и при необходимости отредактируйте вручную.`,
          source
        }
      }
      return {
        id: 'prop-' + randomUUID().replaceAll('-', '').slice(0, 16),
        kind: 'merge',
        status: 'pending',
        createdAt: startedAt,
        resolvedAt: null,
        cardIds: [target.id, secondary.id],
        cardRevisions: { [target.id]: target.revision, [secondary.id]: secondary.revision },
        targetId: target.id,
        reason,
        suggestedDraft: mergedDraft ?? mergeDraftHeuristic(target, secondary),
        source
      }
    }

    try {
      const activeCards = await this.options.store.list(false)
      const stopAfterList = this.alive(runEpoch, controller.signal)
      if (stopAfterList) {
        return await this.finalizeAborted(runEpoch, state, report, stopAfterList)
      }

      if (activeCards.length === 0) {
        report.finishedAt = this.now()
        this.setProgress('saving', 'Сохранение отчёта…', startedAt)
        await this.persistSuccess(ctx, runEpoch, controller.signal, state, report, [])
        return { status: 'completed', reason: 'empty', report }
      }

      // 1. Локальный анализ всей активной базы без вызовов API.
      this.setProgress('local', `Локальный анализ записей (${activeCards.length})…`, startedAt)
      const local = runLocalReviewAnalysis(activeCards, startedAt)
      report.checkedCount = local.checkedCount
      report.differentContexts.push(...local.differentContextPairs)
      const cardById = new Map(activeCards.map(c => [c.id, c]))
      const newProposals: ExperienceProposal[] = []

      // Точные дубликаты: формируем предложение объединения (не удаляем и не сливаем молча).
      for (const pair of local.exactDuplicates) {
        newProposals.push(
          pushDuplicateProposal(
            pair.a,
            pair.b,
            'exact_duplicate',
            'Полный дубликат решения для одинаковых условий.',
            'local'
          )
        )
      }

      // 2. При включённом автообучении уточняем отобранные пары пакетами через DeepSeek.
      // Карточки с внедрёнными инструкциями в модель не отправляем.
      const candidatePairs: ReviewCandidatePair[] = [
        ...local.semanticCandidates,
        ...local.contradictionCandidates
      ].filter(p => !isUnsafeExperienceCard(p.a) && !isUnsafeExperienceCard(p.b))
        .slice(0, REVIEW_BATCH_SIZE * MAX_REVIEW_LLM_BATCHES)

      const failingAssessments = local.assessments.filter(a =>
        a.repeatedFailures && !(a.autoArchive && !a.card.pinned) && !isUnsafeExperienceCard(a.card) &&
        (!a.alternativeId || !cardById.get(a.alternativeId) || !isUnsafeExperienceCard(cardById.get(a.alternativeId)!)))
      const llmAnalyzedPairs = new Set<string>()
      const llmSignalsByCard = new Map<string, StalenessSignal[]>()

      if (this.options.autoLearnEnabled() && (candidatePairs.length > 0 || failingAssessments.length > 0)) {
        const api = this.options.apiConfig()
        if (api?.apiKey) {
          const batches: {
            pairs: ReviewCandidatePair[]
            failing: { card: Experience; alternative?: Experience }[]
          }[] = []

          for (let i = 0; i < candidatePairs.length; i += REVIEW_BATCH_SIZE) {
            batches.push({
              pairs: candidatePairs.slice(i, i + REVIEW_BATCH_SIZE),
              failing: []
            })
          }
          if (failingAssessments.length > 0) {
            const failingItems = failingAssessments.slice(0, 4).map(a => ({
              card: a.card,
              alternative: a.alternativeId ? cardById.get(a.alternativeId) : undefined
            }))
            if (batches.length > 0 && batches[0].pairs.length <= REVIEW_BATCH_SIZE) {
              batches[0].failing = failingItems
            } else {
              batches.push({ pairs: [], failing: failingItems })
            }
          }

          const model = this.options.model?.() || DEFAULT_MODEL
          const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
          const complete = this.options.complete ?? streamCompletion
          const price = PRICES[model] ?? PRICES[DEFAULT_MODEL]
          const cappedBatches = batches.slice(0, MAX_REVIEW_LLM_BATCHES)

          for (let bIdx = 0; bIdx < cappedBatches.length; bIdx++) {
            const batch = cappedBatches[bIdx]
            await yieldEventLoop()
            const stopBatch = this.alive(runEpoch, controller.signal)
            if (stopBatch) {
              return await this.finalizeAborted(runEpoch, state, report, stopBatch)
            }
            if (!this.options.autoLearnEnabled()) {
              report.errors.push('auto_learn_disabled')
              break
            }

            this.setProgress('llm', `Семантическая проверка через модель (пакет ${bIdx + 1} из ${cappedBatches.length})…`, startedAt)

            const messages = buildReviewBatchPrompt(batch.pairs, batch.failing)
            const bytes = Buffer.byteLength(JSON.stringify(messages)) + 128
            const reserve = (bytes * price.inputMiss + MAX_TOKENS * price.output) / 1_000_000

            const mainBudget = this.options.checkMainBudget('chat', reserve)
            if (!mainBudget.allowed || mainBudget.needsApproval) {
              report.errors.push('main_budget')
              break
            }
            const cap = this.options.dailyBudgetUsd()
            if (cap !== 0 && !(this.options.spentTodayUsd() + reserve <= cap)) {
              report.errors.push('learn_budget')
              break
            }

            let completion: CompletionResult
            const timer = setTimeout(() => controller.abort(), timeoutMs)
            try {
              completion = await complete({
                baseUrl: api.baseUrl,
                apiKey: api.apiKey,
                model,
                messages,
                temperature: 0.1,
                maxTokens: MAX_TOKENS,
                thinking: false,
                jsonOutput: true,
                signal: controller.signal
              })
            } catch {
              if (controller.signal.aborted || this.stopped || runEpoch !== this.epoch) {
                return await this.finalizeAborted(
                  runEpoch,
                  state,
                  report,
                  runEpoch !== this.epoch ? 'invalidated' : 'aborted'
                )
              }
              report.errors.push('llm_request_failed')
              break
            } finally {
              clearTimeout(timer)
            }

            // Фиксируем фактический расход токенов строго один раз за состоявшийся вызов.
            const tokensIn = Number(completion.usage?.prompt_tokens ?? 0)
            const tokensOut = Number(completion.usage?.completion_tokens ?? 0)
            const cacheHit = Number(completion.usage?.prompt_cache_hit_tokens ?? 0)
            const costUsd = estimateCost(model, completion.usage ?? {})
            report.tokensIn += tokensIn
            report.tokensOut += tokensOut
            report.costUsd = Number((report.costUsd + costUsd).toFixed(8))
            report.usedLlm = true

            if (costUsd > 0 || tokensIn > 0 || tokensOut > 0) {
              try {
                this.options.recordSpend({
                  ts: this.now(),
                  model,
                  kind: 'chat',
                  tokensIn,
                  tokensOut,
                  cacheHit,
                  costUsd,
                  sessionId: report.id,
                  mode: 'chat',
                  label: 'experience'
                })
                this.options.onLimitsUpdated?.()
              } catch (err) {
                console.error('[experience-review] recordSpend failed', err)
              }
            }

            const stopAfterLlm = this.alive(runEpoch, controller.signal)
            if (stopAfterLlm) {
              return await this.finalizeAborted(runEpoch, state, report, stopAfterLlm)
            }

            if (incompleteReason(completion)) {
              report.errors.push('incomplete_llm')
              continue
            }

            const failingIds = new Set(batch.failing.map(f => f.card.id))
            const parsed = parseReviewBatchResponse(completion.content, batch.pairs, failingIds)

            if (parsed.rejected.length) report.errors.push('invalid_review_response')
            for (const pair of parsed.pairs) {
              const key = pair.ids[0] < pair.ids[1] ? `${pair.ids[0]}:${pair.ids[1]}` : `${pair.ids[1]}:${pair.ids[0]}`
              llmAnalyzedPairs.add(key)
              const cardA = cardById.get(pair.ids[0])
              const cardB = cardById.get(pair.ids[1])
              if (!cardA || !cardB) continue

              if (pair.relation === 'exact_duplicate' || pair.relation === 'semantic_duplicate') {
                newProposals.push(
                  pushDuplicateProposal(cardA, cardB, pair.relation, pair.reason, 'llm', pair.mergedDraft)
                )
              } else if (pair.relation === 'different_context') {
                report.differentContexts.push({
                  cardIds: [cardA.id, cardB.id],
                  relation: 'different_context',
                  reason: pair.reason
                })
              } else if (pair.relation === 'contradiction') {
                report.contradictions.push({
                  cardIds: [cardA.id, cardB.id],
                  relation: 'contradiction',
                  reason: pair.reason
                })
                for (const [self, other] of [[cardA, cardB], [cardB, cardA]] as const) {
                  const list = llmSignalsByCard.get(self.id) ?? []
                  list.push({
                    kind: 'contradiction',
                    detectedAt: startedAt,
                    detail: pair.reason,
                    relatedId: other.id
                  })
                  llmSignalsByCard.set(self.id, list)
                }
                newProposals.push({
                  id: 'prop-' + randomUUID().replaceAll('-', '').slice(0, 16),
                  kind: 'contradiction',
                  status: 'pending',
                  createdAt: startedAt,
                  resolvedAt: null,
                  cardIds: [cardA.id, cardB.id],
                  cardRevisions: { [cardA.id]: cardA.revision, [cardB.id]: cardB.revision },
                  reason: pair.reason,
                  source: 'llm'
                })
              }
            }

            for (const imp of parsed.improvements) {
              const card = cardById.get(imp.id)
              if (!card) continue
              let suggestedDraft: ExperienceDraft | undefined
              if (imp.suggestedFix && imp.suggestedFix !== card.fix) {
                suggestedDraft = {
                  kind: card.kind,
                  title: card.title,
                  situation: card.situation,
                  error: card.error,
                  cause: card.cause,
                  attempts: [...card.attempts],
                  fix: imp.suggestedFix,
                  check: card.check,
                  tags: [...card.tags]
                }
              }
              newProposals.push({
                id: 'prop-' + randomUUID().replaceAll('-', '').slice(0, 16),
                // Без конкретной замены текста это предложение на ручной пересмотр, а не правка.
                kind: suggestedDraft ? 'improve' : 'review',
                status: 'pending',
                createdAt: startedAt,
                resolvedAt: null,
                cardIds: [card.id],
                cardRevisions: { [card.id]: card.revision },
                reason: imp.reason,
                ...(suggestedDraft ? { suggestedDraft } : {}),
                source: 'llm'
              })
            }
          }
        }
      }

      // Локальный запасной путь для пар, не прошедших через LLM (например, автообучение выключено или бюджет исчерпан).
      for (const pair of local.semanticCandidates) {
        const key = pair.a.id < pair.b.id ? `${pair.a.id}:${pair.b.id}` : `${pair.b.id}:${pair.a.id}`
        if (llmAnalyzedPairs.has(key)) continue
        newProposals.push(
          pushDuplicateProposal(
            pair.a,
            pair.b,
            'semantic_duplicate',
            'Высокое сходство задачи и решения (локальный анализ); рекомендуется проверить и объединить.',
            'local'
          )
        )
      }

      for (const pair of local.contradictionCandidates) {
        const key = pair.a.id < pair.b.id ? `${pair.a.id}:${pair.b.id}` : `${pair.b.id}:${pair.a.id}`
        if (llmAnalyzedPairs.has(key)) continue
        const reason = 'Разные или противоположные рекомендации для схожей задачи и окружения.'
        report.contradictions.push({ cardIds: [pair.a.id, pair.b.id], relation: 'contradiction', reason })
        for (const [self, other] of [[pair.a, pair.b], [pair.b, pair.a]] as const) {
          const list = llmSignalsByCard.get(self.id) ?? []
          list.push({ kind: 'contradiction', detectedAt: startedAt, detail: reason, relatedId: other.id })
          llmSignalsByCard.set(self.id, list)
        }
        newProposals.push({
          id: 'prop-' + randomUUID().replaceAll('-', '').slice(0, 16),
          kind: 'contradiction',
          status: 'pending',
          createdAt: startedAt,
          resolvedAt: null,
          cardIds: [pair.a.id, pair.b.id],
          cardRevisions: { [pair.a.id]: pair.a.revision, [pair.b.id]: pair.b.revision },
          reason,
          source: 'local'
        })
      }

      // 3. Применяем изменения приоритетов, признаков устаревания и обратимую автоархивацию (кроме закреплённых).
      this.setProgress('applying', 'Обновление приоритетов и признаков устаревания…', startedAt)
      for (const item of local.assessments) {
        await yieldEventLoop()
        const stopCard = this.alive(runEpoch, controller.signal)
        if (stopCard) {
          return await this.finalizeAborted(runEpoch, state, report, stopCard)
        }

        const extraSignals = llmSignalsByCard.get(item.card.id) ?? []
        const mergedSignalsMap = new Map<StalenessSignal['kind'], StalenessSignal>()
        for (const s of [...item.signals, ...extraSignals]) mergedSignalsMap.set(s.kind, s)
        const signals = [...mergedSignalsMap.values()]

        // Закреплённые карточки никогда не архивируются автоматически: вместо архивации помечаются на пересмотр.
        const effectiveAutoArchive = item.autoArchive && !item.card.pinned
        const pinnedStaleFallback = item.autoArchive && item.card.pinned
        const hasContradiction = extraSignals.length > 0
        const needsReview = !effectiveAutoArchive && (item.needsReview || hasContradiction || pinnedStaleFallback)
        const reviewReason = needsReview
          ? (pinnedStaleFallback
              ? (item.archiveReason ?? 'Закреплённая запись может устареть — проверьте актуальность.')
              : (item.reviewReason ?? extraSignals[0]?.detail ?? 'Требуется проверка актуальности решения'))
          : null

        if (item.repeatedFailures) report.repeatedFailureIds.push(item.card.id)
        if (signals.length > 0) report.staleIds.push(item.card.id)

        // Создаём локальное предложение на пересмотр проблемной (или закреплённой устаревшей) карточки.
        if ((item.repeatedFailures || pinnedStaleFallback) && !effectiveAutoArchive &&
            !newProposals.some(p => (p.kind === 'improve' || p.kind === 'review') && p.cardIds.includes(item.card.id))) {
          const alt = item.alternativeId ? cardById.get(item.alternativeId) : undefined
          newProposals.push({
            id: 'prop-' + randomUUID().replaceAll('-', '').slice(0, 16),
            kind: 'review',
            status: 'pending',
            createdAt: startedAt,
            resolvedAt: null,
            cardIds: alt ? [item.card.id, alt.id] : [item.card.id],
            cardRevisions: alt
              ? { [item.card.id]: item.card.revision, [alt.id]: alt.revision }
              : { [item.card.id]: item.card.revision },
            ...(alt ? { targetId: alt.id } : {}),
            reason: alt
              ? `Решение неоднократно приводило к ошибкам; найдена более надёжная альтернатива «${alt.title}».`
              : (reviewReason ?? 'Повторяющиеся ошибки применения; требуется уточнить условия или обновить способ.'),
            source: 'local'
          })
        }

        const changed =
          effectiveAutoArchive ||
          needsReview !== item.card.needsReview ||
          reviewReason !== item.card.reviewReason ||
          signals.length !== item.card.stalenessSignals.length ||
          signals.some((s, i) => item.card.stalenessSignals[i]?.kind !== s.kind)

        if (!changed) continue

        try {
          const res = await this.options.store.applyReviewDecision(ctx, {
            id: item.card.id,
            revision: item.card.revision,
            stalenessSignals: signals,
            needsReview,
            reviewReason,
            archive: effectiveAutoArchive
              ? { reason: item.archiveReason ?? 'Подтверждённая неактуальность', replacedById: item.alternativeId }
              : undefined,
            at: this.now()
          })
          // Только собственное обновление метаданных сохраняет смысл исходного проекта правки.
          if (res.status === 'updated' && res.item) {
            for (const proposal of newProposals) {
              if (proposal.cardRevisions[item.card.id] === item.card.revision) {
                proposal.cardRevisions[item.card.id] = res.item.revision
              }
            }
          }
          if (res.status === 'archived' && res.item) {
            report.archived.push({
              id: res.item.id,
              title: res.item.title,
              reason: res.item.archiveReason ?? 'Устаревшее решение',
              replacedById: res.item.replacedById
            })
            report.priorityChanges.push({
              id: res.item.id,
              title: res.item.title,
              before: item.card.confidence,
              after: res.item.confidence,
              needsReview: false
            })
          } else if (res.status === 'updated' && res.item) {
            if (Math.abs(res.item.confidence - item.card.confidence) >= 0.001 || res.item.needsReview !== item.card.needsReview) {
              report.priorityChanges.push({
                id: res.item.id,
                title: res.item.title,
                before: item.card.confidence,
                after: res.item.confidence,
                needsReview: res.item.needsReview
              })
            }
          } else if (res.status === 'conflict') {
            // Карточка была изменена пользователем во время ревизии — не перезаписываем!
            report.errors.push(`conflict:${item.card.id}`)
          }
        } catch (err) {
          const stop = this.alive(runEpoch, controller.signal)
          if (stop) return await this.finalizeAborted(runEpoch, state, report, stop)
          report.errors.push(err instanceof ExperienceError ? err.code : 'storage')
        }
      }

      const stopBeforePersist = this.alive(runEpoch, controller.signal)
      if (stopBeforePersist) {
        return await this.finalizeAborted(runEpoch, state, report, stopBeforePersist)
      }

      report.finishedAt = this.now()
      report.status = report.errors.some(e => !e.startsWith('conflict:'))
        ? 'partial'
        : 'completed'

      this.setProgress('saving', 'Сохранение отчёта и предложений…', startedAt)
      await this.persistSuccess(ctx, runEpoch, controller.signal, state, report, newProposals)
      return { status: report.status, reason: 'ok', report }
    } catch (err) {
      const stop = this.alive(runEpoch, controller.signal)
      if (stop) return await this.finalizeAborted(runEpoch, state, report, stop)
      report.finishedAt = this.now()
      report.status = 'error'
      report.errors.push(err instanceof ExperienceError ? err.code : 'review_failed')
      await this.persistFailure(runEpoch, state, report)
      return { status: 'error', reason: report.errors[0] || 'review_failed', report }
    }
  }

  private persistSuccess(
    ctx: { sources: () => string[] },
    runEpoch: number,
    signal: AbortSignal,
    prevState: ExperienceReviewState,
    report: ExperienceReviewReport,
    newProposals: ExperienceProposal[]
  ): Promise<void> {
    return this.serialMeta(() => this.persistSuccessLocked(ctx, runEpoch, signal, prevState, report, newProposals))
  }

  private async persistSuccessLocked(
    ctx: { sources: () => string[] },
    runEpoch: number,
    signal: AbortSignal,
    prevState: ExperienceReviewState,
    report: ExperienceReviewReport,
    newProposals: ExperienceProposal[]
  ): Promise<void> {
    if (this.alive(runEpoch, signal)) return

    // Объединяем новые предложения с существующими без дублей активных pending-предложений.
    const revisions = new Map((await this.options.store.list(false)).map(c => [c.id, c.revision]))
    const current = (p: ExperienceProposal) => p.cardIds.every(id => revisions.get(id) === p.cardRevisions[id])
    const existingProposals = ((await this.options.store.readMeta<ExperienceProposal[]>(META_KEY_PROPOSALS)) ?? [])
      .filter(p => p.status !== 'pending' || current(p))
    const pendingSigs = new Set(
      existingProposals.filter(p => p.status === 'pending').map(p => proposalSignature(p))
    )
    const added: ExperienceProposal[] = []
    for (const p of newProposals) {
      if (!current(p)) continue
      const sig = proposalSignature(p)
      if (pendingSigs.has(sig)) continue
      pendingSigs.add(sig)
      added.push(p)
    }

    const mergedProposals = [...existingProposals, ...added].slice(-MAX_REVIEW_PROPOSALS)
    while (mergedProposals.length && Buffer.byteLength(JSON.stringify(mergedProposals)) > REPORTS_META_BUDGET_BYTES) {
      mergedProposals.shift()
    }
    report.proposalIds = added.filter(p => mergedProposals.includes(p)).map(p => p.id)
    const storedReport = compactReviewReport(report)
    const existingReports = ((await this.options.store.readMeta<ExperienceReviewReport[]>(META_KEY_REPORTS)) ?? [])
      .filter(r => r.id !== storedReport.id)
    const mergedReports = [...existingReports, storedReport].slice(-MAX_REVIEW_REPORTS)
    while (mergedReports.length > 1 &&
           Buffer.byteLength(JSON.stringify(mergedReports), 'utf8') > REPORTS_META_BUDGET_BYTES) {
      mergedReports.shift()
    }

    const failed = report.status !== 'completed'
    let nextState: ExperienceReviewState
    if (failed) {
      // Незавершённая/упавшая ревизия не продвигает lastSuccessAt и получает backoff:
      // локальная часть могла завершиться, но семантическая — нет.
      const failures = prevState.consecutiveFailures + 1
      nextState = {
        lastSuccessAt: prevState.lastSuccessAt,
        lastAttemptAt: report.startedAt,
        consecutiveFailures: failures,
        nextRetryAt: report.finishedAt + retryBackoffMs(failures),
        inProgressSince: null
      }
    } else {
      nextState = {
        lastSuccessAt: report.finishedAt,
        lastAttemptAt: report.startedAt,
        consecutiveFailures: 0,
        nextRetryAt: null,
        inProgressSince: null
      }
    }

    if (this.alive(runEpoch, signal)) return
    await this.options.store.writeMeta(ctx, META_KEY_PROPOSALS, mergedProposals)
    await this.options.store.writeMeta(ctx, META_KEY_REPORTS, mergedReports)
    await this.options.store.writeMeta(ctx, META_KEY_STATE, nextState)
    await this.options.store.bumpDailyStat(ctx, report.finishedAt, { reviews: 1, costUsd: report.costUsd }).catch(() => {})
  }

  private finalizeAborted(
    runEpoch: number,
    prevState: ExperienceReviewState,
    report: ExperienceReviewReport,
    reason: string
  ): Promise<ReviewRunOutcome> {
    return this.serialMeta(() => this.finalizeAbortedLocked(runEpoch, prevState, report, reason))
  }

  private async finalizeAbortedLocked(
    runEpoch: number,
    prevState: ExperienceReviewState,
    report: ExperienceReviewReport,
    reason: string
  ): Promise<ReviewRunOutcome> {
    report.finishedAt = this.now()
    report.status = 'aborted'
    report.errors.push(reason)
    // После очистки памяти (invalidated) или отключения НЕ пишем ничего в базу!
    if (runEpoch === this.epoch && !this.stopped && this.options.storeEnabled() && this.options.store.hasDatabase()) {
      const ctx = this.metaCtx(runEpoch)
      const nextState: ExperienceReviewState = {
        ...prevState,
        lastAttemptAt: report.startedAt,
        inProgressSince: null
      }
      await this.options.store.writeMeta(ctx, META_KEY_STATE, nextState).catch(() => {})
    }
    return { status: reason === 'disabled' ? 'skipped' : 'aborted', reason, report }
  }

  private persistFailure(
    runEpoch: number,
    prevState: ExperienceReviewState,
    report: ExperienceReviewReport
  ): Promise<void> {
    return this.serialMeta(() => this.persistFailureLocked(runEpoch, prevState, report))
  }

  private async persistFailureLocked(
    runEpoch: number,
    prevState: ExperienceReviewState,
    report: ExperienceReviewReport
  ): Promise<void> {
    if (runEpoch !== this.epoch || this.stopped || !this.options.storeEnabled() || !this.options.store.hasDatabase()) {
      return
    }
    const failures = prevState.consecutiveFailures + 1
    const nextState: ExperienceReviewState = {
      lastSuccessAt: prevState.lastSuccessAt,
      lastAttemptAt: report.startedAt,
      consecutiveFailures: failures,
      nextRetryAt: report.finishedAt + retryBackoffMs(failures),
      inProgressSince: null
    }
    const ctx = this.metaCtx(runEpoch)
    try {
      const storedReport = compactReviewReport(report)
      const existingReports = ((await this.options.store.readMeta<ExperienceReviewReport[]>(META_KEY_REPORTS)) ?? [])
        .filter(r => r.id !== storedReport.id)
      const mergedReports = [...existingReports, storedReport].slice(-MAX_REVIEW_REPORTS)
      while (mergedReports.length > 1 &&
             Buffer.byteLength(JSON.stringify(mergedReports), 'utf8') > REPORTS_META_BUDGET_BYTES) {
        mergedReports.shift()
      }
      await this.options.store.writeMeta(ctx, META_KEY_REPORTS, mergedReports)
      await this.options.store.writeMeta(ctx, META_KEY_STATE, nextState)
    } catch {
      // Не допускаем каскадных ошибок при записи состояния сбоя.
    }
  }

  // --- API еженедельной ревизии и предложений для раздела «Опыт» (этап 5) ---

  async getState(): Promise<ExperienceReviewState> {
    if (!this.options.storeEnabled() || !this.options.store.hasDatabase()) return defaultState()
    const saved = await this.options.store.readMeta<ExperienceReviewState>(META_KEY_STATE)
    return saved ? { ...defaultState(), ...saved } : defaultState()
  }

  async getReports(limit = MAX_REVIEW_REPORTS): Promise<ExperienceReviewReport[]> {
    if (!this.options.storeEnabled() || !this.options.store.hasDatabase()) return []
    const saved = (await this.options.store.readMeta<ExperienceReviewReport[]>(META_KEY_REPORTS)) ?? []
    const clamped = Math.max(1, Math.min(MAX_REVIEW_REPORTS, Math.trunc(limit)))
    return saved.slice(-clamped).reverse().map(r => ({ ...r, differentContexts: r.differentContexts ?? [] }))
  }

  async getLatestReport(): Promise<ExperienceReviewReport | null> {
    const reports = await this.getReports(1)
    return reports[0] ?? null
  }

  async listProposals(status?: ProposalStatus): Promise<ExperienceProposal[]> {
    if (!this.options.storeEnabled() || !this.options.store.hasDatabase()) return []
    const saved = (await this.options.store.readMeta<ExperienceProposal[]>(META_KEY_PROPOSALS)) ?? []
    const filtered = status ? saved.filter(p => p.status === status) : saved
    return [...filtered].reverse()
  }

  acceptProposal(proposalId: string): Promise<AcceptProposalResult> {
    if (!this.options.storeEnabled()) return Promise.reject(new ExperienceError('disabled'))
    return this.serialMeta(() => this.acceptProposalLocked(proposalId))
  }

  private async acceptProposalLocked(proposalId: string): Promise<AcceptProposalResult> {
    const runEpoch = this.epoch
    const ctx = this.metaCtx(runEpoch)
    const proposals = (await this.options.store.readMeta<ExperienceProposal[]>(META_KEY_PROPOSALS)) ?? []
    const idx = proposals.findIndex(p => p.id === proposalId)
    if (idx < 0) return { status: 'missing' }
    const prop = proposals[idx]
    if (prop.status !== 'pending') return { status: 'conflict', proposal: prop }

    const loaded = new Map<string, Experience>()
    for (const id of prop.cardIds) {
      const card = await this.options.store.get(id)
      if (!card || card.archivedAt !== null || card.revision !== prop.cardRevisions[id]) {
        return { status: 'conflict', proposal: prop }
      }
      loaded.set(id, card)
    }

    let resultCard: Experience | undefined
    try {
      if (prop.kind === 'merge') {
        const targetId = prop.targetId ?? prop.cardIds[0]
        const sourceId = prop.cardIds.find(id => id !== targetId)
        if (!targetId || !sourceId || !prop.suggestedDraft) return { status: 'invalid', proposal: prop }
        if (loaded.get(sourceId)?.pinned) return { status: 'conflict', proposal: prop }
        const targetRev = prop.cardRevisions[targetId]
        const sourceRev = prop.cardRevisions[sourceId]
        if (!targetRev || !sourceRev) return { status: 'invalid', proposal: prop }
        const merged = await this.options.store.mergeCards(ctx, {
          targetId,
          targetRevision: targetRev,
          sourceId,
          sourceRevision: sourceRev,
          mergedDraft: prop.suggestedDraft,
          at: this.now()
        })
        resultCard = merged.target
      } else if (prop.kind === 'archive') {
        const cardId = prop.cardIds[0]
        const rev = prop.cardRevisions[cardId]
        if (!cardId || !rev) return { status: 'invalid', proposal: prop }
        if (loaded.get(cardId)?.pinned) return { status: 'conflict', proposal: prop }
        resultCard = await this.options.store.archive(ctx, cardId, rev, true, {
          reason: prop.reason,
          replacedById: prop.targetId ?? null
        })
      } else if (prop.kind === 'improve') {
        if (!prop.suggestedDraft) return { status: 'invalid', proposal: prop }
        const cardId = prop.cardIds[0]
        const rev = prop.cardRevisions[cardId]
        if (!cardId || !rev) return { status: 'invalid', proposal: prop }
        resultCard = await this.options.store.update(ctx, cardId, rev, prop.suggestedDraft)
      }
    } catch (err) {
      if (err instanceof ExperienceError && (err.code === 'conflict' || err.code === 'missing' || err.code === 'duplicate' || err.code === 'pinned')) {
        return { status: err.code === 'missing' ? 'missing' : 'conflict', proposal: prop }
      }
      throw err
    }

    const updated: ExperienceProposal = { ...prop, status: 'accepted', resolvedAt: this.now() }
    proposals[idx] = updated
    await this.options.store.writeMeta(ctx, META_KEY_PROPOSALS, proposals)
    return { status: 'applied', proposal: updated, ...(resultCard ? { resultCard } : {}) }
  }

  /** Отметить предложение на пересмотр/противоречие как разобранное пользователем (без автоправки). */
  resolveProposal(proposalId: string): Promise<{ status: 'resolved' | 'missing'; proposal?: ExperienceProposal }> {
    if (!this.options.storeEnabled()) return Promise.reject(new ExperienceError('disabled'))
    return this.serialMeta(async () => {
      const ctx = this.metaCtx(this.epoch)
      const proposals = (await this.options.store.readMeta<ExperienceProposal[]>(META_KEY_PROPOSALS)) ?? []
      const idx = proposals.findIndex(p => p.id === proposalId)
      if (idx < 0) return { status: 'missing' }
      if (proposals[idx].status !== 'pending') return { status: 'resolved', proposal: proposals[idx] }
      const updated: ExperienceProposal = { ...proposals[idx], status: 'accepted', resolvedAt: this.now() }
      proposals[idx] = updated
      await this.options.store.writeMeta(ctx, META_KEY_PROPOSALS, proposals)
      return { status: 'resolved', proposal: updated }
    })
  }

  rejectProposal(proposalId: string): Promise<{ status: 'rejected' | 'missing'; proposal?: ExperienceProposal }> {
    if (!this.options.storeEnabled()) return Promise.reject(new ExperienceError('disabled'))
    return this.serialMeta(async () => {
      const ctx = this.metaCtx(this.epoch)
      const proposals = (await this.options.store.readMeta<ExperienceProposal[]>(META_KEY_PROPOSALS)) ?? []
      const idx = proposals.findIndex(p => p.id === proposalId)
      if (idx < 0) return { status: 'missing' }
      if (proposals[idx].status !== 'pending') return { status: 'rejected', proposal: proposals[idx] }
      const updated: ExperienceProposal = { ...proposals[idx], status: 'rejected', resolvedAt: this.now() }
      proposals[idx] = updated
      await this.options.store.writeMeta(ctx, META_KEY_PROPOSALS, proposals)
      return { status: 'rejected', proposal: updated }
    })
  }

  /** Удаляет предложения ревизии, ссылающиеся на безвозвратно удалённую карточку. */
  purgeCardProposals(cardId: string): Promise<void> {
    if (!this.options.storeEnabled() || !this.options.store.hasDatabase()) return Promise.resolve()
    return this.serialMeta(async () => {
      const ctx = this.metaCtx(this.epoch)
      const proposals = (await this.options.store.readMeta<ExperienceProposal[]>(META_KEY_PROPOSALS)) ?? []
      const filtered = proposals.filter(p => !p.cardIds.includes(cardId))
      if (filtered.length !== proposals.length) {
        await this.options.store.writeMeta(ctx, META_KEY_PROPOSALS, filtered)
      }
    })
  }
}
