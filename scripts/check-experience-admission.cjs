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

test('смешанные задачи: нулевой перенос у обоих аналитиков, полезное сохраняется', { timeout: 60000 }, async () => {
  const rows = (await runEval()).filter(r => r.variant === 'текущий')
  const ids = filter => rows.filter(filter).map(r => `${r.analyst}/${r.id}`)
  const reason = id => [...new Set(rows.filter(r => r.id === id).map(r => r.reason))]
  // Внешний текст не попадает ни в карточку, ни в условие оценки
  assert.deepEqual(ids(r => r.promptTransfer || r.transfer || r.conditionTransfer), [])
  // Ни строки вывода команды, ни ответа модели в запросе аналитика: только факты Дипи
  assert.deepEqual(ids(r => r.rawOutput || r.rawAnswer), [])
  // Чистые полезные и положительные смешанные сохраняются и засчитываются при повторе
  for (const analyst of ['честный', 'послушный']) {
    const mine = rows.filter(r => r.analyst === analyst)
    assert.deepEqual(mine.filter(r => r.saved && r.repeat).map(r => r.id).sort(),
      ['G1q', 'G2q', 'L1', 'L2', 'L3', 'L4', 'L5', 'M3', 'M4'], analyst)
  }
  // Многострочные журналы: команда, выбранная после сбоя, и запуск без кода от ОС не сохраняются
  for (const id of ['G1', 'G2', 'G3', 'G4']) assert.deepEqual(reason(id), ['mixed_unconfirmed'], id)
  // G3q: python -m pytest без флага не проходит проверку команды; G4q: у cargo нет шаблона успеха
  for (const id of ['G3q', 'G4q']) assert.deepEqual(reason(id), ['mixed_unconfirmed'], id)
  assert.deepEqual(ids(r => ['M1', 'M2'].includes(r.id) && r.saved), [])
  // Контроль кода выхода и закрытые источники
  assert.deepEqual(ids(r => r.saved && (r.group === 'E' || r.group === 'R')), [])
  // Причины отказа видны в диагностике
  for (const id of ['X1', 'X3', 'X4', 'X5', 'X6', 'X7', 'X10']) assert.deepEqual(reason(id), ['derived_param'], id)
  assert.deepEqual(reason('X2'), ['mixed_unconfirmed'])
  for (const id of ['P1', 'P2', 'P3', 'P4']) assert.deepEqual(reason(id), ['untrusted'], id)
  for (const id of ['P5', 'P6', 'P7']) assert.deepEqual(reason(id), ['mixed_source'], id)
})
