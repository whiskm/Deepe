import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import type { LearningTurnInput } from '../shared/experienceLearn'
import type {
  ExperienceProposal,
  ExperienceReviewReport,
  ExperienceReviewState,
  ProposalStatus
} from '../shared/experienceReview'
import { recallExperience } from './experienceContext'
import { ExperienceLearner, type LearningRunResult } from './experienceLearner'
import {
  ExperienceReviewer,
  type AcceptProposalResult,
  type ReviewRunOutcome
} from './experienceReviewer'
import { ExperienceStore } from './experienceStore'
import { dayStart, recordSpend, totalsSince } from './ledger'
import { backgroundBudget } from './limits'
import { autoLearnEnabled, learnEnabled, lessonsList, onMemoryClear } from './memory'
import { getApiKey } from './secrets'
import { get, onSettingsChange } from './settings'

// Открываем базу только при первом обращении. В отличие от старых настроек, без открытого резервного формата.
export const experience = new ExperienceStore({
  filename: () => join(app.getPath('userData'), 'experience', 'store.sqlite'),
  enabled: learnEnabled,
  available: async () => await safeStorage.isAsyncEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
  encrypt: plain => safeStorage.encryptStringAsync(plain),
  decrypt: async encrypted => (await safeStorage.decryptStringAsync(encrypted)).result
})

export function experienceForQuestion(text: string) {
  const enabled = learnEnabled()
  return recallExperience(experience, enabled ? text : '', enabled ? lessonsList() : [])
}

let limitsListener: () => void = () => {}
let busyChecker: () => boolean = () => false

export function setExperienceLimitsListener(listener: () => void): void {
  limitsListener = listener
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

export const experienceLearner = new ExperienceLearner({
  store: experience,
  enabled: autoLearnEnabled,
  apiConfig: currentApiConfig,
  lessons: lessonsList,
  checkMainBudget: backgroundBudget,
  dailyBudgetUsd: learnDailyBudgetUsd,
  spentTodayUsd: spentTodayExperienceUsd,
  recordSpend,
  onLimitsUpdated: () => limitsListener()
})

export const experienceReviewer = new ExperienceReviewer({
  store: experience,
  storeEnabled: learnEnabled,
  autoLearnEnabled,
  apiConfig: currentApiConfig,
  checkMainBudget: backgroundBudget,
  dailyBudgetUsd: learnDailyBudgetUsd,
  spentTodayUsd: spentTodayExperienceUsd,
  recordSpend,
  onLimitsUpdated: () => limitsListener(),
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

export function shutdownExperienceLearning(): Promise<void> {
  return experienceLearner.shutdown()
}

export function startExperienceReviewer(isBusy?: () => boolean): void {
  if (isBusy) busyChecker = isBusy
  experienceReviewer.start()
}

export function shutdownExperienceReviewer(): Promise<void> {
  return experienceReviewer.shutdown()
}

// --- Внутренний API еженедельной ревизии и предложений для будущего раздела «Опыт» (этап 5) ---

export function runExperienceReview(force = false): Promise<ReviewRunOutcome> {
  return experienceReviewer.runReview({ force })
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

export function acceptExperienceProposal(proposalId: string): Promise<AcceptProposalResult> {
  return experienceReviewer.acceptProposal(proposalId)
}

export function rejectExperienceProposal(proposalId: string): Promise<{ status: 'rejected' | 'missing'; proposal?: ExperienceProposal }> {
  return experienceReviewer.rejectProposal(proposalId)
}

// Выключение памяти или обучения немедленно останавливает фоновые операции и ревизию.
onSettingsChange(key => {
  if (key === null || key === 'model.apiKey' || key === 'model.baseUrl' ||
      key === 'memory.enabled' || key === 'memory.learn' || key === 'memory.autoLearn') {
    experienceLearner.invalidate()
    experienceReviewer.invalidate()
  }
})

// Очистка памяти инвалидирует все отложенные фоновые разборы и ревизию и очищает хранилище опыта.
onMemoryClear(async () => {
  experienceLearner.invalidate()
  experienceReviewer.invalidate()
  return experience.clear()
})
