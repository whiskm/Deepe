/**
 * Режим «Погружение» (docs/pogruzhenie/TZ.md): общие типы и чистые функции для main и окон.
 *
 * Аналитики (А1, А2, …) готовят варианты решения, проверяющие (П1.1, П2.1, …) ищут в них ошибки,
 * ведущая Дипи сверяет всё это, при желании снова советуется с участниками и сама даёт итоговый ответ.
 * Модуль без Electron: его импортируют и main, и окна настроек.
 */

/** Уровень размышления в карточке участника. inherit — как в обычном чате, none — без размышления. */
export type EffortChoice = 'inherit' | 'none' | 'low' | 'medium' | 'high' | 'max'

/** Карточка аналитика или проверяющего: модель и уровень независимы от других карточек. */
export interface AdvisorCard {
  id: string
  /** '' — как в обычном чате */
  model: string
  effort: EffortChoice
}

export interface ReviewRound {
  id: string
  reviewers: AdvisorCard[]
}

export type ConsultMode = 'auto' | 'off' | 'limit'
export type SpendProfile = 'shared' | 'own' | 'none'
export type LimitReaction = 'hard' | 'soft' | 'warn'

export interface OwnBudget {
  /** пределы в долларах; null — порог не задан */
  taskUsd: number | null
  dayUsd: number | null
  weekUsd: number | null
  windowKind: 'calendar' | 'rolling'
  mode: LimitReaction
}

export interface ImmersionConfig {
  version: 1
  /** тумблер «Погружение» в чате */
  enabled: boolean
  analysts: AdvisorCard[]
  rounds: ReviewRound[]
  /** ведущая Дипи: модель ('' — как в обычном чате) и лимит выходных токенов на вызов (null — авто) */
  deepe: { model: string; maxTokens: number | null }
  /** предел шагов Дипи: unlimited — «Без ограничения»; число хранится, даже когда предел снят */
  steps: { unlimited: boolean; limit: number }
  /** повторные консультации: auto — по решению Дипи без ограничения, off — выключены, limit — не больше limit */
  consult: { mode: ConsultMode; limit: number }
  spend: { profile: SpendProfile; own: OwnBudget }
  /** напоминать о расходе задачи каждые $X; null — выключено */
  remindEveryUsd: number | null
  /** при первом включении выбрана модель Дипи (deepseek-v4-pro, если доступна) */
  initialized: boolean
}

export const DEFAULT_STEP_LIMIT = 40
export const DEFAULT_CONSULT_LIMIT = 5

let seq = 0
export function cardId(prefix = 'c'): string {
  seq = (seq + 1) % 1_000_000
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

export function defaultImmersionConfig(): ImmersionConfig {
  return {
    version: 1,
    enabled: false,
    analysts: [{ id: cardId('a'), model: '', effort: 'inherit' }],
    rounds: [{ id: cardId('r'), reviewers: [{ id: cardId('p'), model: '', effort: 'inherit' }] }],
    deepe: { model: '', maxTokens: null },
    steps: { unlimited: true, limit: DEFAULT_STEP_LIMIT },
    consult: { mode: 'auto', limit: DEFAULT_CONSULT_LIMIT },
    spend: { profile: 'shared', own: { taskUsd: null, dayUsd: null, weekUsd: null, windowKind: 'calendar', mode: 'hard' } },
    remindEveryUsd: 1,
    initialized: false
  }
}

const EFFORTS: EffortChoice[] = ['inherit', 'none', 'low', 'medium', 'high', 'max']

function cleanCard(raw: unknown, prefix: string): AdvisorCard | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  return {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 40) : cardId(prefix),
    model: typeof r.model === 'string' ? r.model.trim().slice(0, 120) : '',
    effort: EFFORTS.includes(r.effort as EffortChoice) ? (r.effort as EffortChoice) : 'inherit'
  }
}

function money(v: unknown): number | null {
  const n = Number(v)
  return v === null || v === undefined || v === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(100000, Math.round(n * 10000) / 10000)
}

/** Привести сохранённую или присланную окном конфигурацию к допустимому виду. */
export function normalizeConfig(raw: unknown): ImmersionConfig {
  const d = defaultImmersionConfig()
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
  const steps = (r.steps ?? {}) as Record<string, unknown>
  const consult = (r.consult ?? {}) as Record<string, unknown>
  const spend = (r.spend ?? {}) as Record<string, unknown>
  const own = (spend.own ?? {}) as Record<string, unknown>
  const maxTokens = Number(deepe.maxTokens)
  const stepLimit = Math.round(Number(steps.limit))
  const consultLimit = Math.round(Number(consult.limit))
  return {
    version: 1,
    enabled: r.enabled === true,
    analysts: analysts.length > 0 ? analysts : d.analysts,
    rounds,
    deepe: {
      model: typeof deepe.model === 'string' ? deepe.model.trim().slice(0, 120) : '',
      maxTokens: Number.isFinite(maxTokens) && maxTokens >= 256 ? Math.min(393216, Math.round(maxTokens)) : null
    },
    steps: {
      unlimited: steps.unlimited !== false,
      limit: Number.isFinite(stepLimit) && stepLimit >= 1 ? Math.min(10000, stepLimit) : DEFAULT_STEP_LIMIT
    },
    consult: {
      mode: consult.mode === 'off' || consult.mode === 'limit' ? consult.mode : 'auto',
      limit: Number.isFinite(consultLimit) && consultLimit >= 1 ? Math.min(1000, consultLimit) : DEFAULT_CONSULT_LIMIT
    },
    spend: {
      profile: spend.profile === 'own' || spend.profile === 'none' ? spend.profile : 'shared',
      own: {
        taskUsd: money(own.taskUsd),
        dayUsd: money(own.dayUsd),
        weekUsd: money(own.weekUsd),
        windowKind: own.windowKind === 'rolling' ? 'rolling' : 'calendar',
        mode: own.mode === 'soft' || own.mode === 'warn' ? own.mode : 'hard'
      }
    },
    remindEveryUsd: r.remindEveryUsd === null ? null : money(r.remindEveryUsd) ?? (r.remindEveryUsd === undefined ? 1 : null),
    initialized: r.initialized === true
  }
}

/** «Без лимитов приложения»: снять предел шагов, консультации по решению Дипи, без денежного лимита. Числа остаются. */
export function withoutAppLimits(cfg: ImmersionConfig): ImmersionConfig {
  return {
    ...cfg,
    steps: { ...cfg.steps, unlimited: true },
    consult: { ...cfg.consult, mode: 'auto' },
    spend: { ...cfg.spend, profile: 'none' }
  }
}

export function noAppLimits(cfg: ImmersionConfig): boolean {
  return cfg.steps.unlimited && cfg.consult.mode === 'auto' && cfg.spend.profile === 'none'
}

/* ------------------------------ участники и номера ------------------------------ */

export type Role = 'analyst' | 'reviewer'

/** Участник в снимке настроек задачи. slot — номер кита у маскота (с нуля). */
export interface Participant {
  slot: number
  label: string
  role: Role
  /** номер раунда проверки (с 1) */
  round?: number
  cardId: string
  model: string
  effort: EffortChoice
}

/** Номера по текущему порядку: аналитики А1, А2, …, затем проверяющие П<раунд>.<номер>. */
export function participantsOf(cfg: Pick<ImmersionConfig, 'analysts' | 'rounds'>): Participant[] {
  const out: Participant[] = []
  cfg.analysts.forEach((card, i) => {
    out.push({ slot: out.length, label: `А${i + 1}`, role: 'analyst', cardId: card.id, model: card.model, effort: card.effort })
  })
  cfg.rounds.forEach((round, r) => {
    round.reviewers.forEach((card, i) => {
      out.push({ slot: out.length, label: `П${r + 1}.${i + 1}`, role: 'reviewer', round: r + 1, cardId: card.id, model: card.model, effort: card.effort })
    })
  })
  return out
}

/** Вызовов API на начальный ответ: все аналитики, все проверяющие и первый вызов Дипи. */
export function initialCalls(cfg: Pick<ImmersionConfig, 'analysts' | 'rounds'>): number {
  return cfg.analysts.length + cfg.rounds.reduce((n, r) => n + r.reviewers.length, 0) + 1
}

/** Номер участника в любом написании («a1», «A1» латиницей, «п 2.1») → «А1», «П2.1»; иначе null. */
export function normalizeLabel(raw: string): string | null {
  const text = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/A/g, 'А')
    .replace(/P/g, 'П')
  const m = /^([АП])(\d+(?:\.\d+)?)$/.exec(text)
  if (!m) return null
  if (m[1] === 'А' && m[2].includes('.')) return null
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
    .replace(/[•*]/g, '·')
  const m = /^(?:З(\d+)\/)?К(\d+)[·.\-_]?([АП]\d+(?:\.\d+)?)$/.exec(text)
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
  high: 'Стандартный (high)',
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
  /** «Как в обычном чате», «Свой бюджет», «Без денежного лимита» */
  profileLabel: string
  /** применимый порог, например «$0.50 на задачу»; нет — без строки */
  threshold?: string
  /** кнопка «Ответить в обычном режиме» (ни одного варианта на подготовке) */
  offerPlain?: boolean
}

export const PROFILE_LABELS: Record<SpendProfile, string> = {
  shared: 'Как в обычном чате',
  own: 'Свой бюджет «Погружения»',
  none: 'Без денежного лимита'
}

/** Подсказка тумблера (ТЗ, раздел 1). */
export const TOGGLE_HINT = 'Соберу мнения моделей, сверю выводы и отвечу сама'
