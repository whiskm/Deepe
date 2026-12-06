/**
 * Скин персонажа из плагина (manifest.contributes.skins): папка с rig.json и картинками поз.
 *
 * rig.json скина накладывается на стандартный: позы, эффекты, сетки поз (rigs), текстуры «Погружения»
 * и ходьба из скина заменяют стандартные с тем же именем, остальное остаётся стандартным.
 * Поэтому скин может заменить хоть одну позу. Холст (canvas) обязан совпадать со стандартным
 * [1200, 1312]: координаты поз, рамка окна и сетки считаются в нём.
 */
import type { SkinOption } from '../../shared/plugins'

interface RigImage {
  src: string
  [key: string]: unknown
}

export interface Rig {
  canvas: [number, number]
  poses: Record<string, RigImage>
  effects?: Record<string, RigImage>
  rigs?: Record<string, unknown>
  walk?: Record<string, unknown>
  immerse?: { tex?: Record<string, string>; [key: string]: unknown }
  [key: string]: unknown
}

/** Что отдать плееру: готовый rig с абсолютными адресами картинок и пустой base. */
export interface ResolvedRig {
  /** значение настройки character.skin, которое реально применено ('' — стандартный вид) */
  skin: string
  rig: Rig | string
  base: string
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

/** Картинки с адресами от base; записи без src пропускаются. */
function withBase(images: unknown, base: string): Record<string, RigImage> {
  const out: Record<string, RigImage> = {}
  if (!isObject(images)) return out
  for (const [name, meta] of Object.entries(images)) {
    if (isObject(meta) && typeof meta['src'] === 'string') out[name] = { ...meta, src: base + meta['src'] }
  }
  return out
}

function texWithBase(tex: unknown, base: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isObject(tex)) return out
  for (const [name, src] of Object.entries(tex)) if (typeof src === 'string') out[name] = base + src
  return out
}

function readRig(raw: unknown, what: string): Rig {
  if (!isObject(raw) || !isObject(raw['poses'])) throw new Error(`${what}: нет poses в rig.json`)
  const canvas = raw['canvas']
  if (!Array.isArray(canvas) || canvas.length !== 2 || !canvas.every((n) => typeof n === 'number')) throw new Error(`${what}: нет canvas в rig.json`)
  return raw as Rig
}

/** Стандартный rig со скином поверх. Адреса картинок становятся абсолютными, плеер получает base ''. */
export function mergeRig(standard: Rig, standardBase: string, skin: Rig, skinBase: string): Rig {
  if (skin.canvas[0] !== standard.canvas[0] || skin.canvas[1] !== standard.canvas[1]) {
    throw new Error(`холст скина ${skin.canvas.join('×')}, нужен ${standard.canvas.join('×')}`)
  }
  const immerse = isObject(standard.immerse) ? standard.immerse : {}
  const skinImmerse = isObject(skin.immerse) ? skin.immerse : {}
  return {
    ...standard,
    poses: { ...withBase(standard.poses, standardBase), ...withBase(skin.poses, skinBase) },
    effects: { ...withBase(standard.effects, standardBase), ...withBase(skin.effects, skinBase) },
    rigs: { ...(isObject(standard.rigs) ? standard.rigs : {}), ...(isObject(skin.rigs) ? skin.rigs : {}) },
    walk: isObject(skin.walk) ? skin.walk : standard.walk,
    immerse: {
      ...immerse,
      ...skinImmerse,
      tex: { ...texWithBase(immerse.tex, standardBase), ...texWithBase(skinImmerse.tex, skinBase) }
    }
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return res.json() as Promise<unknown>
}

/**
 * Rig для плеера по настройке character.skin. Скин выключенного или удалённого плагина, битый rig.json
 * или чужой холст — стандартный вид (ошибка в консоли окна).
 */
export async function resolveRig(value: string, skins: SkinOption[], assetBase: string): Promise<ResolvedRig> {
  const standard: ResolvedRig = { skin: '', rig: 'rig.json', base: assetBase }
  const skin = value ? skins.find((s) => s.value === value) : undefined
  if (!skin) return standard
  try {
    const standardBase = new URL(assetBase, window.location.href).href
    const [base, own] = await Promise.all([fetchJson(standardBase + 'rig.json'), fetchJson(skin.base + 'rig.json')])
    const rig = mergeRig(readRig(base, 'стандартный скин'), standardBase, readRig(own, `скин «${skin.name}»`), skin.base)
    return { skin: skin.value, rig, base: '' }
  } catch (err) {
    console.error('[chibi] скин не загружен, показываю стандартный вид:', err)
    return standard
  }
}

/** Какой скин должен быть на экране сейчас: выбранный, если его плагин включён, иначе стандартный. */
export function wantedSkin(value: string, skins: SkinOption[]): string {
  return value && skins.some((s) => s.value === value) ? value : ''
}
