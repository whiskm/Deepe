/**
 * Настройки «Погружения»: тумблер, профили погружения и библиотека ролей участников.
 *
 * Настройки режима — структура (профили с карточками участников и раундами), поэтому они хранятся отдельно
 * от плоских settings.json: userData/immersion/config.json. Профиль — именованный набор параметров режима,
 * «Стандартный» есть всегда и не удаляется. Какой профиль выбран в чате, хранит запись чата (chat/index.json).
 * Модели берутся из GET /models настроенного Base URL (effort.supported_levels, если API их сообщает),
 * иначе — из документации DeepSeek (src/shared/immersion.ts, KNOWN_MODELS).
 */
import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get, getValues, setValue } from './settings'
import { getApiKey } from './secrets'
import {
  DEEPSEEK_LEVELS,
  KNOWN_MODELS,
  PROFILES_MAX,
  STANDARD_PROFILE_ID,
  moveProfile,
  apiLevel,
  cleanProfileName,
  copyName,
  deepeCompatible,
  defaultImmersionConfig,
  defaultParams,
  migrateConfig,
  normalizeLimits,
  normalizeParams,
  profileById,
  profileId,
  resetImmersion,
  roleOpResult,
  validateProfileName,
  withDraft,
  withValidRoles,
  type ImmersionConfig,
  type ImmersionLimits,
  type ImmersionParams,
  type LegacySpend,
  type ImmersionProfile,
  type ModelInfo,
  type ProfileOp,
  type ProfileResult,
  type RoleOp,
  type RoleResult
} from '../shared/immersion'

let config: ImmersionConfig | null = null
const listeners: Array<(cfg: ImmersionConfig) => void> = []
const deletedListeners: Array<(id: string) => number> = []

export function immersionDir(): string {
  const dir = join(app.getPath('userData'), 'immersion')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function configPath(): string {
  return join(immersionDir(), 'config.json')
}

/**
 * Чтение настроек при запуске. Файл прежней версии копируется в config.v<версия>.backup.json и переписывается
 * версией 3: версия 1 (до профилей) становится профилем «Стандартный», в версии 2 шаги, консультации и
 * напоминание «Стандартного» становятся общими, а его свой бюджет — лимитом «Погружения» в настройках.
 * Нечитаемый файл тоже сохраняется рядом (config.broken-<время>.json), чтобы значения по умолчанию
 * не затёрли его при первой записи.
 */
export function loadImmersionConfig(): ImmersionConfig {
  const path = configPath()
  if (!existsSync(path)) {
    config = defaultImmersionConfig()
    return config
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch (err) {
    console.error('[immersion] cannot read config, using defaults', err)
    keepCopy(path, `config.broken-${Date.now()}.json`)
    config = defaultImmersionConfig()
    return config
  }
  const { config: loaded, migrated, from, legacySpend } = migrateConfig(raw)
  config = loaded
  if (migrated) {
    // без копии старого файла не переписываем: так прежние настройки нельзя потерять
    const backup = `config.v${from}.backup.json`
    if (keepCopy(path, backup)) {
      writeConfig(loaded)
      if (legacySpend) moveLegacySpend(legacySpend)
      console.log(`[immersion] настройки перенесены в версию 3, прежний файл: ${backup}`)
    }
  }
  return config
}

/**
 * Свой бюджет профиля (версии 1–2) → лимит «Погружения» в настройках. Сутки становятся окном 24 ч,
 * неделя (если суток не было) — окном 7 дней, предел на задачу переносится как есть. Раньше свой бюджет
 * действовал и при выключенных лимитах приложения: тогда лимиты включаются, но чат и неделя остаются выключены.
 */
function moveLegacySpend(spend: LegacySpend): void {
  if (spend.profile !== 'own' || (spend.taskUsd === null && spend.dayUsd === null && spend.weekUsd === null)) return
  const values = getValues()
  if (values['limits.enabled'] !== true) {
    setValue('limits.chat.enabled', false)
    setValue('limits.week.enabled', false)
    setValue('limits.enabled', true)
  }
  setValue('limits.immersion.enabled', spend.dayUsd !== null || spend.weekUsd !== null || spend.taskUsd !== null)
  if (spend.dayUsd !== null) {
    setValue('limits.immersion.usd', spend.dayUsd)
    setValue('limits.immersion.period', 24)
    setValue('limits.immersion.unit', 'hours')
  } else if (spend.weekUsd !== null) {
    setValue('limits.immersion.usd', spend.weekUsd)
    setValue('limits.immersion.period', 7)
    setValue('limits.immersion.unit', 'days')
  } else {
    // был только предел на задачу: окно с большой суммой не мешает
    setValue('limits.immersion.usd', 10000)
  }
  setValue('limits.immersion.window', spend.windowKind)
  setValue('limits.immersion.taskUsd', spend.taskUsd ?? 0)
  setValue('limits.immersion.mode', spend.mode)
  console.log('[immersion] свой бюджет «Стандартного» перенесён в Настройки → Лимиты → «Погружение»')
}

/** Копия файла рядом; если имя занято (повторная миграция после отката версии), с меткой времени. */
function keepCopy(path: string, name: string): boolean {
  const dir = immersionDir()
  const target = existsSync(join(dir, name)) ? join(dir, name.replace(/\.json$/, `-${Date.now()}.json`)) : join(dir, name)
  try {
    copyFileSync(path, target)
    return true
  } catch (err) {
    console.error('[immersion] cannot keep a copy of config', err)
    return false
  }
}

function writeConfig(next: ImmersionConfig): void {
  try {
    writeFileSync(configPath(), JSON.stringify(next, null, 2), 'utf8')
  } catch (err) {
    console.error('[immersion] cannot write config', err)
  }
}

export function getImmersionConfig(): ImmersionConfig {
  return config ?? loadImmersionConfig()
}

function save(next: ImmersionConfig): void {
  config = next
  writeConfig(next)
  for (const cb of listeners) {
    try {
      cb(next)
    } catch (err) {
      console.error('[immersion] listener failed', err)
    }
  }
}

export function onImmersionConfig(cb: (cfg: ImmersionConfig) => void): void {
  listeners.push(cb)
}

/** Импорт настроек «Погружения» из полного файла: профили, роли, лимиты и тумблер заменяются целиком. */
export function importImmersionConfig(raw: unknown): ImmersionConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('В файле нет настроек «Погружения»')
  const { config: next, legacySpend } = migrateConfig(raw)
  save(next)
  if (legacySpend) moveLegacySpend(legacySpend)
  return next
}

/**
 * Сброс настроек «Погружения» (кнопка «Сбросить всё» у плагина, host.settings.reset):
 * профили, роли, черновики, лимиты и тумблер возвращаются к значениям по умолчанию,
 * а выбор удалённых профилей в чатах переводится на «Стандартный».
 */
export function resetImmersionConfig(): ImmersionConfig {
  const { next, removed } = resetImmersion(getImmersionConfig())
  save(next)
  for (const id of removed) {
    for (const cb of deletedListeners) {
      try {
        cb(id)
      } catch (err) {
        console.error('[immersion] listener failed', err)
      }
    }
  }
  return next
}

/** Профиль удалили: подписчик (чаты) переводит его выбор на «Стандартный» и возвращает число затронутых. */
export function onProfileDeleted(cb: (id: string) => number): void {
  deletedListeners.push(cb)
}

/* ------------------------------ профили ------------------------------ */

/** Профиль по id; неизвестный, удалённый или пустой id — «Стандартный». */
export function getProfile(id: string | null | undefined): ImmersionProfile {
  return profileById(getImmersionConfig(), id)
}

export function hasProfile(id: string): boolean {
  return getImmersionConfig().profiles.some((p) => p.id === id)
}

/** Профиль, который получает новый чат: выбранный последним в любом чате. */
export function lastProfileId(): string {
  return getImmersionConfig().lastProfileId
}

/** Выбор профиля в чате запоминается для следующих новых чатов. */
export function rememberLastProfile(id: string): void {
  const cfg = getImmersionConfig()
  if (cfg.lastProfileId === id || !hasProfile(id)) return
  save({ ...cfg, lastProfileId: id })
}

function withProfile(cfg: ImmersionConfig, id: string, patch: (p: ImmersionProfile) => ImmersionProfile): ImmersionConfig {
  return { ...cfg, profiles: cfg.profiles.map((p) => (p.id === id ? patch(p) : p)) }
}

/** Действие с профилями из настроек. Имя и параметры проверяются здесь, окно только показывает ошибку. */
export async function applyProfileOp(op: ProfileOp): Promise<ProfileResult> {
  const cfg = getImmersionConfig()
  const target = 'id' in op ? cfg.profiles.find((p) => p.id === op.id) : undefined
  if ('id' in op && !target) return { ok: false, error: 'Профиль не найден' }
  switch (op.op) {
    case 'create':
    case 'duplicate': {
      if (cfg.profiles.length >= PROFILES_MAX) return { ok: false, error: `Не больше ${PROFILES_MAX} профилей` }
      const name = op.op === 'duplicate' && op.name === undefined ? copyName(target!.name, cfg.profiles) : cleanProfileName(op.name ?? '')
      const error = validateProfileName(name, cfg.profiles)
      if (error) return { ok: false, error }
      let params: ImmersionParams
      if (op.op === 'duplicate') params = normalizeParams(JSON.parse(JSON.stringify(target)))
      else {
        // новый профиль: значения по умолчанию и модель Дипи по правилу первого включения
        const models = await listModels().catch(() => KNOWN_MODELS)
        params = { ...defaultParams(), deepe: { model: pickDeepeModel(models), effort: 'max', maxTokens: null } }
      }
      const created: ImmersionProfile = { id: profileId(), name, ...renewCardIds(params) }
      save({ ...cfg, profiles: [...cfg.profiles, created] })
      return { ok: true, config: getImmersionConfig(), id: created.id }
    }
    case 'rename': {
      if (op.id === STANDARD_PROFILE_ID) return { ok: false, error: '«Стандартный» не переименовывается' }
      const name = cleanProfileName(op.name)
      const error = validateProfileName(name, cfg.profiles, op.id)
      if (error) return { ok: false, error }
      save(withProfile(cfg, op.id, (p) => ({ ...p, name })))
      return { ok: true, config: getImmersionConfig(), id: op.id }
    }
    case 'update': {
      // роль, которой уже нет в библиотеке или которая не подходит месту карточки, не сохраняется
      const params = withValidRoles(normalizeParams(op.params), cfg.roles)
      save(withProfile(cfg, op.id, (p) => ({ id: p.id, name: p.name, ...params })))
      return { ok: true, config: getImmersionConfig(), id: op.id }
    }
    case 'delete': {
      if (op.id === STANDARD_PROFILE_ID) return { ok: false, error: '«Стандартный» нельзя удалить' }
      const next: ImmersionConfig = {
        ...cfg,
        profiles: cfg.profiles.filter((p) => p.id !== op.id),
        lastProfileId: cfg.lastProfileId === op.id ? STANDARD_PROFILE_ID : cfg.lastProfileId
      }
      // сначала чаты переходят на «Стандартный», потом окна получают новый список
      let moved = 0
      for (const cb of deletedListeners) {
        try {
          moved += cb(op.id)
        } catch (err) {
          console.error('[immersion] profile delete listener failed', err)
        }
      }
      save(next)
      return { ok: true, config: getImmersionConfig(), id: STANDARD_PROFILE_ID, moved }
    }
    case 'move': {
      save({ ...cfg, profiles: moveProfile(cfg.profiles, op.id, op.by) })
      return { ok: true, config: getImmersionConfig(), id: op.id }
    }
  }
}

/* ------------------------------ роли ------------------------------ */

/**
 * Действие с библиотекой ролей из настроек. Правила (имя, инструкция, основа и место карточки) проверяет
 * чистая функция roleOpResult, здесь результат только сохраняется. Удалённая роль и роль, чья новая основа
 * не подходит месту карточки, снимаются с карточек всех профилей: участник становится нейтральным.
 */
export function applyRoleOp(op: RoleOp): RoleResult {
  const result = roleOpResult(getImmersionConfig(), op)
  if (!result.ok) return result
  save(result.config)
  return { ...result, config: getImmersionConfig() }
}

/** Дипи создала помощника в задаче: он попадает в черновики, пользователь может сохранить его ролью. */
export function addHelperDraft(draft: { name: string; prompt: string; source: string }): void {
  const cfg = getImmersionConfig()
  const next = withDraft(cfg, draft)
  if (next !== cfg) save(next)
}

/** Шаги, консультации и напоминание: одни на все профили. */
export function setImmersionLimits(raw: unknown): ImmersionConfig {
  const limits: ImmersionLimits = normalizeLimits(raw)
  save({ ...getImmersionConfig(), limits })
  return getImmersionConfig()
}

/** У копии свои id карточек и раундов: правка копии не задевает оригинал даже по ссылке. */
function renewCardIds(params: ImmersionParams): ImmersionParams {
  const fresh = defaultParams()
  let n = 0
  const id = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 5)}`
  return {
    ...params,
    analysts: params.analysts.length > 0 ? params.analysts.map((c) => ({ ...c, id: id('a') })) : fresh.analysts,
    rounds: params.rounds.map((r) => ({ id: id('r'), reviewers: r.reviewers.map((c) => ({ ...c, id: id('p') })) }))
  }
}

/** Тумблер в чате. При первом включении выбирается модель Дипи «Стандартного» (deepseek-v4-pro, если доступна). */
let toggleRevision = 0
export async function setImmersionEnabled(enabled: boolean): Promise<ImmersionConfig> {
  const current = getImmersionConfig()
  const revision = ++toggleRevision
  let next: ImmersionConfig = { ...current, enabled }
  if (enabled && !current.initialized) {
    const models = await listModels().catch(() => KNOWN_MODELS)
    if (revision !== toggleRevision) return getImmersionConfig()
    next = { ...getImmersionConfig(), enabled }
    const model = pickDeepeModel(models)
    next = { ...withProfile(next, STANDARD_PROFILE_ID, (p) => ({ ...p, deepe: { ...p.deepe, model } })), initialized: true }
  }
  save(next)
  return next
}

/** deepseek-v4-pro, если доступна; иначе модель чата с максимумом размышления; иначе любая совместимая. */
export function pickDeepeModel(models: ModelInfo[]): string {
  const chat = String(get<string>('model.chatModel') ?? '')
  if (models.some((m) => m.id === 'deepseek-v4-pro' && deepeCompatible(m))) return 'deepseek-v4-pro'
  const chatInfo = models.find((m) => m.id === chat)
  if (chatInfo && deepeCompatible(chatInfo)) return ''
  return models.find((m) => deepeCompatible(m))?.id ?? ''
}

/* ------------------------------ модели ------------------------------ */

let cache: { at: number; key: string; models: ModelInfo[] } | null = null

function guessInfo(id: string): ModelInfo {
  const known = KNOWN_MODELS.find((m) => m.id === id)
  if (known) return known
  if (/^deepseek/i.test(id)) {
    const reasoner = /reasoner/i.test(id)
    return { id, levels: reasoner ? [] : DEEPSEEK_LEVELS, canDisable: !reasoner, thinking: true, tools: true, vision: /flash|vl/i.test(id), source: 'docs' }
  }
  // о чужой модели ничего не известно: уровень задаёт модель, параметры размышления не отправляем
  return { id, levels: [], canDisable: false, thinking: false, tools: true, vision: false, source: 'docs' }
}

function parseModel(raw: unknown): ModelInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  if (!id) return null
  const base = guessInfo(id)
  const effort = (r.effort ?? r.reasoning_effort ?? null) as Record<string, unknown> | null
  const levels = effort && Array.isArray(effort.supported_levels) ? effort.supported_levels.map(String).filter(Boolean) : null
  const caps = (r.capabilities ?? {}) as Record<string, unknown>
  return {
    id,
    levels: levels ?? base.levels,
    canDisable: typeof effort?.can_disable === 'boolean' ? (effort.can_disable as boolean) : levels ? true : base.canDisable,
    thinking: levels ? levels.length > 0 || base.thinking : base.thinking,
    tools: typeof caps.tools === 'boolean' ? (caps.tools as boolean) : base.tools,
    vision: typeof caps.vision === 'boolean' ? (caps.vision as boolean) : base.vision,
    source: levels ? 'api' : base.source
  }
}

/** Модели, доступные через настроенный Base URL и ключ. Кэш 10 минут; без ответа — из документации. */
export async function listModels(force = false): Promise<ModelInfo[]> {
  const baseUrl = String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  const apiKey = getApiKey() ?? ''
  const key = `${baseUrl}|${apiKey.slice(-6)}`
  if (!force && cache && cache.key === key && Date.now() - cache.at < 600_000) return cache.models
  let models: ModelInfo[] = []
  try {
    if (apiKey) {
      const res = await fetch(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(8000) })
      if (res.ok) {
        const json = (await res.json()) as { data?: unknown[] }
        models = (Array.isArray(json.data) ? json.data : []).map(parseModel).filter((m): m is ModelInfo => m !== null)
      }
    }
  } catch (err) {
    console.warn('[immersion] /models failed', err instanceof Error ? err.message : err)
  }
  if (models.length === 0) models = [...KNOWN_MODELS]
  // модель обычного чата и выбранные в карточках показываем, даже если /models её не назвал
  const extra = [String(get<string>('model.chatModel') ?? ''), ...getImmersionConfig().profiles.flatMap(cardModels)].filter(Boolean)
  for (const id of extra) if (!models.some((m) => m.id === id)) models.push(guessInfo(id))
  cache = { at: Date.now(), key, models }
  return models
}

function cardModels(cfg: ImmersionParams): string[] {
  return [cfg.deepe.model, cfg.helpers.model, ...cfg.analysts.map((c) => c.model), ...cfg.rounds.flatMap((r) => r.reviewers.map((c) => c.model))]
}

/** Сведения о модели без запроса: из кэша /models или из документации. */
export function modelInfo(id: string): ModelInfo {
  return cache?.models.find((m) => m.id === id) ?? guessInfo(id)
}

/**
 * Модель ведущей Дипи и её уровень размышления для задачи (с учётом «Как в обычном чате»).
 * Уровень профиля сводится к уровням модели (у DeepSeek: low, high, max); null — уровень задаёт модель.
 */
export function deepeModelFor(cfg: ImmersionParams): { model: string; effort: string | null; compatible: boolean } {
  const model = cfg.deepe.model || String(get<string>('model.chatModel') ?? 'deepseek-flash')
  const info = modelInfo(model)
  return { model, effort: info.levels.length > 0 ? apiLevel(cfg.deepe.effort, info) : null, compatible: deepeCompatible(info) }
}
