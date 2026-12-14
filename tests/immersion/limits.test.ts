// Пределы «Погружения»: src/shared/immersion.ts (normalizeLimits, инструменты участников).
// Запуск: pnpm test:immersion
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PARTICIPANT_TOOL_STEPS, PARTICIPANT_TOOL_STEPS_MAX, defaultLimits, normalizeLimits } from '../../src/shared/immersion.ts'

test('инструменты участников включены по умолчанию и в конфигах до них', () => {
  assert.deepEqual(defaultLimits().tools, { enabled: true, steps: PARTICIPANT_TOOL_STEPS })
  const old = normalizeLimits({ steps: { unlimited: true, limit: 40 }, consult: { mode: 'auto', limit: 5 }, remindEveryUsd: null })
  assert.deepEqual(old.tools, { enabled: true, steps: 4 })
  assert.equal(old.remindEveryUsd, null)
})

test('выключенные инструменты и число запросов сохраняются, число в пределах 1..20', () => {
  assert.deepEqual(normalizeLimits({ tools: { enabled: false, steps: 7 } }).tools, { enabled: false, steps: 7 })
  assert.equal(normalizeLimits({ tools: { steps: 999 } }).tools.steps, PARTICIPANT_TOOL_STEPS_MAX)
  assert.equal(normalizeLimits({ tools: { steps: 0 } }).tools.steps, PARTICIPANT_TOOL_STEPS)
  assert.equal(normalizeLimits({ tools: { steps: 'много' } }).tools.steps, PARTICIPANT_TOOL_STEPS)
  assert.equal(normalizeLimits({ tools: { steps: 2.6 } }).tools.steps, 3)
  assert.equal(normalizeLimits({ tools: 'да' }).tools.enabled, true)
})
