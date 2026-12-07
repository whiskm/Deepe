import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppStatus,
  BalanceInfo,
  ChatEvent,
  ChibiMenuEntry,
  ChatSessionMeta,
  ChatView,
  DeepeApi,
  HeatmapData,
  LimitState,
  PanelView,
  PluginOpResult,
  PluginsView,
  ShowcaseItem,
  Presence,
  WalkState,
  SettingChangeInfo,
  SettingsBundle,
  StatsSummary,
  UpdateState
} from '../shared/api'
import type { ImmerseOp, ImmersionConfig, ImmersionStatus, ModelInfo, ProfileResult } from '../shared/immersion'
import type { PluginUiView } from '../shared/plugins'
import type { JsonValue } from '../shared/plugin-api'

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
  onPluginAnim: (cb) => {
    ipcRenderer.on('chibi:plugin-anim', (_e, msg: { add?: Array<{ name: string; css: string }>; remove?: string[] }) => cb(msg ?? {}))
  },
  onWalk: (cb) => {
    ipcRenderer.on('chibi:walk', (_e, state: WalkState) => cb(state))
  },
  onImmerse: (cb) => {
    ipcRenderer.on('chibi:immerse', (_e, op: ImmerseOp) => {
      if (op && typeof op === 'object') cb(op)
    })
  },
  walkSpeed: (velocity, supported, stopped) => ipcRenderer.send('chibi:walk-speed', Number(velocity) || 0, !!supported, stopped === true),
  onPanelSection: (cb) => {
    ipcRenderer.on('panel:section', (_e, id: string) => cb(String(id)))
  },
  activity: () => ipcRenderer.send('presence:activity'),
  wake: () => ipcRenderer.send('presence:wake'),
  sleep: () => ipcRenderer.send('presence:sleep'),
  openPanel: (view?: PanelView) => ipcRenderer.send('panel:open', view ?? 'chat'),
  openSettings: (section) => ipcRenderer.send('panel:settings', String(section)),
  closePanel: () => ipcRenderer.send('panel:close'),
  dragStart: (offsetX, offsetY) => ipcRenderer.send('window:dragStart', offsetX, offsetY),
  dragMove: () => ipcRenderer.send('window:dragMove'),
  dragEnd: () => ipcRenderer.send('window:dragEnd'),
  chibiClick: () => ipcRenderer.send('chibi:click'),
  chibiMenu: () => ipcRenderer.send('chibi:menu'),
  onMenuItems: (cb) => {
    ipcRenderer.on('menu:items', (_e, items: ChibiMenuEntry[]) => cb(Array.isArray(items) ? items : []))
  },
  menuReady: (width, height) => ipcRenderer.send('menu:ready', Number(width) || 0, Number(height) || 0),
  menuPick: (id) => ipcRenderer.send('menu:pick', String(id)),
  menuClose: () => ipcRenderer.send('menu:close'),
  quit: () => ipcRenderer.send('app:quit'),
  openExternal: (url) => ipcRenderer.send('shell:openExternal', url),
  copyText: (text) => ipcRenderer.send('clipboard:write', String(text)),
  chatList: () => ipcRenderer.invoke('chat:list') as Promise<ChatSessionMeta[]>,
  chatNew: () => ipcRenderer.invoke('chat:new') as Promise<ChatSessionMeta>,
  chatLoad: (id) => ipcRenderer.invoke('chat:load', id) as Promise<ChatView>,
  chatSend: (text) => ipcRenderer.invoke('chat:send', text) as Promise<{ ok: boolean; error?: string; local?: boolean }>,
  chatStop: () => ipcRenderer.send('chat:stop'),
  chatDelete: (id) => ipcRenderer.invoke('chat:delete', id) as Promise<void>,
  chatCurrent: () => ipcRenderer.invoke('chat:current') as Promise<ChatView>,
  chatSaveFile: (id) =>
    ipcRenderer.invoke('chat:saveFile', id) as Promise<{ ok: boolean; canceled?: boolean; error?: string }>,
  chatShowFile: (id) => ipcRenderer.invoke('chat:showFile', id) as Promise<{ ok: boolean; error?: string }>,
  chatExport: (id) =>
    ipcRenderer.invoke('chat:export', id) as Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>,
  chatClearAttachment: () => ipcRenderer.send('chat:clearAttachment'),
  chatPickFiles: () => ipcRenderer.send('chat:pickFiles'),
  chatAttachPaths: (paths) => ipcRenderer.send('chat:attachPaths', paths),
  chatPasteImage: () => ipcRenderer.send('chat:pasteImage'),
  chatRemoveAttachment: (index) => ipcRenderer.send('chat:removeAttachment', index),
  pathForFile: (file) => webUtils.getPathForFile(file),
  chibiDropFiles: (paths) => ipcRenderer.send('chibi:dropFiles', paths),
  typing: (active) => ipcRenderer.send('chat:typing', Boolean(active)),
  chatCaptureScreen: () => ipcRenderer.send('chat:captureScreen'),
  closePopup: () => ipcRenderer.send('popup:close'),
  switchChatWindow: (to) => ipcRenderer.send('chat:window', to === 'popup' ? 'popup' : 'panel'),
  chatConfirm: (id, approved, choice) => ipcRenderer.send('chat:confirm', id, approved, choice),
  settingsChanges: () => ipcRenderer.invoke('selfsettings:list') as Promise<SettingChangeInfo[]>,
  revertSettings: (target) => ipcRenderer.invoke('selfsettings:revert', target) as Promise<string>,
  onSettingsChanges: (cb) => {
    ipcRenderer.on('selfsettings:changed', (_e, changes: SettingChangeInfo[]) => cb(Array.isArray(changes) ? changes : []))
  },
  getBalance: (force) => ipcRenderer.invoke('balance:get', Boolean(force)) as Promise<BalanceInfo>,
  limitsState: () => ipcRenderer.invoke('limits:state') as Promise<LimitState>,
  limitsSetPassword: (password, current) =>
    ipcRenderer.invoke('limits:setPassword', password, current) as Promise<{ ok: boolean; error?: string }>,
  limitsReset: (password, what) =>
    ipcRenderer.invoke('limits:reset', password, what ?? 'all') as Promise<{ ok: boolean; error?: string; state: LimitState }>,
  limitsUnlock: (password) =>
    ipcRenderer.invoke('limits:unlock', password) as Promise<{ ok: boolean; error?: string; state: LimitState }>,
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
  },
  immersionGet: () => ipcRenderer.invoke('immersion:get') as Promise<ImmersionConfig>,
  immersionToggle: (enabled) => ipcRenderer.invoke('immersion:toggle', Boolean(enabled)) as Promise<ImmersionConfig>,
  immersionProfile: (op) => ipcRenderer.invoke('immersion:profile', op) as Promise<ProfileResult>,
  immersionLimits: (limits) => ipcRenderer.invoke('immersion:limits', limits) as Promise<ImmersionConfig>,
  immersionProfileUsage: (id) => ipcRenderer.invoke('immersion:profileUsage', String(id)) as Promise<number>,
  immersionChatProfile: (sessionId) => ipcRenderer.invoke('immersion:chatProfile', sessionId ?? '') as Promise<string>,
  immersionSetChatProfile: (sessionId, profileId) =>
    ipcRenderer.invoke('immersion:setChatProfile', String(sessionId), String(profileId)) as Promise<{ ok: boolean; profileId: string }>,
  onImmersionChatProfile: (cb) => {
    ipcRenderer.on('immersion:chatProfile', (_e, change: { sessionId: string; profileId: string }) => cb(change))
  },
  immersionModels: (force) => ipcRenderer.invoke('immersion:models', Boolean(force)) as Promise<ModelInfo[]>,
  immersionStatus: () => ipcRenderer.invoke('immersion:status') as Promise<ImmersionStatus | null>,
  immersionPlain: () => ipcRenderer.invoke('immersion:plain') as Promise<{ ok: boolean; error?: string }>,
  onImmersion: (cb) => {
    ipcRenderer.on('immersion:changed', (_e, config: ImmersionConfig) => cb(config))
  },
  pluginsList: () => ipcRenderer.invoke('plugins:list') as Promise<PluginsView>,
  pluginsUi: () => ipcRenderer.invoke('plugins:ui') as Promise<PluginUiView>,
  pluginsUiCall: (pluginId: string, controlId: string, op: 'set' | 'run', value?: string | number | boolean) =>
    ipcRenderer.invoke('plugins:ui-call', String(pluginId), String(controlId), op, value) as Promise<{ ok: boolean; error?: string; value?: string | number | boolean }>,
  pluginsMenuRun: (pluginId: string, id: string) =>
    ipcRenderer.invoke('plugins:menu-run', String(pluginId), String(id)) as Promise<{ ok: boolean; error?: string; value?: string }>,
  onPluginsUiChanged: (cb: () => void) => {
    ipcRenderer.on('plugins:ui-changed', () => cb())
  },
  pluginsInstall: (id) => ipcRenderer.invoke('plugins:install', String(id)) as Promise<PluginOpResult>,
  pluginsInstallFile: () => ipcRenderer.invoke('plugins:installFile') as Promise<PluginOpResult>,
  pluginsUpdate: (id) => ipcRenderer.invoke('plugins:update', String(id)) as Promise<PluginOpResult>,
  pluginsUninstall: (id, keepData) =>
    ipcRenderer.invoke('plugins:uninstall', String(id), Boolean(keepData)) as Promise<PluginOpResult>,
  pluginsSetEnabled: (id, enabled) =>
    ipcRenderer.invoke('plugins:setEnabled', String(id), Boolean(enabled)) as Promise<PluginOpResult>,
  pluginsSetSetting: (id, key, value) =>
    ipcRenderer.invoke('plugins:setSetting', String(id), String(key), value) as Promise<PluginOpResult>,
  pluginsResetSettings: (id) => ipcRenderer.invoke('plugins:resetSettings', String(id)) as Promise<PluginOpResult>,
  pluginsOpenFolder: (id) => ipcRenderer.send('plugins:openFolder', String(id)),
  pluginsRefresh: () => ipcRenderer.invoke('plugins:refresh') as Promise<PluginsView>,
  onPluginsChanged: (cb) => {
    ipcRenderer.on('plugins:changed', (_e, view: PluginsView) => cb(view))
  },
  pluginsInstallStaged: (token, grants) =>
    ipcRenderer.invoke('plugins:installStaged', String(token), Array.isArray(grants) ? grants.map(String) : []) as Promise<PluginOpResult>,
  pluginsDiscardStaged: (token) => ipcRenderer.invoke('plugins:discardStaged', String(token)) as Promise<PluginsView>,
  pluginsSetPermission: (id, permission, granted) =>
    ipcRenderer.invoke('plugins:setPermission', String(id), String(permission), Boolean(granted)) as Promise<PluginOpResult>,
  pluginsViewCall: (pluginId, viewId, method, data) =>
    ipcRenderer.invoke('plugins:view-call', String(pluginId), String(viewId), String(method), data) as Promise<{ ok: boolean; error?: string; data?: JsonValue }>,
  onPluginsViewMessage: (cb) => {
    ipcRenderer.on('plugins:view-message', (_e, msg: { pluginId: string; view: string | null; message: JsonValue }) => cb(msg))
  }
}

contextBridge.exposeInMainWorld('deepe', api)
