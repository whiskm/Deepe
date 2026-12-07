/**
 * Данные, которые плагин отдаёт окнам views/main и views/pair. Окна импортируют только типы.
 * Объявлены через type: такие объекты подходят под JsonValue хоста без приведения.
 */
import type { DeployStep } from './deploy.ts'

export type DeviceView = {
  id: string
  name: string
  addedAt: number
  lastSeen: number
  online: boolean
}

export type JournalView = {
  ts: number
  kind: string
  detail: string
}

export type RemoteView = {
  version: string
  url: string
  /** адрес задан переменной DEEPE_REMOTE_URL: развёртывания нет */
  manual: boolean
  configured: boolean
  keysError: string
  link: 'off' | 'connecting' | 'online' | 'offline'
  linkText: string
  server: { subdomain: string; accountId: string; deployedAt: number } | null
  serverVersion: string
  outdated: boolean
  tokenSaved: boolean
  passwordSet: boolean
  acceptDevices: boolean
  busy: string | null
  devices: DeviceView[]
  journal: JournalView[]
  serverAudit: JournalView[]
}

export type PendingView = {
  pairingId: string
  name: string
  country: string
  at: number
  misses: number
}

/** Сообщения host.ui.post: состояние, шаг развёртывания, запрос привязки. */
export type ViewMessage =
  | { type: 'state'; state: RemoteView }
  | { type: 'deploy'; step: DeployStep; done: boolean }
  | { type: 'pair'; pending: PendingView | null }

export type Reply = { ok: boolean; error?: string }
