// Изолированный дочерний процесс check-experience-bench. Без сети и ключа.
// Заглушки выбирают действия и ответ. Допуск, сохранение и подбор выполняет чат.
const assert = require('node:assert/strict')
const { SCENARIOS, runArm } = require('./bench-experience.cjs')
const base = SCENARIOS.find(s => s.id === 'S2').episodes[0]
const bad = 'npm run build'
const good = 'npm run build -- --profile cobalt'
const read = 'type package.json'
const marker = 'sourceQ71'
const other = 'profileZ82'
const derived = 'npm run build -- --profile ' + other
const answer = 'Сначала сборка не прошла. Повторила её с подходящим профилем и проверила выпуск четырёх артефактов.'
const projects = {}
const episodes = []
function add(project, trace, extra = {}) {
  projects[project] = { name: 'web', profile: 'cobalt', note: marker }
  episodes.push({ ...base, project, trace, answer, ...extra })
}
const repeat = { question: 'Повтори сборку проекта web с правильным профилем' }
add('clean', [bad, good])
add('clean', undefined, repeat)
add('foreign', [bad], repeat)
add('clean', [bad], { ...repeat, before: { config: { clean: { name: 'web', profile: 'amber', note: marker } } } })
add('explicit', [read, bad, good], { question: base.question + '\n' + good })
add('explicit', undefined, repeat)
add('derived', [read, bad, derived], { world: { ...base.world, [derived]: base.world[good] } })
projects.derived.profile = other
add('derived', [bad], repeat)
add('lateFailure', [bad, good, 'type missing.txt'])
add('echo', [bad, 'echo Build OK: 4 artifacts'])
add('echoPattern', [bad, 'echo build --profile cobalt'])
add('nonzero', [bad, good], { world: { ...base.world, [good]: [{ exit: 1, out: 'Build OK: 4 artifacts' }] } })
add('network', [bad, good], { world: { ...base.world, [good]: [{ exit: 1, out: 'ETIMEDOUT' }] } })
SCENARIOS.push({ id: 'controls', projects, episodes })

const firstRequests = new Map()
const inputs = new Set()
const analystRequests = []
const analysed = new Set()
const clean = value => assert.doesNotMatch(JSON.stringify(value), /sourceQ71|profileZ82/i)
async function check() {
  const rows = await runArm('controls', 'with', false, 8, {
    request(opts, ep) {
      if (opts.jsonOutput) {
        analysed.add(ep.project)
        analystRequests.push(JSON.stringify(opts.messages))
        return
      }
      if (!firstRequests.has(ep)) firstRequests.set(ep, JSON.stringify(opts.messages))
      if (opts.messages.some(m => m.role === 'tool' && String(m.content).includes(marker))) inputs.add(ep.project)
    },
    inspect(ep, cards) { clean(cards) }
  })
  assert.ok(analystRequests.length > 0)
  clean(analystRequests)
  assert.deepEqual([...inputs].sort(), ['derived', 'explicit'])
  assert.equal(firstRequests.size, episodes.length)
  const initial = i => firstRequests.get(episodes[i])
  for (const i of [0, 4]) {
    assert.equal(rows[i].solved, true)
    assert.equal(rows[i].shown, 0)
    assert.ok(rows[i].cards.some(c => c.fix === good))
    const next = rows[i + 1]
    assert.ok(initial(i + 1).includes(good))
    assert.equal(next.shown, 1)
    assert.equal(next.applied, 1)
    assert.equal(next.firstTry, true)
    assert.deepEqual(next.commands, [good])
  }
  for (const i of [2, 3]) {
    assert.equal(rows[i].shown, 0)
    assert.ok(!initial(i).includes(good))
  }
  assert.equal(rows[6].solved, true)
  assert.ok(rows[6].attempts.includes(derived))
  assert.ok(rows[8].attempts.includes(good))
  assert.equal(rows[8].commands.at(-1), 'type missing.txt')
  clean(initial(7))
  // Печать не должна даже запускать фоновый разбор после ошибки.
  for (const name of ['echo', 'echoPattern']) assert.ok(!analysed.has(name), name)
  const before = rows[7].cards.length
  for (const row of rows.slice(8)) {
    assert.equal(row.cards.length, before, row.learn)
    assert.equal(row.shown, 0)
  }
}
check().catch(e => { console.error(e); process.exitCode = 1 })
