import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppStatus,
  BalanceInfo,
  ChatEvent,
  ChatSessionMeta,
  ChatView,
  DeepeApi,
  HeatmapData,
  LimitState,
  MenuStatus,
  PanelView,
  ShowcaseItem,
  Presence,
  SettingsBundle,
  StatsSummary,
  UpdateState
} from '../shared/api'

const api: DeepeApi = {
  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<SettingsBundle>,
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value) as Promise<SettingsBundle>,
  resetSettings: () => ipcRenderer.invoke('settings:reset') as Promise<SettingsBundle>,
  applyPreset: (name) => ipcRenderer.invoke('settings:applyPreset', name) as Promise<SettingsBundle>,
  getStatus: () => ipcRenderer.invoke('app:status') as Promise<AppStatus>,
  onSettings: (cb) => {
    ipcRenderer.on('settings:changed', (_e, bundle: SettingsBundle) => cb(bundle))
  },
  onPresence: (cb) => {
    ipcRenderer.on('presence:changed', (_e, p: Presence) => cb(p))
  },
  onPanelView: (cb) => {
    ipcRenderer.on('panel:view', (_e, view: PanelView) => cb(view))
  },
  onMenuStatus: (cb) => {
    ipcRenderer.on('menu:status', (_e, s: MenuStatus) => cb(s))
  },
  onCursor: (cb) => {
    ipcRenderer.on('cursor', (_e, p: { dx: number; dy: number; dist: number }) => cb(p))
  },
  onHover: (cb) => {
    ipcRenderer.on('hover', (_e, over: boolean) => cb(over))
  },
  onDragDelta: (cb) => {
    ipcRenderer.on('drag:delta', (_e, dx: number) => cb(dx))
  },
  onPopupFocus: (cb) => {
    ipcRenderer.on('popup:focus', () => cb())
  },
  onMode: (cb) => {
    ipcRenderer.on('mode', (_e, m: string) => cb(String(m)))
  },
  onShowcase: (cb) => {
    ipcRenderer.on('chibi:showcase', (_e, items: ShowcaseItem[]) => cb(Array.isArray(items) ? items : []))
  },
  onHiddenDot: (cb) => {
    ipcRenderer.on('hidden', (_e, hidden: boolean) => cb(hidden))
  },
  activity: () => ipcRenderer.send('presence:activity'),
  wake: () => ipcRenderer.send('presence:wake'),
  sleep: () => ipcRenderer.send('presence:sleep'),
  hideDot: () => ipcRenderer.send('presence:hideDot'),
  showDot: () => ipcRenderer.send('presence:showDot'),
  openPanel: (view?: PanelView) => ipcRenderer.send('panel:open', view ?? 'chat'),
  closePanel: () => ipcRenderer.send('panel:close'),
  dragStart: (offsetX, offsetY) => ipcRenderer.send('window:dragStart', offsetX, offsetY),
  dragEnd: () => ipcRenderer.send('window:dragEnd'),
  chibiClick: () => ipcRenderer.send('chibi:click'),
  quit: () => ipcRenderer.send('app:quit'),
  pointLeft: () => ipcRenderer.send('point:left'),
  pointRight: () => ipcRenderer.send('point:right'),
  menuAction: (action) => ipcRenderer.send('menu:action', action),
  menuResize: (height) => ipcRenderer.send('menu:resize', height),
  openExternal: (url) => ipcRenderer.send('shell:openExternal', url),
  chatList: () => ipcRenderer.invoke('chat:list') as Promise<ChatSessionMeta[]>,
  chatNew: () => ipcRenderer.invoke('chat:new') as Promise<ChatSessionMeta>,
  chatLoad: (id) => ipcRenderer.invoke('chat:load', id) as Promise<ChatView>,
  chatSend: (text) => ipcRenderer.invoke('chat:send', text) as Promise<{ ok: boolean; error?: string; local?: boolean }>,
  chatStop: () => ipcRenderer.send('chat:stop'),
  chatDelete: (id) => ipcRenderer.invoke('chat:delete', id) as Promise<void>,
  chatCurrent: () => ipcRenderer.invoke('chat:current') as Promise<ChatView>,
  chatClearAttachment: () => ipcRenderer.send('chat:clearAttachment'),
  typing: (active) => ipcRenderer.send('chat:typing', Boolean(active)),
  chatCaptureScreen: () => ipcRenderer.send('chat:captureScreen'),
  closePopup: () => ipcRenderer.send('popup:close'),
  chatConfirm: (id, approved) => ipcRenderer.send('chat:confirm', id, approved),
  getBalance: (force) => ipcRenderer.invoke('balance:get', Boolean(force)) as Promise<BalanceInfo>,
  limitsState: () => ipcRenderer.invoke('limits:state') as Promise<LimitState>,
  limitsSetPassword: (password, current) =>
    ipcRenderer.invoke('limits:setPassword', password, current) as Promise<{ ok: boolean; error?: string }>,
  limitsReset: (password) =>
    ipcRenderer.invoke('limits:reset', password) as Promise<{ ok: boolean; error?: string; state: LimitState }>,
  statsSummary: () => ipcRenderer.invoke('stats:summary') as Promise<StatsSummary>,
  statsDaily: (days) =>
    ipcRenderer.invoke('stats:daily', days) as Promise<Array<{ date: string; cost: number; requests: number }>>,
  statsHeatmap: (days) => ipcRenderer.invoke('stats:heatmap', days) as Promise<HeatmapData>,
  statsExport: () =>
    ipcRenderer.invoke('stats:export') as Promise<{ ok: boolean; path?: string; rows?: number; error?: string }>,
  statsActivity: () =>
    ipcRenderer.invoke('stats:activity') as Promise<{ awakeMs: number; pilotMs: number; wakeups: number }>,
  settingsExport: () => ipcRenderer.invoke('settings:export') as Promise<{ ok: boolean; path?: string; error?: string }>,
  settingsImport: () =>
    ipcRenderer.invoke('settings:import') as Promise<{
      ok: boolean
      count?: number
      bundle?: SettingsBundle
      error?: string
      canceled?: boolean
    }>,
  hotkeyErrors: () => ipcRenderer.invoke('settings:hotkeyErrors') as Promise<string[]>,
  showItem: (path) => ipcRenderer.send('shell:showItem', path),
  pilotState: () => ipcRenderer.invoke('pilot:state') as Promise<{ active: boolean }>,
  pilotToggle: () => ipcRenderer.send('pilot:toggle'),
  onPilot: (cb) => {
    ipcRenderer.on('pilot:state', (_e, state: { active: boolean }) => cb(state))
  },
  onShield: (cb) => {
    ipcRenderer.on('shield:state', (_e, state: { active: boolean }) => cb(state))
  },
  updateState: () => ipcRenderer.invoke('update:state') as Promise<UpdateState>,
  updateCheck: () => ipcRenderer.invoke('update:check') as Promise<UpdateState>,
  updateDownload: () => ipcRenderer.invoke('update:download') as Promise<void>,
  updateInstall: () => ipcRenderer.send('update:install'),
  onUpdate: (cb) => {
    ipcRenderer.on('update:state', (_e, state: UpdateState) => cb(state))
  },
  onLimits: (cb) => {
    ipcRenderer.on('limits:changed', (_e, state: LimitState) => cb(state))
  },
  onChatEvent: (cb) => {
    ipcRenderer.on('chat:event', (_e, event: ChatEvent) => cb(event))
  }
}

contextBridge.exposeInMainWorld('deepe', api)
