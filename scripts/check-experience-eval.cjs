// Автоматические тесты этапа 4: самооценка эффективности, динамический приоритет,
// анализ повторяющихся ошибок, еженедельная ревизия, обратимый архив и защита от гонок.
// Без реальных API-ключей: локальные заглушки DeepSeek и управляемое время.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')
const Module = require('node:module')
const ts = require('typescript')

const loader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) =>
  mod._compile(
    ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText,
    file
  )

const { ExperienceStore } = require('../src/main/experienceStore.ts')
const { ExperienceLearner } = require('../src/main/experienceLearner.ts')
const { ExperienceReviewer } = require('../src/main/experienceReviewer.ts')
const { recallExperience } = require('../src/main/experienceContext.ts')
const { computeExperienceConfidence, SCORE_CONSTANTS, classifyExternalFailure } = require('../src/shared/experienceScore.ts')
const { searchExperience } = require('../src/shared/experienceSearch.ts')
const { hasDistinctEnvironment, WEEKLY_REVIEW_INTERVAL_MS } = require('../src/shared/experienceReview.ts')

if (loader) require.extensions['.ts'] = loader
else delete require.extensions['.ts']

const ctx = { sources: () => [] }
const DAY = 24 * 60 * 60 * 1000

function makeStore(t, enabledRef = { value: true }) {
  const dir = mkdtempSync(join(tmpdir(), 'deepe-stage4-'))
  const file = join(dir, 'experience.sqlite')
  const key = randomBytes(32)
  const options = {
    filename: () => file,
    enabled: () => enabledRef.value,
    available: async () => true,
    async encrypt(text) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const bytes = Buffer.concat([cipher.update(text), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), bytes])
    },
    async decrypt(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()
    }
  }
  const store = new ExperienceStore(options)
  t.after(async () => {
    await store.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  return { store, dir, file, options }
}

function okCompletion(payload, usage = { prompt_tokens: 450, completion_tokens: 140, prompt_cache_hit_tokens: 0 }) {
  return {
    content: typeof payload === 'string' ? payload : JSON.stringify(payload),
    reasoning: '',
    toolCalls: [],
    usage,
    finishReason: 'stop'
  }
}

function toPresented(card, exposure = 'hint') {
  return {
    id: card.id,
    revision: card.revision,
    kind: card.kind,
    title: card.title,
    situation: card.situation,
    error: card.error,
    fix: card.fix,
    check: card.check,
    tags: [...card.tags],
    exposure
  }
}

test('Сценарий 1: из трёх показанных карточек подтверждённый успех получает только реально применённая, с защитой от повторов, неопределённости и сетевых сбоев', async t => {
  const { store } = makeStore(t)

  const cardA = await store.add(ctx, {
    kind: 'repair',
    title: 'Сборка Python через py launcher',
    situation: 'Запуск скрипта сборки на Windows',
    error: 'код выхода 9009 python открыл Microsoft Store',
    fix: 'Запускать скрипт через py build.py',
    tags: ['python', 'windows']
  })
  const cardB = await store.add(ctx, {
    kind: 'success',
    title: 'Проверка виртуального окружения Python',
    situation: 'Запуск скрипта сборки проекта в Python',
    fix: 'Активировать .venv перед запуском скрипта сборки',
    tags: ['python', 'venv']
  })
  const cardC = await store.add(ctx, {
    kind: 'repair',
    title: 'Кодировка UTF-8 в консоли Python',
    situation: 'Вывод кириллицы при запуске скрипта Python',
    error: 'UnicodeEncodeError cp1251',
    fix: 'Задать PYTHONIOENCODING=utf-8',
    tags: ['python', 'utf8']
  })

  // Проверяем, что ExperienceTurn отслеживает показанные карточки (hint + get), не меняя статистику.
  const turn = await recallExperience(store, 'Запуск скрипта сборки Python')
  assert.equal(turn.presented().length, 3)
  assert.ok(turn.internal({ id: 'tc-get', type: 'function', function: { name: 'experience_get', arguments: JSON.stringify({ id: cardC.id }) } }))
  const presented = turn.presented()
  assert.equal(presented.find(p => p.id === cardC.id).exposure, 'get')
  // Сам показ и experience_get не меняют счётчики.
  assert.equal((await store.get(cardA.id)).appliedCount, 0)
  assert.equal((await store.get(cardB.id)).appliedCount, 0)
  assert.equal((await store.get(cardC.id)).appliedCount, 0)

  const spends = []
  let llmCalls = 0
  let nextResponse = null
  const learner = new ExperienceLearner({
    store,
    enabled: () => true,
    apiConfig: () => ({ apiKey: 'mock', baseUrl: 'http://127.0.0.1:1' }),
    checkMainBudget: () => ({ allowed: true }),
    dailyBudgetUsd: () => 0.1,
    spentTodayUsd: () => spends.reduce((s, e) => s + e.costUsd, 0),
    recordSpend: e => spends.push(e),
    complete: async () => {
      llmCalls++
      return okCompletion(nextResponse)
    }
  })

  // 1a. Дипи получила 3 карточки, реально применила только cardA.
  // Для cardB модель пробует приписать успех с выдуманной цитатой — ядро обязано отклонить.
  nextResponse = {
    decision: 'skip',
    reason: 'существующая карточка уже помогла',
    entries: [],
    evaluations: [
      { id: cardA.id, revision: cardA.revision, state: 'helped', failureCause: 'unknown', evidence: 'Build OK: dist/app.zip created', condition: 'Windows без python в PATH' },
      { id: cardB.id, revision: cardB.revision, state: 'helped', failureCause: 'unknown', evidence: 'выдуманная цитата которой нет в выводе' },
      { id: cardC.id, revision: cardC.revision, state: 'suggested', failureCause: 'unknown', evidence: '' }
    ]
  }

  const baseTurn = {
    sessionId: 'chat-s1',
    turnId: 'turn-1',
    mode: 'chat',
    question: 'Запусти скрипт сборки Python',
    answer: 'Сборка выполнена через py build.py.',
    tools: [{ name: 'shell_run', exit: 0, output: 'Build OK: dist/app.zip created', failed: false }],
    sources: ['вывод команды'],
    presentedExperiences: presented,
    finishedAt: Date.now()
  }

  const r1 = await learner.schedule(baseTurn)
  assert.equal(r1.status, 'updated')
  assert.deepEqual(r1.helpedIds, [cardA.id])
  assert.deepEqual(r1.uncertainIds, [cardB.id])
  assert.equal(llmCalls, 1)

  const afterA = await store.get(cardA.id)
  const afterB = await store.get(cardB.id)
  const afterC = await store.get(cardC.id)
  assert.equal(afterA.appliedCount, 1)
  assert.equal(afterA.successes, 1)
  assert.equal(afterA.failures, 0)
  assert.ok(afterA.lastUsedAt !== null && afterA.lastSuccessAt !== null)
  assert.ok(afterA.confidence > SCORE_CONSTANTS.PRIOR_MEAN)
  assert.equal(afterB.appliedCount, 0)
  assert.equal(afterB.successes, 0)
  assert.equal(afterB.confidence, SCORE_CONSTANTS.PRIOR_MEAN)
  assert.equal(afterC.appliedCount, 0)
  assert.equal(afterC.successes, 0)

  // 1b. Повторная обработка того же результата (и после закрытия/переоткрытия БД) не задваивает статистику!
  await store.close()
  const dupDirect = await store.recordOutcome(ctx, {
    id: cardA.id,
    revision: afterA.revision,
    outcome: 'success',
    eventKey: `chat-s1\0turn-1\0${cardA.id}`,
    at: Date.now()
  })
  assert.equal(dupDirect.status, 'duplicate_event')
  assert.equal((await store.get(cardA.id)).successes, 1)
  assert.equal((await store.get(cardA.id)).appliedCount, 1)

  // 1c. Неопределённый исход не меняет статистику эффективности.
  nextResponse = {
    decision: 'skip',
    reason: 'недостаточно данных',
    entries: [],
    evaluations: [
      { id: cardA.id, revision: afterA.revision, state: 'uncertain', failureCause: 'unknown', evidence: '' }
    ]
  }
  const rUncertain = await learner.schedule({
    ...baseTurn,
    turnId: 'turn-2',
    presentedExperiences: [toPresented(afterA)]
  })
  assert.deepEqual(rUncertain.uncertainIds, [cardA.id])
  assert.equal((await store.get(cardA.id)).successes, 1)
  assert.equal((await store.get(cardA.id)).failures, 0)

  // 1d. Несвязанный сетевой сбой (ETIMEDOUT) не наказывает карточку и даже не тратит лишний запрос API.
  const callsBeforeNet = llmCalls
  const rNet = await learner.schedule({
    ...baseTurn,
    turnId: 'turn-3',
    tools: [{ name: 'shell_run', output: 'Error: ETIMEDOUT network error при скачивании пакетов', failed: true }],
    presentedExperiences: [toPresented(afterA)]
  })
  assert.equal(rNet.status, 'skipped')
  assert.equal(rNet.reason, 'external_failure')
  assert.equal(llmCalls, callsBeforeNet)
  assert.equal((await store.get(cardA.id)).failures, 0)

  // 1e. Даже если модель ошибочно пометит сбой прав/сети как failed с цитатой, парсер переведёт в uncertain.
  assert.equal(classifyExternalFailure('EACCES: permission denied'), 'permissions')
  assert.equal(classifyExternalFailure('HTTP 503 Service Unavailable'), 'api_unavailable')
  assert.equal(classifyExternalFailure('HTTP 429 rate limit exceeded'), 'rate_limit')
  assert.equal(classifyExternalFailure('Пользователь отменил операцию'), 'user_cancelled')

  nextResponse = {
    decision: 'skip',
    reason: 'ошибка доступа',
    entries: [],
    evaluations: [
      { id: cardA.id, revision: afterA.revision, state: 'failed', failureCause: 'solution', evidence: 'EACCES permission denied on /root/out' }
    ]
  }
  const rPerm = await learner.schedule({
    ...baseTurn,
    turnId: 'turn-4',
    tools: [
      { name: 'shell_run', output: 'EACCES permission denied on /root/out', failed: true },
      { name: 'shell_run', exit: 0, output: 'Fallback OK: wrote to temp dir', failed: false }
    ],
    presentedExperiences: [toPresented(afterA)]
  })
  assert.deepEqual(rPerm.failedIds, [])
  assert.deepEqual(rPerm.uncertainIds, [cardA.id])
  assert.equal((await store.get(cardA.id)).failures, 0)
})

test('Сценарий 2: динамический приоритет, деградация, восстановление доверия, обратимый архив и миграция v1', async t => {
  const { store, file, options } = makeStore(t)
  const t0 = 1_750_000_000_000

  // Проверяем свойства формулы оценки:
  // - новая запись = 0.5
  // - 1 успех не обгоняет 20 успехов
  // - 1 неудача не уничтожает репутацию 20 успехов
  const freshConf = computeExperienceConfidence({ successes: 0, failures: 0 }, t0)
  const oneSuccessConf = computeExperienceConfidence({ successes: 1, failures: 0 }, t0)
  const twentySuccessConf = computeExperienceConfidence({ successes: 20, failures: 0 }, t0)
  const twentyAndOneFailConf = computeExperienceConfidence({ successes: 20, failures: 1 }, t0)
  assert.equal(freshConf, 0.5)
  assert.ok(oneSuccessConf > freshConf && oneSuccessConf < 0.7)
  assert.ok(twentySuccessConf > oneSuccessConf + 0.2)
  assert.ok(twentyAndOneFailConf > 0.8)

  // Проверяем, что релевантность остаётся главнее рейтинга в searchExperience.
  const lessRelevantHighScore = await store.add(ctx, {
    kind: 'success',
    title: 'Экспорт PDF таблиц',
    situation: 'Конвертация документа',
    fix: 'Использовать soffice --headless',
    tags: ['pdf']
  })
  const moreRelevantFresh = await store.add(ctx, {
    kind: 'success',
    title: 'Экспорт презентации PowerPoint в PDF',
    situation: 'Конвертация презентации PowerPoint в PDF без сдвига шрифтов',
    fix: 'Использовать встроенный экспорт PowerPoint',
    tags: ['powerpoint', 'pdf']
  })
  let cur = lessRelevantHighScore
  for (let i = 0; i < 6; i++) {
    const res = await store.recordOutcome(ctx, {
      id: cur.id, revision: cur.revision, outcome: 'success', eventKey: `rel-${i}`, at: t0 + i * 1000
    })
    cur = res.item
  }
  const searchHits = (await store.search({ query: 'экспорт презентации powerpoint в pdf', now: t0 + 10_000 })).items
  assert.equal(searchHits[0].id, moreRelevantFresh.id)

  // Деградация и восстановление проверенного метода.
  let method = await store.add(ctx, {
    kind: 'repair',
    title: 'Сборка архива zip через tar',
    situation: 'Упаковка папки в zip-архив',
    error: 'Имена файлов в кириллице искажены',
    fix: 'Запускать tar -a -c -f out.zip folder',
    tags: ['archive', 'zip']
  })
  for (let i = 0; i < 4; i++) {
    method = (await store.recordOutcome(ctx, {
      id: method.id, revision: method.revision, outcome: 'success', eventKey: `m-ok-${i}`, at: t0 + i * 1000
    })).item
  }
  const peakConfidence = method.confidence
  assert.ok(peakConfidence > 0.65)
  assert.equal(method.needsReview, false)

  // 2 подтверждённые ошибки подряд: приоритет падает, выставляется needsReview и признак repeated_failures.
  method = (await store.recordOutcome(ctx, {
    id: method.id, revision: method.revision, outcome: 'failure', eventKey: 'm-fail-1',
    condition: 'длинные пути Windows > 260 символов', at: t0 + 10_000
  })).item
  method = (await store.recordOutcome(ctx, {
    id: method.id, revision: method.revision, outcome: 'failure', eventKey: 'm-fail-2',
    condition: 'длинные пути Windows > 260 символов', at: t0 + 20_000
  })).item
  assert.ok(method.confidence < peakConfidence)
  assert.equal(method.needsReview, true)
  assert.ok(method.stalenessSignals.some(s => s.kind === 'repeated_failures'))
  assert.ok(method.reviewReason.includes('длинные пути'))

  // После 2 новых подтверждённых успехов доверие восстанавливается и пометка пересмотра снимается.
  const degradedConfidence = method.confidence
  method = (await store.recordOutcome(ctx, {
    id: method.id, revision: method.revision, outcome: 'success', eventKey: 'm-rec-1', at: t0 + 30_000
  })).item
  method = (await store.recordOutcome(ctx, {
    id: method.id, revision: method.revision, outcome: 'success', eventKey: 'm-rec-2', at: t0 + 40_000
  })).item
  assert.ok(method.confidence > degradedConfidence)
  assert.equal(method.needsReview, false)
  assert.equal(method.stalenessSignals.some(s => s.kind === 'repeated_failures'), false)

  // Проверяем обратимое архивирование, исключение из поиска, восстановление и защиту от немедленной повторной архивации.
  let broken = await store.add(ctx, {
    kind: 'repair',
    title: 'Старый способ сжатия видео',
    situation: 'Перекодирование mp4 в меньший размер',
    error: 'Файл слишком большой',
    fix: 'Использовать устаревший флаг -old_codec',
    tags: ['video', 'ffmpeg']
  })
  for (let i = 0; i < 3; i++) {
    broken = (await store.recordOutcome(ctx, {
      id: broken.id, revision: broken.revision, outcome: 'failure', eventKey: `b-fail-${i}`, at: t0 + 50_000 + i * 1000
    })).item
  }

  let clock = t0 + 100_000
  const reviewer = new ExperienceReviewer({
    store,
    storeEnabled: () => true,
    autoLearnEnabled: () => false,
    apiConfig: () => null,
    checkMainBudget: () => ({ allowed: true }),
    dailyBudgetUsd: () => 0.05,
    spentTodayUsd: () => 0,
    recordSpend: () => {},
    now: () => clock
  })

  // Ревизия автоматически архивирует broken (3 подтверждённые неудачи подряд и низкое доверие),
  // но НЕ архивирует старую запись только из-за возраста!
  clock += 400 * DAY
  const rev1 = await reviewer.runReview({ force: true })
  assert.equal(rev1.status, 'completed')
  assert.ok(rev1.report.archived.some(a => a.id === broken.id))

  const archivedBroken = await store.get(broken.id)
  assert.ok(archivedBroken.archivedAt !== null)
  assert.ok(archivedBroken.archiveReason)
  assert.equal(archivedBroken.failures, 3)
  assert.equal(archivedBroken.fix, 'Использовать устаревший флаг -old_codec')
  // Архивная запись не попадает в обычный поиск.
  const searchAfterArchive = (await store.search({ query: 'сжатия видео ffmpeg' })).items
  assert.ok(!searchAfterArchive.some(c => c.id === broken.id))
  // Старая, но не провалившаяся запись остаётся активной несмотря на возраст 400 дней!
  assert.equal((await store.get(method.id)).archivedAt, null)

  // Восстановление из архива сохраняет статистику и НЕ приводит к немедленному повторному архивированию!
  const restored = await store.archive(ctx, archivedBroken.id, archivedBroken.revision, false)
  assert.equal(restored.archivedAt, null)
  assert.ok(restored.restoredAt !== null)
  assert.equal(restored.failures, 3)
  assert.equal(restored.needsReview, false)

  // Перезапуск хранилища: все поля и статистика сохраняются.
  await store.close()
  const afterRestart = await store.get(restored.id)
  assert.deepEqual(afterRestart, restored)

  // Повторная ревизия сразу после восстановления не архивирует карточку по старым основаниям.
  clock += 10 * DAY
  const rev2 = await reviewer.runReview({ force: true })
  assert.equal(rev2.status, 'completed')
  assert.ok(!rev2.report.archived.some(a => a.id === restored.id))
  assert.equal((await store.get(restored.id)).archivedAt, null)

  // Проверка совместимости со старой v1 записью (без полей этапа 4).
  await store.close()
  const legacyId = 'ex-' + 'a'.repeat(32)
  const legacyPayload = {
    id: legacyId, revision: 1, kind: 'success',
    title: 'Старая запись этапа 1', situation: 'Проверка миграции',
    error: '', cause: '', attempts: [], fix: 'Работает без потерь', check: '', tags: ['legacy'],
    createdAt: t0, updatedAt: t0, archivedAt: null, successes: 2, failures: 0, lastUsedAt: t0
  }
  const db = new DatabaseSync(file)
  try {
    const enc = await options.encrypt(JSON.stringify(legacyPayload))
    db.prepare('INSERT INTO experience (id, revision, body) VALUES (?, 1, ?)').run(legacyId, enc)
  } finally {
    db.close()
  }
  const migrated = await store.get(legacyId)
  assert.equal(migrated.appliedCount, 2)
  assert.equal(migrated.lastSuccessAt, t0)
  assert.deepEqual(migrated.recentOutcomes, [])
  assert.deepEqual(migrated.stalenessSignals, [])
  assert.equal(migrated.needsReview, false)
  assert.ok(migrated.confidence > 0.5)
})

test('Сценарий 3: еженедельная ревизия, дубликаты, противоречия, разные версии ОС/ПО, конкурентные правки, очистка памяти, отмена и бюджет', async t => {
  const { store } = makeStore(t)
  let clock = Date.now() + 10_000

  // 1. Смысловые дубликаты (одна и та же задача и среда).
  const dup1 = await store.add(ctx, {
    kind: 'success',
    title: 'Конвертация docx в pdf через LibreOffice',
    situation: 'Нужно перевести документ docx в pdf из командной строки',
    fix: 'Запустить soffice --headless --convert-to pdf file.docx',
    tags: ['docx', 'pdf', 'libreoffice']
  })
  const dup2 = await store.add(ctx, {
    kind: 'success',
    title: 'Перевод docx в pdf командой soffice',
    situation: 'Перевести документ docx в формат pdf через консоль',
    fix: 'Выполнить soffice --headless --convert-to pdf file.docx в папке документа',
    tags: ['docx', 'pdf']
  })

  // 2. Противоречащие решения для одной задачи и среды.
  const contra1 = await store.add(ctx, {
    kind: 'repair',
    title: 'Настройка кэша сборки webpack',
    situation: 'Зависание сборки webpack на проекте',
    error: 'Out of memory при сборке webpack',
    fix: 'Включить filesystem cache в конфиге webpack',
    tags: ['webpack', 'cache']
  })
  const contra2 = await store.add(ctx, {
    kind: 'repair',
    title: 'Сборка webpack при нехватке памяти',
    situation: 'Зависание сборки webpack на проекте',
    error: 'Out of memory при сборке webpack',
    fix: 'Отключить filesystem cache в конфиге webpack полностью',
    tags: ['webpack', 'cache']
  })

  // 3. Похожие решения для разных версий ОС (Windows 10 vs Windows 11) — НЕ дубликаты!
  const win10 = await store.add(ctx, {
    kind: 'success',
    title: 'Настройка терминала в Windows 10',
    situation: 'Открыть классическую консоль в Windows 10',
    fix: 'Запустить conhost через параметры Windows 10',
    tags: ['windows-10', 'terminal']
  })
  const win11 = await store.add(ctx, {
    kind: 'success',
    title: 'Настройка терминала в Windows 11',
    situation: 'Открыть терминал по умолчанию в Windows 11',
    fix: 'Выбрать Windows Terminal в параметрах Windows 11',
    tags: ['windows-11', 'terminal']
  })
  assert.equal(hasDistinctEnvironment(win10, win11), true)

  // 4. Карточка с повторяющимися ошибками, которую пользователь отредактирует во время ревизии.
  let editedDuringReview = await store.add(ctx, {
    kind: 'repair',
    title: 'Запуск линтера eslint',
    situation: 'Проверка кода через eslint',
    error: 'Конфиг не найден',
    fix: 'Передать флаг --config .eslintrc.json',
    tags: ['eslint']
  })
  editedDuringReview = (await store.recordOutcome(ctx, {
    id: editedDuringReview.id, revision: editedDuringReview.revision, outcome: 'failure', eventKey: 'e-1', at: clock
  })).item
  editedDuringReview = (await store.recordOutcome(ctx, {
    id: editedDuringReview.id, revision: editedDuringReview.revision, outcome: 'failure', eventKey: 'e-2', at: clock + 1000
  })).item

  // Добавляем успехи dup1 и dup2 с одним общим timestamp, чтобы проверить отсутствие двойного учёта при слиянии.
  const dup1Ok = (await store.recordOutcome(ctx, {
    id: dup1.id, revision: dup1.revision, outcome: 'success', eventKey: 'd1-1', turnKey: 'shared-turn', at: clock + 2000
  })).item
  const dup2Ok = (await store.recordOutcome(ctx, {
    id: dup2.id, revision: dup2.revision, outcome: 'success', eventKey: 'd2-1', turnKey: 'shared-turn', at: clock + 2000
  })).item
  const dup2Ok2 = (await store.recordOutcome(ctx, {
    id: dup2Ok.id, revision: dup2Ok.revision, outcome: 'success', eventKey: 'd2-2', at: clock + 3000
  })).item

  const spends = []
  let llmCalls = 0
  let autoLearn = true
  let dailyBudget = 0.05
  let onLlmStart = null

  const reviewer = new ExperienceReviewer({
    store,
    storeEnabled: () => true,
    autoLearnEnabled: () => autoLearn,
    apiConfig: () => ({ apiKey: 'mock', baseUrl: 'http://127.0.0.1:1' }),
    checkMainBudget: () => ({ allowed: true }),
    dailyBudgetUsd: () => dailyBudget,
    spentTodayUsd: () => spends.reduce((s, e) => s + e.costUsd, 0),
    recordSpend: e => spends.push(e),
    now: () => clock,
    complete: async ({ messages, signal }) => {
      llmCalls++
      if (onLlmStart) await onLlmStart(signal)
      const payload = JSON.parse(messages[1].content)
      // Убеждаемся, что база не отправляется целиком (только отобранные пары-кандидаты).
      assert.ok(payload.pairs.length <= 4)
      const pairs = payload.pairs.map(p => {
        const ids = [p.a.id, p.b.id]
        if (ids.includes(dup1.id) && ids.includes(dup2.id)) {
          return {
            ids,
            relation: 'semantic_duplicate',
            reason: 'Обе карточки описывают конвертацию docx в pdf через soffice.',
            merged: {
              kind: 'success',
              title: 'Конвертация docx в pdf через LibreOffice',
              situation: 'Перевести документ docx в pdf через командную строку',
              error: '', cause: '', attempts: [],
              fix: 'Выполнить soffice --headless --convert-to pdf file.docx',
              check: 'Проверить появление pdf рядом с исходным файлом',
              tags: ['docx', 'pdf', 'libreoffice']
            }
          }
        }
        return {
          ids,
          relation: 'contradiction',
          reason: 'Противоположные рекомендации по кэшу webpack.'
        }
      })
      return okCompletion({ pairs, improvements: [] })
    }
  })

  // Во время LLM-фазы пользователь редактирует карточку editedDuringReview.
  onLlmStart = async () => {
    await store.update(ctx, editedDuringReview.id, editedDuringReview.revision, {
      fix: 'Использовать новый eslint.config.mjs (ручная правка пользователя)'
    })
  }

  // Проверяем защиту от параллельного запуска: второй вызов возвращает already_running.
  const [resA, resB] = await Promise.all([reviewer.runReview({ force: true }), reviewer.runReview({ force: true })])
  assert.equal(resA.status, 'completed')
  assert.equal(resB.status, 'already_running')
  assert.equal(llmCalls, 1)
  assert.equal(spends.length, 1)

  // Пользовательская правка сохранена, не перезаписана!
  const editedAfter = await store.get(editedDuringReview.id)
  assert.equal(editedAfter.fix, 'Использовать новый eslint.config.mjs (ручная правка пользователя)')

  // Неоднозначные записи не объединены автоматически: обе ещё активны, создано предложение merge.
  assert.equal((await store.get(dup1.id)).archivedAt, null)
  assert.equal((await store.get(dup2.id)).archivedAt, null)

  // Windows 10 и Windows 11 не попали в дубликаты и не объединены.
  assert.ok(!resA.report.duplicates.some(d => d.cardIds.includes(win10.id) || d.cardIds.includes(win11.id)))
  assert.equal((await store.get(win10.id)).archivedAt, null)
  assert.equal((await store.get(win11.id)).archivedAt, null)

  // Проверяем внутренний API отчётов и предложений.
  const latest = await reviewer.getLatestReport()
  assert.equal(latest.id, resA.report.id)
  assert.equal(latest.checkedCount, 7)
  assert.ok(latest.duplicates.length >= 1)
  assert.ok(latest.contradictions.length >= 1)
  assert.ok(latest.costUsd > 0)

  const proposals = await reviewer.listProposals('pending')
  const mergeProp = proposals.find(p => p.kind === 'merge' && p.cardIds.includes(dup1.id) && p.cardIds.includes(dup2.id))
  const contraProp = proposals.find(p => p.kind === 'contradiction' && p.cardIds.includes(contra1.id))
  assert.ok(mergeProp)
  assert.ok(contraProp)
  for (const id of contraProp.cardIds) assert.equal(contraProp.cardRevisions[id], (await store.get(id)).revision)
  assert.ok(!proposals.some(p => p.cardIds.includes(editedDuringReview.id)))

  // Подтверждение слияния: статистика объединяется без двойного учёта совпадающего события,
  // вторичная карточка обратимо архивируется со ссылкой replacedById.
  const accepted = await reviewer.acceptProposal(mergeProp.id)
  assert.equal(accepted.status, 'applied')
  // dup1Ok (1 успех в t+2000) + dup2Ok2 (2 успеха в t+2000 и t+3000) => 2 уникальных успеха, а не 3!
  assert.equal(accepted.resultCard.successes, 2)
  const secondaryId = mergeProp.cardIds.find(id => id !== accepted.resultCard.id)
  const archivedSec = await store.get(secondaryId)
  assert.ok(archivedSec.archivedAt !== null)
  assert.equal(archivedSec.replacedById, accepted.resultCard.id)

  // Отклонение предложения противоречия.
  const rejected = await reviewer.rejectProposal(contraProp.id)
  assert.equal(rejected.status, 'rejected')
  assert.equal((await reviewer.listProposals('rejected')).some(p => p.id === contraProp.id), true)

  // Управляемое время: до истечения 7 дней плановая ревизия пропускается.
  onLlmStart = null
  clock += 3 * DAY
  const notDue = await reviewer.checkScheduled()
  assert.equal(notDue.status, 'skipped')
  assert.equal(notDue.reason, 'not_due')

  // После длительного отсутствия (30 дней) выполняется ровно ОДНА пропущенная ревизия.
  clock += 30 * DAY
  autoLearn = false // при выключенном автообучении платных запросов к DeepSeek быть не должно!
  const callsBeforeOff = llmCalls
  const catchUp = await reviewer.checkScheduled()
  assert.equal(catchUp.status, 'completed')
  assert.equal(llmCalls, callsBeforeOff)
  const immediatelyAfter = await reviewer.checkScheduled()
  assert.equal(immediatelyAfter.status, 'skipped')
  assert.equal(immediatelyAfter.reason, 'not_due')

  // Исчерпание бюджета: платный запрос не уходит, двойного списания нет.
  autoLearn = true
  dailyBudget = 0.0000001
  const spendsBeforeCap = spends.length
  const capped = await reviewer.runReview({ force: true })
  assert.equal(capped.status, 'partial')
  assert.equal((await reviewer.getState()).lastSuccessAt, catchUp.report.finishedAt)
  assert.equal(spends.length, spendsBeforeCap)
  assert.ok(capped.report.errors.includes('learn_budget'))

  // Отмена во время ревизии: статус aborted, lastSuccessAt не обновляется.
  dailyBudget = 1.0
  const stateBeforeCancel = await reviewer.getState()
  onLlmStart = async (signal) => {
    reviewer.cancel()
    if (signal.aborted) throw new Error('aborted')
  }
  const cancelled = await reviewer.runReview({ force: true })
  assert.equal(cancelled.status, 'aborted')
  assert.equal((await reviewer.getState()).lastSuccessAt, stateBeforeCancel.lastSuccessAt)

  // Очистка памяти во время ревизии: удалённые данные не возвращаются!
  onLlmStart = async () => {
    reviewer.invalidate()
    await store.clear()
  }
  const clearedRun = await reviewer.runReview({ force: true })
  assert.equal(clearedRun.status, 'aborted')
  assert.equal(clearedRun.reason, 'invalidated')
  assert.deepEqual(await store.list(false), [])
  assert.deepEqual(await store.list(true), [])
  assert.deepEqual(await reviewer.getReports(), [])
  assert.deepEqual(await reviewer.listProposals(), [])
})

test('Сквозной путь через sendMessage: показанные карточки передаются в фоновую самооценку одним запросом без задержки ответа', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'deepe-stage4-e2e-'))
  const origLoad = Module._load
  const origTs = require.extensions['.ts']
  const origFetch = global.fetch

  const key = randomBytes(32)
  const electronMock = {
    app: { isPackaged: false, getPath: () => dir, getAppPath: () => join(__dirname, '..'), getVersion: () => 'test' },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'dpapi',
      isEncryptionAvailable: () => false,
      encryptStringAsync: async text => {
        const iv = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm', key, iv)
        const bytes = Buffer.concat([cipher.update(text), cipher.final()])
        return Buffer.concat([iv, cipher.getAuthTag(), bytes])
      },
      decryptStringAsync: async bytes => {
        const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
        cipher.setAuthTag(bytes.subarray(12, 28))
        return { result: Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString() }
      }
    },
    BrowserWindow: { getAllWindows: () => [] },
    shell: { openExternal: async () => {}, openPath: async () => '' }
  }

  const clearedCache = []
  for (const id of Object.keys(require.cache)) {
    if (id.includes('/src/main/') || id.includes('/src/shared/')) {
      clearedCache.push([id, require.cache[id]])
      delete require.cache[id]
    }
  }

  let exp
  let releaseLog
  const allowWrite = new Promise(resolve => { releaseLog = resolve })
  let logWritten = false
  t.after(async () => {
    try {
      releaseLog()
      await exp?.shutdownExperienceLearning()
      await exp?.shutdownExperienceReviewer()
      await exp?.experience?.close()
    } catch { /* ignore */ }
    Module._load = origLoad
    global.fetch = origFetch
    if (origTs) require.extensions['.ts'] = origTs
    else delete require.extensions['.ts']
    for (const id of Object.keys(require.cache)) {
      if (id.includes('/src/main/') || id.includes('/src/shared/')) delete require.cache[id]
    }
    for (const [id, mod] of clearedCache) require.cache[id] = mod
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })

  global.fetch = async () => ({ ok: false })
  Module._load = function (request, parent, isMain) {
    if (request === './fileSearchWorker?nodeWorker') return () => { throw Error('unexpected file search') }
    if (request === 'node:fs/promises' && parent?.filename.endsWith('experienceDiagnostics.ts')) {
      const fs = require('node:fs/promises')
      return {
        ...fs,
        async appendFile(...args) {
          // Simulate a slow disk without holding up the model response.
          await allowWrite
          await fs.appendFile(...args)
          logWritten = true
        }
      }
    }
    if (request === 'electron') return electronMock
    return origLoad.call(this, request, parent, isMain)
  }
  require.extensions['.ts'] = (mod, file) =>
    mod._compile(
      ts.transpileModule(readFileSync(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
      }).outputText,
      file
    )

  const llm = require('../src/main/llm.ts')
  const settings = require('../src/main/settings.ts')
  settings.loadSettings()
  settings.setValue('model.apiKey', 'mock')
  settings.setValue('model.baseUrl', 'http://127.0.0.1:1')
  settings.setValue('memory.autoLearn', true)
  settings.setValue('memory.learnDailyUsd', 0.1)

  const chat = require('../src/main/chat.ts')
  const tools = require('../src/main/tools.ts')
  exp = require('../src/main/experience.ts')

  const { resolveExperienceScope } = require('../src/main/experienceScope.ts')
  const session = chat.createSession()
  const scope = await resolveExperienceScope(session.id, null)

  const c1 = await exp.experience.add(ctx, {
    kind: 'repair',
    title: 'Сборка Python через py launcher',
    situation: 'Запуск сборки Python проекта',
    error: 'python не найден',
    fix: 'Запустить py build.py',
    tags: ['python', 'build']
  }, scope)
  const c2 = await exp.experience.add(ctx, {
    kind: 'success',
    title: 'Очистка кэша сборки Python',
    situation: 'Запуск сборки Python проекта',
    fix: 'Удалить __pycache__ перед сборкой',
    tags: ['python', 'build']
  }, scope)

  let doneResolve
  const donePromise = new Promise(resolve => { doneResolve = resolve })
  chat.initChat((event) => {
    if (event === 'chat:done') doneResolve()
  }, () => {})

  tools.toolIsDangerous = () => false
  tools.runTool = async (_name, _args, _signal, ctx) => { ctx?.onExit?.(0); return 'Build OK: dist/pkg.zip' }

  let bgSeenPayload = null
  const llmQueue = [
    () => ({
      content: '',
      reasoning: '',
      toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'shell_run', arguments: '{"cmd":"py build.py"}' } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
      finishReason: 'tool_calls'
    }),
    () => ({
      content: 'Готово, сборка Python проекта завершена через py build.py.',
      reasoning: '',
      toolCalls: [],
      usage: { prompt_tokens: 120, completion_tokens: 30 },
      finishReason: 'stop'
    })
  ]

  llm.streamCompletion = async (opts) => {
    if (opts.jsonOutput && typeof opts.messages[0]?.content === 'string' && opts.messages[0].content.includes('фоновый аналитик опыта')) {
      bgSeenPayload = JSON.parse(opts.messages[1].content)
      const presented = bgSeenPayload.presented ?? []
      const target = presented.find(p => p.title.includes('py launcher'))
      return okCompletion({
        decision: 'skip',
        reason: 'опыт помог',
        entries: [],
        evaluations: presented.map(p =>
          p.id === target?.id
            ? { id: p.id, revision: p.revision, state: 'helped', failureCause: 'unknown', evidence: 'Build OK: dist/pkg.zip' }
            : { id: p.id, revision: p.revision, state: 'suggested', failureCause: 'unknown', evidence: '' }
        )
      })
    }
    const next = llmQueue.shift()
    assert.ok(next, 'неожиданный вызов streamCompletion в основном чате')
    return next(opts)
  }

  chat.sendMessage('Запусти сборку Python проекта')
  await donePromise
  await exp.experienceLearner.idle()
  let stopped = false
  const shutdown = exp.shutdownExperienceLearning().then(() => { stopped = true })
  await new Promise(resolve => setImmediate(resolve))
  const stoppedBeforeWrite = stopped
  releaseLog()
  await shutdown
  assert.equal(stoppedBeforeWrite, false)
  assert.equal(logWritten, true, 'shutdown must finish diagnostics before profile cleanup')

  assert.ok(bgSeenPayload, 'фоновый анализатор должен был получить показанные карточки')
  assert.equal(bgSeenPayload.presented.length, 2)
  assert.equal((await exp.experience.get(c1.id)).successes, 1)
  assert.equal((await exp.experience.get(c1.id)).appliedCount, 1)
  assert.equal((await exp.experience.get(c2.id)).successes, 0)
  assert.equal((await exp.experience.get(c2.id)).appliedCount, 0)
})
