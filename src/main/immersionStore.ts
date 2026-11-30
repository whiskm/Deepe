/**
 * Настройки «Погружения» и сведения о моделях.
 *
 * Настройки режима — структура (карточки участников, раунды), поэтому они хранятся отдельно от плоских
 * settings.json: userData/immersion/config.json. Тумблер и всё остальное переживают перезапуск.
 * Модели берутся из GET /models настроенного Base URL (effort.supported_levels, если API их сообщает),
 * иначе — из документации DeepSeek (src/shared/immersion.ts, KNOWN_MODELS).
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import { getApiKey } from './secrets'
import {
  DEEPSEEK_LEVELS,
  KNOWN_MODELS,
  deepeCompatible,
  defaultImmersionConfig,
  maxLevel,
  normalizeConfig,
  type ImmersionConfig,
  type ModelInfo
} from '../shared/immersion'

let config: ImmersionConfig | null = null
const listeners: Array<(cfg: ImmersionConfig) => void> = []

export function immersionDir(): string {
  const dir = join(app.getPath('userData'), 'immersion')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function configPath(): string {
  return join(immersionDir(), 'config.json')
}

export function loadImmersionConfig(): ImmersionConfig {
  try {
    if (existsSync(configPath())) {
      config = normalizeConfig(JSON.parse(readFileSync(configPath(), 'utf8').replace(/^﻿/, '')))
      return config
    }
  } catch (err) {
    console.error('[immersion] cannot read config, using defaults', err)
  }
  config = defaultImmersionConfig()
  return config
}

export function getImmersionConfig(): ImmersionConfig {
  return config ?? loadImmersionConfig()
}

function save(next: ImmersionConfig): void {
  config = next
  try {
    writeFileSync(configPath(), JSON.stringify(next, null, 2), 'utf8')
  } catch (err) {
    console.error('[immersion] cannot write config', err)
  }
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

/** Сохранить присланную окном настройку целиком (после проверки). Возвращает итог. */
export function setImmersionConfig(raw: unknown): ImmersionConfig {
  const next = normalizeConfig(raw)
  save(next)
  return next
}

/** Тумблер в чате. При первом включении выбирается модель Дипи (deepseek-v4-pro, если доступна). */
export async function setImmersionEnabled(enabled: boolean): Promise<ImmersionConfig> {
  const current = getImmersionConfig()
  let next: ImmersionConfig = { ...current, enabled }
  if (enabled && !current.initialized) {
    const models = await listModels().catch(() => KNOWN_MODELS)
    next = { ...next, deepe: { ...next.deepe, model: pickDeepeModel(models) }, initialized: true }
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
  const extra = [String(get<string>('model.chatModel') ?? ''), ...cardModels(getImmersionConfig())].filter(Boolean)
  for (const id of extra) if (!models.some((m) => m.id === id)) models.push(guessInfo(id))
  cache = { at: Date.now(), key, models }
  return models
}

function cardModels(cfg: ImmersionConfig): string[] {
  return [cfg.deepe.model, ...cfg.analysts.map((c) => c.model), ...cfg.rounds.flatMap((r) => r.reviewers.map((c) => c.model))]
}

/** Сведения о модели без запроса: из кэша /models или из документации. */
export function modelInfo(id: string): ModelInfo {
  return cache?.models.find((m) => m.id === id) ?? guessInfo(id)
}

/** Модель ведущей Дипи и её максимум для задачи (с учётом «Как в обычном чате»). */
export function deepeModelFor(cfg: ImmersionConfig): { model: string; effort: string | null; compatible: boolean } {
  const model = cfg.deepe.model || String(get<string>('model.chatModel') ?? 'deepseek-flash')
  const info = modelInfo(model)
  return { model, effort: maxLevel(info), compatible: deepeCompatible(info) }
}
