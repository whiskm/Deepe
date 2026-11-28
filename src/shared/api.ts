import type { SectionDef } from './schema'
import type { ShowcaseItem } from './animations'

export type { ShowcaseItem }

export type Presence = 'awake' | 'asleep' | 'hidden'

export interface SettingsBundle {
  sections: SectionDef[]
  values: Record<string, string | number | boolean>
  version: string
}

export interface AppStatus {
  presence: Presence
  hiddenDot: boolean
  version: string
  display: { width: number; height: number }
  busy: boolean
  pilot: boolean
}

export interface MenuStatus {
  presence: Presence
  hiddenDot: boolean
  working: boolean
  name: string
  limitPercent: number | null
  limitWindow: 'day' | 'week' | null
}

export interface HeatmapData {
  requests: { cells: number[][]; costs: number[][]; max: number; days: number }
  /** среднее время на экране по часам суток, мс */
  awake: number[]
}

export interface ChatView {
  meta: ChatSessionMeta | null
  messages: StoredChatMessage[]
  busy: boolean
}

export type PanelView = 'chat' | 'settings' | 'stats'

export interface ChatSessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  count: number
}

export interface StoredChatMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  reasoning?: string
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  tool_call_id?: string
  name?: string
  image?: boolean
  mood?: string
  ts: number
}

export interface ChatEvent {
  type: string
  payload: Record<string, unknown>
}

export interface BalanceInfo {
  ok: boolean
  total?: string
  currency?: string
  available?: boolean
  error?: string
  fetchedAt: number
}

export interface LimitState {
  enabled: boolean
  dayLimit: number | null
  weekLimit: number | null
  spentToday: number
  spentWeek: number
  percentDay: number | null
  percentWeek: number | null
  percent: number | null
  window: 'day' | 'week' | null
  mode: string
  exceeded: boolean
  resetAt: number
  hasPassword: boolean
}

export interface PeriodTotals {
  cost: number
  requests: number
  tokensIn: number
  tokensOut: number
}

export interface SpendEntry {
  ts: number
  model: string
  kind: string
  tokensIn: number
  tokensOut: number
  cacheHit: number
  costUsd: number
  sessionId?: string
  label?: string
}

export interface StatsSummary {
  today: PeriodTotals
  week: PeriodTotals
  month: PeriodTotals
  all: PeriodTotals
  byModel: Array<{ model: string; cost: number; requests: number }>
  recent: SpendEntry[]
  limits: LimitState
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'none'
  | 'error'
  | 'disabled'

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  version?: string
  percent?: number
  message?: string
  checkedAt?: number
}

export interface DeepeApi {
  getSettings(): Promise<SettingsBundle>
  setSetting(key: string, value: string | number | boolean): Promise<SettingsBundle>
  resetSettings(): Promise<SettingsBundle>
  applyPreset(name: string): Promise<SettingsBundle>
  getStatus(): Promise<AppStatus>
  onSettings(cb: (bundle: SettingsBundle) => void): void
  onPresence(cb: (p: Presence) => void): void
  onPanelView(cb: (view: PanelView) => void): void
  onMenuStatus(cb: (s: MenuStatus) => void): void
  onCursor(cb: (p: { dx: number; dy: number; dist: number }) => void): void
  onHover(cb: (over: boolean) => void): void
  onDragDelta(cb: (dx: number) => void): void
  onPopupFocus(cb: () => void): void
  /** awake, sleep, wake, working, success, error, permission, pilot, read, type, search, look-screen и т.д. */
  onMode(cb: (m: string) => void): void
  /** очередь анимаций, которые попросили показать из чата */
  onShowcase(cb: (items: ShowcaseItem[]) => void): void
  onHiddenDot(cb: (hidden: boolean) => void): void
  activity(): void
  wake(): void
  sleep(): void
  hideDot(): void
  showDot(): void
  openPanel(view?: PanelView): void
  closePanel(): void
  dragStart(offsetX: number, offsetY: number): void
  dragEnd(): void
  chibiClick(): void
  quit(): void
  pointLeft(): void
  pointRight(): void
  menuAction(action: string): void
  /** меню подгоняет высоту окна под содержимое */
  menuResize(height: number): void
  openExternal(url: string): void
  chatList(): Promise<ChatSessionMeta[]>
  chatNew(): Promise<ChatSessionMeta>
  chatLoad(id: string): Promise<ChatView>
  chatSend(text: string): Promise<{ ok: boolean; error?: string; local?: boolean }>
  chatStop(): void
  chatDelete(id: string): Promise<void>
  chatCurrent(): Promise<ChatView>
  chatConfirm(id: string, approved: boolean): void
  chatClearAttachment(): void
  /** пользователь печатает в диалоге: персонаж «слушает» */
  typing(active: boolean): void
  chatCaptureScreen(): void
  closePopup(): void
  getBalance(force?: boolean): Promise<BalanceInfo>
  limitsState(): Promise<LimitState>
  limitsSetPassword(password: string, current?: string): Promise<{ ok: boolean; error?: string }>
  limitsReset(password: string): Promise<{ ok: boolean; error?: string; state: LimitState }>
  statsSummary(): Promise<StatsSummary>
  statsDaily(days: number): Promise<Array<{ date: string; cost: number; requests: number }>>
  statsHeatmap(days: number): Promise<HeatmapData>
  statsExport(): Promise<{ ok: boolean; path?: string; rows?: number; error?: string }>
  statsActivity(): Promise<{ awakeMs: number; pilotMs: number; wakeups: number }>
  settingsExport(): Promise<{ ok: boolean; path?: string; error?: string }>
  settingsImport(): Promise<{ ok: boolean; count?: number; bundle?: SettingsBundle; error?: string; canceled?: boolean }>
  hotkeyErrors(): Promise<string[]>
  showItem(path: string): void
  pilotState(): Promise<{ active: boolean }>
  pilotToggle(): void
  onPilot(cb: (state: { active: boolean }) => void): void
  onShield(cb: (state: { active: boolean }) => void): void
  updateState(): Promise<UpdateState>
  updateCheck(): Promise<UpdateState>
  updateDownload(): Promise<void>
  updateInstall(): void
  onUpdate(cb: (state: UpdateState) => void): void
  onLimits(cb: (state: LimitState) => void): void
  onChatEvent(cb: (event: ChatEvent) => void): void
}
