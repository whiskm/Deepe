// «Знакомство»: src/shared/welcome.ts (первый запуск, шаги обучения) и поля схемы, которые меняет мастер.
// Запуск: pnpm test:welcome
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  FULL_TOUR,
  SIMPLE_TOUR,
  TEXT_SIZES,
  TOUR_EVENTS,
  isTourEvent,
  shouldShowWelcome,
  tourSteps
} from '../../src/shared/welcome.ts'
import { SCHEMA, fieldVisible, type FieldDef } from '../../src/shared/schema.ts'
import { scaleKeyFor } from '../../src/shared/layout.ts'
import { TEXT_AREAS, TEXT_AREA_LIST, TEXT_PHONE_KEY, migrateTextScale, textScale } from '../../src/shared/text-size.ts'

const field = (key: string) => SCHEMA.flatMap((s) => s.fields).find((f) => f.key === key)

test('мастер только при настоящем первом запуске', () => {
  assert.equal(shouldShowWelcome({}, false), true)
  // прежний пользователь с ключом или уже видевший просьбу ключа в чате
  assert.equal(shouldShowWelcome({}, true), false)
  assert.equal(shouldShowWelcome({ keyGreeted: true }, false), false)
  // мастер уже показывали, даже если его пропустили без ключа
  assert.equal(shouldShowWelcome({ onboarded: true }, false), false)
})

test('роли Дипи нет: мастер правит характер', () => {
  assert.equal(field('character.role'), undefined)
  assert.equal(field('character.roleText'), undefined)
  const character = field('model.systemPrompt')
  assert.ok(character, 'нет model.systemPrompt')
  assert.equal(character.type, 'textarea')
  // характер меняет инструкцию модели: менять его сама Дипи может только с красной карточкой
  assert.equal(character.agent, 'guarded')
  assert.match(String(character.default), /Deepe/)
})

test('размер сферы отдельно от модельки и может быть меньше', () => {
  const chibi = field('character.scale')
  const orb = field('character.orbScale')
  assert.ok(chibi && orb, 'нет полей размера')
  assert.equal(scaleKeyFor('chibi'), 'character.scale')
  assert.equal(scaleKeyFor('orb'), 'character.orbScale')
  assert.equal(scaleKeyFor(undefined), 'character.scale')
  assert.ok((orb.min ?? 1) < (chibi.min ?? 0), `сфера не меньше модельки: ${orb.min} и ${chibi.min}`)
  assert.equal(orb.default, 1)
})

test('размер текста и окон чата: общий множитель, готовые размеры мастера в пределах настройки', () => {
  const text = field('ui.fontScale')
  assert.ok(text, 'нет ui.fontScale')
  assert.equal(text.type, 'range')
  assert.equal(text.default, 1)
  assert.equal(text.min, 0.05)
  assert.equal(text.max, 2)
  assert.equal(text.agent, 'ask')
  for (const size of TEXT_SIZES) {
    const v = Number(size.value)
    assert.ok(v >= Number(text.min) && v <= Number(text.max), `«${size.label}» вне пределов: ${v}`)
    const steps = (v - Number(text.min)) / Number(text.step)
    assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9, `«${size.label}» не на шаге ползунка`)
  }
  assert.ok(TEXT_SIZES.some((s) => Number(s.value) === text.default), 'среди готовых размеров нет обычного')
  // до настройки окна были 380 × 440 и 430 × 660; меньше 380 × 520 большое окно мышью не сжать (minWidth, minHeight)
  const sizes: Array<[string, number, number]> = [
    ['ui.popupWidth', 380, 320],
    ['ui.popupHeight', 440, 360],
    ['ui.panelWidth', 430, 380],
    ['ui.panelHeight', 660, 520]
  ]
  for (const [key, value, min] of sizes) {
    const f = field(key)
    assert.ok(f, `нет ${key}`)
    assert.equal(f.type, 'number')
    assert.equal(f.default, value, `${key}: обычный размер сменился`)
    assert.equal(f.min, min, `${key}: нижняя граница`)
    assert.ok(Number(f.max) > value)
  }
})

test('размер текста частей: общий × часть (× телефон), итог от 0.5 до 2, старые проценты переводятся', () => {
  // у каждой части свой ползунок в разделе «Размер текста», 100% по умолчанию
  const section = SCHEMA.find((s) => s.id === 'text')
  assert.ok(section, 'нет раздела «Размер текста»')
  const keys: string[] = [...Object.values(TEXT_AREAS), TEXT_PHONE_KEY]
  for (const key of keys) {
    const f: FieldDef | undefined = section.fields.find((x) => x.key === key)
    assert.ok(f, `нет ${key} в разделе`)
    assert.equal(f.type, 'range')
    assert.equal(f.default, 100)
    assert.equal(f.min, 50)
    assert.equal(f.max, 200)
    assert.equal(f.agent, 'ask')
  }
  assert.ok(section.fields.some((f) => f.key === 'ui.fontScale'), 'общий множитель не в разделе')
  // по умолчанию всё как раньше
  for (const area of TEXT_AREA_LIST) assert.equal(textScale({}, area), 1, area)
  // просто умножение
  assert.equal(textScale({ 'ui.fontScale': 1.1 }, 'chat'), 1.1)
  assert.equal(textScale({ 'ui.fontScale': 0.6 }, 'settings'), 0.6)
  assert.equal(textScale({ 'ui.fontScale': 1.05 }, 'stats'), 1.05)
  assert.equal(textScale({ 'ui.fontScale': 1.1, 'ui.fontChat': 120 }, 'chat'), 1.32)
  assert.equal(textScale({ 'ui.fontScale': 1.1, 'ui.fontChat': 120 }, 'settings'), 1.1, 'ползунок чата трогает настройки')
  assert.equal(textScale({ 'ui.fontScale': 0.5, 'ui.fontPlugins': 150 }, 'plugins'), 0.75)
  // телефон: ещё один множитель, только на телефоне
  assert.equal(textScale({ 'ui.fontPhone': 120, 'ui.fontChat': 110 }, 'chat', true), 1.32)
  assert.equal(textScale({ 'ui.fontPhone': 120, 'ui.fontChat': 110 }, 'chat', false), 1.1)
  // итог не меньше 0.5 и не больше 2: мельче не читается, крупнее не помещается
  assert.equal(textScale({ 'ui.fontScale': 0.05 }, 'chat'), 0.5)
  assert.equal(textScale({ 'ui.fontScale': 0.25, 'ui.fontChat': 200 }, 'chat'), 0.5)
  assert.equal(textScale({ 'ui.fontScale': 2, 'ui.fontChat': 200 }, 'chat'), 2)
  assert.equal(textScale({ 'ui.fontScale': 'мусор' }, 'chat'), 1)
  // старые проценты (80…150) становятся множителем, новое значение не трогается
  assert.equal(migrateTextScale(125), 1.25)
  assert.equal(migrateTextScale(80), 0.8)
  assert.equal(migrateTextScale(150), 1.5)
  assert.equal(migrateTextScale(117), 1.15)
  assert.equal(migrateTextScale(1.25), null)
  assert.equal(migrateTextScale(2), null)
  assert.equal(migrateTextScale(undefined), null)
})

test('условия показа полей: зависимости существуют, скрытое поле видно при нужном значении', () => {
  const fields = SCHEMA.flatMap((s) => s.fields)
  const withIf = fields.filter((f) => f.showIf)
  assert.ok(withIf.length >= 8, String(withIf.length))
  for (const f of withIf) {
    for (const c of f.showIf ?? []) {
      const dep = field(c.key)
      assert.ok(dep, `${f.key}: нет поля ${c.key}`)
      assert.notEqual(c.key, f.key, `${f.key}: зависит от себя`)
      for (const v of c.values) {
        if (dep.type === 'boolean') assert.equal(typeof v, 'boolean', `${f.key}: ${c.key} = ${String(v)}`)
        if (dep.options && !dep.dynamic) assert.ok(dep.options.some((o) => o.value === v), `${f.key}: у ${c.key} нет варианта ${String(v)}`)
      }
    }
  }
  const defaults = Object.fromEntries(fields.map((f) => [f.key, f.default]))
  // по умолчанию облик «Дипи»: скин и размер модельки видны, размер сферы нет
  const skin = field('character.skin')!
  const orb = field('character.orbScale')!
  assert.equal(fieldVisible(skin, defaults), true)
  assert.equal(fieldVisible(orb, defaults), false)
  assert.equal(fieldVisible(orb, { ...defaults, 'character.form': 'orb' }), true)
  assert.equal(fieldVisible(skin, { ...defaults, 'character.form': 'orb' }), false)
  // два условия: интервал прогулок нужен, только когда ходьба и прогулки включены
  const every = field('walk.wanderEvery')!
  assert.equal(fieldVisible(every, defaults), true)
  assert.equal(fieldVisible(every, { ...defaults, 'walk.wander': false }), false)
  assert.equal(fieldVisible(every, { ...defaults, 'walk.enabled': false }), false)
  // нет значения: берётся умолчание
  assert.equal(fieldVisible(field('ui.sound')!, {}), field('ui.toasts')!.default === true)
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
