// Сброс «Погружения»: src/shared/immersion.ts (resetImmersion).
// Запуск: pnpm test:immersion
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STANDARD_PROFILE_ID, defaultImmersionConfig, defaultLimits, resetImmersion, type ImmersionConfig } from '../../src/shared/immersion.ts'

test('сброс возвращает значения по умолчанию и перечисляет удалённые профили', () => {
  const base = defaultImmersionConfig()
  const own = { ...base.profiles[0], id: 'my-profile', name: 'Мой профиль' }
  const current: ImmersionConfig = {
    ...base,
    enabled: true,
    initialized: true,
    lastProfileId: own.id,
    profiles: [...base.profiles, own],
    drafts: [{ id: 'd1', name: 'Помощник', prompt: 'Проверь файл', source: 'my-profile', createdAt: '2026-12-28T09:00:00.000Z' }],
    limits: { ...defaultLimits(), consult: { mode: 'off', limit: 9 }, remindEveryUsd: null }
  }
  const { next, removed } = resetImmersion(current)
  assert.equal(next.enabled, false)
  assert.equal(next.initialized, false)
  assert.equal(next.lastProfileId, STANDARD_PROFILE_ID)
  assert.equal(next.profiles.length, 1)
  assert.equal(next.profiles[0].id, STANDARD_PROFILE_ID)
  assert.equal(next.profiles[0].name, 'Стандартный')
  assert.deepEqual(next.limits, defaultLimits())
  assert.deepEqual(next.drafts, [])
  assert.deepEqual(removed, ['my-profile'])
})

test('без своих профилей список удалённых пуст, «Стандартный» не удаляется', () => {
  const { next, removed } = resetImmersion(defaultImmersionConfig())
  assert.deepEqual(removed, [])
  assert.equal(next.profiles[0].id, STANDARD_PROFILE_ID)
})
