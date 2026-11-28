import type { SectionDef } from './schema'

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
  name?: string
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

export interface DeepeApi {
  getSettings(): Promise<SettingsBundle>
  setSetting(key: string, value: string | number | boolean): Promise<SettingsBundle>
  resetSettings(): Promise<SettingsBundle>
  getStatus(): Promise<AppStatus>
  onSettings(cb: (bundle: SettingsBundle) => void): void
  onPresence(cb: (p: Presence) => void): void
  onPanelView(cb: (view: PanelView) => void): void
  onMenuStatus(cb: (s: { presence: Presence; hiddenDot: boolean; working: boolean }) => void): void
  onCursor(cb: (p: { dx: number; dy: number; dist: number }) => void): void
  onMode(cb: (m: 'awake' | 'sleep' | 'wake' | 'working') => void): void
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
  openExternal(url: string): void
  setWorking(working: boolean): void
  setInteractive(interactive: boolean): void
  chatList(): Promise<ChatSessionMeta[]>
  chatNew(): Promise<ChatSessionMeta>
  chatLoad(id: string): Promise<{ meta: ChatSessionMeta | null; messages: StoredChatMessage[] }>
  chatSend(text: string): Promise<{ ok: boolean; error?: string }>
  chatStop(): void
  chatDelete(id: string): Promise<void>
  chatConfirm(id: string, approved: boolean): void
  getBalance(force?: boolean): Promise<BalanceInfo>
  onChatEvent(cb: (event: ChatEvent) => void): void
}
