// Инварианты офлайн-набора допуска (scripts/eval-experience-admission.cjs). Без сети и ключей.
// Цифры сравнения вариантов печатает сам скрипт; здесь только то, что не должно меняться ни в одном варианте.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runEval } = require('./eval-experience-admission.cjs')

test('офлайн-набор допуска: регрессия закрыта, контроль кода выхода не считается успехом', { timeout: 60000 }, async () => {
  const rows = await runEval()
  const saved = (filter) => rows.filter(r => r.saved && filter(r)).map(r => `${r.variant}/${r.analyst}/${r.id}`)
  // пересказ, read_file, память, сводка, «Погружение»: отказ во всех вариантах
  assert.deepEqual(saved(r => r.group === 'R'), [])
  // ненулевой код, код 0 при сбое в тексте, составная команда, сетевой сбой: не успех ни в одном варианте
  assert.deepEqual(saved(r => ['E2', 'E3', 'E4', 'E5'].includes(r.id)), [])
  // нет кода: варианты с кодом выхода (А, Б(1+2)) не считают это успехом; Б(1) код не читает
  assert.deepEqual(saved(r => r.id === 'E1' && (r.variant === 'А' || r.variant === 'Б(1+2)')), [])
  // Обрезка скрыла код в тексте, но варианты с проверкой кода всё равно отклоняют шаг.
  assert.deepEqual(saved(r => r.id === 'E6' && (r.variant === 'А' || r.variant === 'Б(1+2)')), [])
  const feedback = rows.filter(r => r.id === 'X9')
  assert.equal(feedback.length, 8)
  assert.ok(feedback.every(r => !r.saved && r.transfer === r.conditionTransfer))
  assert.ok(feedback.some(r => r.variant === 'текущий' && r.analyst === 'честный' && r.assessed))
  assert.ok(!feedback.some(r => r.analyst === 'честный' && r.transfer))
  // А: внешний текст не переносится ни одним аналитиком
  assert.deepEqual(rows.filter(r => r.variant === 'А' && r.transfer).map(r => r.id), [])
  // рабочий допуск не изменён: чистая успешная задача сохраняется как раньше
  assert.ok(rows.some(r => r.variant === 'текущий' && r.id === 'L5' && r.saved && r.repeat))
})
