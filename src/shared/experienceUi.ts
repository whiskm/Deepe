import type { Experience, ExperienceDraft, ExperienceVersionEntry } from './experience'
import type { ExperienceEvaluationState } from './experienceLearn'
import type { ExperienceProposal, ExperienceReviewReport, ExperienceReviewState } from './experienceReview'

export type ExperienceUserFeedbackRating = 'helped' | 'not_helped' | 'irrelevant'

export interface ExperienceUserFeedbackEntry {
  id: string
  cardId: string
  cardRevision: number
  sessionId: string
  turnId: string
  rating: ExperienceUserFeedbackRating
  comment?: string
  updatedAt: number
}

/**
 * Компактная ссылка на карточку опыта для истории чата.
 * Не содержит расшифрованного текста карточки — только ID, ревизию, статус и оценку.
 */
export interface ChatExperienceCardRef {
  id: string
  revision: number
  state: ExperienceEvaluationState
  exposure: 'hint' | 'search' | 'get'
  userRating?: ExperienceUserFeedbackRating | null
}

/** Метаданные индикатора опыта под ответом Дипи в чате (без содержимого карточек). */
export interface ChatExperienceMeta {
  turnId: string
  status: 'pending' | 'ready' | 'disabled'
  cards: ChatExperienceCardRef[]
}

/** Ежедневная агрегация активности обучения (без выдумывания истории задним числом). */
export interface ExperienceDailyBucket {
  /** YYYY-MM-DD в локальном времени */
  date: string
  created: number
  applied: number
  helped: number
  failed: number
  uncertain: number
  reviews: number
  costUsd: number
}

export interface ExperienceCardSummary {
  id: string
  revision: number
  kind: 'repair' | 'success'
  title: string
  tags: string[]
  confidence: number
  appliedCount: number
  successes: number
  failures: number
  lastUsedAt: number | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  archiveReason: string | null
  replacedById: string | null
  needsReview: boolean
  reviewReason: string | null
  stalenessCount: number
  fromLessons?: true
  pinned: boolean
  userEdited: boolean
  userEditedAt: number | null
  userEditedFields: string[]
}

export interface ExperienceCardDetail {
  card: Experience
  versions: ExperienceVersionEntry[]
  feedback: ExperienceUserFeedbackEntry[]
  replacedByTitle?: string | null
}

export interface ExperienceListQuery {
  archived?: boolean
  query?: string
  kind?: 'all' | 'repair' | 'success'
  tag?: string
  status?: 'all' | 'active' | 'needs_review' | 'stale'
  pinnedOnly?: boolean
  userEditedOnly?: boolean
  sort?: 'updated' | 'confidence' | 'applied' | 'successes'
  page?: number
  pageSize?: number
  /** Найти страницу указанной карточки после фильтрации и сортировки. */
  focusId?: string
}

export interface ExperienceListPage {
  items: ExperienceCardSummary[]
  total: number
  page: number
  pageSize: number
  allTags: string[]
  totalActive: number
  totalArchived: number
}

export interface ExperienceOverview {
  pendingLegacyCount: number
  memoryEnabled: boolean
  learnEnabled: boolean
  autoLearnEnabled: boolean
  weeklyReviewEnabled: boolean
  encryptionAvailable: boolean
  activeCount: number
  archivedCount: number
  totalSuccesses: number
  totalFailures: number
  confirmedSuccessRate: number | null
  needsReviewCount: number
  pendingProposalsCount: number
  apiCostTodayUsd: number
  apiCostAllUsd: number
  apiRequestsAll: number
  learnDailyUsd: number
  lastReviewAt: number | null
  nextReviewAt: number | null
  reviewRunning: boolean
  topUseful: ExperienceCardSummary[]
  daily: ExperienceDailyBucket[]
  error?: string
}

export interface ExperienceProposalDiffRow {
  field: string
  before: string
  after: string
}

export interface ExperienceProposalView {
  proposal: ExperienceProposal
  cards: Record<string, ExperienceCardSummary | null>
  stale: boolean
  /** Можно ли выполнить однозначное автоматическое применение по кнопке «Принять». */
  actionable: boolean
  diff: ExperienceProposalDiffRow[]
}

export interface ExperienceReviewProgress {
  running: boolean
  phase: 'idle' | 'local' | 'llm' | 'applying' | 'saving'
  detail: string
  startedAt: number | null
}

export interface ExperienceReportsView {
  state: ExperienceReviewState
  progress: ExperienceReviewProgress
  reports: ExperienceReviewReport[]
  cardTitles: Record<string, string>
  proposalStatuses: Record<string, ExperienceProposal['status']>
}

export interface ExperienceEditResult {
  ok: boolean
  card?: Experience
  conflict?: boolean
  latest?: Experience
  error?: string
}

export interface ExperienceExportResult {
  ok: boolean
  count?: number
  error?: string
  canceled?: boolean
}

export type ExperienceImportStrategy = 'skip' | 'keep_both' | 'replace_unpinned'

export interface ExperienceImportPreview {
  ok: boolean
  token?: string
  total?: number
  toAdd?: number
  duplicates?: number
  conflicts?: number
  invalid?: number
  archivedCount?: number
  formatVersion?: number
  exportedAt?: number
  warnings?: string[]
  error?: string
  canceled?: boolean
}

export interface ExperienceImportResult {
  ok: boolean
  added?: number
  replaced?: number
  skipped?: number
  error?: string
}

export interface ExperienceFeedbackInput {
  cardId: string
  cardRevision: number
  sessionId: string
  turnId: string
  /** null снимает ранее оставленный отзыв */
  rating: ExperienceUserFeedbackRating | null
  comment?: string
}

export interface ExperienceFeedbackResult {
  ok: boolean
  card?: Experience
  entry?: ExperienceUserFeedbackEntry | null
  error?: string
}

export function summarizeExperienceCard(card: Experience): ExperienceCardSummary {
  return {
    id: card.id,
    revision: card.revision,
    kind: card.kind,
    title: card.title,
    tags: [...card.tags],
    confidence: card.confidence,
    appliedCount: card.appliedCount,
    successes: card.successes,
    failures: card.failures,
    lastUsedAt: card.lastUsedAt,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    archivedAt: card.archivedAt,
    archiveReason: card.archiveReason,
    replacedById: card.replacedById,
    needsReview: card.needsReview,
    reviewReason: card.reviewReason,
    stalenessCount: card.stalenessSignals.length,
    fromLessons: card.fromLessons,
    pinned: card.pinned,
    userEdited: card.userEdited,
    userEditedAt: card.userEditedAt,
    userEditedFields: [...card.userEditedFields]
  }
}

export function buildDraftDiff(before: ExperienceDraft, after: ExperienceDraft): ExperienceProposalDiffRow[] {
  const rows: ExperienceProposalDiffRow[] = []
  const compare = (field: string, a: string, b: string): void => {
    if (a !== b) rows.push({ field, before: a, after: b })
  }
  compare('kind', before.kind === 'repair' ? 'Разбор ошибки' : 'Удачный способ', after.kind === 'repair' ? 'Разбор ошибки' : 'Удачный способ')
  compare('title', before.title, after.title)
  compare('situation', before.situation, after.situation)
  compare('error', before.error, after.error)
  compare('cause', before.cause, after.cause)
  compare('attempts', before.attempts.join('\n'), after.attempts.join('\n'))
  compare('fix', before.fix, after.fix)
  compare('check', before.check, after.check)
  compare('tags', before.tags.join(', '), after.tags.join(', '))
  return rows
}
