/**
 * Режим «Погружение» (docs/pogruzhenie/TZ.md): общие типы и чистые функции для main и окон.
 *
 * Аналитики (А1, А2, …) готовят варианты решения, проверяющие (П1.1, П2.1, …) ищут в них ошибки,
 * ведущая Дипи сверяет всё это, при желании снова советуется с участниками и сама даёт итоговый ответ.
 * Участнику можно дать роль из общей библиотеки ролей и свой фокус; временных помощников (В1, В2, …)
 * Дипи создаёт сама, если профиль это разрешает.
 * Модуль без Electron: его импортируют и main, и окна настроек.
 */

/** Уровень размышления в карточке участника. inherit — как в обычном чате, none — без размышления. */
export type EffortChoice = 'inherit' | 'none' | 'low' | 'medium' | 'high' | 'max'

/** Карточка аналитика или проверяющего: модель, уровень, роль и фокус независимы от других карточек. */
export interface AdvisorCard {
  id: string
  /** '' — как в обычном чате */
  model: string
  effort: EffortChoice
  /** роль из библиотеки ролей (ImmersionConfig.roles); '' означает нейтрального участника */
  roleId: string
  /** на что этот участник смотрит в первую очередь, своими словами; '' означает без фокуса */
  focus: string
}

/** Временные помощники: Дипи сама пишет им роль и вопрос, когда участников профиля не хватает. */
export interface HelperSettings {
  enabled: boolean
  /** не больше помощников на задачу */
  max: number
  /** модель и уровень размышления помощника: '' и inherit: как в обычном чате */
  model: string
  effort: EffortChoice
}

export interface ReviewRound {
  id: string
  reviewers: AdvisorCard[]
}

export type ConsultMode = 'auto' | 'off' | 'limit'
/** Уровень размышления ведущей Дипи: у неё размышление всегда включено. */
export type DeepeEffort = 'low' | 'high' | 'max'
export const DEEPE_EFFORTS: DeepeEffort[] = ['low', 'high', 'max']

/** Параметры режима, которые хранит профиль погружения: состав участников и ведущая Дипи. */
export interface ImmersionParams {
  analysts: AdvisorCard[]
  rounds: ReviewRound[]
  /**
   * разводить по фокусу: участники одного этапа без своего фокуса получают разные углы
   * (факты, риски, другой путь…), чтобы ответы не повторяли друг друга
   */
  spread: boolean
  helpers: HelperSettings
  /**
   * ведущая Дипи: модель ('' — как в обычном чате), уровень размышления (сводится к уровням модели)
   * и лимит выходных токенов на вызов (null — авто)
   */
  deepe: { model: string; effort: DeepeEffort; maxTokens: number | null }
}

/**
 * Пределы режима, общие для всех профилей. Деньги — в лимитах приложения (src/shared/limits.ts):
 * общий недельный и лимит «Погружения».
 */
export interface ImmersionLimits {
  /** предел шагов Дипи: unlimited — «Без ограничения»; число хранится, даже когда предел снят */
  steps: { unlimited: boolean; limit: number }
  /** повторные консультации: auto — по решению Дипи без ограничения, off — выключены, limit — не больше limit */
  consult: { mode: ConsultMode; limit: number }
  /** напоминать о расходе задачи каждые $X; null — выключено */
  remindEveryUsd: number | null
  /**
   * участники (аналитики, проверяющие, помощники) читают файлы и интернет перед ответом:
   * не больше steps запросов с инструментами на один ответ участника
   */
  tools: { enabled: boolean; steps: number }
}

/**
 * Свой бюджет профиля из версии 2 (до общих лимитов): при переносе становится лимитом «Погружения»
 * в настройках приложения.
 */
export interface LegacySpend {
  profile: 'shared' | 'own' | 'none'
  taskUsd: number | null
  dayUsd: number | null
  weekUsd: number | null
  windowKind: 'calendar' | 'rolling'
  mode: 'hard' | 'soft' | 'warn'
}

/** Профиль погружения: именованный набор параметров. Чат хранит id выбранного профиля. */
export interface ImmersionProfile extends ImmersionParams {
  id: string
  name: string
}

/** Настройки режима в userData/immersion/config.json. */
export interface ImmersionConfig {
  version: 3
  /** тумблер «Погружение» в чате (общий для всех чатов) */
  enabled: boolean
  /** при первом включении выбрана модель Дипи «Стандартного» профиля (deepseek-v4-pro, если доступна) */
  initialized: boolean
  /** первый всегда «Стандартный» */
  profiles: ImmersionProfile[]
  /** профиль, выбранный последним в любом чате: его получает новый чат */
  lastProfileId: string
  /** шаги, консультации и напоминание о расходе: одни на все профили */
  limits: ImmersionLimits
  /** библиотека ролей участников: одна на все профили, карточки ссылаются на роль по id */
  roles: ImmersionRole[]
  /** помощники, которых Дипи создала в задачах, новые сверху: их можно сохранить ролью */
  drafts: HelperDraft[]
}

export const DEFAULT_STEP_LIMIT = 40
export const PARTICIPANT_TOOL_STEPS = 4
export const PARTICIPANT_TOOL_STEPS_MAX = 20
export const DEFAULT_CONSULT_LIMIT = 5
export const STANDARD_PROFILE_ID = 'standard'
export const STANDARD_PROFILE_NAME = 'Стандартный'
export const PROFILE_NAME_MAX = 40
export const PROFILES_MAX = 20
export const HELPERS_MAX = 5
export const DEFAULT_HELPERS = 2
export const ROLE_NAME_MAX = 40
export const ROLE_PROMPT_MAX = 2000
export const ROLES_MAX = 50
export const DRAFTS_MAX = 10
export const FOCUS_MAX = 200

let seq = 0
export function cardId(prefix = 'c'): string {
  seq = (seq + 1) % 1_000_000
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

/** Пустая карточка участника: нейтральный, модель и уровень как в обычном чате. */
export function blankCard(prefix: 'a' | 'p'): AdvisorCard {
  return { id: cardId(prefix), model: '', effort: 'inherit', roleId: '', focus: '' }
}

export function defaultHelpers(): HelperSettings {
  return { enabled: false, max: DEFAULT_HELPERS, model: '', effort: 'inherit' }
}

/** Параметры нового профиля. Разведение по фокусу включено; в профилях до ролей его нет (false). */
export function defaultParams(): ImmersionParams {
  return {
    analysts: [blankCard('a')],
    rounds: [{ id: cardId('r'), reviewers: [blankCard('p')] }],
    spread: true,
    helpers: defaultHelpers(),
    deepe: { model: '', effort: 'max', maxTokens: null }
  }
}

export function defaultLimits(): ImmersionLimits {
  return {
    steps: { unlimited: true, limit: DEFAULT_STEP_LIMIT },
    consult: { mode: 'auto', limit: DEFAULT_CONSULT_LIMIT },
    remindEveryUsd: 1,
    tools: { enabled: true, steps: PARTICIPANT_TOOL_STEPS }
  }
}

export function standardProfile(params: ImmersionParams = defaultParams()): ImmersionProfile {
  return { id: STANDARD_PROFILE_ID, name: STANDARD_PROFILE_NAME, ...params }
}

export function defaultImmersionConfig(): ImmersionConfig {
  return {
    version: 3,
    enabled: false,
    initialized: false,
    profiles: [standardProfile()],
    lastProfileId: STANDARD_PROFILE_ID,
    limits: defaultLimits(),
    roles: presetRoles(),
    drafts: []
  }
}

/**
 * Сброс «Погружения» к значениям по умолчанию (профили, роли, черновики, лимиты и тумблер).
 * removed — id профилей, кроме «Стандартного»: выбор таких профилей в чатах переводится на «Стандартный».
 */
export function resetImmersion(current: ImmersionConfig): { next: ImmersionConfig; removed: string[] } {
  const removed = current.profiles.map((p) => p.id).filter((id) => id !== STANDARD_PROFILE_ID)
  return { next: defaultImmersionConfig(), removed }
}

const EFFORTS: EffortChoice[] = ['inherit', 'none', 'low', 'medium', 'high', 'max']

function cleanCard(raw: unknown, prefix: string): AdvisorCard | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  return {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 40) : cardId(prefix),
    model: typeof r.model === 'string' ? r.model.trim().slice(0, 120) : '',
    effort: EFFORTS.includes(r.effort as EffortChoice) ? (r.effort as EffortChoice) : 'inherit',
    // карточки до ролей этих полей не хранили: нейтральный участник без фокуса, как раньше
    roleId: typeof r.roleId === 'string' ? cleanId(r.roleId) : '',
    focus: cleanFocus(r.focus)
  }
}

/** id роли или профиля: латиница, цифры, _ и -, до 40 символов. */
function cleanId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)
}

/** Фокус карточки одной строкой, до FOCUS_MAX символов. */
export function cleanFocus(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, FOCUS_MAX) : ''
}

function cleanHelpers(raw: unknown): HelperSettings {
  const d = defaultHelpers()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const max = Math.round(Number(r.max))
  return {
    enabled: r.enabled === true,
    max: Number.isFinite(max) && max >= 1 ? Math.min(HELPERS_MAX, max) : d.max,
    model: typeof r.model === 'string' ? r.model.trim().slice(0, 120) : '',
    effort: EFFORTS.includes(r.effort as EffortChoice) ? (r.effort as EffortChoice) : 'inherit'
  }
}

function money(v: unknown): number | null {
  const n = Number(v)
  return v === null || v === undefined || v === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(100000, Math.round(n * 10000) / 10000)
}

/** Привести параметры профиля (сохранённые или присланные окном) к допустимому виду. */
export function normalizeParams(raw: unknown): ImmersionParams {
  const d = defaultParams()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const analysts = (Array.isArray(r.analysts) ? r.analysts : [])
    .map((c) => cleanCard(c, 'a'))
    .filter((c): c is AdvisorCard => c !== null)
    .slice(0, 12)
  const rounds = (Array.isArray(r.rounds) ? r.rounds : d.rounds)
    .map((round): ReviewRound | null => {
      if (!round || typeof round !== 'object') return null
      const rr = round as Record<string, unknown>
      const reviewers = (Array.isArray(rr.reviewers) ? rr.reviewers : [])
        .map((c) => cleanCard(c, 'p'))
        .filter((c): c is AdvisorCard => c !== null)
        .slice(0, 12)
      return { id: typeof rr.id === 'string' && rr.id ? rr.id.slice(0, 40) : cardId('r'), reviewers }
    })
    .filter((x): x is ReviewRound => x !== null && x.reviewers.length > 0)
    .slice(0, 8)
  const deepe = (r.deepe ?? {}) as Record<string, unknown>
  const maxTokens = Number(deepe.maxTokens)
  return {
    analysts: analysts.length > 0 ? analysts : d.analysts,
    rounds,
    // профили до ролей поля не хранили: без разведения, участники получают прежние инструкции
    spread: r.spread === true,
    helpers: cleanHelpers(r.helpers),
    deepe: {
      model: typeof deepe.model === 'string' ? deepe.model.trim().slice(0, 120) : '',
      // профили до версии 3 уровня не хранили: у Дипи всегда был максимум
      effort: DEEPE_EFFORTS.includes(deepe.effort as DeepeEffort) ? (deepe.effort as DeepeEffort) : 'max',
      maxTokens: Number.isFinite(maxTokens) && maxTokens >= 256 ? Math.min(393216, Math.round(maxTokens)) : null
    }
  }
}

/** Привести общие пределы режима к допустимому виду (из config.json или из окна настроек). */
export function normalizeLimits(raw: unknown): ImmersionLimits {
  const d = defaultLimits()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const steps = (r.steps ?? {}) as Record<string, unknown>
  const consult = (r.consult ?? {}) as Record<string, unknown>
  const tools = (r.tools ?? {}) as Record<string, unknown>
  const stepLimit = Math.round(Number(steps.limit))
  const consultLimit = Math.round(Number(consult.limit))
  const toolSteps = Math.round(Number(tools.steps))
  return {
    steps: {
      unlimited: steps.unlimited !== false,
      limit: Number.isFinite(stepLimit) && stepLimit >= 1 ? Math.min(10000, stepLimit) : DEFAULT_STEP_LIMIT
    },
    consult: {
      mode: consult.mode === 'off' || consult.mode === 'limit' ? consult.mode : 'auto',
      limit: Number.isFinite(consultLimit) && consultLimit >= 1 ? Math.min(1000, consultLimit) : DEFAULT_CONSULT_LIMIT
    },
    remindEveryUsd: r.remindEveryUsd === null ? null : money(r.remindEveryUsd) ?? (r.remindEveryUsd === undefined ? 1 : null),
    // в конфигах до инструментов участников поля нет: инструменты включены
    tools: {
      enabled: tools.enabled !== false,
      steps: Number.isFinite(toolSteps) && toolSteps >= 1 ? Math.min(PARTICIPANT_TOOL_STEPS_MAX, toolSteps) : PARTICIPANT_TOOL_STEPS
    }
  }
}

/** Свой бюджет профиля версии 1–2: что перенести в лимит «Погружения». */
export function legacySpendOf(raw: unknown): LegacySpend | null {
  if (!raw || typeof raw !== 'object') return null
  const spend = (raw as Record<string, unknown>).spend
  if (!spend || typeof spend !== 'object') return null
  const sp = spend as Record<string, unknown>
  const own = (sp.own ?? {}) as Record<string, unknown>
  return {
    profile: sp.profile === 'own' || sp.profile === 'none' ? sp.profile : 'shared',
    taskUsd: money(own.taskUsd),
    dayUsd: money(own.dayUsd),
    weekUsd: money(own.weekUsd),
    windowKind: own.windowKind === 'rolling' ? 'rolling' : 'calendar',
    mode: own.mode === 'soft' || own.mode === 'warn' ? own.mode : 'hard'
  }
}

/** Только параметры, без id и имени: для снимка задачи и сравнения. */
export function paramsOf(p: ImmersionParams): ImmersionParams {
  return { analysts: p.analysts, rounds: p.rounds, spread: p.spread, helpers: p.helpers, deepe: p.deepe }
}

/** Имя профиля без лишних пробелов. */
export function cleanProfileName(raw: string): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim()
}

function sameName(a: string, b: string): boolean {
  return cleanProfileName(a).toLocaleLowerCase('ru-RU') === cleanProfileName(b).toLocaleLowerCase('ru-RU')
}

/** Ошибка имени профиля словами или null. exceptId — профиль, который переименовывают. */
export function validateProfileName(raw: string, profiles: Pick<ImmersionProfile, 'id' | 'name'>[], exceptId?: string): string | null {
  const name = cleanProfileName(raw)
  if (!name) return 'Введите имя профиля'
  if (name.length > PROFILE_NAME_MAX) return `Не длиннее ${PROFILE_NAME_MAX} символов`
  if (profiles.some((p) => p.id !== exceptId && sameName(p.name, name))) return 'Профиль с таким именем уже есть'
  return null
}

/** Свободное имя: «Профиль 1», «Быстрый (копия)», «Быстрый (копия 2)». */
export function uniqueProfileName(base: string, profiles: Pick<ImmersionProfile, 'name'>[], numberFirst = false): string {
  const clean = cleanProfileName(base).slice(0, PROFILE_NAME_MAX - 4) || 'Профиль'
  const taken = (name: string): boolean => profiles.some((p) => sameName(p.name, name))
  if (!numberFirst && !taken(clean)) return clean
  for (let n = numberFirst ? 1 : 2; n < 1000; n++) {
    const name = numberFirst ? `${clean} ${n}` : clean.endsWith(')') ? `${clean.slice(0, -1)} ${n})` : `${clean} ${n}`
    if (!taken(name)) return name
  }
  return `${clean} ${Date.now().toString(36)}`
}

/** Имя копии: «Быстрый (копия)», дальше «Быстрый (копия 2)». */
export function copyName(name: string, profiles: Pick<ImmersionProfile, 'name'>[]): string {
  const base = `${cleanProfileName(name).slice(0, PROFILE_NAME_MAX - 12)} (копия)`
  return uniqueProfileName(base, profiles)
}

export function profileId(): string {
  return cardId('pf')
}

function normalizeProfile(raw: unknown): ImmersionProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? cleanId(r.id) : ''
  const name = cleanProfileName(typeof r.name === 'string' ? r.name : '').slice(0, PROFILE_NAME_MAX)
  if (!id || !name) return null
  return { id, name, ...normalizeParams(r) }
}

/** Привести сохранённые настройки режима (версия 3) к допустимому виду. «Стандартный» всегда первый. */
export function normalizeConfig(raw: unknown): ImmersionConfig {
  const d = defaultImmersionConfig()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const profiles: ImmersionProfile[] = []
  for (const item of Array.isArray(r.profiles) ? r.profiles : []) {
    const p = normalizeProfile(item)
    if (!p || profiles.some((x) => x.id === p.id)) continue
    if (p.id === STANDARD_PROFILE_ID) p.name = STANDARD_PROFILE_NAME
    else if (validateProfileName(p.name, profiles) !== null) p.name = uniqueProfileName(p.name, profiles)
    profiles.push(p)
  }
  // порядок профилей задаёт пользователь (кнопки «Выше» и «Ниже»); «Стандартный» есть всегда, без него — первым
  const isStandard = (p: ImmersionProfile): boolean => p.id === STANDARD_PROFILE_ID
  const all: ImmersionProfile[] = profiles.some(isStandard) ? [] : [standardProfile()]
  for (const p of profiles) {
    // не больше PROFILES_MAX, место для «Стандартного» держим, пока он не встретился
    const room = PROFILES_MAX - (all.some(isStandard) ? 0 : 1)
    if (isStandard(p) || all.length < room) all.push(p)
  }
  const last = typeof r.lastProfileId === 'string' && all.some((p) => p.id === r.lastProfileId) ? r.lastProfileId : STANDARD_PROFILE_ID
  // настройки до ролей поля не хранили: библиотека начинается с готовых ролей; пустой список означает выбор пользователя
  const roles = Array.isArray(r.roles) ? normalizeRoles(r.roles) : presetRoles()
  return {
    version: 3,
    enabled: r.enabled === true,
    initialized: r.initialized === true,
    // карточка не ссылается на роль, которой нет, или на роль не по своему месту (файл правили руками)
    profiles: all.map((p) => withValidRoles(p, roles)),
    lastProfileId: last,
    limits: normalizeLimits(r.limits),
    roles,
    drafts: normalizeDrafts(r.drafts)
  }
}

/**
 * Настройки из config.json любой версии.
 * Версия 1 (до профилей) хранила параметры режима прямо в корне: они становятся профилем «Стандартный».
 * Версия 2 хранила шаги, консультации, напоминание и расходы в каждом профиле: общими становятся
 * значения «Стандартного». Свой бюджет «Стандартного» (legacySpend) main переносит в лимит «Погружения»,
 * у остальных профилей расходы больше не настраиваются (деньги — в лимитах приложения).
 * migrated — файл нужно переписать версией 3 (старый копируется рядом до записи).
 */
export function migrateConfig(raw: unknown): { config: ImmersionConfig; migrated: boolean; from: number; legacySpend: LegacySpend | null } {
  if (!raw || typeof raw !== 'object') return { config: defaultImmersionConfig(), migrated: false, from: 3, legacySpend: null }
  const r = raw as Record<string, unknown>
  if (r.version === 3 && Array.isArray(r.profiles)) return { config: normalizeConfig(r), migrated: false, from: 3, legacySpend: null }
  if (r.version === 2 && Array.isArray(r.profiles)) {
    const standard = r.profiles.find((p) => p && typeof p === 'object' && (p as Record<string, unknown>).id === STANDARD_PROFILE_ID) ?? r.profiles[0]
    // свой бюджет «Стандартного»; если там общий — первый профиль со своим бюджетом, чтобы порог не пропал
    const own = [standard, ...r.profiles].map(legacySpendOf).find((sp) => sp?.profile === 'own') ?? null
    return {
      config: normalizeConfig({ ...r, version: 3, limits: standard ?? {} }),
      migrated: true,
      from: 2,
      legacySpend: own ?? legacySpendOf(standard)
    }
  }
  return {
    config: {
      version: 3,
      enabled: r.enabled === true,
      initialized: r.initialized === true,
      profiles: [standardProfile(normalizeParams(r))],
      lastProfileId: STANDARD_PROFILE_ID,
      limits: normalizeLimits(r),
      roles: presetRoles(),
      drafts: []
    },
    migrated: true,
    from: 1,
    legacySpend: legacySpendOf(r)
  }
}

/** Профиль по id; неизвестный или пустой id — «Стандартный». */
export function profileById(cfg: ImmersionConfig, id: string | null | undefined): ImmersionProfile {
  return cfg.profiles.find((p) => p.id === id) ?? cfg.profiles.find((p) => p.id === STANDARD_PROFILE_ID) ?? standardProfile()
}

/** Действия с профилями из настроек (IPC immersion:profile). */
export type ProfileOp =
  | { op: 'create'; name: string }
  | { op: 'duplicate'; id: string; name?: string }
  | { op: 'rename'; id: string; name: string }
  | { op: 'update'; id: string; params: ImmersionParams }
  | { op: 'delete'; id: string }
  /** поднять (-1) или опустить (+1) профиль в списке: в этом порядке профили в выпадающем списке у поля ввода */
  | { op: 'move'; id: string; by: -1 | 1 }

/** Действие из окна приходит через IPC: проверить форму, прежде чем передать хранилищу. */
export function parseProfileOp(raw: unknown): ProfileOp | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id : ''
  const name = typeof r.name === 'string' ? r.name : undefined
  switch (r.op) {
    case 'create':
      return { op: 'create', name: name ?? '' }
    case 'duplicate':
      return id ? { op: 'duplicate', id, name } : null
    case 'rename':
      return id && name !== undefined ? { op: 'rename', id, name } : null
    case 'update':
      return id ? { op: 'update', id, params: normalizeParams(r.params) } : null
    case 'delete':
      return id ? { op: 'delete', id } : null
    case 'move':
      return id && (r.by === -1 || r.by === 1) ? { op: 'move', id, by: r.by } : null
    default:
      return null
  }
}

/** Профили после сдвига одного из них на шаг вверх или вниз; на краю списка порядок не меняется. */
export function moveProfile<T extends { id: string }>(profiles: readonly T[], id: string, by: -1 | 1): T[] {
  const out = [...profiles]
  const i = out.findIndex((p) => p.id === id)
  const j = i + by
  if (i < 0 || j < 0 || j >= out.length) return out
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

export type ProfileResult = { ok: true; config: ImmersionConfig; id: string; moved?: number } | { ok: false; error: string }

/** «Без лимитов шагов и консультаций»: снять предел шагов, консультации по решению Дипи. Числа остаются. */
export function withoutAppLimits(limits: ImmersionLimits): ImmersionLimits {
  return { ...limits, steps: { ...limits.steps, unlimited: true }, consult: { ...limits.consult, mode: 'auto' } }
}

export function noAppLimits(limits: ImmersionLimits): boolean {
  return limits.steps.unlimited && limits.consult.mode === 'auto'
}

/* ------------------------------ роли участников ------------------------------ */

/**
 * Основа роли: на какое место участника роль ставится и в каком виде он отвечает.
 * analyst: место аналитика, готовит вариант решения; reviewer: место проверяющего, ищет ошибки
 * в вариантах; free: любое место, отвечает заметкой в свободной форме (её видит Дипи, вариантом она не считается).
 */
export type RoleBase = 'analyst' | 'reviewer' | 'free'

/** Роль из библиотеки ролей: одна на все профили, карточка участника ссылается на неё по id. */
export interface ImmersionRole {
  id: string
  name: string
  base: RoleBase
  /** инструкция роли своими словами: что участник делает и на что смотрит */
  prompt: string
  /** готовая роль приложения: по этому ключу «Вернуть готовые» узнаёт, какие роли уже есть */
  preset?: string
}

/** Помощник, которого Дипи создала в задаче: имя и инструкция, чтобы пользователь мог сохранить его ролью. */
export interface HelperDraft {
  id: string
  name: string
  prompt: string
  /** где создан: «З3 · Стандартный» */
  source: string
  /** время создания, ISO */
  createdAt: string
}

export const ROLE_BASES: RoleBase[] = ['analyst', 'reviewer', 'free']

/** Подпись основы в окне настроек. */
export const ROLE_BASE_LABELS: Record<RoleBase, string> = { analyst: 'Вариант', reviewer: 'Проверка', free: 'Свободная' }

/** Что значит основа, одной фразой: подсказка в редакторе роли. */
export const ROLE_BASE_HINTS: Record<RoleBase, string> = {
  analyst: 'Место аналитика. Готовит свой вариант решения с позиции роли.',
  reviewer: 'Место проверяющего. Ищет ошибки в вариантах с позиции роли.',
  free: 'Любое место. Отвечает заметкой в свободной форме, вариантом она не считается.'
}

interface PresetRole {
  preset: string
  name: string
  base: RoleBase
  prompt: string
}

/** Готовые роли: с ними библиотека начинается, «Вернуть готовые» добавляет удалённые обратно. */
const PRESET_ROLES: PresetRole[] = [
  {
    preset: 'facts',
    name: 'Факты и логика',
    base: 'analyst',
    prompt:
      'Проверяй каждое утверждение и каждый расчёт, прежде чем на него опереться. Отделяй то, что известно из вопроса и документации, от своих допущений, и называй допущения прямо. Где вывод держится на непроверенном факте, скажи, как этот факт проверить.'
  },
  {
    preset: 'risks',
    name: 'Крайние случаи и риски',
    base: 'analyst',
    prompt:
      'Ищи, где решение сломается: пустые и огромные данные, ошибки сети и прав доступа, одновременные действия, другая система или версия. Для каждого риска встрой защиту в само решение и коротко объясни, от чего она защищает.'
  },
  {
    preset: 'devil',
    name: 'Адвокат дьявола',
    base: 'free',
    prompt:
      'Спорь с самым очевидным решением. Найди самый сильный довод против него и случай, где оно проигрывает другому пути, и коротко опиши этот путь. Если очевидное решение всё же лучшее, скажи это прямо и объясни, какой довод против не выдержал проверки.'
  },
  {
    preset: 'practice',
    name: 'Практик: шаги',
    base: 'analyst',
    prompt:
      'Дай решение пошаговой инструкцией, которую можно выполнить без догадок: точные команды, пути, настройки и ожидаемый результат каждого шага. Отметь шаги, которые нельзя отменить, и напиши, как проверить, что всё получилось.'
  },
  {
    preset: 'simple',
    name: 'Проще и дешевле',
    base: 'analyst',
    prompt:
      'Найди самое простое и дешёвое решение, которое работает: меньше шагов, зависимостей, кода и денег. В конце сравни его с полным решением одним абзацем: что теряется и в каком случае полное решение всё же нужно.'
  },
  {
    preset: 'factcheck',
    name: 'Проверка фактов',
    base: 'reviewer',
    prompt:
      'Проверяй в каждом варианте числа, даты, имена, версии, команды и ссылки на документацию. Для каждой ошибки укажи номер варианта, неверное место и верное значение с источником. Стиль и оформление не оценивай.'
  }
]

/** Готовые роли приложения с постоянными id (role-facts, role-risks, …). */
export function presetRoles(): ImmersionRole[] {
  return PRESET_ROLES.map((r) => ({ id: `role-${r.preset}`, name: r.name, base: r.base, prompt: r.prompt, preset: r.preset }))
}

export function roleId(): string {
  return cardId('role')
}

/** Имя роли одной строкой, без лишних пробелов. */
export function cleanRoleName(raw: unknown): string {
  return typeof raw === 'string' ? cleanProfileName(raw) : ''
}

/** Инструкция роли: переносы строк остаются, управляющие символы и лишние пустые строки уходят. */
export function cleanRolePrompt(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function sameRoleName(a: string, b: string): boolean {
  return cleanRoleName(a).toLocaleLowerCase('ru-RU') === cleanRoleName(b).toLocaleLowerCase('ru-RU')
}

/** Ошибка имени роли словами или null. exceptId: роль, которую редактируют. */
export function validateRoleName(raw: string, roles: Pick<ImmersionRole, 'id' | 'name'>[], exceptId?: string): string | null {
  const name = cleanRoleName(raw)
  if (!name) return 'Введите имя роли'
  if (name.length > ROLE_NAME_MAX) return `Не длиннее ${ROLE_NAME_MAX} символов`
  if (roles.some((r) => r.id !== exceptId && sameRoleName(r.name, name))) return 'Роль с таким именем уже есть'
  return null
}

/** Ошибка инструкции роли словами или null. */
export function validateRolePrompt(raw: string): string | null {
  const prompt = cleanRolePrompt(raw)
  if (!prompt) return 'Опишите, что делает роль'
  if (prompt.length > ROLE_PROMPT_MAX) return `Не длиннее ${ROLE_PROMPT_MAX} символов`
  return null
}

function cleanBase(raw: unknown): RoleBase {
  return ROLE_BASES.includes(raw as RoleBase) ? (raw as RoleBase) : 'analyst'
}

/** Роли из config.json: без повторов id и имён; роль без имени или инструкции пропускается. */
function normalizeRoles(raw: unknown[]): ImmersionRole[] {
  const out: ImmersionRole[] = []
  for (const item of raw) {
    if (out.length >= ROLES_MAX) break
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? cleanId(r.id) : ''
    let name = cleanRoleName(r.name).slice(0, ROLE_NAME_MAX)
    const prompt = cleanRolePrompt(r.prompt).slice(0, ROLE_PROMPT_MAX)
    if (!id || !name || !prompt || out.some((x) => x.id === id)) continue
    if (validateRoleName(name, out) !== null) name = uniqueProfileName(name, out)
    const preset = typeof r.preset === 'string' && PRESET_ROLES.some((x) => x.preset === r.preset) ? r.preset : undefined
    out.push({ id, name, base: cleanBase(r.base), prompt, ...(preset ? { preset } : {}) })
  }
  return out
}

function normalizeDrafts(raw: unknown): HelperDraft[] {
  if (!Array.isArray(raw)) return []
  const out: HelperDraft[] = []
  for (const item of raw) {
    if (out.length >= DRAFTS_MAX) break
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? cleanId(r.id) : ''
    const name = cleanRoleName(r.name).slice(0, ROLE_NAME_MAX)
    const prompt = cleanRolePrompt(r.prompt).slice(0, ROLE_PROMPT_MAX)
    if (!id || !name || !prompt || out.some((x) => x.id === id)) continue
    const createdAt = typeof r.createdAt === 'string' && !Number.isNaN(Date.parse(r.createdAt)) ? r.createdAt : new Date(0).toISOString()
    out.push({ id, name, prompt, source: cleanRoleName(r.source).slice(0, 120), createdAt })
  }
  return out
}

/** Место участника принимает роль: аналитик берёт «Вариант» и «Свободную», проверяющий берёт «Проверку» и «Свободную». */
export function roleFits(base: RoleBase, stage: Role): boolean {
  return base === 'free' || base === stage
}

/** Поменять каждую карточку всех профилей. stage: место карточки, аналитик или проверяющий. */
function mapCards(cfg: ImmersionConfig, fn: (card: AdvisorCard, stage: Role) => AdvisorCard): ImmersionConfig {
  return {
    ...cfg,
    profiles: cfg.profiles.map((p) => ({
      ...p,
      analysts: p.analysts.map((c) => fn(c, 'analyst')),
      rounds: p.rounds.map((r) => ({ ...r, reviewers: r.reviewers.map((c) => fn(c, 'reviewer')) }))
    }))
  }
}

/** Где роль назначена: сколько карточек и в каких профилях. */
export function roleUsage(cfg: ImmersionConfig, id: string): { cards: number; profiles: string[] } {
  let cards = 0
  const profiles: string[] = []
  for (const p of cfg.profiles) {
    const n = [...p.analysts, ...p.rounds.flatMap((r) => r.reviewers)].filter((c) => c.roleId === id).length
    if (n === 0) continue
    cards += n
    profiles.push(p.name)
  }
  return { cards, profiles }
}

/** Сколько карточек потеряет роль, если сменить её основу на base: место карточки перестанет подходить. */
export function misfitCards(cfg: ImmersionConfig, id: string, base: RoleBase): number {
  let n = 0
  mapCards(cfg, (card, stage) => {
    if (card.roleId === id && !roleFits(base, stage)) n += 1
    return card
  })
  return n
}

/** Снять роль с карточек, где keep() вернул false. Возвращает настройки и число карточек, ставших нейтральными. */
function clearRole(cfg: ImmersionConfig, id: string, keep: (stage: Role) => boolean): { config: ImmersionConfig; cleared: number } {
  let cleared = 0
  const config = mapCards(cfg, (card, stage) => {
    if (card.roleId !== id || keep(stage)) return card
    cleared += 1
    return { ...card, roleId: '' }
  })
  return { config, cleared }
}

/** Профиль, в котором карточки ссылаются только на существующие роли подходящей основы. */
export function withValidRoles<T extends Pick<ImmersionParams, 'analysts' | 'rounds'>>(params: T, roles: readonly ImmersionRole[]): T {
  const fix = (card: AdvisorCard, stage: Role): AdvisorCard => {
    if (!card.roleId) return card
    const role = roles.find((r) => r.id === card.roleId)
    return role && roleFits(role.base, stage) ? card : { ...card, roleId: '' }
  }
  return {
    ...params,
    analysts: params.analysts.map((c) => fix(c, 'analyst')),
    rounds: params.rounds.map((r) => ({ ...r, reviewers: r.reviewers.map((c) => fix(c, 'reviewer')) }))
  }
}

/** Действия с библиотекой ролей и черновиками помощников (IPC immersion:role). */
export type RoleOp =
  | { op: 'create'; name: string; base: RoleBase; prompt: string }
  | { op: 'update'; id: string; name: string; base: RoleBase; prompt: string }
  | { op: 'duplicate'; id: string }
  | { op: 'delete'; id: string }
  /** вернуть готовые роли, которых нет в библиотеке; свои правки готовых ролей остаются */
  | { op: 'restorePresets' }
  /** черновик помощника становится ролью (имя, основу и инструкцию можно поправить), черновик уходит */
  | { op: 'saveDraft'; id: string; name: string; base: RoleBase; prompt: string }
  | { op: 'dropDraft'; id: string }

/**
 * Результат действия. cleared: у скольких карточек снята роль (удаление или новая основа не подходит месту),
 * restored: сколько готовых ролей вернулось.
 */
export type RoleResult = { ok: true; config: ImmersionConfig; id: string; cleared?: number; restored?: number } | { ok: false; error: string }

/** Действие из окна приходит через IPC: проверить форму, прежде чем передать хранилищу. */
export function parseRoleOp(raw: unknown): RoleOp | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id : ''
  const fields = { name: typeof r.name === 'string' ? r.name : '', base: cleanBase(r.base), prompt: typeof r.prompt === 'string' ? r.prompt : '' }
  switch (r.op) {
    case 'create':
      return { op: 'create', ...fields }
    case 'update':
      return id ? { op: 'update', id, ...fields } : null
    case 'saveDraft':
      return id ? { op: 'saveDraft', id, ...fields } : null
    case 'duplicate':
    case 'delete':
    case 'dropDraft':
      return id ? { op: r.op, id } : null
    case 'restorePresets':
      return { op: 'restorePresets' }
    default:
      return null
  }
}

/** Проверить имя и инструкцию новой или изменённой роли. */
function roleFields(op: { name: string; base: RoleBase; prompt: string }, roles: ImmersionRole[], exceptId?: string): { name: string; base: RoleBase; prompt: string } | string {
  const name = cleanRoleName(op.name)
  const prompt = cleanRolePrompt(op.prompt)
  const error = validateRoleName(name, roles, exceptId) ?? validateRolePrompt(prompt)
  return error ?? { name, base: op.base, prompt }
}

/** Применить действие к настройкам. Чистая функция: хранилище только сохраняет результат. */
export function roleOpResult(cfg: ImmersionConfig, op: RoleOp): RoleResult {
  const full = `Не больше ${ROLES_MAX} ролей`
  switch (op.op) {
    case 'create': {
      if (cfg.roles.length >= ROLES_MAX) return { ok: false, error: full }
      const f = roleFields(op, cfg.roles)
      if (typeof f === 'string') return { ok: false, error: f }
      const role: ImmersionRole = { id: roleId(), ...f }
      return { ok: true, config: { ...cfg, roles: [...cfg.roles, role] }, id: role.id }
    }
    case 'update': {
      const target = cfg.roles.find((r) => r.id === op.id)
      if (!target) return { ok: false, error: 'Роль не найдена' }
      const f = roleFields(op, cfg.roles, op.id)
      if (typeof f === 'string') return { ok: false, error: f }
      const roles = cfg.roles.map((r) => (r.id === op.id ? { ...r, ...f } : r))
      // новая основа не подходит месту карточки: участник становится нейтральным, а не получает чужую работу
      const { config, cleared } = clearRole({ ...cfg, roles }, op.id, (stage) => roleFits(f.base, stage))
      return { ok: true, config, id: op.id, cleared }
    }
    case 'duplicate': {
      const target = cfg.roles.find((r) => r.id === op.id)
      if (!target) return { ok: false, error: 'Роль не найдена' }
      if (cfg.roles.length >= ROLES_MAX) return { ok: false, error: full }
      const role: ImmersionRole = { id: roleId(), name: copyName(target.name, cfg.roles), base: target.base, prompt: target.prompt }
      const at = cfg.roles.indexOf(target) + 1
      return { ok: true, config: { ...cfg, roles: [...cfg.roles.slice(0, at), role, ...cfg.roles.slice(at)] }, id: role.id }
    }
    case 'delete': {
      if (!cfg.roles.some((r) => r.id === op.id)) return { ok: false, error: 'Роль не найдена' }
      const { config, cleared } = clearRole({ ...cfg, roles: cfg.roles.filter((r) => r.id !== op.id) }, op.id, () => false)
      return { ok: true, config, id: op.id, cleared }
    }
    case 'restorePresets': {
      const roles = [...cfg.roles]
      const order = presetRoles()
      let restored = 0
      order.forEach((preset, k) => {
        if (roles.some((r) => r.preset === preset.preset || r.id === preset.id) || roles.length >= ROLES_MAX) return
        // имя могла занять своя роль пользователя: готовая получает свободное имя
        const name = validateRoleName(preset.name, roles) === null ? preset.name : uniqueProfileName(preset.name, roles)
        // на своё место среди готовых: сразу после предыдущей готовой роли, иначе в начало списка
        const before = new Set(order.slice(0, k).map((x) => x.preset))
        let at = 0
        roles.forEach((r, i) => {
          if (r.preset && before.has(r.preset)) at = i + 1
        })
        roles.splice(at, 0, { ...preset, name })
        restored += 1
      })
      return { ok: true, config: { ...cfg, roles }, id: '', restored }
    }
    case 'saveDraft': {
      if (!cfg.drafts.some((d) => d.id === op.id)) return { ok: false, error: 'Черновик не найден' }
      if (cfg.roles.length >= ROLES_MAX) return { ok: false, error: full }
      const f = roleFields(op, cfg.roles)
      if (typeof f === 'string') return { ok: false, error: f }
      const role: ImmersionRole = { id: roleId(), ...f }
      return { ok: true, config: { ...cfg, roles: [...cfg.roles, role], drafts: cfg.drafts.filter((d) => d.id !== op.id) }, id: role.id }
    }
    case 'dropDraft':
      return { ok: true, config: { ...cfg, drafts: cfg.drafts.filter((d) => d.id !== op.id) }, id: op.id }
  }
}

/**
 * Запомнить помощника, которого Дипи создала в задаче. Тот же помощник (имя и инструкция) поднимается наверх,
 * а не повторяется; роль с тем же именем и инструкцией в библиотеке уже есть, тогда черновик не нужен.
 */
export function withDraft(cfg: ImmersionConfig, raw: { name: string; prompt: string; source: string }, now = new Date()): ImmersionConfig {
  const name = cleanRoleName(raw.name).slice(0, ROLE_NAME_MAX)
  const prompt = cleanRolePrompt(raw.prompt).slice(0, ROLE_PROMPT_MAX)
  if (!name || !prompt) return cfg
  const same = (x: { name: string; prompt: string }): boolean => sameRoleName(x.name, name) && x.prompt === prompt
  if (cfg.roles.some(same)) return cfg
  const draft: HelperDraft = { id: cardId('dr'), name, prompt, source: cleanRoleName(raw.source).slice(0, 120), createdAt: now.toISOString() }
  return { ...cfg, drafts: [draft, ...cfg.drafts.filter((d) => !same(d))].slice(0, DRAFTS_MAX) }
}

/** Сколько карточек профиля с ролью и сколько с фокусом: для строки профиля в настройках. */
export function profileRoleCount(p: Pick<ImmersionParams, 'analysts' | 'rounds'>): { roles: number; focus: number } {
  const cards = [...p.analysts, ...p.rounds.flatMap((r) => r.reviewers)]
  return { roles: cards.filter((c) => c.roleId).length, focus: cards.filter((c) => c.focus).length }
}

/* ------------------------------ участники и номера ------------------------------ */

/** Место участника: аналитик или проверяющий из профиля, помощник (В1, В2, …) из задачи, его создаёт Дипи. */
export type Role = 'analyst' | 'reviewer' | 'helper'

/** Роль участника в снимке задачи: копия из библиотеки, правка роли идущую задачу не меняет. */
export interface Persona {
  name: string
  base: RoleBase
  prompt: string
}

/** Участник в снимке настроек задачи. slot: номер кита у маскота (с нуля); у помощников -1, кита у них нет. */
export interface Participant {
  slot: number
  label: string
  role: Role
  /** номер раунда проверки (с 1) */
  round?: number
  cardId: string
  model: string
  effort: EffortChoice
  /** роль из библиотеки; без неё участник нейтральный */
  persona?: Persona
  /** фокус участника: свой из карточки или угол, который назначило разведение (focusAuto) */
  focus?: string
  focusAuto?: boolean
}

/**
 * Углы разведения по фокусу. Участники одного этапа с одной ролью (или оба нейтральные) и без своего фокуса
 * получают разные углы по кругу: так их ответы расходятся, а не повторяют друг друга.
 */
export const ANALYST_ANGLES = [
  'факты и логика: каждое утверждение и расчёт проверены',
  'крайние случаи и риски: где решение сломается и как его защитить',
  'другой путь: решение, не похожее на самое очевидное',
  'простота и цена: самый простой и дешёвый рабочий вариант',
  'человек у экрана: что пользователь увидит и сделает на каждом шаге'
]

export const REVIEWER_ANGLES = [
  'факты и логика: утверждения, числа и расчёты',
  'полнота и крайние случаи: что упущено и где решение сломается',
  'целостность артефактов: код, команды и файлы работают так, как написаны',
  'безопасность и риски: данные, права доступа и шаги без отмены'
]

/** Этап, на котором участники отвечают одновременно и могут повторить друг друга: аналитики или один раунд проверки. */
export function stageKey(p: Pick<Participant, 'role' | 'round'>): string {
  return p.role === 'reviewer' ? `r${p.round ?? 0}` : p.role
}

/** Участники того же этапа, кроме самого участника: им передаётся, кто рядом и с каким фокусом. */
export function teammatesOf(all: readonly Participant[], p: Participant): Participant[] {
  if (p.role === 'helper') return []
  return all.filter((x) => x !== p && stageKey(x) === stageKey(p))
}

/** У участника есть роль или фокус: его инструкция отличается от нейтральной. */
export function shaped(p: Pick<Participant, 'persona' | 'focus'>): boolean {
  return Boolean(p.persona || p.focus)
}

/**
 * Номера по текущему порядку: аналитики А1, А2, …, затем проверяющие П<раунд>.<номер>.
 * roles: библиотека ролей, роль карточки становится persona участника. Роли нет в библиотеке или она не подходит
 * месту, участник нейтральный. spread: разведение по фокусу (см. ANALYST_ANGLES).
 */
export function participantsOf(cfg: Pick<ImmersionParams, 'analysts' | 'rounds'> & { spread?: boolean }, roles: readonly ImmersionRole[] = []): Participant[] {
  const out: Participant[] = []
  const shape = (card: AdvisorCard, stage: Role): Pick<Participant, 'persona' | 'focus'> => {
    const role = card.roleId ? roles.find((r) => r.id === card.roleId) : undefined
    return {
      ...(role && roleFits(role.base, stage) ? { persona: { name: role.name, base: role.base, prompt: role.prompt } } : {}),
      ...(card.focus ? { focus: card.focus } : {})
    }
  }
  cfg.analysts.forEach((card, i) => {
    out.push({ slot: out.length, label: `А${i + 1}`, role: 'analyst', cardId: card.id, model: card.model, effort: card.effort, ...shape(card, 'analyst') })
  })
  cfg.rounds.forEach((round, r) => {
    round.reviewers.forEach((card, i) => {
      out.push({ slot: out.length, label: `П${r + 1}.${i + 1}`, role: 'reviewer', round: r + 1, cardId: card.id, model: card.model, effort: card.effort, ...shape(card, 'reviewer') })
    })
  })
  if (cfg.spread) spreadFocus(out)
  return out
}

/**
 * Разведение по фокусу: внутри этапа участники без своего фокуса группируются по роли (нейтральные вместе),
 * и в каждой группе из двух и больше каждый получает свой угол. Участник, у которого роль или фокус уже свои, не меняется.
 */
function spreadFocus(list: Participant[]): void {
  const groups = new Map<string, Participant[]>()
  for (const p of list) {
    if (p.focus) continue
    const key = `${stageKey(p)}|${p.persona ? `${p.persona.name}\u0000${p.persona.prompt}` : ''}`
    groups.set(key, [...(groups.get(key) ?? []), p])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const angles = group[0].role === 'reviewer' ? REVIEWER_ANGLES : ANALYST_ANGLES
    group.forEach((p, i) => {
      p.focus = angles[i % angles.length]
      p.focusAuto = true
    })
  }
}

/* ------------------------------ повторы ответов ------------------------------ */

/** Ответ почти повторяет более ранний, если похожесть не ниже порога. */
export const REPEAT_THRESHOLD = 0.6

function shingles(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const out = new Set<string>()
  if (words.length < 3) {
    if (words.length > 0) out.add(words.join(' '))
    return out
  }
  for (let i = 0; i + 3 <= words.length; i++) out.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`)
  return out
}

/**
 * Похожесть двух ответов от 0 до 1: доля общих троек слов подряд (мера Жаккара).
 * Пересказ своими словами даёт от 0.1 до 0.3, почти дословный повтор выше 0.6.
 */
export function textSimilarity(a: string, b: string): number {
  const x = shingles(a)
  const y = shingles(b)
  if (x.size === 0 || y.size === 0) return 0
  let common = 0
  for (const s of x) if (y.has(s)) common += 1
  return common / (x.size + y.size - common)
}

/**
 * Какие ответы почти повторяют более ранние: номер ответа → номер самого похожего раннего и похожесть.
 * Порядок items задаёт, какой ответ считается ранним.
 */
export function findRepeats(items: ReadonlyArray<{ ref: string; text: string }>, threshold = REPEAT_THRESHOLD): Map<string, { of: string; score: number }> {
  const out = new Map<string, { of: string; score: number }>()
  const sets = items.map((i) => shingles(i.text))
  for (let i = 1; i < items.length; i++) {
    let best: { of: string; score: number } | null = null
    for (let j = 0; j < i; j++) {
      if (sets[i].size === 0 || sets[j].size === 0) continue
      let common = 0
      for (const s of sets[i]) if (sets[j].has(s)) common += 1
      const score = common / (sets[i].size + sets[j].size - common)
      if (score >= threshold && (!best || score > best.score)) best = { of: items[j].ref, score }
    }
    if (best) out.set(items[i].ref, best)
  }
  return out
}

/** Вызовов API на начальный ответ: все аналитики, все проверяющие и первый вызов Дипи. */
export function initialCalls(cfg: Pick<ImmersionParams, 'analysts' | 'rounds'>): number {
  return cfg.analysts.length + cfg.rounds.reduce((n, r) => n + r.reviewers.length, 0) + 1
}

/** Номер участника в любом написании («a1», «A1» латиницей, «п 2.1», «b2») → «А1», «П2.1», «В2»; иначе null. */
export function normalizeLabel(raw: string): string | null {
  const text = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/A/g, 'А')
    .replace(/P/g, 'П')
    .replace(/B/g, 'В')
  const m = /^([АПВ])(\d+(?:\.\d+)?)$/.exec(text)
  if (!m) return null
  if (m[1] !== 'П' && m[2].includes('.')) return null
  if (m[1] === 'П' && !m[2].includes('.')) return null
  return `${m[1]}${m[2]}`
}

/** Номер совета «К3·А1» или «З12/К0·П1.1»: разбор для read_advice. */
export function parseAdviceRef(raw: string): { task?: number; consult: number; label: string } | null {
  const text = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/A/g, 'А')
    .replace(/P/g, 'П')
    .replace(/K/g, 'К')
    .replace(/Z/g, 'З')
    .replace(/B/g, 'В')
    .replace(/[•*]/g, '·')
  const m = /^(?:З(\d+)\/)?К(\d+)[·.\-_]?([АПВ]\d+(?:\.\d+)?)$/.exec(text)
  if (!m) return null
  return { task: m[1] ? Number(m[1]) : undefined, consult: Number(m[2]), label: m[3] }
}

/* ------------------------------ уровни размышления ------------------------------ */

/** Сведения о модели: из GET /models (effort.supported_levels) или из документации DeepSeek. */
export interface ModelInfo {
  id: string
  /** поддерживаемые уровни reasoning_effort по возрастанию; [] — уровень задаёт модель */
  levels: string[]
  /** можно выключить размышление (thinking.type = disabled) */
  canDisable: boolean
  /** можно включить размышление */
  thinking: boolean
  /** принимает инструменты (нужно ведущей Дипи) */
  tools: boolean
  /** видит картинки */
  vision: boolean
  /** откуда сведения: api — из /models, docs — из документации */
  source: 'api' | 'docs'
}

/** Официальный DeepSeek: три ступени low, high, max (документация «Режим размышления»). */
export const DEEPSEEK_LEVELS = ['low', 'high', 'max']

export const KNOWN_MODELS: ModelInfo[] = [
  { id: 'deepseek-v4-pro', levels: DEEPSEEK_LEVELS, canDisable: true, thinking: true, tools: true, vision: false, source: 'docs' },
  { id: 'deepseek-flash', levels: DEEPSEEK_LEVELS, canDisable: true, thinking: true, tools: true, vision: true, source: 'docs' }
]

export const LEVEL_LABELS: Record<string, string> = {
  none: 'Без размышления',
  minimal: 'Минимальный (minimal)',
  low: 'Низкий (low)',
  medium: 'Средний (medium)',
  high: 'Обычный (high)',
  xhigh: 'Повышенный (xhigh)',
  max: 'Максимальный (max)',
  ultra: 'Предельный (ultra)'
}

export function levelLabel(level: string): string {
  return LEVEL_LABELS[level] ?? level
}

/** Максимум размышления модели: последний поддерживаемый уровень (у DeepSeek — max). */
export function maxLevel(info: ModelInfo | undefined): string | null {
  if (!info) return 'max'
  if (info.levels.length === 0) return null
  return info.levels[info.levels.length - 1]
}

/**
 * Как DeepSeek сводит значения к своим трём ступеням: minimal и low → low, medium, high и xhigh → high,
 * max и ultra → max. Для модели со своим medium уровень остаётся как есть.
 */
export function apiLevel(level: string, info: ModelInfo | undefined): string {
  const levels = info?.levels ?? DEEPSEEK_LEVELS
  if (levels.includes(level)) return level
  if (level === 'minimal' || level === 'low') return levels.includes('low') ? 'low' : levels[0]
  if (level === 'medium' || level === 'xhigh' || level === 'high') return levels.includes('high') ? 'high' : levels[Math.floor(levels.length / 2)]
  if (level === 'max' || level === 'ultra') return levels[levels.length - 1]
  return level
}

/** Ведущая Дипи: модель годится, если умеет размышлять, принимает инструменты и у неё известен максимум. */
export function deepeCompatible(info: ModelInfo | undefined): boolean {
  return Boolean(info && info.thinking && info.tools && info.levels.length > 0)
}

/* ------------------------------ маскот ------------------------------ */

export type ImmerseStage = 'prepare' | 'review' | 'consult' | 'think' | 'wait' | 'answer'
export type ImmerseEndKind = 'done' | 'fail' | 'stop'

/** Событие для слоя «Погружения» у маскота (src/main/immerseMascot.ts → окно персонажа). */
export type ImmerseOp =
  | { op: 'start'; helpers: number; stage: ImmerseStage }
  | { op: 'stage'; stage: ImmerseStage; helpers?: number[] }
  | { op: 'talk'; slot: number; check?: boolean }
  | { op: 'fail'; slot: number }
  | { op: 'end'; kind: ImmerseEndKind }

/* ------------------------------ состояние задачи для окон ------------------------------ */

export interface ImmersionStatus {
  sessionId: string
  taskId: string
  /** номер задачи в чате (З1, З2, …) */
  number: number
  /** одна обновляемая строка: «Готовлю варианты · 1 из 2», «Жду ваш ответ» */
  line: string
  /** временная пометка рядом со строкой: «Похоже на повтор К3», «Потрачено ≈ $2.00» */
  note?: string
  phase: 'prepare' | 'review' | 'work' | 'wait' | 'answer' | 'done' | 'stopped' | 'error' | 'closed'
  steps: number
  consults: number
  calls: number
  spentUsd: number
  /** какие денежные лимиты действуют: «Лимиты: неделя $1.00 за 7 дней, «Погружение» $1.00 за 24 ч» */
  limitsLabel: string
  /** имя профиля погружения, с которым запущена задача */
  profileName?: string
  /** применимый порог, например «$0.50 на задачу»; нет — без строки */
  threshold?: string
  /** кнопка «Ответить в обычном режиме» (ни одного варианта на подготовке) */
  offerPlain?: boolean
}

/** Подсказка тумблера (ТЗ, раздел 1). */
export const TOGGLE_HINT = 'Соберу мнения моделей, сверю выводы и отвечу сама'
