// «Знакомство»: src/shared/welcome.ts (роли, первый запуск, шаги обучения) и поля схемы.
// Запуск: pnpm test:welcome
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  FULL_TOUR,
  ROLES,
  ROLE_IDS,
  ROLE_TEXT_MAX,
  SIMPLE_TOUR,
  TOUR_EVENTS,
  isTourEvent,
  roleDef,
  rolePrompt,
  shouldShowWelcome,
  tourSteps
} from '../../src/shared/welcome.ts'
import { SCHEMA } from '../../src/shared/schema.ts'

const field = (key: string) => SCHEMA.flatMap((s) => s.fields).find((f) => f.key === key)

test('мастер только при настоящем первом запуске', () => {
  assert.equal(shouldShowWelcome({}, false), true)
  // прежний пользователь с ключом или уже видевший просьбу ключа в чате
  assert.equal(shouldShowWelcome({}, true), false)
  assert.equal(shouldShowWelcome({ keyGreeted: true }, false), false)
  // мастер уже показывали, даже если его пропустили без ключа
  assert.equal(shouldShowWelcome({ onboarded: true }, false), false)
})

test('роль добавляет строку к инструкции, универсальная ничего не добавляет', () => {
  assert.deepEqual(ROLES.map((r) => r.id), [...ROLE_IDS])
  assert.equal(rolePrompt('universal', 'что угодно'), '')
  assert.match(rolePrompt('code', ''), /помощница программиста/)
  assert.match(rolePrompt('study', ''), /учёбе/)
  // неизвестная роль из старых настроек: как универсальная
  assert.equal(roleDef('нет такой').id, 'universal')
  assert.equal(rolePrompt('нет такой', ''), '')
  // своя роль: текст пользователя, пустой текст ничего не добавляет, длинный обрезается
  assert.equal(rolePrompt('custom', '   '), '')
  assert.match(rolePrompt('custom', 'веду домашний бюджет'), /как её описал пользователь: веду домашний бюджет$/)
  const long = rolePrompt('custom', 'а'.repeat(ROLE_TEXT_MAX + 100))
  assert.ok(long.length <= ROLE_TEXT_MAX + 80, String(long.length))
})

test('поля роли в схеме: выбор из ролей и текст своей роли', () => {
  const role = field('character.role')
  assert.ok(role, 'нет character.role')
  assert.equal(role.default, 'universal')
  assert.deepEqual(
    role.options?.map((o) => [o.value, o.label]),
    ROLES.map((r) => [r.id, `${r.emoji} ${r.label}`])
  )
  const text = field('character.roleText')
  assert.ok(text, 'нет character.roleText')
  // своя роль меняет инструкцию модели: менять её сама Дипи может только с красной карточкой
  assert.equal(text.agent, 'guarded')
  assert.ok(text.help?.includes(`до ${ROLE_TEXT_MAX} символов`), text.help)
})

test('шаги обучения: уникальные id, события из списка, плагины показаны и объяснены', () => {
  for (const [name, steps] of [['simple', SIMPLE_TOUR], ['full', FULL_TOUR]] as const) {
    assert.equal(tourSteps(name), steps)
    const ids = steps.map((s) => s.id)
    assert.equal(new Set(ids).size, ids.length, `${name}: повтор id`)
    assert.equal(steps.at(-1)?.id, 'done', `${name}: последний шаг не «Готово»`)
    for (const s of steps) {
      if (s.wait) assert.ok(isTourEvent(s.wait), `${name}/${s.id}: событие ${s.wait}`)
      if (s.target) assert.notEqual(s.window, 'none', `${name}/${s.id}: подсветка без окна`)
      if (s.wait) assert.ok(s.waitText, `${name}/${s.id}: нет подписи ожидания`)
    }
    const plugins = steps.filter((s) => s.id.startsWith('plugins'))
    assert.ok(plugins.length >= 2, `${name}: плагины не показаны`)
    assert.ok(plugins.some((s) => /тумблер/.test(s.text) && /Удалить/.test(s.text)), `${name}: не объяснено управление плагинами`)
  }
  // простое обучение ничего не ждёт: только «Дальше»
  assert.equal(SIMPLE_TOUR.some((s) => s.wait), false)
  // полное ждёт каждое действие хотя бы раз
  const waits = new Set(FULL_TOUR.map((s) => s.wait).filter(Boolean))
  for (const e of TOUR_EVENTS) assert.ok(waits.has(e), `полное обучение не ждёт ${e}`)
  assert.equal(isTourEvent('нет такого'), false)
})
