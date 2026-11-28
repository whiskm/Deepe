import { get } from './settings'
import { getApiKey } from './secrets'

export interface BalanceInfo {
  ok: boolean
  total?: string
  currency?: string
  available?: boolean
  error?: string
  fetchedAt: number
}

let cached: BalanceInfo | null = null
let cachedAt = 0
const TTL = 60_000

export async function fetchBalance(force = false): Promise<BalanceInfo> {
  if (!force && cached && Date.now() - cachedAt < TTL) return cached
  const key = getApiKey()
  if (!key) {
    cached = { ok: false, error: 'no-key', fetchedAt: Date.now() }
    cachedAt = Date.now()
    return cached
  }
  const base = String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com').trim().replace(/\/+$/, '')
  const url = base.endsWith('/v1') ? `${base}/user/balance` : `${base}/user/balance`
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    })
    if (!res.ok) {
      cached = { ok: false, error: `HTTP ${res.status}`, fetchedAt: Date.now() }
      cachedAt = Date.now()
      return cached
    }
    const data = (await res.json()) as {
      is_available?: boolean
      balance_infos?: Array<{ currency?: string; total_balance?: string }>
    }
    const info = data.balance_infos?.[0]
    cached = {
      ok: true,
      total: info?.total_balance ?? '0.00',
      currency: info?.currency ?? 'USD',
      available: Boolean(data.is_available),
      fetchedAt: Date.now()
    }
    cachedAt = Date.now()
    return cached
  } catch (err) {
    cached = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      fetchedAt: Date.now()
    }
    cachedAt = Date.now()
    return cached
  }
}

export function cachedBalance(): BalanceInfo | null {
  return cached
}
