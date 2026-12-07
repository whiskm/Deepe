/**
 * Сервер в аккаунте Cloudflare пользователя (раздел 6): проверка токена, поддомен workers.dev,
 * загрузка Worker с Durable Object Hub, адрес, проверка /api/health, обновление и удаление.
 * Порядок вызовов и формат миграций проверены на настоящем аккаунте (раздел 16 плана).
 */
import { isHealthResponse, isPairInfoResponse, parseJson, type PcKeys } from '../shared/protocol.ts'

const API = 'https://api.cloudflare.com/client/v4'
export const SCRIPT = 'deepe-remote'
export const COMPAT_DATE = '2026-11-01'
const HTTP_TIMEOUT = 30_000
const HEALTH_EVERY = 5000
const HEALTH_FOR = 5 * 60 * 1000

/** Страница создания токена с уже выбранным правом Workers Scripts: Edit (раздел 6). */
export const TOKEN_TEMPLATE_URL =
  'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=' +
  encodeURIComponent(JSON.stringify([{ key: 'workers_scripts', type: 'edit' }])) +
  '&name=Deepe%20Remote'

export type CloudflareProblem = 'token' | 'permission' | 'network' | 'conflict' | 'subdomain' | 'other'

export class CloudflareError extends Error {
  readonly problem: CloudflareProblem
  constructor(problem: CloudflareProblem, message: string) {
    super(message)
    this.problem = problem
  }
}

/** Сервер deepe-remote уже есть и привязан к другим ключам ПК: загрузка только с согласия. */
export class RebindNeeded extends Error {}

export interface Account {
  id: string
  name: string
}

export interface ScriptInfo {
  exists: boolean
  /** в Worker есть класс Hub: это сервер Deepe */
  hasHub: boolean
  migrationTag: string | null
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function validSubdomain(name: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)
}

export function serverUrl(subdomain: string): string {
  return `https://${SCRIPT}.${subdomain}.workers.dev`
}

/** Вызовы API Cloudflare с токеном пользователя. */
export class Cloudflare {
  private readonly token: string

  constructor(token: string) {
    this.token = token.trim()
  }

  private async call(method: string, path: string, body?: BodyInit, contentType?: string): Promise<unknown> {
    let res: Response
    try {
      const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` }
      if (contentType) headers['Content-Type'] = contentType
      res = await fetch(API + path, { method, headers, body, signal: AbortSignal.timeout(HTTP_TIMEOUT) })
    } catch {
      throw new CloudflareError('network', 'Нет связи с Cloudflare. Проверьте интернет')
    }
    const data = record(parseJson(await res.text()))
    if (res.ok && data?.success === true) return data.result
    const errors = Array.isArray(data?.errors) ? data.errors.map(record).filter((e) => e !== null) : []
    const codes = errors.map((e) => Number(e.code))
    const message = errors.map((e) => text(e.message)).filter(Boolean).join('; ')
    if (res.status === 401 || codes.includes(10000) || codes.includes(9109) || res.status === 403) {
      throw new CloudflareError('permission', 'У токена нет права Workers Scripts: Edit на этот аккаунт')
    }
    throw new CloudflareError('other', `Cloudflare ответил ${res.status}${message ? `: ${message}` : ''}`)
  }

  /** Токен действует. Ошибка: «Токен не подходит» или «Токен истёк». */
  async verify(): Promise<void> {
    let result: unknown
    try {
      result = await this.call('GET', '/user/tokens/verify')
    } catch (err) {
      if (err instanceof CloudflareError && err.problem === 'network') throw err
      throw new CloudflareError('token', 'Токен не подходит: проверьте, что он скопирован целиком')
    }
    const status = text(record(result)?.status)
    if (status !== 'active') throw new CloudflareError('token', status === 'expired' ? 'Срок токена истёк: создайте новый' : 'Токен выключен в Cloudflare')
  }

  async accounts(): Promise<Account[]> {
    const result = await this.call('GET', '/accounts?per_page=50')
    if (!Array.isArray(result)) return []
    return result.map(record).flatMap((a) => (a && text(a.id) ? [{ id: text(a.id), name: text(a.name) || text(a.id) }] : []))
  }

  /** Поддомен workers.dev аккаунта или null, если его ещё нет. */
  async subdomain(accountId: string): Promise<string | null> {
    try {
      const name = text(record(await this.call('GET', `/accounts/${accountId}/workers/subdomain`))?.subdomain)
      return name || null
    } catch (err) {
      if (err instanceof CloudflareError && err.problem === 'other') return null
      throw err
    }
  }

  async createSubdomain(accountId: string, name: string): Promise<string> {
    if (!validSubdomain(name)) throw new CloudflareError('subdomain', 'Имя поддомена: латиница, цифры и дефис, до 63 символов')
    try {
      const created = text(record(await this.call('PUT', `/accounts/${accountId}/workers/subdomain`, JSON.stringify({ subdomain: name }), 'application/json'))?.subdomain)
      return created || name
    } catch (err) {
      if (err instanceof CloudflareError && err.problem === 'other') throw new CloudflareError('subdomain', `Имя «${name}» занято или не подходит: ${err.message}`)
      throw err
    }
  }

  /** Есть ли Worker deepe-remote, есть ли в нём Hub и какой тег миграции. */
  async script(accountId: string): Promise<ScriptInfo> {
    const result = await this.call('GET', `/accounts/${accountId}/workers/scripts`)
    const list = Array.isArray(result) ? result.map(record) : []
    const found = list.find((s) => s && text(s.id) === SCRIPT)
    if (!found) return { exists: false, hasHub: false, migrationTag: null }
    const handlers = Array.isArray(found.named_handlers) ? found.named_handlers.map(record) : []
    const hasHub = handlers.some((h) => h && text(h.name) === 'Hub' && Array.isArray(h.handlers) && h.handlers.includes('class'))
    return { exists: true, hasHub, migrationTag: text(found.migration_tag) || null }
  }

  async upload(accountId: string, metadata: Json, worker: Uint8Array): Promise<void> {
    const form = new FormData()
    form.set('metadata', JSON.stringify(metadata))
    form.set('worker.js', new File([new Uint8Array(worker)], 'worker.js', { type: 'application/javascript+module' }))
    await this.call('PUT', `/accounts/${accountId}/workers/scripts/${SCRIPT}`, form)
  }

  /** Включить адрес deepe-remote.<поддомен>.workers.dev. */
  async enableRoute(accountId: string): Promise<void> {
    await this.call('POST', `/accounts/${accountId}/workers/scripts/${SCRIPT}/subdomain`, JSON.stringify({ enabled: true, previews_enabled: false }), 'application/json')
  }

  async deleteScript(accountId: string): Promise<void> {
    await this.call('DELETE', `/accounts/${accountId}/workers/scripts/${SCRIPT}`)
  }
}

export function metadata(keys: PcKeys, version: string, options: { hub: boolean; migrations: Json | null }): Json {
  const bindings: Json[] = [
    { type: 'plain_text', name: 'PC_KEYS', text: JSON.stringify({ sign: keys.sign, ecdh: keys.ecdh }) },
    { type: 'plain_text', name: 'DEEPE_REMOTE_VERSION', text: version }
  ]
  if (options.hub) bindings.unshift({ type: 'durable_object_namespace', name: 'HUB', class_name: 'Hub' })
  const out: { [key: string]: Json } = { main_module: 'worker.js', compatibility_date: COMPAT_DATE, bindings }
  if (options.migrations) out.migrations = options.migrations
  return out
}

/** Открытые ключи ПК на сервере по адресу или null, если сервер не ответил. */
export async function serverKeys(url: string): Promise<PcKeys | null> {
  try {
    const res = await fetch(url + '/api/pair/info', { signal: AbortSignal.timeout(HTTP_TIMEOUT) })
    const info = parseJson(await res.text())
    return isPairInfoResponse(info) ? info.pc : null
  } catch {
    return null
  }
}

/** Версия сервера из /api/health или null. */
export async function serverVersion(url: string): Promise<string | null> {
  try {
    const res = await fetch(url + '/api/health', { signal: AbortSignal.timeout(HTTP_TIMEOUT) })
    const health = parseJson(await res.text())
    return res.ok && isHealthResponse(health) ? health.version : null
  } catch {
    return null
  }
}

export type DeployStep = 'token' | 'subdomain' | 'upload' | 'route' | 'health'

export interface DeployInput {
  token: string
  accountId: string
  /** имя для нового поддомена, если у аккаунта его нет */
  newSubdomain: string
  keys: PcKeys
  version: string
  worker: Uint8Array
  /** пользователь согласился забрать сервер у другого ПК */
  rebind: boolean
  signal?: AbortSignal
}

export interface DeployResult {
  url: string
  subdomain: string
  /** адрес уже отвечает новой версией */
  ready: boolean
}

/** Загрузить или обновить сервер. progress сообщает шаги для окна настроек. */
export async function deploy(input: DeployInput, progress: (step: DeployStep, done: boolean) => void): Promise<DeployResult> {
  const cf = new Cloudflare(input.token)
  progress('token', false)
  await cf.verify()
  progress('token', true)

  progress('subdomain', false)
  let subdomain = await cf.subdomain(input.accountId)
  if (!subdomain) {
    if (!input.newSubdomain) throw new CloudflareError('subdomain', 'У аккаунта нет поддомена workers.dev: впишите имя для него')
    subdomain = await cf.createSubdomain(input.accountId, input.newSubdomain)
  }
  const url = serverUrl(subdomain)
  progress('subdomain', true)

  progress('upload', false)
  const script = await cf.script(input.accountId)
  if (script.exists && !script.hasHub) {
    throw new CloudflareError('conflict', `Имя ${SCRIPT} занято другим Worker в этом аккаунте. Переименуйте или удалите его в Cloudflare`)
  }
  if (script.exists && !input.rebind) {
    const keys = await serverKeys(url)
    if (!keys || keys.sign !== input.keys.sign || keys.ecdh !== input.keys.ecdh) {
      throw new RebindNeeded('Сервер уже привязан к другому ПК. Привязать его к этому ПК? Телефоны придётся привязать заново')
    }
  }
  // новый Hub создаётся миграцией; обновление кода идёт без неё и сохраняет данные
  const migrations: Json | null = script.exists ? null : { new_tag: 'v1', new_sqlite_classes: ['Hub'] }
  await cf.upload(input.accountId, metadata(input.keys, input.version, { hub: true, migrations }), input.worker)
  progress('upload', true)

  progress('route', false)
  await cf.enableRoute(input.accountId)
  progress('route', true)

  progress('health', false)
  const ready = await waitHealth(url, input.version, input.signal)
  if (ready) progress('health', true)
  return { url, subdomain, ready }
}

/** Опрос /api/health раз в 5 с, до 5 минут. Ответ 500 сразу после миграции бывает и пропускается. */
export async function waitHealth(url: string, version: string, signal?: AbortSignal): Promise<boolean> {
  const until = Date.now() + HEALTH_FOR
  while (Date.now() < until && !signal?.aborted) {
    if ((await serverVersion(url)) === version) return true
    await new Promise((resolve) => setTimeout(resolve, HEALTH_EVERY))
  }
  return false
}

/** Удалить сервер: миграция deleted_classes стирает данные Hub, затем Worker удаляется (раздел 6). */
export async function removeServer(token: string, accountId: string, keys: PcKeys, version: string, worker: Uint8Array): Promise<void> {
  const cf = new Cloudflare(token)
  await cf.verify()
  const script = await cf.script(accountId)
  if (!script.exists) return
  if (script.hasHub) {
    const tag = script.migrationTag ?? 'v1'
    const migrations: Json = { old_tag: tag, new_tag: `${tag}-del`, deleted_classes: ['Hub'] }
    await cf.upload(accountId, metadata(keys, version, { hub: false, migrations }), worker)
  }
  await cf.deleteScript(accountId)
}
