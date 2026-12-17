// Плагин «Расширенные возможности»: src/shared/extended.ts (данные чата, память, план, шаблоны, поиск, забывание).
// Запуск: pnpm test:extended
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  CHAT_SETTINGS,
  MEMORY_LIMIT,
  PINS_MAX,
  PLAN_STEPS_MAX,
  applyChatOp,
  applyTemplate,
  applyTemplateOp,
  chronicleText,
  cleanChatSetting,
  clip,
  contextZones,
  defaultExtendedSettings,
  emptyChatData,
  firstTurnText,
  isEmptyChatData,
  memoryBlock,
  memoryTool,
  normalizeChatData,
  normalizeExtendedSettings,
  parseReview,
  normalizeTemplates,
  parseChatOp,
  parseMessageRef,
  parseTemplateOp,
  pinsBlock,
  planBlock,
  planNudge,
  planOpen,
  planProgress,
  planTool,
  searchChats,
  searchTerms,
  stem,
  templateSummary,
  type ChatExtData,
  type HistoryMessage,
  type SearchChat
} from '../../src/shared/extended.ts'
import { SCHEMA } from '../../src/shared/schema.ts'
import { windowStart } from '../../src/main/history.ts'
import type { StoredMessage } from '../../src/main/chat.ts'

const NOW = 1_800_000_000_000

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  assert.equal(r.ok, true, JSON.stringify(r))
  return r as Extract<T, { ok: true }>
}

function withMemory(texts: Array<[string, string]>): ChatExtData {
  let d = emptyChatData()
  for (const [section, text] of texts) d = ok(memoryTool(d, { action: 'add', section, text }, 10000, NOW)).data
  return d
}

/* ------------------------------- настройки ------------------------------- */

test('настройки плагина: битое и неизвестное заменяется значением по умолчанию, числа в пределах', () => {
  const d = defaultExtendedSettings()
  assert.deepEqual(normalizeExtendedSettings(null), d)
  const n = normalizeExtendedSettings({ memory: 'да', memoryLimit: 99999, pinsLimit: '3000', selfCheck: 'всегда', selfCheckModel: 'deepseek pro;rm', shortReplies: -5, extra: 1 })
  assert.equal(n.memory, true)
  assert.equal(n.memoryLimit, MEMORY_LIMIT.max)
  assert.equal(n.pinsLimit, 3000)
  assert.equal(n.selfCheck, 'off')
  assert.equal(n.selfCheckModel, '')
  assert.equal(n.shortReplies, 0)
  assert.equal('extra' in n, false)
  assert.equal(normalizeExtendedSettings({ selfCheck: 'tools', selfCheckModel: 'deepseek-v4-flash' }).selfCheckModel, 'deepseek-v4-flash')
})

test('манифест плагина: поля совпадают с настройками и их значениями по умолчанию', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../plugins/src/deepe.extended/manifest.json', import.meta.url), 'utf8')) as {
    id: string
    permissions: string[]
    settings: Array<{ key: string; default: unknown; min?: number; max?: number }>
  }
  assert.equal(manifest.id, 'deepe.extended')
  assert.deepEqual(manifest.permissions, ['extended'])
  const d = defaultExtendedSettings() as unknown as Record<string, unknown>
  const keys = manifest.settings.map((s) => s.key).sort()
  assert.deepEqual(keys, Object.keys(d).sort())
  for (const s of manifest.settings) assert.deepEqual(s.default, d[s.key], s.key)
})

test('настройки чата: пределы совпадают с общими настройками приложения', () => {
  const fields = new Map<string, { type: string; min?: number; max?: number; step?: number; options?: Array<{ value: string }> }>()
  for (const section of SCHEMA) for (const f of section.fields) fields.set(f.key, f as never)
  for (const def of CHAT_SETTINGS) {
    if (def.key.startsWith('ext.')) continue
    const f = fields.get(def.key)
    assert.ok(f, `${def.key} есть в schema.ts`)
    if (def.type === 'number') {
      assert.equal(def.min, f.min, `${def.key} min`)
      assert.equal(def.max, f.max, `${def.key} max`)
    }
    if (def.type === 'select' && f.options) {
      for (const o of def.options ?? []) assert.ok(f.options.some((x) => x.value === o.value), `${def.key}: ${o.value}`)
    }
  }
})

test('значение настройки чата проверяется: тип, пределы, шаг', () => {
  assert.equal(cleanChatSetting('agent.maxSteps', 500), 500)
  assert.equal(cleanChatSetting('agent.maxSteps', 0), 0)
  assert.equal(cleanChatSetting('agent.maxSteps', 200000), 100000)
  assert.equal(cleanChatSetting('agent.maxSteps', '12'), 12)
  assert.equal(cleanChatSetting('model.temperature', 0.333), 0.35)
  assert.equal(cleanChatSetting('model.thinking', 'true'), null)
  assert.equal(cleanChatSetting('model.reasoningEffort', 'max'), 'max')
  assert.equal(cleanChatSetting('model.reasoningEffort', 'ultra'), null)
  assert.equal(cleanChatSetting('model.chatModel', 'rm -rf /'), null)
  assert.equal(cleanChatSetting('ext.selfCheck', 'tools'), 'tools')
})

/* ------------------------------- данные чата ------------------------------- */

test('данные чата из файла: битое отбрасывается, номера не переиспользуются', () => {
  const d = normalizeChatData({
    pins: [{ id: 'p3', kind: 'text', text: 'правило' }, { id: 'p3', text: 'дубль' }, { id: 'x', text: 'без номера' }, { id: 'p4', kind: 'text', text: '' }],
    memory: [{ id: 'm7', section: 'goal', text: 'цель' }, { id: 'm8', section: 'нет', text: 'плохой раздел' }],
    plan: { steps: [{ text: 'a', status: 'active' }, { text: 'b', status: 'active' }, { text: '' }] },
    overrides: { 'agent.maxSteps': 40, 'model.systemPrompt': 'чужое', 'ext.gradual': 'нет' },
    nextPin: 1,
    nextMemory: 2
  })
  assert.deepEqual(d.pins.map((p) => p.id), ['p3'])
  assert.deepEqual(d.memory.map((m) => m.id), ['m7'])
  assert.equal(d.nextPin, 4)
  assert.equal(d.nextMemory, 8)
  assert.deepEqual(d.plan?.steps.map((s) => s.status), ['active', 'todo'])
  assert.deepEqual(d.overrides, { 'agent.maxSteps': 40 })
  assert.equal(isEmptyChatData(emptyChatData()), true)
  assert.equal(isEmptyChatData(d), false)
})

test('действия пользователя: разбор только известных полей', () => {
  assert.equal(parseChatOp({ op: 'rm' }), null)
  assert.equal(parseChatOp({ op: 'memAdd', section: 'x', text: 'a' }), null)
  assert.equal(parseChatOp({ op: 'set', key: 'model.systemPrompt', value: 'x' }), null)
  assert.equal(parseChatOp({ op: 'set', key: 'agent.maxSteps', value: { a: 1 } }), null)
  assert.deepEqual(parseChatOp({ op: 'pinMove', id: 'p1', dir: 1 }), { op: 'pinMove', id: 'p1', dir: 1 })
  assert.equal(parseChatOp({ op: 'pinMove', id: 'p1', dir: 2 }), null)
  assert.deepEqual(parseTemplateOp({ op: 'save', name: 'A' }), { op: 'save', name: 'A', pins: true })
  assert.equal(parseTemplateOp({ op: 'drop' }), null)
})

test('закреплённое: добавить, править, переставить, удалить; файл не правится', () => {
  let d = emptyChatData()
  d = ok(applyChatOp(d, { op: 'pinText', title: 'Стиль', text: 'Пиши кратко' }, { memoryLimit: 2500 }, NOW)).data
  d = ok(applyChatOp(d, { op: 'pinText', text: 'Второе правило' }, { memoryLimit: 2500 }, NOW)).data
  assert.deepEqual(d.pins.map((p) => p.id), ['p1', 'p2'])
  d = ok(applyChatOp(d, { op: 'pinMove', id: 'p2', dir: -1 }, { memoryLimit: 2500 }, NOW)).data
  assert.deepEqual(d.pins.map((p) => p.id), ['p2', 'p1'])
  d = ok(applyChatOp(d, { op: 'pinEdit', id: 'p1', text: 'Пиши очень кратко' }, { memoryLimit: 2500 }, NOW)).data
  assert.equal(d.pins.find((p) => p.id === 'p1')?.text, 'Пиши очень кратко')
  assert.equal(applyChatOp(d, { op: 'pinText', text: '   ' }, { memoryLimit: 2500 }, NOW).ok, false)
  d = ok(applyChatOp(d, { op: 'pinRemove', id: 'p2' }, { memoryLimit: 2500 }, NOW)).data
  d = ok(applyChatOp(d, { op: 'pinText', text: 'Третье' }, { memoryLimit: 2500 }, NOW)).data
  assert.deepEqual(d.pins.map((p) => p.id), ['p1', 'p3'], 'номер p2 не переиспользуется')
  const file = { ...d.pins[0], id: 'p9', kind: 'file' as const, source: 'a.txt' }
  const withFile = { ...d, pins: [...d.pins, file] }
  assert.equal(applyChatOp(withFile, { op: 'pinEdit', id: 'p9', text: 'x' }, { memoryLimit: 2500 }, NOW).ok, false)
  assert.equal(ok(applyChatOp(withFile, { op: 'pinEdit', id: 'p9', title: 'Отчёт' }, { memoryLimit: 2500 }, NOW)).data.pins[2].title, 'Отчёт')
  let full = emptyChatData()
  for (let i = 0; i < PINS_MAX; i++) full = ok(applyChatOp(full, { op: 'pinText', text: `п${i}` }, { memoryLimit: 2500 }, NOW)).data
  assert.equal(applyChatOp(full, { op: 'pinText', text: 'лишнее' }, { memoryLimit: 2500 }, NOW).ok, false)
})

test('блок закреплённого: не поместившееся видно заголовком со ссылкой на view_pinned', () => {
  let d = emptyChatData()
  d = ok(applyChatOp(d, { op: 'pinText', title: 'Правила', text: 'Короткое правило' }, { memoryLimit: 2500 }, NOW)).data
  d = ok(applyChatOp(d, { op: 'pinText', title: 'Большой', text: 'x'.repeat(5000) }, { memoryLimit: 2500 }, NOW)).data
  const image = { ...d.pins[0], id: 'p3', kind: 'image' as const, title: 'Макет', text: 'Окно входа', width: 800, height: 600 }
  const block = pinsBlock([...d.pins, image], 1000)
  assert.match(block, /\[p1\] Текст «Правила»:\nКороткое правило/)
  assert.match(block, /\[p2\] Текст «Большой»: 5000 симв\., не поместилось.*view_pinned p2/)
  assert.match(block, /\[p3\] Картинка «Макет» 800×600, описание: Окно входа\. Посмотреть саму картинку: view_pinned p3/)
  assert.equal(pinsBlock([], 1000), '')
})

/* --------------------------------- память --------------------------------- */

test('chat_memory: добавить, дубль, предел, закреплённое пользователем не меняется', () => {
  let d = withMemory([['goal', 'Сделать отчёт за ноябрь'], ['requirements', 'Только PDF']])
  assert.deepEqual(d.memory.map((m) => m.id), ['m1', 'm2'])
  const dup = memoryTool(d, { action: 'add', section: 'facts', text: 'только pdf' }, 2500, NOW)
  assert.equal(dup.ok, false)
  assert.match(dup.text, /\[m2\]/)
  const over = memoryTool(d, { action: 'add', section: 'facts', text: 'x'.repeat(300) }, 100, NOW)
  assert.equal(over.ok, false)
  assert.match(over.text, /заполнена/)
  d = ok(applyChatOp(d, { op: 'memLock', id: 'm2', locked: true }, { memoryLimit: 2500 }, NOW)).data
  const locked = memoryTool(d, { action: 'update', id: 'M2', text: 'Только DOCX' }, 2500, NOW)
  assert.equal(locked.ok, false)
  assert.match(locked.text, /закрепил пользователь/)
  assert.equal(memoryTool(d, { action: 'remove', id: 'm2' }, 2500, NOW).ok, false)
  d = ok(memoryTool(d, { action: 'update', id: 'm1', text: 'Отчёт за ноябрь и декабрь', section: 'goal' }, 2500, NOW)).data
  assert.equal(d.memory[0].text, 'Отчёт за ноябрь и декабрь')
  const list = memoryTool(d, { action: 'list' }, 2500, NOW)
  assert.match(list.text, /Цель:\n- \[m1\] Отчёт/)
  assert.match(list.text, /\[m2\] \(закрепил пользователь\) Только PDF/)
  assert.equal(memoryTool(d, { action: 'add', section: 'нет', text: 'a' }, 2500, NOW).ok, false)
  assert.equal(memoryTool(d, { action: 'забыть' }, 2500, NOW).ok, false)
})

test('память: пользователь может выйти за предел, очистка оставляет закреплённое', () => {
  let d = withMemory([['facts', 'a'.repeat(90)]])
  const r = ok(applyChatOp(d, { op: 'memAdd', section: 'facts', text: 'b'.repeat(90) }, { memoryLimit: 100 }, NOW))
  assert.ok(r.note)
  d = r.data
  assert.equal(d.memory[1].by, 'user')
  d = ok(applyChatOp(d, { op: 'memLock', id: 'm2', locked: true }, { memoryLimit: 100 }, NOW)).data
  d = ok(applyChatOp(d, { op: 'memClear' }, { memoryLimit: 100 }, NOW)).data
  assert.deepEqual(d.memory.map((m) => m.id), ['m2'])
  assert.match(memoryBlock(d.memory), /^Факты:/)
})

/* ---------------------------------- план ---------------------------------- */

test('plan: шаги, текущий шаг двигается сам, всё выполнено, очистка', () => {
  let d = emptyChatData()
  assert.equal(planTool(d, { action: 'update', step: 1, status: 'done' }, NOW).ok, false)
  d = ok(planTool(d, { action: 'set', title: 'Отчёт', steps: ['Собрать данные', 'Посчитать', '  ', 'Оформить'] }, NOW)).data
  assert.deepEqual(d.plan?.steps.map((s) => s.status), ['active', 'todo', 'todo'])
  const r = ok(planTool(d, { action: 'update', step: 1, status: 'done', note: 'из CRM' }, NOW))
  d = r.data
  assert.deepEqual(d.plan?.steps.map((s) => s.status), ['done', 'active', 'todo'])
  assert.match(r.text, /\[x\] 1\. Собрать данные \(из CRM\)\n\[>\] 2\. Посчитать/)
  d = ok(planTool(d, { action: 'update', step: 3, status: 'active' }, NOW)).data
  assert.deepEqual(d.plan?.steps.map((s) => s.status), ['done', 'todo', 'active'], 'активный шаг один')
  assert.equal(planTool(d, { action: 'update', step: 9, status: 'done' }, NOW).ok, false)
  assert.equal(planTool(d, { action: 'update', step: 2, status: 'готово' }, NOW).ok, false)
  d = ok(planTool(d, { action: 'update', step: 3, status: 'done' }, NOW)).data
  const last = ok(planTool(d, { action: 'update', step: 2, status: 'skipped', note: 'не нужно' }, NOW))
  assert.match(last.text, /Все шаги отмечены/)
  assert.doesNotMatch(last.text, /clear/, 'готовый план остаётся на виду')
  assert.deepEqual(planProgress(last.data.plan), { done: 3, total: 3, current: -1 })
  d = ok(planTool(last.data, { action: 'add', text: 'Отправить' }, NOW)).data
  assert.equal(d.plan?.steps[3].status, 'active', 'новый шаг становится текущим, если текущего нет')
  assert.match(planBlock(d.plan), /^План задачи «Отчёт» \(3 из 4\):/)
  const many = ok(planTool(emptyChatData(), { action: 'set', steps: Array.from({ length: 20 }, (_, i) => `ш${i}`) }, NOW))
  assert.equal(many.data.plan?.steps.length, PLAN_STEPS_MAX)
  assert.equal(ok(planTool(d, { action: 'clear' }, NOW)).data.plan, null)
})

test('отметка шага: время и автор, без note просьба добавить, снятие отметки чистит время', () => {
  let d = ok(planTool(emptyChatData(), { action: 'set', steps: ['a', 'b', 'c'] }, NOW)).data
  assert.deepEqual(d.plan?.steps.map((s) => [s.doneAt, s.doneBy]), [[0, ''], [0, ''], [0, '']])
  const bare = ok(planTool(d, { action: 'update', step: 1, status: 'done' }, NOW + 1))
  assert.match(bare.text, /Добавляй note/)
  d = bare.data
  assert.deepEqual([d.plan?.steps[0].doneAt, d.plan?.steps[0].doneBy], [NOW + 1, 'assistant'])
  const noted = ok(planTool(d, { action: 'update', step: 2, status: 'done', note: 'посчитано' }, NOW + 2))
  assert.doesNotMatch(noted.text, /Добавляй note/)
  d = ok(planTool(noted.data, { action: 'update', step: 1, status: 'todo' }, NOW + 3)).data
  assert.deepEqual([d.plan?.steps[0].status, d.plan?.steps[0].doneAt, d.plan?.steps[0].doneBy], ['todo', 0, ''])
  // данные старого формата без времени отметки читаются
  const old = normalizeChatData({ plan: { title: '', steps: [{ text: 'x', status: 'done', note: '' }, { text: 'y', status: 'todo', doneAt: 5, doneBy: 'user' }] } })
  assert.deepEqual(old.plan?.steps.map((s) => [s.doneAt, s.doneBy]), [[0, ''], [0, '']])
})

test('напоминание о плане: после 3 действий без отметки, затем через 5, отметка сбрасывает счёт', () => {
  const d = ok(planTool(emptyChatData(), { action: 'set', steps: ['Собрать данные', 'Посчитать'] }, NOW)).data
  const plan = d.plan
  assert.equal(planOpen(plan), true)
  assert.equal(planNudge(plan, ['read_file', 'shell_run'], 0), '')
  const first = planNudge(plan, ['read_file', 'shell_run', 'web_search'], 0)
  assert.match(first, /Текущий шаг 1: «Собрать данные»\. Сделан: plan update step=1 status=done/)
  assert.equal(planNudge(plan, ['read_file', 'shell_run', 'web_search', 'a', 'b', 'c', 'd'], 3), '', 'после напоминания ждём 5 действий')
  assert.notEqual(planNudge(plan, ['read_file', 'shell_run', 'web_search', 'a', 'b', 'c', 'd', 'e'], 3), '')
  assert.equal(planNudge(plan, ['a', 'b', 'c', 'plan', 'd', 'e'], 0), '', 'отметка плана сбрасывает счёт')
  assert.notEqual(planNudge(plan, ['a', 'b', 'c', 'plan', 'd', 'e', 'f'], 0), '')
  assert.equal(planNudge(plan, ['chat_memory', 'chat_memory', 'chat_memory', 'a'], 0), '', 'память чата не работа по шагу')
  assert.equal(planNudge(null, ['a', 'b', 'c'], 0), '')
  const finished = ok(planTool(ok(planTool(d, { action: 'update', step: 1, status: 'done' }, NOW)).data, { action: 'update', step: 2, status: 'done' }, NOW)).data.plan
  assert.equal(planOpen(finished), false)
  assert.equal(planNudge(finished, ['a', 'b', 'c', 'd'], 0), '', 'готовый план не напоминает')
})

test('план из окна чата: отметить шаг и убрать план', () => {
  let d = ok(planTool(emptyChatData(), { action: 'set', steps: ['a', 'b'] }, NOW)).data
  d = ok(applyChatOp(d, { op: 'planStep', n: 1, status: 'done' }, { memoryLimit: 2500 }, NOW)).data
  assert.deepEqual(d.plan?.steps.map((s) => s.status), ['done', 'active'])
  assert.deepEqual([d.plan?.steps[0].doneAt, d.plan?.steps[0].doneBy], [NOW, 'user'])
  assert.match(planBlock(d.plan), /\[x\] 1\. a \(отметил пользователь\)/)
  assert.equal(applyChatOp(d, { op: 'planStep', n: 5, status: 'done' }, { memoryLimit: 2500 }, NOW).ok, false)
  assert.equal(ok(applyChatOp(d, { op: 'planClear' }, { memoryLimit: 2500 }, NOW)).data.plan, null)
})

/* -------------------------------- шаблоны -------------------------------- */

test('шаблоны: сохранить, имя занято, переименовать, по умолчанию, удалить', () => {
  let n = 0
  const newId = (): string => `t${++n}`
  let chat = emptyChatData()
  chat = ok(applyChatOp(chat, { op: 'set', key: 'agent.maxSteps', value: 40 }, { memoryLimit: 2500 }, NOW)).data
  chat = ok(applyChatOp(chat, { op: 'set', key: 'model.reasoningEffort', value: 'max' }, { memoryLimit: 2500 }, NOW)).data
  chat = ok(applyChatOp(chat, { op: 'pinText', title: 'Стиль', text: 'Пиши по делу' }, { memoryLimit: 2500 }, NOW)).data
  let t = ok(applyTemplateOp({ templates: [], defaultId: '' }, { op: 'save', name: 'Код', pins: true }, chat, NOW, newId)).templates
  assert.equal(t.templates[0].pins.length, 1)
  assert.match(templateSummary(t.templates[0]), /уровень размышления: Максимум · шагов на задачу: 40 · закреплённых текстов: 1/)
  assert.equal(applyTemplateOp(t, { op: 'save', name: ' код ', pins: false }, chat, NOW, newId).ok, false)
  t = ok(applyTemplateOp(t, { op: 'save', name: 'Быстрый', pins: false }, emptyChatData(), NOW, newId)).templates
  assert.equal(applyTemplateOp(t, { op: 'rename', id: 't2', name: 'КОД' }, null, NOW, newId).ok, false)
  t = ok(applyTemplateOp(t, { op: 'rename', id: 't2', name: 'Быстрые ответы' }, null, NOW, newId)).templates
  t = ok(applyTemplateOp(t, { op: 'default', id: 't1' }, null, NOW, newId)).templates
  assert.equal(t.defaultId, 't1')
  t = ok(applyTemplateOp(t, { op: 'delete', id: 't1' }, null, NOW, newId)).templates
  assert.equal(t.defaultId, '', 'удалённый шаблон перестаёт быть шаблоном по умолчанию')
  assert.deepEqual(normalizeTemplates({ templates: [{ id: 'a', name: 'X' }, { id: 'b', name: 'x' }], defaultId: 'zz' }).templates.map((x) => x.id), ['a'])
})

test('шаблон к чату: настройки заменяются, тексты не дублируются, память не трогается', () => {
  let chat = withMemory([['goal', 'цель']])
  chat = ok(applyChatOp(chat, { op: 'pinText', text: 'Пиши по делу' }, { memoryLimit: 2500 }, NOW)).data
  chat = ok(applyChatOp(chat, { op: 'set', key: 'model.temperature', value: 1.2 }, { memoryLimit: 2500 }, NOW)).data
  const tpl = { id: 'k1', name: 'Код', overrides: { 'agent.maxSteps': 50 }, pins: [{ title: '', text: 'Пиши по делу' }, { title: 'Код', text: 'Сначала тесты' }], createdAt: NOW }
  const next = applyTemplate(chat, tpl, NOW)
  assert.deepEqual(next.overrides, { 'agent.maxSteps': 50 })
  assert.deepEqual(next.pins.map((p) => p.text), ['Пиши по делу', 'Сначала тесты'])
  assert.equal(next.templateId, 'k1')
  assert.equal(next.memory.length, 1)
  const other = { id: 'k2', name: 'Тексты', overrides: {}, pins: [{ title: '', text: 'Пиши стихами' }], createdAt: NOW }
  const switched = applyTemplate(next, other, NOW, tpl)
  assert.deepEqual(switched.pins.map((p) => p.text), ['Пиши стихами'], 'тексты прежнего шаблона убираются')
  const reset = ok(applyChatOp(next, { op: 'resetAll' }, { memoryLimit: 2500 }, NOW)).data
  assert.deepEqual(reset.overrides, {})
  assert.equal(reset.templateId, '')
})

/* --------------------------------- поиск --------------------------------- */

test('основы слов: окончания не важны', () => {
  assert.equal(stem('отчёта'), stem('отчёт'))
  assert.equal(stem('настройками'), stem('настройки'))
  assert.equal(stem('files'), stem('file'))
  assert.deepEqual(searchTerms('Где мы обсуждали API-ключ? я'), ['где', 'мы', 'обсужда', 'api-клю'])
  assert.equal(stem('отчётом'), stem('отчёт'))
  assert.equal(stem('продажам'), stem('продажи'))
})

test('поиск по чатам: все слова важнее одного, точная фраза выше, ссылка ведёт на сообщение', () => {
  const chats: SearchChat[] = [
    {
      id: 'chatold1',
      title: 'Отчёт',
      updatedAt: NOW - 1000,
      messages: [
        { role: 'user', content: 'Сделай отчёт по продажам за ноябрь', ts: NOW - 5000, index: 0 },
        { role: 'assistant', content: 'Готово: отчёт по продажам лежит в D:\\Reports\\nov.pdf', ts: NOW - 4000, index: 2 }
      ]
    },
    {
      id: 'chatnew2',
      title: 'Погода',
      updatedAt: NOW,
      messages: [
        { role: 'user', content: 'Какая погода? И ещё про продажи потом', ts: NOW - 100, index: 0 },
        { role: 'assistant', content: '', ts: NOW - 50, index: 1 }
      ]
    }
  ]
  const hits = searchChats(chats, 'отчёта по продажам', { limit: 5 })
  assert.equal(hits[0].chatId, 'chatold1')
  assert.equal(hits[0].index, 2, 'точная фраза «отчёт по продажам» выше')
  assert.ok(hits.every((h) => h.chatId === 'chatold1' || h.score < hits[0].score))
  assert.deepEqual(searchChats(chats, 'а и', { limit: 5 }), [])
  const noise = searchChats(chats, 'продажи отчёт ноябрь погода', { limit: 10 })
  assert.ok(noise.every((h) => h.score >= 0.5), 'одно слово из многих не находится')
  assert.deepEqual(parseMessageRef(' chatold1#2 '), { chatId: 'chatold1', index: 2 })
  assert.equal(parseMessageRef('../etc#1'), null)
})

/* ----------------------------- постепенное забывание ----------------------------- */

function chat(turns: number, toolsEvery = 0): HistoryMessage[] {
  const all: HistoryMessage[] = [{ role: 'assistant', content: 'Привет! Я Дипи.', ts: 1 }]
  for (let t = 0; t < turns; t++) {
    all.push({ role: 'user', content: `Вопрос ${t + 1} про отчёт`, ts: 10 + t * 10 })
    if (toolsEvery && t % toolsEvery === 0) {
      all.push({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file' } }], ts: 11 + t * 10 })
      all.push({ role: 'tool', content: 'x'.repeat(500), ts: 12 + t * 10 })
    }
    all.push({ role: 'assistant', content: `Ответ ${t + 1}`, ts: 13 + t * 10 })
  }
  return all
}

const ws = (all: HistoryMessage[], replies: number): number => windowStart(all as unknown as StoredMessage[], replies)

test('зоны: дословно, сокращённо, хроника и сводка идут подряд и не пересекаются', () => {
  const all = chat(80, 3)
  const z = contextZones(all, { replies: 20, shortReplies: 20, chronicleChars: 3000, firstTurn: true }, ws)
  assert.equal(z.fullStart, ws(all, 20))
  assert.ok(z.shortStart < z.fullStart, 'сокращённая зона перед дословной')
  assert.ok(z.chronicleStart < z.shortStart, 'хроника перед сокращённой')
  assert.ok(z.chronicleStart > 0, 'старое уходит в сводку')
  assert.equal(all[z.chronicleStart].role, 'user', 'хроника начинается с хода')
  assert.equal(z.firstUser, 1)
  const text = chronicleText(all, z)
  assert.ok(text.length <= 3000 + 200, `хроника в пределах: ${text.length}`)
  assert.match(text, /- Пользователь: Вопрос \d+ про отчёт → Дипи: Ответ \d+/)
  assert.match(text, /инструменты: read_file/)
  assert.match(firstTurnText(all, z), /^Пользователь: Вопрос 1 про отчёт\nДипи: Ответ 1$/)
})

test('зоны стоят на месте между ступенями: начало запроса берётся из кэша', () => {
  const o = { replies: 20, shortReplies: 20, chronicleChars: 3000, firstTurn: true }
  const seen = new Set<string>()
  let changes = 0
  let prev = ''
  for (let turns = 40; turns <= 80; turns++) {
    const z = contextZones(chat(turns), o, ws)
    const key = `${z.fullStart}:${z.shortStart}:${z.chronicleStart}`
    if (key !== prev) changes += 1
    prev = key
    seen.add(key)
  }
  assert.ok(changes <= 41 / 2, `зоны меняются не на каждом ходе: ${changes} раз за 41 ход`)
})

test('короткий чат: всё дословно, хроники и начала чата нет', () => {
  const all = chat(5)
  const z = contextZones(all, { replies: 30, shortReplies: 20, chronicleChars: 6000, firstTurn: true }, ws)
  assert.deepEqual(z, { fullStart: 0, shortStart: 0, chronicleStart: 0, firstUser: -1 })
  assert.equal(chronicleText(all, z), '')
  assert.equal(firstTurnText(all, z), '')
})

test('без хроники и сокращённой зоны: всё за окном уходит в сводку', () => {
  const all = chat(60)
  const z = contextZones(all, { replies: 20, shortReplies: 0, chronicleChars: 0, firstTurn: false }, ws)
  assert.equal(z.shortStart, z.fullStart)
  assert.equal(z.chronicleStart, z.fullStart)
  assert.equal(z.firstUser, -1)
})

test('обрезка длинного текста: начало и конец с пометкой', () => {
  const s = clip('a'.repeat(100) + 'b'.repeat(100), 100)
  assert.ok(s.startsWith('a'.repeat(70)))
  assert.ok(s.endsWith('b'.repeat(30)))
  assert.match(s, /сокращено 100 симв/)
  assert.equal(clip('коротко', 100), 'коротко')
})

test('parseReview: «ок» только при явном {"ok": true}, остальное непонятно', () => {
  assert.deepEqual(parseReview('{"ok": true}'), { kind: 'ok' })
  assert.deepEqual(parseReview('Вот вердикт: {"ok": false, "problems": ["нет ответа на второй вопрос", "  "]}'), {
    kind: 'fix',
    problems: ['нет ответа на второй вопрос']
  })
  // раньше всё это считалось успешной проверкой
  for (const text of ['', 'Кажется, всё в порядке', '{"ok": true', '{"ok": false, "problems": []}', '{"problems": ["x"]}', '{"ok": "да"}', '[1, 2]']) {
    assert.deepEqual(parseReview(text), { kind: 'unclear' }, text)
  }
  assert.equal((parseReview(`{"ok": false, "problems": [${Array.from({ length: 9 }, (_, i) => `"п${i}"`).join(',')}]}`) as { problems: string[] }).problems.length, 4)
})
