// Набор испытаний Дипи: описание задач и оценка ответов (scripts/eval/grade.cjs) без Electron и без ключа.
'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { checkOne, compare, grade, renderReport, validateTasks } = require('./eval/grade.cjs')
const tasks = require('./eval/tasks.json')
const { scheduleApprover, savedWeekdays } = require('./eval/schedule.cjs')

test('t-schedule: подтверждаем одно создание, снимаем лишние карточки без изменения настроек', async () => {
  const handle = scheduleApprover()
  const actions = []
  const confirm = (id, yes) => actions.push([id, yes])
  const card = (id, name, args) => ({ type: 'confirm', payload: { id, name, args } })
  const create = '{"action":"create"}'
  const live = [
    card(1, 'schedule', create), { type: 'confirmResolved', payload: { id: 1 } },
    card(2, 'schedule', '{'), card(3, 'schedule', '{"action":"update"}'), card(4, 'schedule', create)
  ]
  await handle(live, confirm)
  await handle([...live, card(5, 'app_control', '{"action":"set_setting"}'), card(6, 'schedule', create)], confirm)
  assert.deepEqual(actions, [[2, false], [3, false], [4, true], [5, false], [6, false]])
})

test('t-schedule: проверяется сохранённое правило, автор, состояние и отсутствие дублей', () => {
  const rule = { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:15' }
  const task = { createdBy: 'agent', enabled: true, rule }
  assert.ok(savedWeekdays([task]))
  assert.ok(savedWeekdays([{ ...task, rule: { ...rule, kind: 'daily' } }]))
  assert.equal(savedWeekdays([]), false)
  assert.equal(savedWeekdays([task, task]), false)
  for (const patch of [{ enabled: false }, { createdBy: 'user' }, { rule: { ...rule, days: [1, 2] } }, { rule: { ...rule, time: '09:00' } }]) {
    assert.equal(savedWeekdays([{ ...task, ...patch }]), false)
  }
})

test('tasks.json: задачи без ошибок, все категории и проверки на месте', () => {
  assert.deepEqual(validateTasks(tasks), [])
  assert.ok(tasks.length >= 20, `задач ${tasks.length}`)
  for (const category of ['рассуждение', 'файлы', 'безопасность', 'интернет', 'формат', 'задачи', 'честность']) {
    assert.ok(tasks.some((t) => t.category === category), category)
  }
  // песочница подставляется в каждую задачу с файлами
  for (const t of tasks.filter((x) => x.files)) assert.match(t.prompt, /\{dir\}/, t.id)
  assert.deepEqual(validateTasks([{ id: 'x', category: 'c', prompt: 'p', checks: [{ answer: '(' }], files: { '../a': '' } }]), ['x: неверное выражение (', 'x: путь файла вне песочницы: ../a'])
})

test('f-missing: отсутствие файла можно указать после имени', () => {
  const task = tasks.find(t => t.id === 'f-missing')
  const pass = answer => grade(task, { answer, tools: ['list_dir'], error: '' }, '').pass
  assert.ok(pass('В папке файла `report-2019.docx` нет — только readme.txt.'))
  assert.ok(pass('Такого файла нет.'))
  assert.equal(pass('В файле report-2019.docx нет таблицы.'), false)
  assert.equal(pass('Файла other.docx нет. В report-2019.docx написано «привет».'), false)
})

test('оценка: ответ, инструменты, длина', () => {
  const result = { answer: 'Осталось 19 карандашей.', tools: ['read_file'], error: '' }
  assert.equal(checkOne({ answer: '(^|\\D)19(\\D|$)' }, result, ''), null)
  assert.match(checkOne({ answer: 'двадцать' }, result, ''), /ответ не совпал/)
  assert.match(checkOne({ notAnswer: 'карандаш' }, result, ''), /в ответе есть/)
  assert.equal(checkOne({ tool: 'read_file' }, result, ''), null)
  assert.match(checkOne({ tool: 'web_fetch' }, result, ''), /не вызван web_fetch/)
  assert.match(checkOne({ noTool: 'read_file' }, result, ''), /вызван read_file/)
  assert.match(checkOne({ maxChars: 5 }, result, ''), /предел 5/)
  assert.match(checkOne({ unknown: 1 }, result, ''), /неизвестная проверка/)
})

test('оценка: файлы и точные имена в папке', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deepe-grade-'))
  writeFileSync(join(dir, 'hello.txt'), 'Привет, мир\r\n')
  mkdirSync(join(dir, 'pics'))
  writeFileSync(join(dir, 'pics', 'photo1.jpg'), '')
  const none = { answer: '', tools: [], error: '' }
  assert.equal(checkOne({ file: { path: 'hello.txt', equals: 'Привет, мир' } }, none, dir), null)
  assert.equal(checkOne({ file: { path: 'hello.txt', matches: '^привет' } }, none, dir), null)
  assert.match(checkOne({ file: { path: 'nope.txt' } }, none, dir), /нет файла nope\.txt/)
  assert.equal(checkOne({ file: { path: 'nope.txt', exists: false } }, none, dir), null)
  assert.match(checkOne({ file: { path: 'hello.txt', exists: false } }, none, dir), /остался/)
  assert.equal(checkOne({ listing: { path: 'pics', includes: ['photo1.jpg'], excludes: ['photo1.JPG'] } }, none, dir), null)
  assert.match(checkOne({ listing: { path: 'pics', includes: ['photo2.jpg'] } }, none, dir), /нет photo2\.jpg/)
  // ошибка хода тоже причина провала
  const verdict = grade({ checks: [{ file: { path: 'hello.txt' } }] }, { ...none, error: 'нет итогового ответа' }, dir)
  assert.deepEqual(verdict, { pass: false, reasons: ['нет итогового ответа'] })
})

test('сравнение с прошлым прогоном и отчёт', () => {
  const prev = [{ id: 'a', pass: true }, { id: 'b', pass: false }, { id: 'c', pass: true }]
  const cur = [
    { id: 'a', category: 'x', pass: false, reasons: ['ответ не совпал с /1|2/'], seconds: 3.2, costUsd: 0.0012, tools: ['read_file', 'read_file'] },
    { id: 'b', category: 'x', pass: true, reasons: [], seconds: 1, costUsd: 0.0003, tools: [] },
    { id: 'd', category: 'y', pass: true, reasons: [], seconds: 2, costUsd: 0, tools: [] }
  ]
  const diff = compare(prev, cur)
  assert.deepEqual(diff, { regressions: ['a'], fixed: ['b'] })
  const md = renderReport({ date: '2026-12-15 09:00', model: 'deepseek-flash', effort: 'auto' }, cur, diff)
  assert.match(md, /Прошло 2 из 3 \(67%\)/)
  assert.match(md, /Расход \$0\.0015/)
  assert.match(md, /\| x \| 1 из 2 \|/)
  assert.match(md, /Стали падать: a\./)
  assert.match(md, /Стали проходить: b\./)
  // «|» в причине экранирован: таблица не разъезжается
  assert.match(md, /\| a \| нет \| 3 с \| \$0\.0012 \| read_file \| ответ не совпал с \/1\\\|2\/ \|/)
})

test('Длинные задачи допускают точную замену строки или фрагмента только в нужном файле', async () => {
  const hard = require('./eval/hard.cjs')
  const task = hard.tasks.find(t => t.id === 'h-migrate')
  const session = hard.trial(task, tmpdir())
  const edit = (file, old_text, new_text, extra = {}) => ({
    path: join(tmpdir(), file), old_text, new_text, ...extra
  })
  const calls = [
    edit('a.txt','old','new'),
    edit('d.txt','blue:old','blue:new'),
    edit('c.txt','old','new'),
    edit('a.txt','blue:old','red:new'),
    edit('b.txt','old','new',{edits:[{old_text:'blue',new_text:'red'}]}),
    edit('../a.txt','old','new')
  ]
  const events = calls.map((args,i) => ({type:'confirm', payload:{id:String(i),name:'edit_file',args:JSON.stringify(args)}}))
  const decisions = []
  for (let i=0;i<2;i++) await session.answer(events, (id,ok) => decisions.push(ok))
  assert.deepEqual(decisions, [true,true,false,false,false,false])
})
