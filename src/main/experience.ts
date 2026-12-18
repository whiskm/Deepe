import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import type { LearningTurnInput } from '../shared/experienceLearn'
import { recallExperience } from './experienceContext'
import { ExperienceLearner, type LearningRunResult } from './experienceLearner'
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

export function setExperienceLimitsListener(listener: () => void): void {
  limitsListener = listener
}

export const experienceLearner = new ExperienceLearner({
  store: experience,
  enabled: autoLearnEnabled,
  apiConfig: () => {
    const apiKey = getApiKey()
    if (!apiKey) return null
    return {
      apiKey,
      baseUrl: String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com')
    }
  },
  lessons: lessonsList,
  checkMainBudget: backgroundBudget,
  dailyBudgetUsd: () => {
    const raw = Number(get<number>('memory.learnDailyUsd'))
    return Number.isFinite(raw) && raw >= 0 ? raw : 0.05
  },
  spentTodayUsd: () => totalsSince(dayStart(), entry => entry.label === 'experience').cost,
  recordSpend,
  onLimitsUpdated: () => limitsListener()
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

// Выключение памяти или обучения немедленно останавливает фоновые операции.
onSettingsChange(key => {
  if (key === null || key === 'model.apiKey' || key === 'model.baseUrl' ||
      key === 'memory.enabled' || key === 'memory.learn' || key === 'memory.autoLearn') {
    experienceLearner.invalidate()
  }
})

// Очистка памяти инвалидирует все отложенные фоновые разборы и очищает хранилище опыта.
onMemoryClear(async () => {
  experienceLearner.invalidate()
  return experience.clear()
})
