import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { ExperienceStore } from './experienceStore'
import { recallExperience } from './experienceContext'
import { learnEnabled, lessonsList } from './memory'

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
