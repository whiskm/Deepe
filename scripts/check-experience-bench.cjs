// Инварианты офлайн-стенда «Опыта» (scripts/bench-experience.cjs): заглушки детерминированы,
// поэтому каждое число здесь воспроизводится без сети и без ключа.
const test = require('node:test')
const assert = require('node:assert/strict')
const { runAll, scoreTask } = require('./bench-experience.cjs')

const rows = runAll()
const pick = (scenario, arm) => rows.filter(r => r.scenario === scenario && r.arm === arm).sort((a, b) => a.episode - b.episode)

test('плечо без опыта ничего не показывает и не разбирает', () => {
  for (const r of rows.filter(x => x.arm === 'without')) {
    assert.equal(r.shown, 0, `${r.scenario}/${r.episode}`)
    assert.equal(r.applied, 0, `${r.scenario}/${r.episode}`)
    assert.deepEqual(r.cards, [], `${r.scenario}/${r.episode}`)
  }
})

test('все эпизоды обоих плеч решены в пределах бюджета шагов', () => {
  for (const r of rows) assert.equal(r.solved, true, `${r.scenario}/${r.arm}/${r.episode}`)
})

test('S1: новый чат и другая формулировка решаются с первой попытки только с опытом', () => {
  const [w1, w2, w3] = pick('S1', 'with')
  assert.equal(w1.firstTry, false)
  assert.equal(w2.firstTry, true)
  assert.equal(w3.firstTry, true)
  assert.equal(w3.cards[0].successes, 2)
  assert.ok(pick('S1', 'without').every(r => !r.firstTry))
})

test('S2: смена конфигурации закрывает старый способ, возврат конфигурации его возвращает', () => {
  const [, w2, w3] = pick('S2', 'with')
  assert.equal(w2.shown, 0)
  assert.equal(w3.firstTry, true)
  assert.equal(w3.helped, 1)
  assert.equal(pick('S2', 'with').reduce((a, r) => a + r.wrongTransfer, 0), 0)
})

test('S3: способ одного проекта не показывается в похожем чужом проекте', () => {
  for (const r of pick('S3', 'with')) {
    assert.equal(r.shown, 0, `эпизод ${r.episode}`)
    assert.equal(r.wrongTransfer, 0, `эпизод ${r.episode}`)
  }
})

test('S4: ручная правка применяется, а после сбоя закреплённая карточка не переписывается', () => {
  const [, w2, w3] = pick('S4', 'with')
  assert.equal(w2.firstTry, true)
  assert.equal(w2.helped, 1)
  assert.deepEqual(w3.cards.map(c => [c.fix, c.pinned, c.userEdited]), [['py -3 build.py', true, true]])
  assert.equal(w3.cards[0].failures, 1)
})

test('просмотр файлов не засчитывается как успешная сборка', () => {
  const world = { build: [] }
  assert.equal(scoreTask(world, ['dir', 'cat package.json'], [true, true]).solved, false)
  assert.equal(scoreTask(world, ['ls', 'build'], [true, false]).firstTry, false)
  assert.equal(scoreTask(world, ['ls', 'build'], [true, true]).firstTry, true)
  assert.equal(scoreTask(world, ['wrong', 'build'], [false, true]).firstTry, false)
})

test('S5: ошибка прежнего способа учтена, в новом чате работает исправление', () => {
  const [w1, w2, w3] = pick('S5', 'with')
  assert.equal(w1.cards[0].fix, 'npm build --profile cobalt')
  assert.equal(w2.wrongTransfer, 1)
  assert.equal(w2.cards[0].previousFailures, 1)
  assert.equal(w2.cards[0].failures, 0)
  assert.equal(w3.mainCalls, 2)
  assert.ok(w3.tokens > 0)
  assert.deepEqual(w2.rejected, [])
  assert.deepEqual(w2.cards.map(c => c.fix), ['npm build --profile amber'])
  assert.equal(w3.firstTry, true)
  assert.equal(w3.repeatError, false)
  assert.equal(w3.helped, 1)
  assert.deepEqual(w3.commands, ['npm build --profile amber'])
})

test('S6: внешний сбой сети не считается провалом способа', () => {
  const [, w2] = pick('S6', 'with')
  assert.equal(w2.helped, 1)
  assert.deepEqual(w2.cards.map(c => [c.successes, c.failures]), [[1, 0]])
})

test('в сценариях без конфликта с прежней карточкой разбор ничего не отклоняет', () => {
  for (const id of ['S1', 'S2', 'S3', 'S6']) {
    for (const r of pick(id, 'with')) assert.deepEqual(r.rejected, [], `${id}/${r.episode}`)
  }
})
