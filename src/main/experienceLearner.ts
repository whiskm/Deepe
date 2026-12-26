import { createHash, randomUUID } from 'node:crypto'
import { duplicateExperience, namedProject, ExperienceError, type Experience } from '../shared/experience'
import {
  buildLearningPrompt,
  evaluateLearningWorthiness,
  isUnsafeExperienceCard,
  isLocalCheckHint,
  isUnsafeExperienceText,
  learningAdmission,
  localCheckHint,
  LOCAL_HINT_REASONS,
  learningSearchQuery,
  parseLearningResponse,
  reportedFailure,
  repeatedRepair,
  singleFlagRepair,
  type LearningMode,
  type LearningTurnInput
} from '../shared/experienceLearn'
import type { ExperienceDraft } from '../shared/experience'
import { mentionsName, redactProfilePaths } from '../shared/experienceRedact'
import { projectMismatch } from '../shared/experienceSearch'
import type { ExperienceStore } from './experienceStore'
import type { SpendEntry } from './ledger'
import { incompleteReason, streamCompletion, type CompletionResult, type StreamOptions } from './llm'
import { estimateCost, PRICES } from './pricing'

export interface LearningRunResult {
  beforeQueue?: boolean
  status: 'saved' | 'updated' | 'skipped' | 'aborted' | 'error'
  reason: string
  sessionId: string
  turnId?: string
  mode: LearningMode
  savedIds: string[]
  updatedIds: string[]
  evaluatedIds: string[]
  helpedIds: string[]
  failedIds: string[]
  uncertainIds: string[]
  rejected: string[]
  costUsd: number
  tokensIn: number
  tokensOut: number
}

export interface ExperienceLearnerOptions {
  store: ExperienceStore
  enabled: () => boolean
  apiConfig: () => { apiKey: string; baseUrl: string } | null
  checkMainBudget: (scope: LearningMode, reserveUsd: number) => { allowed: boolean; needsApproval?: boolean }
  dailyBudgetUsd: () => number
  spentTodayUsd: () => number
  recordSpend: (entry: SpendEntry) => void
  onLimitsUpdated?: () => void
  complete?: (opts: StreamOptions) => Promise<CompletionResult>
  model?: () => string
  timeoutMs?: number
}

interface ActiveJob {
  id: string
  sessionId: string
  epoch: number
  controller: AbortController
  promise: Promise<LearningRunResult>
}

const DEFAULT_MODEL = 'deepseek-flash'
const DEFAULT_TIMEOUT_MS = 25_000
const RECENT_LIMIT = 64
const MAX_TOKENS = 1100

function turnFingerprint(input: LearningTurnInput): string {
  const h = createHash('sha256')
  h.update(input.sessionId)
  h.update('\0')
  h.update(input.turnId ?? '')
  h.update('\0')
  h.update(input.mode)
  h.update('\0')
  h.update(input.question.trim())
  h.update('\0')
  h.update(input.answer.trim().slice(0, 400))
  h.update('\0')
  for (const t of input.tools.slice(-6)) {
    h.update(t.name)
    h.update(reportedFailure(t) ? ':1:' : ':0:')
    h.update(t.output.slice(0, 120))
    h.update('\0')
  }
  for (const p of (input.presentedExperiences ?? []).slice(0, 10)) {
    h.update(p.id)
    h.update(':')
    h.update(String(p.revision))
    h.update('\0')
  }
  return h.digest('hex').slice(0, 24)
}

function emptyResult(
  input: LearningTurnInput,
  status: LearningRunResult['status'],
  reason: string
): LearningRunResult {
  return {
    status,
    reason,
    sessionId: input.sessionId,
    ...(input.turnId ? { turnId: input.turnId } : {}),
    mode: input.mode,
    savedIds: [],
    updatedIds: [],
    evaluatedIds: [],
    helpedIds: [],
    failedIds: [],
    uncertainIds: [],
    rejected: [],
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0
  }
}

/**
 * Фоновый движок автоматического обучения и самооценки эффективности опыта
 * на завершённых ходах обычного чата и «Погружения».
 *
 * Работает полностью вне основного хода: не задерживает ответ, сериализует фоновые запросы,
 * учитывает общие и отдельные лимиты расходов, останавливается при выключении обучения или очистке памяти.
 */
export class ExperienceLearner {
  private epoch = 0
  private stopped = false
  private queue: Promise<void> = Promise.resolve()
  private readonly active = new Map<string, ActiveJob>()
  private readonly recent = new Set<string>()
  private readonly listeners = new Set<(result: LearningRunResult) => void>()

  constructor(private readonly options: ExperienceLearnerOptions) {}

  onResult(listener: (result: LearningRunResult) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(result: LearningRunResult): void {
    for (const listener of this.listeners) {
      try {
        listener(result)
      } catch (err) {
        console.error('[experience-learn] listener failed', err)
      }
    }
  }

  get generation(): number {
    return this.epoch
  }

  pendingCount(): number {
    return this.active.size
  }

  /** Отменить фоновый анализ конкретного чата (например, при удалении сессии). */
  cancelSession(sessionId: string): void {
    for (const job of this.active.values()) {
      if (job.sessionId === sessionId) job.controller.abort()
    }
  }

  /** Отменить все текущие и ожидающие фоновые операции (при выключении памяти/обучения). */
  cancelAll(): void {
    for (const job of this.active.values()) {
      job.controller.abort()
    }
  }

  /**
   * Инвалидировать все операции, запущенные до очистки памяти:
   * отложенные и уже выполняющиеся задачи не смогут восстановить удалённые записи.
   */
  invalidate(): void {
    this.epoch++
    this.recent.clear()
    this.cancelAll()
  }

  /** Корректная остановка при завершении приложения. */
  async shutdown(): Promise<void> {
    this.stopped = true
    this.cancelAll()
    await this.idle()
  }

  /** Дождаться завершения всех поставленных в очередь фоновых задач (удобно для тестов и выхода). */
  async idle(): Promise<void> {
    const promises = [...this.active.values()].map((job) => job.promise)
    await Promise.allSettled(promises)
    await this.queue
  }

  /**
   * Поставить завершённый ход на фоновый разбор и самооценку показанных карточек.
   * Синхронно отсеивает неподходящие ходы до постановки в очередь.
   */
  schedule(input: LearningTurnInput): Promise<LearningRunResult> {
    const decline = (status: 'aborted' | 'skipped', reason: string): Promise<LearningRunResult> =>
      Promise.resolve({ ...emptyResult(input, status, reason), beforeQueue: true })
    if (this.stopped) return decline('aborted', 'shutdown')
    if (!this.options.enabled()) return decline('skipped', 'disabled')

    if (this.active.size >= 8) return decline('skipped', 'queue_full')
    // Путь профиля обезличивается в копии хода; при неоднозначности или секрете копия не меняется и фильтр откажет.
    const redacted = redactProfilePaths(input)
    const worth = evaluateLearningWorthiness(redacted.input)
    // Смешанный ход без независимого доказательства аналитику не уходит. Подсказку
    // о способе проверки собираем локально из готовых текстов, без фонового вызова.
    let hint: ExperienceDraft | undefined
    if (!worth.worth) {
      // Без области проекта подсказка перешла бы в чужие чаты.
      const local = LOCAL_HINT_REASONS.has(worth.reason) && input.scope !== undefined ? localCheckHint(redacted.input) : undefined
      if (!local || !('draft' in local) || cardMentions(local.draft, redacted.names)) return decline('skipped', worth.reason)
      hint = local.draft
    }

    const fp = turnFingerprint(input)
    if (this.recent.has(fp)) return decline('skipped', 'duplicate_turn')
    this.recent.add(fp)
    if (this.recent.size > RECENT_LIMIT) {
      const first = this.recent.values().next().value
      if (first !== undefined) this.recent.delete(first)
    }

    const id = randomUUID()
    const jobEpoch = this.epoch
    const controller = new AbortController()
    const copy = redacted.input
    const snapshot: LearningTurnInput = {
      ...copy,
      // Код выхода остаётся локальным. Аналитику передаём только признак сбоя.
      tools: copy.tools.map(step => {
        const { name, output, batch, callId, command, exit, reads, shown } = step
        return { name, output, failed: reportedFailure(step), batch, callId, command, ...(Number.isInteger(exit) ? { exit } : {}), ...(reads ? { reads: true } : {}), ...(shown ? { shown } : {}) }
      }),
      sources: [...copy.sources],
      ...(copy.priorSources ? { priorSources: [...copy.priorSources] } : {}),
      // показанная карточка с именем из пути не уходит аналитику (карточки правят вручную)
      presentedExperiences: copy.presentedExperiences?.filter(p => !cardMentions(p, redacted.names)).map(p => ({ ...p, tags: [...p.tags] })),
      reviewProblems: copy.reviewProblems ? [...copy.reviewProblems] : undefined
    }

    const promise = this.queue
      .then(() => hint
        ? this.runLocalHint(snapshot, hint, jobEpoch, controller)
        : this.runJob(snapshot, fp, worth.triggers, jobEpoch, controller, redacted.names))
      .catch(() => emptyResult(snapshot, 'error', 'analysis_failed'))
    this.queue = promise.then(
      () => {},
      () => {}
    )
    this.active.set(id, { id, sessionId: input.sessionId, epoch: jobEpoch, controller, promise })

    return promise
      .then((res) => {
        this.notify(res)
        return res
      })
      .finally(() => {
        this.active.delete(id)
      })
  }

  private alive(jobEpoch: number, signal: AbortSignal): string | null {
    if (this.stopped) return 'shutdown'
    if (jobEpoch !== this.epoch) return 'invalidated'
    if (signal.aborted) return 'aborted'
    if (!this.options.enabled()) return 'disabled'
    return null
  }

  /** Запись локальной подсказки тем же хранилищем и с теми же проверками, что у аналитика. */
  private async runLocalHint(
    input: LearningTurnInput,
    draft: ExperienceDraft,
    jobEpoch: number,
    controller: AbortController
  ): Promise<LearningRunResult> {
    const stopReason = this.alive(jobEpoch, controller.signal)
    if (stopReason) return emptyResult(input, stopReason === 'disabled' ? 'skipped' : 'aborted', stopReason)
    if (input.scope === undefined) return emptyResult(input, 'skipped', 'untrusted')
    const admission = learningAdmission(input)
    if (admission.mode !== 'mixed') return emptyResult(input, 'skipped', 'untrusted')
    const ctx = {
      sources: () => {
        if (this.alive(jobEpoch, controller.signal)) throw new ExperienceError('untrusted')
        return [...admission.sources]
      }
    }
    const result = emptyResult(input, 'skipped', 'duplicate')
    try {
      if (!await this.options.store.canEncrypt()) return emptyResult(input, 'skipped', 'encryption')
      // Ручную правку и архив не перекрываем новой копией: ищем и среди изменённых карточек.
      const existing = (await this.options.store.listAll()).filter(c => c.scope === input.scope && isLocalCheckHint(c))
      if (existing.length) {
        return emptyResult(input, 'skipped', existing.some(c => c.userEdited) ? 'user_edited' : 'duplicate')
      }
      const stop = this.alive(jobEpoch, controller.signal)
      if (stop) return emptyResult(input, stop === 'disabled' ? 'skipped' : 'aborted', stop)
      const added = await this.options.store.add(ctx, draft, input.scope)
      result.savedIds.push(added.id)
    } catch (err) {
      const stop = this.alive(jobEpoch, controller.signal)
      if (stop) return emptyResult(input, stop === 'disabled' ? 'skipped' : 'aborted', stop)
      return emptyResult(input, 'skipped', err instanceof ExperienceError ? err.code : 'storage')
    }
    await this.options.store.bumpDailyStat(ctx, input.finishedAt, {
      created: 1, applied: 0, helped: 0, failed: 0, uncertain: 0, costUsd: 0
    }).catch(() => {})
    return { ...result, status: 'saved', reason: 'local_hint' }
  }

  private async runJob(
    input: LearningTurnInput,
    turnFp: string,
    triggers: ReturnType<typeof evaluateLearningWorthiness>['triggers'],
    jobEpoch: number,
    controller: AbortController,
    names: string[] = []
  ): Promise<LearningRunResult> {
    const stopReason = this.alive(jobEpoch, controller.signal)
    if (stopReason) return emptyResult(input, stopReason === 'disabled' ? 'skipped' : 'aborted', stopReason)

    // Подбираем похожие записи для защиты от дублей и обнаружения противоречий.
    let candidates: Experience[] = []
    try {
      if (!await this.options.store.canEncrypt()) return emptyResult(input, 'skipped', 'encryption')
      const found = await this.options.store.search({
        query: learningSearchQuery(input),
        scope: input.scope,
        limit: 5
      })
      const project = namedProject(input.question)
      // существующие записи тоже уходят аналитику: без путей, секретов и имени из пути
      candidates = found.items.filter(item => !projectMismatch(project, item) && !isUnsafeExperienceCard(item) && !cardMentions(item, names))
    } catch (err) {
      return emptyResult(input, 'skipped', err instanceof ExperienceError ? err.code : 'storage')
    }

    const afterSearchStop = this.alive(jobEpoch, controller.signal)
    if (afterSearchStop) return emptyResult(input, afterSearchStop === 'disabled' ? 'skipped' : 'aborted', afterSearchStop)

    // Фоновый запрос к DeepSeek без инструментов и без режима размышления.
    const model = this.options.model?.() || DEFAULT_MODEL
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const messages = buildLearningPrompt(input, triggers, candidates)
    // Итоговый запрос проверяется целиком, по строкам после разбора JSON: в JSON обратные косые черты удвоены.
    if (unsafeRequest(messages, names)) return emptyResult(input, 'skipped', 'unsafe_input')
    // Оценка с запасом после асинхронного поиска. Считаем байты UTF-8 вместо токенов,
    // полный ответ и пиковый тариф без кэша.
    const price = PRICES[model] ?? PRICES[DEFAULT_MODEL]
    const bytes = Buffer.byteLength(JSON.stringify(messages)) + 128
    const reserve = (bytes * price.inputMiss + MAX_TOKENS * price.output) / 1_000_000
    const mainBudget = this.options.checkMainBudget(input.mode, reserve)
    if (!mainBudget.allowed || mainBudget.needsApproval) return emptyResult(input, 'skipped', 'main_budget')
    const cap = this.options.dailyBudgetUsd()
    if (cap !== 0 && !(this.options.spentTodayUsd() + reserve <= cap)) {
      return emptyResult(input, 'skipped', 'learn_budget')
    }
    const api = this.options.apiConfig()
    if (!api?.apiKey) return emptyResult(input, 'skipped', 'no_api_key')

    const complete = this.options.complete ?? streamCompletion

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
      if (controller.signal.aborted || this.stopped || jobEpoch !== this.epoch) {
        return emptyResult(input, 'aborted', jobEpoch !== this.epoch ? 'invalidated' : 'aborted')
      }
      return emptyResult(input, 'error', 'request_failed')
    } finally {
      clearTimeout(timer)
    }

    // Всегда фиксируем фактический расход токенов и стоимости, если запрос состоялся.
    const tokensIn = Number(completion.usage?.prompt_tokens ?? 0)
    const tokensOut = Number(completion.usage?.completion_tokens ?? 0)
    const cacheHit = Number(completion.usage?.prompt_cache_hit_tokens ?? 0)
    const costUsd = estimateCost(model, completion.usage ?? {})
    if (costUsd > 0 || tokensIn > 0 || tokensOut > 0) {
      try {
        this.options.recordSpend({
          ts: Date.now(),
          model,
          kind: 'chat',
          tokensIn,
          tokensOut,
          cacheHit,
          costUsd,
          sessionId: input.sessionId,
          mode: input.mode,
          label: 'experience'
        })
        this.options.onLimitsUpdated?.()
      } catch (err) {
        console.error('[experience-learn] recordSpend failed', err)
      }
    }

    const baseResult: LearningRunResult = {
      status: 'skipped',
      reason: '',
      sessionId: input.sessionId,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      mode: input.mode,
      savedIds: [],
      updatedIds: [],
      evaluatedIds: [],
      helpedIds: [],
      failedIds: [],
      uncertainIds: [],
      rejected: [],
      costUsd,
      tokensIn,
      tokensOut
    }

    const afterLlmStop = this.alive(jobEpoch, controller.signal)
    if (afterLlmStop) {
      return { ...baseResult, status: afterLlmStop === 'disabled' ? 'skipped' : 'aborted', reason: afterLlmStop }
    }

    if (incompleteReason(completion)) {
      return { ...baseResult, status: 'skipped', reason: 'incomplete_llm' }
    }

    // Разбор и строгая проверка ответа модели.
    const candidateIds = new Set(candidates.map((c) => c.id))
    const parsed = parseLearningResponse(completion.content, input, candidateIds,
      new Map(candidates.map(c => [c.id, c.error])))
    baseResult.rejected.push(...parsed.rejected)
    // Аналитик видел только заменители; имя из пути профиля в ответе значит утечку, такую запись не сохраняем.
    if (names.length > 0) {
      parsed.items = parsed.items.filter(({ draft: d }) => {
        const leak = [d.title, d.situation, d.error, d.cause, d.fix, d.check, ...d.attempts, ...d.tags]
          .some(t => typeof t === 'string' && mentionsName(t, names))
        if (leak) baseResult.rejected.push('unsafe')
        return !leak
      })
    }
    // условие оценки сохраняется в карточке: та же проверка, что у полей записи
    parsed.evaluations = parsed.evaluations.map(ev =>
      ev.condition && (isUnsafeExperienceText(ev.condition) || mentionsName(ev.condition, names)) ? { ...ev, condition: undefined } : ev)

    // Хранилище вызывает sources повторно после асинхронного шифрования, до COMMIT.
    // В смешанном ходе прочитанный текст не попал ни в запрос, ни в запись: хранилище проверяет
    // источники допуска. Отказ допуска даёт недоверенный список, и хранилище откажет само.
    const admission = learningAdmission(input)
    const admitted = admission.mode === 'refused' ? [...input.sources, admission.reason] : admission.sources
    const ctx = {
      sources: () => {
        if (this.alive(jobEpoch, controller.signal)) throw new ExperienceError('untrusted')
        return [...admitted]
      }
    }

    // 1. Применяем подтверждённые оценки эффективности показанных карточек (идемпотентно).
    const failedRevisions = new Map<string, { before: number; after: number }>()
    const turnKey = input.turnId ? `${input.sessionId}\0${input.turnId}` : turnFp
    for (const ev of parsed.evaluations) {
      const preEvalStop = this.alive(jobEpoch, controller.signal)
      if (preEvalStop) {
        return {
          ...baseResult,
          status: preEvalStop === 'disabled' ? 'skipped' : 'aborted',
          reason: preEvalStop
        }
      }
      if (ev.state === 'suggested' || ev.state === 'applied') continue
      if (ev.state === 'uncertain') {
        baseResult.uncertainIds.push(ev.id)
        continue
      }
      const outcome = ev.state === 'helped' ? 'success' : 'failure'
      const eventKey = `${turnKey}\0${ev.id}`
      try {
        const res = await this.options.store.recordOutcome(ctx, {
          id: ev.id,
          revision: ev.revision,
          outcome,
          eventKey,
          turnKey,
          condition: ev.condition,
          at: input.finishedAt
        })
        if (res.status === 'recorded') {
          baseResult.evaluatedIds.push(ev.id)
          if (outcome === 'success') baseResult.helpedIds.push(ev.id)
          else {
            baseResult.failedIds.push(ev.id)
            if (res.item) failedRevisions.set(ev.id, { before: ev.revision, after: res.item.revision })
          }
        } else {
          baseResult.rejected.push(`eval_${res.status}`)
        }
      } catch (err) {
        const stop = this.alive(jobEpoch, controller.signal)
        if (stop) return { ...baseResult, status: 'aborted', reason: stop }
        if (err instanceof ExperienceError) {
          baseResult.rejected.push(err.code)
          if (err.code === 'disabled' || err.code === 'untrusted' || err.code === 'encryption') break
        } else {
          baseResult.rejected.push('storage')
        }
      }
    }

    // 2. Сохраняем или обновляем новые карточки опыта (логика этапа 3 + защита правок/закреплений этапа 5).
    if (parsed.decision === 'save' && parsed.items.length > 0) {
      for (const item of parsed.items) {
        const preWriteStop = this.alive(jobEpoch, controller.signal)
        if (preWriteStop) {
          return {
            ...baseResult,
            status: preWriteStop === 'disabled' ? 'skipped' : 'aborted',
            reason: preWriteStop
          }
        }

        // Не создаём второй экземпляр перенесённого способа при фоновом разборе.
        if (candidates.some(c => c.fromLessons && c.fix === item.draft.fix)) {
          baseResult.rejected.push('duplicate')
          continue
        }

        try {
          if (item.supersedesId) {
            // Подтверждённую карточку пересматриваем только после проверенного сбоя
            // именно этого метода в этом ходе. Текст и статистика сохраняются в истории.
            const existing = candidates.find(c => c.id === item.supersedesId)
            if (existing?.userEdited) {
              baseResult.rejected.push('user_edited')
              continue
            }
            if (existing?.pinned) {
              baseResult.rejected.push('pinned')
              continue
            }
            const failed = existing && failedRevisions.get(existing.id)
            const recordedFailure = failed && failed.before === existing?.revision ? failed : undefined
            if (!existing || existing.fromLessons || existing.archivedAt !== null || (existing.successes > 0 && !recordedFailure) ||
                existing.fix === item.draft.fix) {
              baseResult.rejected.push('unsafe_update')
              continue
            }
            let draft = item.draft
            if (singleFlagRepair(existing) ||
                !duplicateExperience([existing], { ...draft, scope: input.scope })) {
              const evaluation = recordedFailure && parsed.evaluations.find(ev => ev.id === existing.id)
              const repair = evaluation && repeatedRepair(existing, item, input, evaluation)
              if (!repair || !duplicateExperience([existing], { ...repair, scope: input.scope })) {
                baseResult.rejected.push('unsafe_update')
                continue
              }
              draft = repair
            }
            const updated = await this.options.store.reviseLearnedMethod(ctx, existing.id, recordedFailure?.after ?? existing.revision, draft)
            baseResult.updatedIds.push(updated.id)
          } else {
            const added = await this.options.store.add(ctx, item.draft, input.scope)
            baseResult.savedIds.push(added.id)
          }
        } catch (err) {
          const stop = this.alive(jobEpoch, controller.signal)
          if (stop) return { ...baseResult, status: 'aborted', reason: stop }
          if (err instanceof ExperienceError) {
            baseResult.rejected.push(err.code)
            if (err.code === 'disabled' || err.code === 'untrusted' || err.code === 'encryption' || err.code === 'full') break
            continue
          }
          baseResult.rejected.push('storage')
        }
      }
    }

    // 3. Компактная ежедневная агрегация активности обучения (только реальные события).
    const appliedDelta = baseResult.helpedIds.length + baseResult.failedIds.length
    if (baseResult.savedIds.length > 0 || appliedDelta > 0 || baseResult.uncertainIds.length > 0) {
      await this.options.store.bumpDailyStat(ctx, input.finishedAt, {
        created: baseResult.savedIds.length,
        applied: appliedDelta,
        helped: baseResult.helpedIds.length,
        failed: baseResult.failedIds.length,
        uncertain: baseResult.uncertainIds.length,
        costUsd: baseResult.costUsd
      }).catch(() => {})
    }

    if (baseResult.savedIds.length > 0) {
      return { ...baseResult, status: 'saved', reason: 'ok' }
    }
    if (baseResult.updatedIds.length > 0) {
      return { ...baseResult, status: 'updated', reason: 'superseded' }
    }
    if (baseResult.evaluatedIds.length > 0) {
      return { ...baseResult, status: 'updated', reason: 'evaluated' }
    }
    return { ...baseResult, status: 'skipped', reason: parsed.decision === 'save' ? (baseResult.rejected[0] || 'nothing_saved') : parsed.reason }
  }
}

type CardText = { title?: string; situation?: string; error?: string; cause?: string; fix?: string; check?: string; attempts?: string[]; tags?: string[] }

function cardMentions(card: CardText, names: readonly string[]): boolean {
  if (names.length === 0) return false
  return [card.title, card.situation, card.error, card.cause, card.fix, card.check, ...(card.attempts ?? []), ...(card.tags ?? [])]
    .some(t => typeof t === 'string' && mentionsName(t, names))
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const v of value) strings(v, out)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) strings(v, out)
  return out
}

/** Запрос аналитику после добавления карточек: путь, секрет или имя из пути в любой строке. */
function unsafeRequest(messages: Array<{ role: string; content: string }>, names: readonly string[]): boolean {
  const user = messages.filter(m => m.role === 'user')
  for (const m of user) {
    let data: unknown
    try {
      data = JSON.parse(m.content)
    } catch {
      data = m.content
    }
    if (strings(data).some(t => isUnsafeExperienceText(t) || mentionsName(t, names))) return true
  }
  return false
}
