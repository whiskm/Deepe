import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import {
  ExperienceError,
  type Experience,
  type ExperienceDraft
} from '../shared/experience'
import { flushLearningDiagnostics } from '../shared/experienceDiagnostics'
import type { LearningTurnInput } from '../shared/experienceLearn'
import {
  WEEKLY_REVIEW_INTERVAL_MS,
  type ExperienceProposal,
  type ExperienceReviewReport,
  type ExperienceReviewState,
  type ProposalStatus
} from '../shared/experienceReview'
import {
  buildDraftDiff,
  summarizeExperienceCard,
  type ExperienceCardDetail,
  type ExperienceCardSummary,
  type ExperienceDailyBucket,
  type ExperienceEditResult,
  type ExperienceFeedbackInput,
  type ExperienceFeedbackResult,
  type ExperienceImportPreview,
  type ExperienceImportResult,
  type ExperienceImportStrategy,
  type ExperienceListPage,
  type ExperienceListQuery,
  type ExperienceOverview,
  type ExperienceProposalView,
  type ExperienceReportsView,
  type ExperienceReviewProgress
} from '../shared/experienceUi'
import { projectBinding } from './project'
import { resolveExperienceScope } from './experienceScope'
import { recallExperience } from './experienceContext'
import { ExperienceLearner, type LearningRunResult } from './experienceLearner'
import {
  ExperienceReviewer,
  type AcceptProposalResult,
  type ReviewRunOutcome
} from './experienceReviewer'
import { ExperienceStore } from './experienceStore'
import {
  clearImportPreviewCache,
  confirmExperienceImportData,
  encryptExperienceExport,
  previewExperienceImportData
} from './experienceTransfer'
import { dayStart, entriesSince, recordSpend, totalsSince } from './ledger'
import { backgroundBudget } from './limits'
import {
  autoLearnEnabled,
  learnEnabled,
  memoryEnabled,
  onMemoryClear,
  weeklyReviewEnabled
} from './memory'
import { getApiKey } from './secrets'
import { get, legacyLessons, onSettingsChange, replaceLegacyLessons } from './settings'
import { pendingLegacyCount, transferLegacyLessons } from './experienceMigration'

// Открываем базу только при первом обращении. В отличие от старых настроек, без открытого резервного формата.
export const experience = new ExperienceStore({
  filename: () => join(app.getPath('userData'), 'experience', 'store.sqlite'),
  enabled: learnEnabled,
  available: async () => await safeStorage.isAsyncEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
  encrypt: plain => safeStorage.encryptStringAsync(plain),
  decrypt: async encrypted => (await safeStorage.decryptStringAsync(encrypted)).result
})

let migration = Promise.resolve()

export function migrateLegacyLessons(): Promise<void> {
  if (!legacyLessons() || !learnEnabled()) return migration
  migration = migration.then(async () => {
    if (!legacyLessons() || !learnEnabled()) return
    try {
      await transferLegacyLessons(experience)
    } catch {
      // Не логируем содержимое настроек. Исходник остаётся до следующего запуска.
      console.warn('[experience] Перенос старых записей отложен')
    }
    notifyExperienceChanged()
  })
  return migration
}

export async function scopedExperienceForQuestion(text: string, sessionId: string) {
  await migration
  // Запоминаем папку на старте; после явного переключения не показываем прежнюю подборку.
  const binding = projectBinding(sessionId)
  const scope = text && learnEnabled() ? await resolveExperienceScope(sessionId, binding?.dir ?? null) : undefined
  const current = () => projectBinding(sessionId) === binding
  const turn = await recallExperience(experience, learnEnabled() && current() && scope ? text : '', scope, current)
  const canLearn = async () => Boolean(scope && current() &&
    scope === await resolveExperienceScope(sessionId, binding?.dir ?? null) && current())
  return { turn, scope, canLearn }
}

let limitsListener: () => void = () => {}
let busyChecker: () => boolean = () => false
const changeListeners = new Set<() => void>()
const progressListeners = new Set<(progress: ExperienceReviewProgress) => void>()

export function setExperienceLimitsListener(listener: () => void): void {
  limitsListener = listener
}

export function onExperienceChanged(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

export function onExperienceReviewProgress(listener: (progress: ExperienceReviewProgress) => void): () => void {
  progressListeners.add(listener)
  return () => progressListeners.delete(listener)
}

export function notifyExperienceChanged(): void {
  for (const listener of changeListeners) {
    try {
      listener()
    } catch {
      // Изоляция ошибок слушателей UI.
    }
  }
}

function notifyReviewProgress(progress: ExperienceReviewProgress): void {
  for (const listener of progressListeners) {
    try {
      listener(progress)
    } catch {
      // Изоляция ошибок слушателей UI.
    }
  }
}

function currentApiConfig(): { apiKey: string; baseUrl: string } | null {
  const apiKey = getApiKey()
  if (!apiKey) return null
  return {
    apiKey,
    baseUrl: String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com')
  }
}

function learnDailyBudgetUsd(): number {
  const raw = Number(get<number>('memory.learnDailyUsd'))
  return Number.isFinite(raw) && raw >= 0 ? raw : 0.05
}

function spentTodayExperienceUsd(): number {
  return totalsSince(dayStart(), entry => entry.label === 'experience').cost
}

const uiCtx = { sources: () => [] as string[] }

export const experienceLearner = new ExperienceLearner({
  store: experience,
  enabled: autoLearnEnabled,
  apiConfig: currentApiConfig,
  checkMainBudget: backgroundBudget,
  dailyBudgetUsd: learnDailyBudgetUsd,
  spentTodayUsd: spentTodayExperienceUsd,
  recordSpend,
  onLimitsUpdated: () => limitsListener()
})

experienceLearner.onResult(res => {
  if (res.savedIds.length || res.updatedIds.length || res.evaluatedIds.length) {
    notifyExperienceChanged()
  }
})

export const experienceReviewer = new ExperienceReviewer({
  store: experience,
  storeEnabled: learnEnabled,
  autoLearnEnabled,
  weeklyReviewEnabled,
  apiConfig: currentApiConfig,
  checkMainBudget: backgroundBudget,
  dailyBudgetUsd: learnDailyBudgetUsd,
  spentTodayUsd: spentTodayExperienceUsd,
  recordSpend,
  onLimitsUpdated: () => limitsListener(),
  onProgress: progress => notifyReviewProgress(progress),
  isBusy: () => busyChecker()
})

export function learningGeneration(): number | undefined {
  return autoLearnEnabled() ? experienceLearner.generation : undefined
}

export function scheduleExperienceLearning(input: LearningTurnInput): Promise<LearningRunResult> {
  return experienceLearner.schedule(input)
}

export function cancelExperienceLearning(sessionId?: string): void {
  if (sessionId) experienceLearner.cancelSession(sessionId)
  else experienceLearner.cancelAll()
}

export async function shutdownExperienceLearning(): Promise<void> {
  await experienceLearner.shutdown()
  await flushLearningDiagnostics()
}

export function startExperienceReviewer(isBusy?: () => boolean): void {
  if (isBusy) busyChecker = isBusy
  experienceReviewer.start()
}

export function shutdownExperienceReviewer(): Promise<void> {
  return experienceReviewer.shutdown()
}

// --- API еженедельной ревизии и предложений ---

export async function runExperienceReview(force = false): Promise<ReviewRunOutcome> {
  const res = await experienceReviewer.runReview({ force })
  notifyExperienceChanged()
  return res
}

export function cancelExperienceReview(): void {
  experienceReviewer.cancel()
}

export function getExperienceReviewState(): Promise<ExperienceReviewState> {
  return experienceReviewer.getState()
}

export function getExperienceReviewReports(limit?: number): Promise<ExperienceReviewReport[]> {
  return experienceReviewer.getReports(limit)
}

export function getLatestExperienceReviewReport(): Promise<ExperienceReviewReport | null> {
  return experienceReviewer.getLatestReport()
}

export function listExperienceProposals(status?: ProposalStatus): Promise<ExperienceProposal[]> {
  return experienceReviewer.listProposals(status)
}

export async function acceptExperienceProposal(proposalId: string): Promise<AcceptProposalResult> {
  const res = await experienceReviewer.acceptProposal(proposalId)
  if (res.status === 'applied') notifyExperienceChanged()
  return res
}

export async function resolveExperienceProposal(
  proposalId: string
): Promise<{ status: 'resolved' | 'missing'; proposal?: ExperienceProposal }> {
  const res = await experienceReviewer.resolveProposal(proposalId)
  if (res.status === 'resolved') notifyExperienceChanged()
  return res
}

export async function rejectExperienceProposal(
  proposalId: string
): Promise<{ status: 'rejected' | 'missing'; proposal?: ExperienceProposal }> {
  const res = await experienceReviewer.rejectProposal(proposalId)
  if (res.status === 'rejected') notifyExperienceChanged()
  return res
}

// --- Этап 5: полноценный API раздела «Опыт» ---

function localDateKey(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function humanizeError(err: unknown): string {
  if (err instanceof ExperienceError) {
    switch (err.code) {
      case 'disabled': return 'Обучение выключено в настройках.'
      case 'encryption': return 'Системное шифрование недоступно.'
      case 'secret': return 'В тексте обнаружен пароль, ключ или секрет — сохранение отменено.'
      case 'pinned': return 'Запись закреплена. Сначала открепите её.'
      case 'conflict': return 'Запись была изменена параллельно. Загрузите актуальную версию.'
      case 'duplicate': return 'Похожая запись уже существует в базе опыта.'
      case 'full': return 'Достигнут максимальный размер базы опыта.'
      case 'missing': return 'Запись не найдена.'
      case 'invalid': return 'Проверьте заполнение обязательных полей.'
      default: return 'Не удалось выполнить операцию с базой опыта.'
    }
  }
  return 'Не удалось выполнить операцию с базой опыта.'
}

function nextScheduledReviewAt(state: ExperienceReviewState, hasCards: boolean): number | null {
  if (!weeklyReviewEnabled() || !hasCards) return null
  if (state.nextRetryAt !== null) return state.nextRetryAt
  if (state.lastSuccessAt !== null) return state.lastSuccessAt + WEEKLY_REVIEW_INTERVAL_MS
  return null
}

/** Сводка для вкладки «Обзор» (только реальные данные, без выдуманной истории). */
export async function getExperienceOverview(): Promise<ExperienceOverview> {
  const memOn = memoryEnabled()
  const lrnOn = learnEnabled()
  const autoOn = autoLearnEnabled()
  const weeklyOn = weeklyReviewEnabled()
  const dailyBudget = learnDailyBudgetUsd()

  const expEntries = entriesSince(0).filter(e => e.label === 'experience')
  const todayStartTs = dayStart()
  let apiCostTodayUsd = 0
  let apiCostAllUsd = 0
  const spendByDate = new Map<string, number>()
  for (const e of expEntries) {
    const cost = Number(e.costUsd) || 0
    apiCostAllUsd += cost
    if (e.ts >= todayStartTs) apiCostTodayUsd += cost
    const dk = localDateKey(e.ts)
    spendByDate.set(dk, (spendByDate.get(dk) ?? 0) + cost)
  }

  const base: ExperienceOverview = {
    pendingLegacyCount: pendingLegacyCount(),
    memoryEnabled: memOn,
    learnEnabled: lrnOn,
    autoLearnEnabled: autoOn,
    weeklyReviewEnabled: weeklyOn,
    encryptionAvailable: false,
    activeCount: 0,
    archivedCount: 0,
    totalSuccesses: 0,
    totalFailures: 0,
    confirmedSuccessRate: null,
    needsReviewCount: 0,
    pendingProposalsCount: 0,
    apiCostTodayUsd: Number(apiCostTodayUsd.toFixed(6)),
    apiCostAllUsd: Number(apiCostAllUsd.toFixed(6)),
    apiRequestsAll: expEntries.length,
    learnDailyUsd: dailyBudget,
    lastReviewAt: null,
    nextReviewAt: null,
    reviewRunning: experienceReviewer.isRunning(),
    topUseful: [],
    daily: []
  }

  if (!lrnOn) return base

  const encOk = await experience.canEncrypt().catch(() => false)
  base.encryptionAvailable = encOk
  if (!encOk) {
    base.error = 'Системное шифрование недоступно на этом устройстве.'
    return base
  }

  if (!experience.hasDatabase()) {
    return base
  }

  try {
    const [allCards, state, pendingProposals, storedDaily] = await Promise.all([
      experience.listAll(),
      experienceReviewer.getState(),
      experienceReviewer.listProposals('pending'),
      experience.readDailyStats()
    ])

    const active: Experience[] = []
    let archivedCount = 0
    let totalSuccesses = 0
    let totalFailures = 0
    let needsReviewCount = 0

    for (const c of allCards) {
      totalSuccesses += c.successes
      totalFailures += c.failures
      if (c.archivedAt !== null) {
        archivedCount++
      } else {
        active.push(c)
        if (c.needsReview) needsReviewCount++
      }
    }

    const confirmedTotal = totalSuccesses + totalFailures
    const confirmedSuccessRate = confirmedTotal > 0 ? Math.round((totalSuccesses / confirmedTotal) * 100) : null

    const topUseful = [...active]
      .filter(c => c.successes > 0)
      .sort((a, b) => (b.successes - a.successes) || (b.confidence - a.confidence) || (b.updatedAt - a.updatedAt))
      .slice(0, 5)
      .map(summarizeExperienceCard)

    // Объединяем реальные ежедневные бакеты активности с реальными расходами из ledger.
    const dailyMap = new Map<string, ExperienceDailyBucket>()
    for (const b of storedDaily) {
      dailyMap.set(b.date, { ...b })
    }
    for (const [date, cost] of spendByDate) {
      const existing = dailyMap.get(date)
      if (existing) {
        existing.costUsd = Number(Math.max(existing.costUsd, cost).toFixed(6))
      } else if (cost > 0) {
        dailyMap.set(date, {
          date,
          created: 0,
          applied: 0,
          helped: 0,
          failed: 0,
          uncertain: 0,
          reviews: 0,
          costUsd: Number(cost.toFixed(6))
        })
      }
    }
    const daily = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date))

    return {
      ...base,
      activeCount: active.length,
      archivedCount,
      totalSuccesses,
      totalFailures,
      confirmedSuccessRate,
      needsReviewCount,
      pendingProposalsCount: pendingProposals.length,
      lastReviewAt: state.lastSuccessAt,
      nextReviewAt: nextScheduledReviewAt(state, active.length > 0),
      topUseful,
      daily
    }
  } catch (err) {
    return { ...base, error: humanizeError(err) }
  }
}

/** Пагинированный список карточек для вкладок «База знаний» и «Архив». */
export async function listExperiencePage(query: ExperienceListQuery = {}): Promise<ExperienceListPage> {
  const raw = (query && typeof query === 'object' ? query : {}) as Record<string, unknown>
  const pageSizeRaw = Number(raw.pageSize)
  const pageSize = Number.isFinite(pageSizeRaw) ? Math.max(10, Math.min(100, Math.trunc(pageSizeRaw))) : 25
  const pageRaw = Number(raw.page)
  const page = Number.isFinite(pageRaw) ? Math.max(1, Math.trunc(pageRaw)) : 1
  if (!learnEnabled() || !experience.hasDatabase()) {
    return { items: [], total: 0, page: 1, pageSize, allTags: [], totalActive: 0, totalArchived: 0 }
  }

  const allCards = await experience.listAll()
  const archivedMode = raw.archived === true
  let totalActive = 0
  let totalArchived = 0
  const tagSet = new Set<string>()
  const pool: Experience[] = []

  for (const c of allCards) {
    const isArch = c.archivedAt !== null
    if (isArch) totalArchived++
    else totalActive++
    if (isArch === archivedMode) {
      pool.push(c)
      for (const t of c.tags) tagSet.add(t)
    }
  }

  const q = (typeof raw.query === 'string' ? raw.query : '').trim().toLowerCase()
  const tagFilter = (typeof raw.tag === 'string' ? raw.tag : '').trim().toLowerCase()
  const kindFilter = raw.kind === 'repair' || raw.kind === 'success' ? raw.kind : 'all'
  const statusFilter = raw.status === 'active' || raw.status === 'needs_review' || raw.status === 'stale'
    ? raw.status
    : 'all'
  const pinnedOnly = raw.pinnedOnly === true
  const userEditedOnly = raw.userEditedOnly === true

  const filtered = pool.filter(c => {
    if (kindFilter !== 'all' && c.kind !== kindFilter) return false
    if (tagFilter && !c.tags.some(t => t.toLowerCase() === tagFilter)) return false
    if (pinnedOnly && !c.pinned) return false
    if (userEditedOnly && !c.userEdited) return false
    if (!archivedMode && statusFilter !== 'all') {
      if (statusFilter === 'needs_review' && !c.needsReview) return false
      if (statusFilter === 'stale' && c.stalenessSignals.length === 0) return false
      if (statusFilter === 'active' && (c.needsReview || c.stalenessSignals.length > 0)) return false
    }
    if (q) {
      const hay = [
        c.title, c.situation, c.error, c.cause, c.fix, c.check,
        c.tags.join(' '), c.attempts.join(' '), c.archiveReason ?? ''
      ].join('\n').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  const sortBy = raw.sort === 'confidence' || raw.sort === 'applied' || raw.sort === 'successes'
    ? raw.sort
    : 'updated'
  filtered.sort((a, b) => {
    if (sortBy === 'confidence') {
      return (b.confidence - a.confidence) || (b.successes - a.successes) || (b.updatedAt - a.updatedAt)
    }
    if (sortBy === 'applied') {
      return (b.appliedCount - a.appliedCount) || (b.confidence - a.confidence) || (b.updatedAt - a.updatedAt)
    }
    if (sortBy === 'successes') {
      const rateA = a.successes + a.failures > 0 ? a.successes / (a.successes + a.failures) : -1
      const rateB = b.successes + b.failures > 0 ? b.successes / (b.successes + b.failures) : -1
      return (rateB - rateA) || (b.successes - a.successes) || (b.updatedAt - a.updatedAt)
    }
    const tsA = archivedMode ? (a.archivedAt ?? a.updatedAt) : a.updatedAt
    const tsB = archivedMode ? (b.archivedAt ?? b.updatedAt) : b.updatedAt
    return tsB - tsA
  })

  const total = filtered.length
  const maxPage = Math.max(1, Math.ceil(total / pageSize))
  const focusIndex = typeof raw.focusId === 'string' ? filtered.findIndex(c => c.id === raw.focusId) : -1
  const safePage = focusIndex >= 0 ? Math.floor(focusIndex / pageSize) + 1 : Math.min(page, maxPage)
  const start = (safePage - 1) * pageSize
  const items = filtered.slice(start, start + pageSize).map(summarizeExperienceCard)

  return {
    items,
    total,
    page: safePage,
    pageSize,
    allTags: [...tagSet].sort((a, b) => a.localeCompare(b, 'ru')),
    totalActive,
    totalArchived
  }
}

/** Полные сведения по одной карточке (загружаются по запросу при открытии). */
export async function getExperienceDetail(id: string): Promise<ExperienceCardDetail | null> {
  if (!learnEnabled() || !experience.hasDatabase()) return null
  const card = await experience.get(id)
  if (!card) return null
  const [versions, feedback, replacedBy] = await Promise.all([
    experience.listVersions(id),
    experience.listFeedback(id),
    card.replacedById ? experience.get(card.replacedById) : Promise.resolve(null)
  ])
  return {
    card,
    versions,
    feedback,
    replacedByTitle: replacedBy?.title ?? null
  }
}

/** Компактные сводки карточек по списку ID (для поповера индикатора в чате). */
export async function getExperienceSummariesByIds(ids: string[]): Promise<Record<string, { title: string } | null>> {
  const result: Record<string, { title: string } | null> = {}
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && /^ex-[a-f0-9]{32}$/.test(id)))].slice(0, 20)
  for (const id of unique) result[id] = null
  if (!learnEnabled() || !experience.hasDatabase() || unique.length === 0) return result
  const map = await experience.getMany(unique)
  for (const id of unique) {
    const item = map[id]
    if (item) result[id] = { title: item.title }
  }
  return result
}

/** Ручное редактирование карточки пользователем с проверкой конфликта версий. */
export async function editExperienceCard(
  id: string,
  revision: number,
  draft: Partial<ExperienceDraft>
): Promise<ExperienceEditResult> {
  try {
    const card = await experience.userEdit(uiCtx, id, revision, draft)
    notifyExperienceChanged()
    return { ok: true, card }
  } catch (err) {
    if (err instanceof ExperienceError && err.code === 'conflict') {
      const latest = await experience.get(id).catch(() => null)
      return {
        ok: false,
        conflict: true,
        latest: latest ?? undefined,
        error: 'Карточка была изменена пока вы редактировали. Вы можете загрузить актуальную версию, не теряя свой черновик.'
      }
    }
    return { ok: false, error: humanizeError(err) }
  }
}

export async function pinExperienceCard(
  id: string,
  revision: number,
  pinned: boolean
): Promise<ExperienceEditResult> {
  try {
    const card = await experience.setPinned(uiCtx, id, revision, pinned)
    notifyExperienceChanged()
    return { ok: true, card }
  } catch (err) {
    if (err instanceof ExperienceError && err.code === 'conflict') {
      const latest = await experience.get(id).catch(() => null)
      return { ok: false, conflict: true, latest: latest ?? undefined, error: humanizeError(err) }
    }
    return { ok: false, error: humanizeError(err) }
  }
}

export async function archiveExperienceCard(
  id: string,
  revision: number,
  archived: boolean,
  reason?: string
): Promise<ExperienceEditResult> {
  try {
    const card = await experience.archive(
      uiCtx,
      id,
      revision,
      archived,
      archived ? { reason: reason || 'Отправлено в архив пользователем' } : undefined
    )
    notifyExperienceChanged()
    return { ok: true, card }
  } catch (err) {
    if (err instanceof ExperienceError && err.code === 'conflict') {
      const latest = await experience.get(id).catch(() => null)
      return { ok: false, conflict: true, latest: latest ?? undefined, error: humanizeError(err) }
    }
    return { ok: false, error: humanizeError(err) }
  }
}

export async function deleteExperienceCard(id: string, revision: number): Promise<{ ok: boolean; error?: string }> {
  try {
    await experience.delete(uiCtx, id, revision)
    await experienceReviewer.purgeCardProposals(id).catch(() => {})
    void migrateLegacyLessons()
    notifyExperienceChanged()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: humanizeError(err) }
  }
}

export async function restoreExperienceVersion(
  id: string,
  revision: number,
  versionId: string
): Promise<ExperienceEditResult> {
  try {
    const card = await experience.restoreVersion(uiCtx, id, revision, versionId)
    notifyExperienceChanged()
    return { ok: true, card }
  } catch (err) {
    if (err instanceof ExperienceError && err.code === 'conflict') {
      const latest = await experience.get(id).catch(() => null)
      return { ok: false, conflict: true, latest: latest ?? undefined, error: humanizeError(err) }
    }
    return { ok: false, error: humanizeError(err) }
  }
}

export async function submitExperienceFeedback(input: ExperienceFeedbackInput): Promise<ExperienceFeedbackResult> {
  try {
    const res = await experience.recordUserFeedback(uiCtx, input)
    notifyExperienceChanged()
    return { ok: true, card: res.card, entry: res.entry }
  } catch (err) {
    return { ok: false, error: humanizeError(err) }
  }
}

/** Обогащённый список предложений для вкладки «Предложения». */
export async function getExperienceProposalsView(status?: ProposalStatus): Promise<ExperienceProposalView[]> {
  if (!learnEnabled() || !experience.hasDatabase()) return []
  const proposals = await experienceReviewer.listProposals(status)
  const cardIds = [...new Set(proposals.flatMap(p => p.cardIds))]
  const cardMap = await experience.getMany(cardIds)

  return proposals.map(proposal => {
    const cards: Record<string, ExperienceCardSummary | null> = {}
    let stale = false
    for (const id of proposal.cardIds) {
      const c = cardMap[id] ?? null
      cards[id] = c ? summarizeExperienceCard(c) : null
      if (!c || c.archivedAt !== null || c.revision !== proposal.cardRevisions[id]) {
        stale = true
      }
    }

    const targetId = proposal.targetId ?? proposal.cardIds[0]
    const targetCard = targetId ? cardMap[targetId] ?? null : null
    const sourceId = proposal.kind === 'merge' ? proposal.cardIds.find(id => id !== targetId) : undefined
    const sourceCard = sourceId ? cardMap[sourceId] ?? null : null

    const diff = targetCard && proposal.suggestedDraft
      ? buildDraftDiff(
          {
            kind: targetCard.kind,
            title: targetCard.title,
            situation: targetCard.situation,
            error: targetCard.error,
            cause: targetCard.cause,
            attempts: [...targetCard.attempts],
            fix: targetCard.fix,
            check: targetCard.check,
            tags: [...targetCard.tags]
          },
          proposal.suggestedDraft
        )
      : []

    const pinnedBlock =
      (proposal.kind === 'archive' && Boolean(targetCard?.pinned)) ||
      (proposal.kind === 'merge' && Boolean(sourceCard?.pinned))

    const actionable =
      proposal.status === 'pending' &&
      !stale &&
      !pinnedBlock &&
      (proposal.kind === 'merge' || proposal.kind === 'improve' || proposal.kind === 'archive') &&
      (proposal.kind === 'archive' || Boolean(proposal.suggestedDraft))

    return { proposal, cards, stale, actionable, diff }
  })
}

/** Отчёты ревизий + текущий прогресс и справочник названий карточек. */
export async function getExperienceReportsView(): Promise<ExperienceReportsView> {
  const progress = experienceReviewer.getProgress()
  if (!learnEnabled() || !experience.hasDatabase()) {
    return {
      state: await experienceReviewer.getState(),
      progress,
      reports: [],
      cardTitles: {},
      proposalStatuses: {}
    }
  }
  const [state, reports, proposals] = await Promise.all([
    experienceReviewer.getState(),
    experienceReviewer.getReports(),
    experienceReviewer.listProposals()
  ])

  const cardIds = new Set<string>()
  for (const r of reports) {
    for (const p of r.duplicates) p.cardIds.forEach(id => cardIds.add(id))
    for (const p of r.contradictions) p.cardIds.forEach(id => cardIds.add(id))
    for (const id of r.staleIds) cardIds.add(id)
    for (const id of r.repeatedFailureIds) cardIds.add(id)
    for (const a of r.archived) {
      cardIds.add(a.id)
      if (a.replacedById) cardIds.add(a.replacedById)
    }
  }

  const cards = await experience.getMany([...cardIds])
  const cardTitles: Record<string, string> = {}
  for (const [id, c] of Object.entries(cards)) {
    if (c) cardTitles[id] = c.title
  }

  const proposalStatuses: Record<string, ExperienceProposal['status']> = {}
  for (const p of proposals) proposalStatuses[p.id] = p.status

  return { state, progress, reports, cardTitles, proposalStatuses }
}

async function clearStoredExperience(): Promise<number> {
  const pending = pendingLegacyCount()
  if (!replaceLegacyLessons(legacyLessons(), '')) throw new ExperienceError('storage')
  return pending + await experience.clear()
}

/** Полная очистка только базы опыта (с отменой всех фоновых операций обучения и ревизии). */
export async function clearExperienceOnly(): Promise<{ ok: boolean; removed: number; error?: string }> {
  try {
    experienceLearner.invalidate()
    experienceReviewer.invalidate()
    clearImportPreviewCache()
    const removed = await clearStoredExperience()
    notifyExperienceChanged()
    return { ok: true, removed }
  } catch (err) {
    return { ok: false, removed: 0, error: humanizeError(err) }
  }
}

export async function buildEncryptedExperienceExport(
  password: string,
  includeArchived: boolean
): Promise<{ buffer: Buffer; count: number }> {
  try {
    if (!learnEnabled()) throw new ExperienceError('disabled')
    const cards = experience.hasDatabase() ? await experience.listAll() : []
    return encryptExperienceExport(cards, password, includeArchived)
  } catch (err) {
    if (err instanceof ExperienceError) throw new Error(humanizeError(err))
    throw err
  }
}

export async function previewEncryptedExperienceImport(
  rawBuffer: Buffer,
  password: string
): Promise<ExperienceImportPreview> {
  try {
    if (!learnEnabled()) return { ok: false, error: 'Обучение выключено в настройках.' }
    const existing = experience.hasDatabase() ? await experience.listAll() : []
    return previewExperienceImportData(rawBuffer, password, existing)
  } catch (err) {
    return { ok: false, error: humanizeError(err) }
  }
}

export async function confirmEncryptedExperienceImport(
  token: string,
  strategy: ExperienceImportStrategy
): Promise<ExperienceImportResult> {
  if (!learnEnabled()) return { ok: false, error: 'Обучение выключено в настройках.' }
  const res = await confirmExperienceImportData(token, strategy, experience, uiCtx)
  if (res.ok) notifyExperienceChanged()
  return res
}

// Выключение памяти или обучения немедленно останавливает фоновые операции и ревизию.
onSettingsChange(key => {
  if (key === null || key === 'memory.enabled' || key === 'memory.learn') void migrateLegacyLessons()
  if (key === null || key === 'model.apiKey' || key === 'model.baseUrl' ||
      key === 'memory.enabled' || key === 'memory.learn' || key === 'memory.autoLearn' ||
      key === 'memory.weeklyReview') {
    experienceLearner.invalidate()
    experienceReviewer.invalidate()
    notifyExperienceChanged()
  }
})

// Очистка памяти инвалидирует все отложенные фоновые разборы и ревизию и очищает хранилище опыта.
onMemoryClear(async () => {
  experienceLearner.invalidate()
  experienceReviewer.invalidate()
  clearImportPreviewCache()
  const removed = await clearStoredExperience()
  notifyExperienceChanged()
  return removed
})
