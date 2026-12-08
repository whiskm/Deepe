/**
 * HTTP-часть протокола для телефона (docs/REMOTE_PLAN.md, раздел 12): привязка и сессия сервера.
 * Ответы проверяются функциями shared/protocol.ts; ошибка сервера приходит текстом для экрана.
 */
import { sessionBytes, sign } from '../../shared/crypto.ts'
import {
  isChallengeResponse,
  isErrorResponse,
  isPairInfoResponse,
  isPairStartResponse,
  isPairStatusResponse,
  isSessionResponse,
  parseJson,
  type ErrorCode,
  type PairInfoResponse,
  type PairStartRequest,
  type PairStatusResponse
} from '../../shared/protocol.ts'
import type { DeviceKeys } from './store.ts'

const TIMEOUT = 15_000

/** Ошибка запроса: код сервера (или network, если сервер недоступен) и текст для пользователя. */
export class ApiError extends Error {
  readonly code: ErrorCode | 'network' | 'protocol'
  readonly status: number

  constructor(code: ErrorCode | 'network' | 'protocol', message: string, status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT)
    })
  } catch {
    throw new ApiError('network', 'Нет связи с сервером. Проверьте интернет')
  }
  const value = parseJson(await res.text())
  if (res.ok) return value
  if (isErrorResponse(value)) throw new ApiError(value.error, value.message, res.status)
  throw new ApiError('protocol', `Сервер ответил ${res.status}`, res.status)
}

function protocolError(): ApiError {
  return new ApiError('protocol', 'Сервер ответил не по протоколу Deepe')
}

export async function pairInfo(): Promise<PairInfoResponse> {
  const value = await call('GET', '/api/pair/info')
  if (!isPairInfoResponse(value)) throw protocolError()
  return value
}

export async function pairStart(body: PairStartRequest): Promise<string> {
  const value = await call('POST', '/api/pair/start', body)
  if (!isPairStartResponse(value)) throw protocolError()
  return value.pairingId
}

export async function pairStatus(pairingId: string): Promise<PairStatusResponse> {
  const value = await call('GET', `/api/pair/${pairingId}`)
  if (!isPairStatusResponse(value)) throw protocolError()
  return value
}

/** Сессия сервера: вызов, подпись ключом телефона, токен (раздел 7.5). 401: устройство не привязано. */
export async function login(device: DeviceKeys): Promise<string> {
  const challenge = await call('POST', '/api/session/challenge', { id: device.id })
  if (!isChallengeResponse(challenge)) throw protocolError()
  const sig = await sign(device.sign.privateKey, sessionBytes(challenge.challenge, device.id))
  const session = await call('POST', '/api/session', { id: device.id, challenge: challenge.challenge, sig })
  if (!isSessionResponse(session) || session.role !== 'device') throw protocolError()
  return session.token
}
