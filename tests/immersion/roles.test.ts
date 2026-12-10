// Роли участников «Погружения»: src/shared/immersion.ts (библиотека ролей, фокус, разведение, повторы, помощники).
// Запуск: pnpm test:immersion
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ANALYST_ANGLES,
  DRAFTS_MAX,
  REVIEWER_ANGLES,
  ROLES_MAX,
  defaultImmersionConfig,
  findRepeats,
  migrateConfig,
  misfitCards,
  normalizeConfig,
  normalizeLabel,
  parseAdviceRef,
  parseRoleOp,
  participantsOf,
  presetRoles,
  roleOpResult,
  roleUsage,
  teammatesOf,
  textSimilarity,
  withDraft,
  withValidRoles,
  type AdvisorCard,
  type ImmersionConfig,
  type ImmersionRole,
  type RoleResult
} from '../../src/shared/immersion.ts'

const card = (id: string, extra: Partial<AdvisorCard> = {}): AdvisorCard => ({ id, model: '', effort: 'inherit', roleId: '', focus: '', ...extra })

function ok(res: RoleResult): Extract<RoleResult, { ok: true }> {
  if (!res.ok) assert.fail(res.error)
  return res
}

/** Настройки с одним профилем: аналитики и раунды из аргументов. */
function config(analysts: AdvisorCard[], reviewers: AdvisorCard[] = [], roles: ImmersionRole[] = presetRoles()): ImmersionConfig {
  const base = defaultImmersionConfig()
  return {
    ...base,
    roles,
    profiles: [{ ...base.profiles[0], analysts, rounds: reviewers.length > 0 ? [{ id: 'r1', reviewers }] : [], spread: false }]
  }
}

test('настройки до ролей: готовые роли, нейтральные карточки, без разведения и помощников', () => {
  const old = {
    version: 3,
    enabled: true,
    initialized: true,
    profiles: [{ id: 'standard', name: 'Стандартный', analysts: [{ id: 'a1', model: 'deepseek-flash', effort: 'high' }], rounds: [], deepe: { model: '', effort: 'max', maxTokens: null } }],
    lastProfileId: 'standard',
    limits: {}
  }
  const { config: cfg, migrated } = migrateConfig(old)
  assert.equal(migrated, false)
  assert.deepEqual(
    cfg.roles.map((r) => r.id),
    presetRoles().map((r) => r.id)
  )
  assert.deepEqual(cfg.drafts, [])
  const p = cfg.profiles[0]
  assert.deepEqual(p.analysts[0], { id: 'a1', model: 'deepseek-flash', effort: 'high', roleId: '', focus: '' })
  assert.equal(p.spread, false)
  assert.deepEqual(p.helpers, { enabled: false, max: 2, model: '', effort: 'inherit' })
  // версия 1 (до профилей) тоже получает готовые роли
  assert.equal(migrateConfig({ enabled: true }).config.roles.length, presetRoles().length)
})

test('новый профиль разводит по фокусу; пустая библиотека остаётся пустой', () => {
  assert.equal(defaultImmersionConfig().profiles[0].spread, true)
  assert.deepEqual(normalizeConfig({ version: 3, profiles: [], roles: [] }).roles, [])
})

test('битые роли из файла: без пустых инструкций, повторов id и имён', () => {
  const cfg = normalizeConfig({
    version: 3,
    profiles: [],
    roles: [
      { id: 'x1', name: 'Тестер', base: 'free', prompt: 'ломай' },
      { id: 'x1', name: 'Другой', base: 'analyst', prompt: 'тот же id' },
      { id: 'x2', name: 'тестер', base: 'nope', prompt: 'то же имя' },
      { id: 'x3', name: 'Пустая', base: 'analyst', prompt: '   ' },
      { id: 'bad id!', name: 'Знаки', base: 'reviewer', prompt: 'id чистится', preset: 'неизвестный' }
    ]
  })
  assert.deepEqual(
    cfg.roles.map((r) => [r.id, r.name, r.base]),
    [
      ['x1', 'Тестер', 'free'],
      ['x2', 'тестер 2', 'analyst'],
      ['badid', 'Знаки', 'reviewer']
    ]
  )
  assert.equal(cfg.roles[2].preset, undefined)
})

test('без ролей и разведения участники те же, что до ролей', () => {
  const list = participantsOf({ analysts: [card('a'), card('b')], rounds: [{ id: 'r', reviewers: [card('p')] }] })
  assert.deepEqual(list, [
    { slot: 0, label: 'А1', role: 'analyst', cardId: 'a', model: '', effort: 'inherit' },
    { slot: 1, label: 'А2', role: 'analyst', cardId: 'b', model: '', effort: 'inherit' },
    { slot: 2, label: 'П1.1', role: 'reviewer', round: 1, cardId: 'p', model: '', effort: 'inherit' }
  ])
})

test('роль карточки становится persona; роль чужой основы и удалённая роль: участник нейтральный', () => {
  const roles = presetRoles()
  const list = participantsOf(
    {
      analysts: [card('a', { roleId: 'role-facts', focus: 'цена' }), card('b', { roleId: 'role-factcheck' }), card('c', { roleId: 'role-gone' }), card('d', { roleId: 'role-devil' })],
      rounds: [{ id: 'r', reviewers: [card('p', { roleId: 'role-factcheck' }), card('q', { roleId: 'role-facts' })] }]
    },
    roles
  )
  assert.equal(list[0].persona?.name, 'Факты и логика')
  assert.equal(list[0].focus, 'цена')
  assert.equal(list[1].persona, undefined)
  assert.equal(list[2].persona, undefined)
  assert.equal(list[3].persona?.base, 'free')
  assert.equal(list[4].persona?.name, 'Проверка фактов')
  assert.equal(list[5].persona, undefined)
})

test('разведение: одинаковые участники без фокуса получают разные углы, свой фокус и другая роль не трогаются', () => {
  const roles = presetRoles()
  const list = participantsOf(
    {
      spread: true,
      analysts: [card('a'), card('b'), card('c', { focus: 'своё' }), card('d'), card('e', { roleId: 'role-facts' }), card('f', { roleId: 'role-facts' }), card('g', { roleId: 'role-risks' })],
      rounds: [
        { id: 'r1', reviewers: [card('p'), card('q')] },
        { id: 'r2', reviewers: [card('s')] }
      ]
    },
    roles
  )
  const by = (id: string) => list.find((p) => p.cardId === id)!
  assert.deepEqual([by('a').focus, by('b').focus, by('d').focus], ANALYST_ANGLES.slice(0, 3))
  assert.equal(by('a').focusAuto, true)
  assert.equal(by('c').focus, 'своё')
  assert.equal(by('c').focusAuto, undefined)
  assert.deepEqual([by('e').focus, by('f').focus], ANALYST_ANGLES.slice(0, 2))
  assert.equal(by('g').focus, undefined)
  assert.deepEqual([by('p').focus, by('q').focus], REVIEWER_ANGLES.slice(0, 2))
  // один проверяющий в раунде: разводить не с кем
  assert.equal(by('s').focus, undefined)
  assert.deepEqual(
    teammatesOf(list, by('p')).map((p) => p.label),
    ['П1.2']
  )
  assert.equal(teammatesOf(list, by('a')).length, 6)
})

test('разведение по кругу, когда участников больше, чем углов', () => {
  const list = participantsOf({ spread: true, analysts: Array.from({ length: ANALYST_ANGLES.length + 1 }, (_, i) => card(`a${i}`)), rounds: [] })
  assert.equal(list[ANALYST_ANGLES.length].focus, ANALYST_ANGLES[0])
})

test('создание роли: имя, инструкция, предел', () => {
  const cfg = config([card('a')])
  assert.deepEqual(roleOpResult(cfg, { op: 'create', name: '  ', base: 'free', prompt: 'x' }), { ok: false, error: 'Введите имя роли' })
  assert.deepEqual(roleOpResult(cfg, { op: 'create', name: 'факты И логика', base: 'free', prompt: 'x' }), { ok: false, error: 'Роль с таким именем уже есть' })
  assert.deepEqual(roleOpResult(cfg, { op: 'create', name: 'Тестер', base: 'free', prompt: ' \n ' }), { ok: false, error: 'Опишите, что делает роль' })
  assert.equal((roleOpResult(cfg, { op: 'create', name: 'x'.repeat(41), base: 'free', prompt: 'x' }) as { error: string }).error, 'Не длиннее 40 символов')
  assert.equal((roleOpResult(cfg, { op: 'create', name: 'Тестер', base: 'free', prompt: 'x'.repeat(2001) }) as { error: string }).error, 'Не длиннее 2000 символов')
  const res = ok(roleOpResult(cfg, { op: 'create', name: '  Тестер  ', base: 'free', prompt: 'Ломай\r\n\n\n\nрешение\u0007' }))
  const role = res.config.roles.find((r) => r.id === res.id)!
  assert.deepEqual([role.name, role.base, role.prompt], ['Тестер', 'free', 'Ломай\n\nрешение'])
  const full = config([card('a')], [], Array.from({ length: ROLES_MAX }, (_, i) => ({ id: `r${i}`, name: `Роль ${i}`, base: 'free' as const, prompt: 'x' })))
  assert.deepEqual(roleOpResult(full, { op: 'create', name: 'Ещё', base: 'free', prompt: 'x' }), { ok: false, error: `Не больше ${ROLES_MAX} ролей` })
})

test('новая основа снимает роль с карточек, которым она больше не подходит', () => {
  const cfg = config([card('a', { roleId: 'role-facts' }), card('b', { roleId: 'role-facts' })], [card('p', { roleId: 'role-devil' })])
  assert.equal(misfitCards(cfg, 'role-facts', 'reviewer'), 2)
  assert.equal(misfitCards(cfg, 'role-facts', 'free'), 0)
  assert.equal(misfitCards(cfg, 'role-devil', 'analyst'), 1)
  const res = ok(roleOpResult(cfg, { op: 'update', id: 'role-devil', name: 'Адвокат дьявола', base: 'analyst', prompt: 'спорь' }))
  assert.equal(res.cleared, 1)
  assert.equal(res.config.profiles[0].rounds[0].reviewers[0].roleId, '')
  assert.equal(res.config.roles.find((r) => r.id === 'role-devil')?.preset, 'devil')
  // переименование в своё же имя другим регистром разрешено
  ok(roleOpResult(cfg, { op: 'update', id: 'role-facts', name: 'ФАКТЫ и логика', base: 'analyst', prompt: 'x' }))
})

test('удаление роли делает участников нейтральными; копия получает свободное имя рядом с оригиналом', () => {
  const cfg = config([card('a', { roleId: 'role-facts' })], [card('p', { roleId: 'role-devil' })])
  assert.deepEqual(roleUsage(cfg, 'role-facts'), { cards: 1, profiles: ['Стандартный'] })
  const del = ok(roleOpResult(cfg, { op: 'delete', id: 'role-facts' }))
  assert.equal(del.cleared, 1)
  assert.equal(del.config.profiles[0].analysts[0].roleId, '')
  assert.ok(!del.config.roles.some((r) => r.id === 'role-facts'))
  const dup = ok(roleOpResult(cfg, { op: 'duplicate', id: 'role-facts' }))
  assert.equal(dup.config.roles[1].name, 'Факты и логика (копия)')
  assert.equal(dup.config.roles[1].preset, undefined)
  const dup2 = ok(roleOpResult(dup.config, { op: 'duplicate', id: 'role-facts' }))
  assert.equal(dup2.config.roles[1].name, 'Факты и логика (копия 2)')
})

test('«Вернуть готовые»: удалённые возвращаются на своё место, свои правки остаются', () => {
  let cfg = config([card('a')])
  cfg = ok(roleOpResult(cfg, { op: 'delete', id: 'role-risks' })).config
  cfg = ok(roleOpResult(cfg, { op: 'delete', id: 'role-facts' })).config
  cfg = ok(roleOpResult(cfg, { op: 'update', id: 'role-devil', name: 'Мой спорщик', base: 'free', prompt: 'своё' })).config
  cfg = ok(roleOpResult(cfg, { op: 'create', name: 'Факты и логика', base: 'free', prompt: 'занял имя' })).config
  const res = ok(roleOpResult(cfg, { op: 'restorePresets' }))
  assert.equal(res.restored, 2)
  assert.deepEqual(
    res.config.roles.slice(0, 6).map((r) => r.name),
    ['Факты и логика 2', 'Крайние случаи и риски', 'Мой спорщик', 'Практик: шаги', 'Проще и дешевле', 'Проверка фактов']
  )
  assert.equal(ok(roleOpResult(res.config, { op: 'restorePresets' })).restored, 0)
})

test('черновики помощников: без повторов, не больше 10, сохраняются ролью', () => {
  let cfg = config([card('a')])
  cfg = withDraft(cfg, { name: 'Тестировщик', prompt: 'ломай', source: 'З1 · Стандартный' })
  cfg = withDraft(cfg, { name: 'Юрист', prompt: 'законы', source: 'З2 · Стандартный' })
  cfg = withDraft(cfg, { name: 'тестировщик', prompt: 'ломай', source: 'З3 · Стандартный' })
  assert.deepEqual(
    cfg.drafts.map((d) => [d.name, d.source]),
    [
      ['тестировщик', 'З3 · Стандартный'],
      ['Юрист', 'З2 · Стандартный']
    ]
  )
  for (let i = 0; i < 15; i++) cfg = withDraft(cfg, { name: `П${i}`, prompt: 'x', source: '' })
  assert.equal(cfg.drafts.length, DRAFTS_MAX)
  // роль с тем же именем и инструкцией уже в библиотеке: черновик не нужен
  const facts = presetRoles()[0]
  assert.equal(withDraft(cfg, { name: facts.name, prompt: facts.prompt, source: '' }), cfg)
  const draft = cfg.drafts[0]
  const saved = ok(roleOpResult(cfg, { op: 'saveDraft', id: draft.id, name: 'Свой', base: 'reviewer', prompt: 'проверяй' }))
  assert.ok(!saved.config.drafts.some((d) => d.id === draft.id))
  assert.equal(saved.config.roles.at(-1)?.base, 'reviewer')
  assert.equal(ok(roleOpResult(cfg, { op: 'dropDraft', id: draft.id })).config.drafts.length, DRAFTS_MAX - 1)
  assert.deepEqual(roleOpResult(cfg, { op: 'saveDraft', id: 'нет', name: 'x', base: 'free', prompt: 'x' }), { ok: false, error: 'Черновик не найден' })
})

test('параметры из окна: неизвестная роль и роль не по месту не сохраняются', () => {
  const roles = presetRoles()
  const fixed = withValidRoles({ analysts: [card('a', { roleId: 'role-factcheck' }), card('b', { roleId: 'role-facts' })], rounds: [{ id: 'r', reviewers: [card('p', { roleId: 'нет' }), card('q', { roleId: 'role-devil' })] }] }, roles)
  assert.deepEqual(
    [...fixed.analysts, ...fixed.rounds[0].reviewers].map((c) => c.roleId),
    ['', 'role-facts', '', 'role-devil']
  )
})

test('файл, поправленный руками: карточки без ролей, которых нет или которые не по месту', () => {
  const cfg = normalizeConfig({
    version: 3,
    profiles: [{ id: 'standard', name: 'Стандартный', analysts: [card('a', { roleId: 'role-factcheck' }), card('b', { roleId: 'role-nope' }), card('c', { roleId: 'role-facts' })], rounds: [] }]
  })
  assert.deepEqual(
    cfg.profiles[0].analysts.map((c) => c.roleId),
    ['', '', 'role-facts']
  )
})

test('разбор действий с ролями из IPC', () => {
  assert.equal(parseRoleOp(null), null)
  assert.equal(parseRoleOp({ op: 'delete' }), null)
  assert.equal(parseRoleOp({ op: 'drop' }), null)
  assert.deepEqual(parseRoleOp({ op: 'update', id: 'x', name: 'Имя', base: 'странная', prompt: 1 }), { op: 'update', id: 'x', name: 'Имя', base: 'analyst', prompt: '' })
  assert.deepEqual(parseRoleOp({ op: 'restorePresets', id: 'лишнее' }), { op: 'restorePresets' })
})

test('повторы: почти дословный ответ помечается ссылкой на более ранний', () => {
  const a = 'Решение: ответ 7, потому что три плюс четыре дают семь. Допущения: нет.'
  const b = 'Совсем другой подход: сначала проверим данные, потом посчитаем сумму по шагам.'
  assert.equal(textSimilarity(a, a), 1)
  assert.ok(textSimilarity(a, b) < 0.1)
  assert.ok(textSimilarity(a, `${a} Проверка: посчитано дважды.`) >= 0.6)
  assert.equal(textSimilarity('', a), 0)
  const found = findRepeats([
    { ref: 'К0·А1', text: a },
    { ref: 'К0·А2', text: b },
    { ref: 'К0·А3', text: a }
  ])
  assert.deepEqual([...found], [['К0·А3', { of: 'К0·А1', score: 1 }]])
})

test('номера помощников: В1 в любом написании', () => {
  assert.equal(normalizeLabel('b1'), 'В1')
  assert.equal(normalizeLabel(' в 2 '), 'В2')
  assert.equal(normalizeLabel('В1.2'), null)
  assert.equal(normalizeLabel('П1'), null)
  assert.equal(normalizeLabel('a1'), 'А1')
  assert.deepEqual(parseAdviceRef('К2·В1'), { task: undefined, consult: 2, label: 'В1' })
  assert.deepEqual(parseAdviceRef('z3/k1-b2'), { task: 3, consult: 1, label: 'В2' })
})
