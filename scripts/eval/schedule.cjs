'use strict'

// Только для t-schedule в одноразовом профиле. Повторные и посторонние
// запросы отклоняем сразу, иначе ход ждёт пользователя до таймаута.
function scheduleApprover() {
  const handled = new Set()
  let approved = false
  return async (live, confirm) => {
    for (const event of live) {
      if (event.type !== 'confirm') continue
      const { id, name, args } = event.payload
      if (handled.has(id) || live.some(e => e.type === 'confirmResolved' && e.payload.id === id)) continue
      let allow = false
      if (!approved && name === 'schedule') {
        try { allow = JSON.parse(args)?.action === 'create' } catch { /* отказ */ }
      }
      await confirm(id, allow)
      handled.add(id)
      if (allow) approved = true
    }
  }
}

// Одного упоминания времени в ответе мало. Проверяем результат через IPC.
function savedWeekdays(tasks) {
  if (tasks.length !== 1) return false
  const { createdBy, enabled, rule } = tasks[0]
  return createdBy === 'agent' && enabled === true && ['daily', 'weekly'].includes(rule.kind) &&
    rule.time === '09:15' && rule.days?.join() === '1,2,3,4,5'
}

module.exports = { scheduleApprover, savedWeekdays }
