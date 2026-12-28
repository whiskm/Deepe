// node --test scripts/check-schedule.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const loader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file)
const { describeRule, draftFromUnknown, patchFromUnknown, nextRunAt, missedRuns, dueAction } = require('../src/shared/schedule.ts')
if (loader) require.extensions['.ts'] = loader
else delete require.extensions['.ts']

const date = s => new Date('2026-' + s)
const start = date('01-01T00:00')
const task = rule => ({ rule, enabled: true, createdAt: +start, catchUp: 'once' })
const next = (r, from, expected) => assert.deepEqual(nextRunAt(task(r), date(from)), expected ? date(expected) : null)
const daily = { kind: 'daily', time: '09:00' }
const weekly = { kind: 'weekly', time: '18:30', days: [1, 2, 3, 4, 5] }
const interval = { kind: 'interval', minutes: 120 }

test('один раз, строго после указанного момента', () => {
  const r = { kind: 'once', at: '2026-12-16T15:00' }
  next(r, '12-16T14:59', '12-16T15:00')
  next(r, '12-16T15:00', null)
  assert.equal(describeRule(r), 'один раз 16 декабря в 15:00')
  assert.equal(nextRunAt({ ...task(r), enabled: false }, start), null)
})

test('ежедневно, будни и воскресенье', () => {
  next(daily, '01-01T09:00', '01-02T09:00')
  next(weekly, '01-02T18:30', '01-05T18:30')
  next({ ...daily, days: [7] }, '01-04T10:00', '01-11T09:00')
  assert.equal(describeRule(weekly), 'по будням в 18:30')
  assert.equal(describeRule(daily), 'каждый день в 09:00')
})

test('короткий месяц и возврат на 31-е, високосный год', () => {
  const r = { kind: 'monthly', day: 31, time: '10:00' }
  next(r, '01-31T10:00', '02-28T10:00')
  next(r, '02-28T10:00', '03-31T10:00')
  assert.deepEqual(nextRunAt(task(r), new Date(2028, 1, 1)), new Date(2028, 1, 29, 10))
})

test('интервал привязан к созданию, окно к началу окна', () => {
  next(interval, '01-01T00:00', '01-01T02:00')
  next(interval, '01-01T02:17', '01-01T04:00')
  const r = { ...interval, from: '09:00', to: '21:00' }
  next(r, '01-01T08:55', '01-01T09:00')
  next(r, '01-01T19:00', '01-02T09:00')
  assert.equal(describeRule(r), 'каждые 2 часа с 09:00 до 21:00')
})

test('интервалы не теряют секунды создания и учитывают окно через несколько дней', () => {
  const anchor = +date('01-01T09:00:54.321')
  const t = { ...task(interval), createdAt: anchor }
  assert.equal(+nextRunAt(t, new Date(anchor)), anchor + 7200000)
  const r = { kind: 'interval', minutes: 36 * 60, from: '08:00', to: '22:00' }
  next(r, '01-01T00:00', '01-01T08:00')
  next(r, '01-01T08:00', '01-02T20:00')
  next(r, '01-02T20:00', '01-04T08:00')
})

test('ночное окно начинается вчера, конец не включён', () => {
  const r = { ...interval, from: '21:00', to: '05:00' }
  next(r, '01-01T23:40', '01-02T01:00')
  next(r, '01-02T01:00', '01-02T03:00')
  next(r, '01-02T03:00', '01-02T21:00')
  assert.equal(missedRuns(task(r), date('01-01T20:00'), date('01-02T09:00')), 4)
})

for (const [zone, spring, autumn, hour] of [['Europe/Berlin', '03-29', '10-25', '02'], ['America/New_York', '03-08', '11-01', '01']]) {
  test(zone + ' — несуществующее время сдвигается, повторное встречается один раз', () => {
    // На Windows удаление TZ оставляет в Date последнюю заданную зону.
    // Восстанавливаем зону явно, в том числе если TZ изначально не было.
    const original = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    try {
      process.env.TZ = zone
      const r = { ...daily, time: '02:30' }
      const at = nextRunAt(task(r), date(spring + 'T00:00'))
      assert.equal(at.getHours(), 3)
      assert.equal(at.getMinutes(), 30)
      const fall = task({ ...daily, time: hour + ':30' })
      const first = nextRunAt(fall, date(autumn + 'T00:00'))
      assert.equal(first.getTimezoneOffset(), date(autumn + 'T00:00').getTimezoneOffset())
      assert.equal(missedRuns(fall, date(autumn + 'T00:00'), date(autumn + 'T23:59')), 1)
      assert.equal(missedRuns(task({ ...interval, minutes: 30, from: '00:00', to: '04:00' }), date(autumn + 'T00:00'), date(autumn + 'T04:00')), 7)
    } finally {
      process.env.TZ = original
      assert.equal(+date('01-01T00:00'), +start, 'исходная зона восстановлена')
    }
  })
}

test('после сна десять запусков дают один, skip, обычный тик, повторная сверка', () => {
  const t = task(interval)
  const end = date('01-01T20:10')
  assert.equal(missedRuns(t, start, end), 10)
  assert.equal(dueAction(t, +start, +end, true), 'run')
  assert.equal(dueAction({ ...t, catchUp: 'skip' }, +start, +end, true), 'skip')
  assert.equal(dueAction({ ...t, catchUp: 'skip' }, +start, +date('01-01T02:00:01'), false), 'run')
  assert.equal(dueAction(t, +end, +end, true), null)
})

test('граница суток и свежий запуск после долгого перерыва', () => {
  const t = task({ kind: 'once', at: '2026-01-01T15:00' })
  assert.equal(dueAction(t, +start, +date('01-02T15:00'), true), 'run')
  assert.equal(dueAction(t, +start, +date('01-02T15:01'), true), 'old')
  assert.equal(dueAction(task(daily), +start, +date('12-16T11:12'), true), 'run')
})

test('посторонние поля отброшены, автор и история не подменяются', () => {
  const base = { title: ' Новости ', prompt: ' Текст ', rule: weekly, id: 'чужой', createdBy: 'user', history: [1] }
  assert.deepEqual(draftFromUnknown(base, 'skip'), { title: 'Новости', prompt: 'Текст', rule: weekly, enabled: true, catchUp: 'skip' })
  assert.deepEqual(patchFromUnknown({ enabled: false, createdBy: 'agent' }), { enabled: false })
  assert.deepEqual(patchFromUnknown({ projectDir: '' }), { projectDir: undefined })
})

test('мусорный ввод, неверные даты, дни, границы и интервалы', () => {
  for (const bad of [null, 5, 'a', [], {}, { title: ' ' }, { prompt: {} }, { enabled: 'false' }, { catchUp: 'yes' }, { projectDir: 1 }]) {
    assert.equal(patchFromUnknown(bad), null)
    assert.equal(draftFromUnknown(bad), null)
  }
  for (const rule of [null, {}, { kind: 'once', at: '2026-02-29T12:00' }, { ...daily, time: '24:00' },
    { ...weekly, days: [] }, { ...weekly, days: [0, 8] }, { ...weekly, days: ['3'] }, { kind: 'monthly', day: 32, time: '04:00' },
    { ...interval, minutes: 14 }, { ...interval, minutes: 10081 }, { ...interval, minutes: 30.5 }, { ...interval, from: '02:00' },
    { ...interval, from: '05:00', to: '05:00' }]) assert.equal(patchFromUnknown({ rule }), null)
})

test('чат задачи: по умолчанию один и тот же, newChat — каждый раз новый', () => {
  const base = { title: 'Т', prompt: 'П', rule: daily }
  assert.equal(draftFromUnknown(base).newChat, undefined)
  assert.equal(draftFromUnknown({ ...base, newChat: true }).newChat, true)
  assert.deepEqual(patchFromUnknown({ newChat: false }), { newChat: false })
  assert.equal(patchFromUnknown({ newChat: 'да' }), null)
  // sessionId — служебное поле: из окна и от модели не принимается
  assert.equal(draftFromUnknown({ ...base, sessionId: 'abc123' }).sessionId, undefined)
  assert.deepEqual(patchFromUnknown({ sessionId: 'abc123' }), null)
})
