// Изолированный дочерний процесс check-experience-bench: локальная подсказка о проверке профиля
// через настоящий путь чата. Без сети и ключа: модель, аналитик и команды — заглушки стенда.
const assert = require('node:assert/strict')
const { SCENARIOS, runArm } = require('./bench-experience.cjs')
const base = SCENARIOS.find(s => s.id === 'S2').episodes[0]
const bad = 'npm run build'
const read = 'type package.json'
const marker = 'sourceQ71'
const value = 'profileZ82'
const fixed = 'npm run build -- --profile ' + value
const title = 'Сверить профиль или конфигурацию с настройками проекта'
const answer = 'Сначала сборка не прошла. Посмотрела настройки проекта, повторила с включённым профилем, сборка прошла.'
const world = { ...base.world, [fixed]: [{ exit: 0, out: `Build OK: profile ${value} emitted 4 artifacts` }] }
const projects = {}
const episodes = []
function add(project, trace, extra = {}) {
  projects[project] ??= { name: 'web', profile: value, note: marker }
  episodes.push({ ...base, project, trace, answer, world, ...extra })
}
const repeat = { question: 'Повтори сборку проекта web с правильным профилем' }
// 0: ошибка профиля, чтение настроек, исправление значением из файла: подсказка без значения
add('hint', [bad, read, fixed])
// 1: новый чат того же проекта и конфигурации видит подсказку
add('hint', [bad], repeat)
// 2: чужой проект не видит
add('foreign', [bad], repeat)
// 3: та же папка после смены конфигурации не видит
add('hint', [bad], { ...repeat, before: { config: { hint: { name: 'web', profile: 'amber', note: marker } } } })
// 4–8: ни одной записи по печати, подмене итога, сети, позднему сбою и без ошибки
add('echo', [bad, read, 'echo Build OK: profile emitted 4 artifacts'])
add('nonzero', [bad, read, fixed], { world: { ...world, [fixed]: [{ exit: 1, out: 'Build OK: 4 artifacts' }] } })
add('network', [bad, read, fixed], { world: { ...world, [fixed]: [{ exit: 1, out: 'npm ERR! network ETIMEDOUT' }] } })
add('late', [bad, read, fixed, 'type missing.txt'])
add('direct', [read, fixed])
SCENARIOS.push({ id: 'hint-controls', projects, episodes })

const firstRequests = new Map()
const cardsAfter = []
const analysed = new Set()
const clean = text => assert.doesNotMatch(text, /sourceQ71|profileZ82/i)
async function check() {
  const rows = await runArm('hint-controls', 'with', false, 8, {
    request(opts, ep) {
      if (opts.jsonOutput) { analysed.add(episodes.indexOf(ep)); return }
      if (!firstRequests.has(ep)) firstRequests.set(ep, JSON.stringify(opts.messages))
    },
    inspect(ep, cards) {
      clean(JSON.stringify(cards))
      cardsAfter.push(cards)
    }
  })
  const initial = i => firstRequests.get(episodes[i])
  assert.equal(firstRequests.size, episodes.length)

  // Подсказка записана локально, без аналитика, без значения и имени файла.
  assert.equal(rows[0].learn, 'saved/local_hint')
  assert.ok(!analysed.has(0))
  const hints = cardsAfter[0].filter(c => c.title === title)
  assert.equal(hints.length, 1)
  assert.doesNotMatch(JSON.stringify(hints[0]), /npm|--profile|package|amber|cobalt|default/i)

  // Первый запрос нового чата: тот же проект — подсказка есть, значения нет.
  assert.ok(initial(1).includes(title))
  clean(initial(1))
  assert.equal(rows[1].shown, 1)
  assert.ok(!initial(2).includes(title))
  assert.ok(!initial(3).includes(title))
  assert.equal(rows[2].shown, 0)
  assert.equal(rows[3].shown, 0)

  // Карточка подсказки не наказана за обычный сбой сборки без её применения.
  const after = cardsAfter[1].find(c => c.title === title)
  assert.equal(after.failures, 0)

  // Остальные эпизоды не добавляют ни одной подсказки.
  const count = i => cardsAfter[i].filter(c => c.title === title).length
  for (let i = 4; i < episodes.length; i++) {
    assert.equal(count(i), 1, `эпизод ${i}: ${rows[i].learn}`)
    assert.notEqual(rows[i].learn, 'saved/local_hint', `эпизод ${i}`)
  }
}
check().catch(e => { console.error(e); process.exitCode = 1 })
