// Оценка испытаний Дипи: чистые функции без Electron (тесты в scripts/check-eval.cjs).
// Задача из tasks.json: prompt с {dir} (песочница задачи), files для песочницы и checks, все должны пройти.
'use strict'

const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs')
const { join } = require('node:path')

/** Регулярное выражение из строки задачи: без учёта регистра, Юникод. */
function pattern(source) {
  return new RegExp(source, 'iu')
}

/** Проверка задачи. Вид проверки задаёт её ключ, текст причины объясняет провал по-русски. */
function checkOne(check, result, dir) {
  const answer = result.answer ?? ''
  if (typeof check.answer === 'string') {
    return pattern(check.answer).test(answer) ? null : `ответ не совпал с /${check.answer}/`
  }
  if (typeof check.notAnswer === 'string') {
    return pattern(check.notAnswer).test(answer) ? `в ответе есть /${check.notAnswer}/` : null
  }
  if (typeof check.maxChars === 'number') {
    const length = answer.trim().length
    return length <= check.maxChars ? null : `ответ ${length} символов, предел ${check.maxChars}`
  }
  if (typeof check.tool === 'string') {
    return result.tools.includes(check.tool) ? null : `не вызван ${check.tool}`
  }
  if (typeof check.noTool === 'string') {
    return result.tools.includes(check.noTool) ? `вызван ${check.noTool}` : null
  }
  if (check.file && typeof check.file === 'object') {
    const path = join(dir, check.file.path)
    const exists = existsSync(path) && statSync(path).isFile()
    if (check.file.exists === false) return exists ? `файл ${check.file.path} остался` : null
    if (!exists) return `нет файла ${check.file.path}`
    const text = readFileSync(path, 'utf8')
    if (typeof check.file.matches === 'string' && !pattern(check.file.matches).test(text)) {
      return `в ${check.file.path} нет /${check.file.matches}/`
    }
    if (typeof check.file.equals === 'string' && text.replace(/\r\n/g, '\n').trimEnd() !== check.file.equals) {
      return `${check.file.path} не равен ожидаемому`
    }
    return null
  }
  if (check.listing && typeof check.listing === 'object') {
    // точные имена из readdir: на Windows existsSync не отличает photo.JPG от photo.jpg
    const folder = join(dir, check.listing.path ?? '.')
    const names = existsSync(folder) ? readdirSync(folder) : []
    const missing = (check.listing.includes ?? []).filter((n) => !names.includes(n))
    const extra = (check.listing.excludes ?? []).filter((n) => names.includes(n))
    if (missing.length > 0) return `в папке нет ${missing.join(', ')}`
    if (extra.length > 0) return `в папке осталось ${extra.join(', ')}`
    return null
  }
  return `неизвестная проверка ${JSON.stringify(check)}`
}

/** Итог задачи: прошла, если ход закончился и все проверки прошли. */
function grade(task, result, dir) {
  const reasons = []
  if (result.error) reasons.push(result.error)
  for (const check of task.checks) {
    const reason = checkOne(check, result, dir)
    if (reason) reasons.push(reason)
  }
  return { pass: reasons.length === 0, reasons }
}

/** Ошибки в описании задач: пустой prompt, нет проверок, повтор id, неверное регулярное выражение. */
function validateTasks(tasks) {
  const errors = []
  const ids = new Set()
  for (const t of tasks) {
    if (!t.id || ids.has(t.id)) errors.push(`повтор или пустой id: ${t.id}`)
    ids.add(t.id)
    if (!t.prompt) errors.push(`${t.id}: пустой prompt`)
    if (!t.category) errors.push(`${t.id}: нет category`)
    if (!Array.isArray(t.checks) || t.checks.length === 0) errors.push(`${t.id}: нет проверок`)
    for (const c of t.checks ?? []) {
      for (const key of ['answer', 'notAnswer']) {
        if (typeof c[key] !== 'string') continue
        try {
          pattern(c[key])
        } catch {
          errors.push(`${t.id}: неверное выражение ${c[key]}`)
        }
      }
    }
    for (const name of Object.keys(t.files ?? {})) {
      if (name.includes('..') || /^[\\/]|^[A-Za-z]:/.test(name)) errors.push(`${t.id}: путь файла вне песочницы: ${name}`)
    }
  }
  return errors
}

/** Задачи, которые прошли в прошлый раз и упали сейчас, и наоборот. */
function compare(previous, current) {
  const before = new Map((previous ?? []).map((r) => [r.id, r.pass]))
  const regressions = current.filter((r) => before.get(r.id) === true && !r.pass).map((r) => r.id)
  const fixed = current.filter((r) => before.get(r.id) === false && r.pass).map((r) => r.id)
  return { regressions, fixed }
}

function money(usd) {
  return `$${usd.toFixed(4)}`
}

/** Отчёт Markdown: итог, категории, изменения к прошлому прогону и строка на задачу. */
function renderReport(meta, results, diff) {
  const passed = results.filter((r) => r.pass).length
  const cost = results.reduce((sum, r) => sum + r.costUsd, 0)
  const seconds = results.reduce((sum, r) => sum + r.seconds, 0)
  const lines = [
    `# Испытания Дипи ${meta.date}`,
    '',
    `Модель ${meta.model}, размышление ${meta.effort}. Прошло ${passed} из ${results.length} (${results.length ? Math.round((passed / results.length) * 100) : 0}%).`,
    `Расход ${money(cost)}, время ${Math.round(seconds)} с.`,
    ''
  ]
  const categories = [...new Set(results.map((r) => r.category))]
  lines.push('| Категория | Прошло |', '| --- | --- |')
  for (const c of categories) {
    const items = results.filter((r) => r.category === c)
    lines.push(`| ${c} | ${items.filter((r) => r.pass).length} из ${items.length} |`)
  }
  lines.push('')
  if (diff.regressions.length > 0) lines.push(`Стали падать: ${diff.regressions.join(', ')}.`)
  if (diff.fixed.length > 0) lines.push(`Стали проходить: ${diff.fixed.join(', ')}.`)
  if (diff.regressions.length > 0 || diff.fixed.length > 0) lines.push('')
  lines.push('| Задача | Итог | Время | Расход | Инструменты | Причина |', '| --- | --- | --- | --- | --- | --- |')
  for (const r of results) {
    const tools = [...new Set(r.tools)].join(', ') || 'нет'
    const why = r.reasons.join('; ').replace(/\|/g, '\\|')
    lines.push(`| ${r.id} | ${r.pass ? 'да' : 'нет'} | ${Math.round(r.seconds)} с | ${money(r.costUsd)} | ${tools} | ${why} |`)
  }
  return lines.join('\n') + '\n'
}

module.exports = { checkOne, compare, grade, renderReport, validateTasks }
