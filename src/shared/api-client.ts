import type { VoiceSettings, VoiceStatus, VoiceTestResult } from './voice'
/**
 * Клиент `window.deepe`: какой метод в какой канал главного процесса идёт.
 *
 * Один список на все окна. На ПК транспорт это `ipcRenderer` (src/preload/index.ts). В браузере
 * телефона транспорт пересылает те же вызовы на ПК по каналу плагина «Удалённое подключение»
 * (src/renderer/web-bridge). Модуль без импортов Electron: его собирает и preload, и сайт.
 */
import type {
  AllSettingsImportResult,
  AppStatus,
  BalanceInfo,
  ChatEvent,
  ChatProject,
  ChibiMenuEntry,
  ChatSessionMeta,
  ChatFolder,
  ChatFolderResult,
  ChatView,
  DeepeApi,
  EconomyStats,
  HeatmapData,
  LimitState,
  PanelView,
  PilotStatus,
  PluginOpResult,
  PluginsView,
  RestoreChangesResult,
  SandboxTransferCard,
  SandboxTransferResolved,
  SandboxTransferRollbackResult,
  SandboxTransferState,
  ShowcaseItem,
  Presence,
  WalkState,
  SettingChangeInfo,
  SettingsBundle,
  StatsSummary,
  UpdateState
} from './api'
import type { ImmerseOp, ImmersionConfig, ImmersionStatus, ModelInfo, ProfileResult, RoleResult } from './immersion'
import type { PluginUiView } from './plugins'
import type { ClickCounterState, ClicksCatalog } from './clicks'
import type { ScheduleResult, ScheduleTask } from './schedule'
import type { McpConfigSource, McpImportItem, McpImportResult, McpOpResult, McpView } from './mcp'
import type { ExtendedReply, ExtendedState } from './extended'
import type { JsonValue } from './plugin-api'
import type { TourMark, WelcomeKeyResult, WelcomeView } from './welcome'

/** Как вызовы доходят до главного процесса. Слушатель получает аргументы события без самого события. */
export interface ApiTransport {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on<A extends unknown[]>(channel: string, listener: (...args: A) => void): void
  /** путь файла с диска для перетаскивания; вне Electron пустая строка */
  pathForFile(file: File): string
}

export function createDeepeApi(t: ApiTransport): DeepeApi {
  return {
    voiceStatus: () => t.invoke('voice:status') as Promise<VoiceStatus>,
    voiceManage: action => t.invoke('voice:manage', action) as Promise<void>,
    voiceBegin: () => t.invoke('voice:begin') as Promise<VoiceSettings | null>,
    voiceListening: level => t.send('voice:listening', level),
    voiceTranscribe: wav => t.invoke('voice:transcribe', wav) as Promise<string>,
    voiceTest: wav => t.invoke('voice:test', wav) as Promise<VoiceTestResult>,
    voiceCancel: () => t.send('voice:cancel'),
    onVoiceStatus: cb => t.on('voice:statusChanged', cb),
    onVoiceToggle: cb => t.on('voice:toggle', cb),
    onVoiceCancel: cb => t.on('voice:cancelled', cb),
    onVoicePhase: cb => t.on('voice:active', cb),
    getSettings: () => t.invoke('settings:get') as Promise<SettingsBundle>,
    setSetting: (key, value) => t.invoke('settings:set', key, value) as Promise<SettingsBundle>,
    resetSettings: () => t.invoke('settings:reset') as Promise<SettingsBundle>,
    applyPreset: (name) => t.invoke('settings:applyPreset', name) as Promise<SettingsBundle>,
    getStatus: () => t.invoke('app:status') as Promise<AppStatus>,
    onSettings: (cb) => {
      t.on('settings:changed', (bundle: SettingsBundle) => cb(bundle))
    },
    onPresence: (cb) => {
      t.on('presence:changed', (p: Presence) => cb(p))
    },
    onPanelView: (cb) => {
      t.on('panel:view', (view: PanelView) => cb(view))
    },
    onCursor: (cb) => {
      t.on('cursor', (p: { dx: number; dy: number; dist: number }) => cb(p))
    },
    onHover: (cb) => {
      t.on('hover', (over: boolean) => cb(over))
    },
    onDragDelta: (cb) => {
      t.on('drag:delta', (dx: number) => cb(dx))
    },
    onPopupFocus: (cb) => {
      t.on('popup:focus', () => cb())
    },
    onMode: (cb) => {
      t.on('mode', (m: string) => cb(String(m)))
    },
    onShowcase: (cb) => {
      t.on('chibi:showcase', (items: ShowcaseItem[]) => cb(Array.isArray(items) ? items : []))
    },
    onPluginAnim: (cb) => {
      t.on('chibi:plugin-anim', (msg: { add?: Array<{ name: string; css: string }>; remove?: string[] }) => cb(msg ?? {}))
    },
    onWalk: (cb) => {
      t.on('chibi:walk', (state: WalkState) => cb(state))
    },
    onChibiBadge: (cb) => {
      t.on('chibi:badge', (text: string) => cb(typeof text === 'string' ? text : ''))
    },
    onImmerse: (cb) => {
      t.on('chibi:immerse', (op: ImmerseOp) => {
        if (op && typeof op === 'object') cb(op)
      })
    },
    walkSpeed: (velocity, supported, stopped) => t.send('chibi:walk-speed', Number(velocity) || 0, !!supported, stopped === true),
    onPanelSection: (cb) => {
      t.on('panel:section', (id: string) => cb(String(id)))
    },
    activity: () => t.send('presence:activity'),
    wake: () => t.send('presence:wake'),
    sleep: () => t.send('presence:sleep'),
    openPanel: (view?: PanelView) => t.send('panel:open', view ?? 'chat'),
    openSettings: (section) => t.send('panel:settings', String(section)),
    closePanel: () => t.send('panel:close'),
    dragStart: (offsetX, offsetY) => t.send('window:dragStart', offsetX, offsetY),
    dragMove: () => t.send('window:dragMove'),
    dragEnd: () => t.send('window:dragEnd'),
    chibiClick: (mods) => t.send('chibi:click', mods && typeof mods === 'object' ? { ctrl: !!mods.ctrl, alt: !!mods.alt, shift: !!mods.shift } : undefined),
    onClickCounter: (cb) => {
      t.on('clicks:counter', (state: unknown) => {
        if (state && typeof state === 'object') cb(state as ClickCounterState)
        else cb(null)
      })
    },
    clicksCatalog: () => t.invoke('clicks:catalog') as Promise<ClicksCatalog>,
    chibiMenu: () => t.send('chibi:menu'),
    onMenuItems: (cb) => {
      t.on('menu:items', (items: ChibiMenuEntry[]) => cb(Array.isArray(items) ? items : []))
    },
    menuReady: (width, height) => t.send('menu:ready', Number(width) || 0, Number(height) || 0),
    menuPick: (id) => t.send('menu:pick', String(id)),
    menuClose: () => t.send('menu:close'),
    quit: () => t.send('app:quit'),
    openExternal: (url) => t.send('shell:openExternal', url),
    copyText: (text) => t.send('clipboard:write', String(text)),
    chatList: () => t.invoke('chat:list') as Promise<ChatSessionMeta[]>,
    chatNew: (folderId) =>
      (folderId === undefined ? t.invoke('chat:new') : t.invoke('chat:new', folderId)) as Promise<ChatSessionMeta>,
    chatLoad: (id) => t.invoke('chat:load', id) as Promise<ChatView>,
    chatSend: (text, voice) => t.invoke('chat:send', text, voice === true) as Promise<{ ok: boolean; error?: string; local?: boolean; quiet?: boolean }>,
    chatStop: () => t.send('chat:stop'),
    chatDelete: (id) => t.invoke('chat:delete', id) as Promise<void>,
    chatRename: (id, title) => t.invoke('chat:rename', id, title) as Promise<ChatSessionMeta | null>,
    chatFolders: () => t.invoke('chat:folders') as Promise<ChatFolder[]>,
    chatFolderCreate: (name, parentId) => t.invoke('chat:folderCreate', name, parentId ?? null) as Promise<ChatFolderResult>,
    chatFolderRename: (id, name) => t.invoke('chat:folderRename', id, name) as Promise<ChatFolderResult>,
    chatFolderDelete: (id, deleteChats) => t.invoke('chat:folderDelete', id, deleteChats === true) as Promise<ChatFolderResult>,
    chatFolderCollapse: (id, collapsed) => t.invoke('chat:folderCollapse', id, collapsed) as Promise<void>,
    chatMove: (id, folderId) => t.invoke('chat:move', id, folderId ?? null) as Promise<ChatFolderResult>,
    chatCurrent: () => t.invoke('chat:current') as Promise<ChatView>,
    chatSaveFile: (id) =>
      t.invoke('chat:saveFile', id) as Promise<{ ok: boolean; canceled?: boolean; error?: string }>,
    chatShowFile: (id) => t.invoke('chat:showFile', id) as Promise<{ ok: boolean; error?: string }>,
    chatRestoreChanges: (checkpoint) => t.invoke('chat:restoreChanges', checkpoint) as Promise<RestoreChangesResult>,
    sandboxTransferAnswer: (planId, digest, approved) => t.send('sandbox:transferAnswer', String(planId), String(digest), approved === true),
    sandboxTransferRollback: (id) => t.invoke('sandbox:transferRollback', String(id)) as Promise<SandboxTransferRollbackResult>,
    sandboxTransferStates: (ids) => t.invoke('sandbox:transferStates', (Array.isArray(ids) ? ids : []).map(String)) as Promise<Record<string, SandboxTransferState | null>>,
    sandboxTransferPending: () => t.invoke('sandbox:transferPending') as Promise<SandboxTransferCard[]>,
    onSandboxTransfer: (cb) => {
      t.on('sandbox:transfer', (card: SandboxTransferCard) => cb(card))
    },
    onSandboxTransferResolved: (cb) => {
      t.on('sandbox:transferResolved', (r: SandboxTransferResolved) => cb(r))
    },
    chatProject: (op) =>
      t.invoke('chat:project', op) as Promise<{ ok: boolean; canceled?: boolean; project: ChatProject | null; error?: string }>,
    chatExport: (id) =>
      t.invoke('chat:export', id) as Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>,
    chatClearAttachment: () => t.send('chat:clearAttachment'),
    chatPickFiles: () => t.send('chat:pickFiles'),
    chatAttachPaths: (paths) => t.send('chat:attachPaths', paths),
    chatPasteImage: () => t.send('chat:pasteImage'),
    chatRemoveAttachment: (index) => t.send('chat:removeAttachment', index),
    pathForFile: (file) => t.pathForFile(file),
    chibiDropFiles: (paths) => t.send('chibi:dropFiles', paths),
    welcomeGet: () => t.invoke('welcome:get') as Promise<WelcomeView | null>,
    welcomeKey: (key) => t.invoke('welcome:key', String(key)) as Promise<WelcomeKeyResult>,
    welcomeName: (name) => t.invoke('welcome:name', String(name)) as Promise<boolean>,
    welcomeFinish: (tour) => t.send('welcome:finish', tour),
    welcomeSize: (height) => t.send('welcome:size', Number(height) || 0),
    welcomeTour: (op) => t.send('welcome:tour', op),
    welcomeOpen: (mode) => t.send('welcome:open', mode),
    welcomeEvent: (event) => t.send('welcome:event', event),
    onWelcomeView: (cb) => {
      t.on('welcome:view', (view: WelcomeView | null) => cb(view ?? null))
    },
    onTourMark: (cb) => {
      t.on('tour:mark', (mark: TourMark | null) => cb(mark && typeof mark === 'object' && typeof mark.target === 'string' ? mark : null))
    },
    typing: (active) => t.send('chat:typing', Boolean(active)),
    chatCaptureScreen: () => t.send('chat:captureScreen'),
    closePopup: () => t.send('popup:close'),
    closeMini: () => t.send('mini:close'),
    expandMini: () => t.send('mini:expand'),
    miniResize: (height) => t.send('mini:size', Math.round(Number(height) || 0)),
    onMiniOpen: (cb) => {
      t.on('mini:open', () => cb())
    },
    onMiniSide: (cb) => {
      t.on('mini:side', (side: unknown) => cb(side === 'below' ? 'below' : side === 'beside' ? 'beside' : 'above'))
    },
    switchChatWindow: (to) => t.send('chat:window', to === 'popup' ? 'popup' : 'panel'),
    switchPanelShell: (shell, view, section) => t.send('panel:shell', shell === 'app' ? 'app' : 'float', view, section ?? null),
    wallpaperPick: () =>
      t.invoke('ui:wallpaperPick') as Promise<{ ok: boolean; canceled?: boolean; error?: string; bundle?: SettingsBundle }>,
    chatConfirm: (id, approved, choice) => t.send('chat:confirm', id, approved, choice),
    settingsChanges: () => t.invoke('selfsettings:list') as Promise<SettingChangeInfo[]>,
    revertSettings: (target) => t.invoke('selfsettings:revert', target) as Promise<string>,
    onSettingsChanges: (cb) => {
      t.on('selfsettings:changed', (changes: SettingChangeInfo[]) => cb(Array.isArray(changes) ? changes : []))
    },
    getBalance: (force) => t.invoke('balance:get', Boolean(force)) as Promise<BalanceInfo>,
    limitsState: () => t.invoke('limits:state') as Promise<LimitState>,
    limitsSetPassword: (password, current) =>
      t.invoke('limits:setPassword', password, current) as Promise<{ ok: boolean; error?: string }>,
    limitsReset: (password, what) =>
      t.invoke('limits:reset', password, what ?? 'all') as Promise<{ ok: boolean; error?: string; state: LimitState }>,
    limitsUnlock: (password) =>
      t.invoke('limits:unlock', password) as Promise<{ ok: boolean; error?: string; state: LimitState }>,
    statsSummary: () => t.invoke('stats:summary') as Promise<StatsSummary>,
    statsDaily: (days) =>
      t.invoke('stats:daily', days) as Promise<Array<{ date: string; cost: number; requests: number }>>,
    statsHeatmap: (days) => t.invoke('stats:heatmap', days) as Promise<HeatmapData>,
    statsExport: () =>
      t.invoke('stats:export') as Promise<{ ok: boolean; path?: string; rows?: number; error?: string }>,
    statsActivity: () =>
      t.invoke('stats:activity') as Promise<{ awakeMs: number; pilotMs: number; wakeups: number }>,
    economyStats: () => t.invoke('economy:stats') as Promise<EconomyStats>,
    economyReset: () => t.invoke('economy:reset') as Promise<EconomyStats>,
    settingsExport: () => t.invoke('settings:export') as Promise<{ ok: boolean; path?: string; error?: string }>,
    settingsImport: () =>
      t.invoke('settings:import') as Promise<{
        ok: boolean
        count?: number
        skipped?: number
        bundle?: SettingsBundle
        error?: string
        canceled?: boolean
      }>,
    settingsExportAll: () => t.invoke('settings:exportAll') as Promise<{ ok: boolean; path?: string; error?: string }>,
    settingsImportAll: () => t.invoke('settings:importAll') as Promise<AllSettingsImportResult>,
    hotkeyErrors: () => t.invoke('settings:hotkeyErrors') as Promise<string[]>,
    showItem: (path) => t.send('shell:showItem', path),
    pilotState: () => t.invoke('pilot:state') as Promise<PilotStatus>,
    pilotToggle: () => t.send('pilot:toggle'),
    onPilot: (cb) => {
      t.on('pilot:state', (state: PilotStatus) => cb(state))
    },
    onShield: (cb) => {
      t.on('shield:state', (state: { active: boolean }) => cb(state))
    },
    updateState: () => t.invoke('update:state') as Promise<UpdateState>,
    updateCheck: () => t.invoke('update:check') as Promise<UpdateState>,
    updateDownload: () => t.invoke('update:download') as Promise<void>,
    updateInstall: () => t.send('update:install'),
    onUpdate: (cb) => {
      t.on('update:state', (state: UpdateState) => cb(state))
    },
    onLimits: (cb) => {
      t.on('limits:changed', (state: LimitState) => cb(state))
    },
    onChatEvent: (cb) => {
      t.on('chat:event', (event: ChatEvent) => cb(event))
    },
    immersionGet: () => t.invoke('immersion:get') as Promise<ImmersionConfig>,
    immersionToggle: (enabled) => t.invoke('immersion:toggle', Boolean(enabled)) as Promise<ImmersionConfig>,
    immersionProfile: (op) => t.invoke('immersion:profile', op) as Promise<ProfileResult>,
    immersionRole: (op) => t.invoke('immersion:role', op) as Promise<RoleResult>,
    immersionLimits: (limits) => t.invoke('immersion:limits', limits) as Promise<ImmersionConfig>,
    immersionProfileUsage: (id) => t.invoke('immersion:profileUsage', String(id)) as Promise<number>,
    immersionChatProfile: (sessionId) => t.invoke('immersion:chatProfile', sessionId ?? '') as Promise<string>,
    immersionSetChatProfile: (sessionId, profileId) =>
      t.invoke('immersion:setChatProfile', String(sessionId), String(profileId)) as Promise<{ ok: boolean; profileId: string }>,
    onImmersionChatProfile: (cb) => {
      t.on('immersion:chatProfile', (change: { sessionId: string; profileId: string }) => cb(change))
    },
    immersionModels: (force) => t.invoke('immersion:models', Boolean(force)) as Promise<ModelInfo[]>,
    immersionStatus: () => t.invoke('immersion:status') as Promise<ImmersionStatus | null>,
    immersionPlain: () => t.invoke('immersion:plain') as Promise<{ ok: boolean; error?: string }>,
    onImmersion: (cb) => {
      t.on('immersion:changed', (config: ImmersionConfig) => cb(config))
    },
    extendedState: (sessionId) => t.invoke('extended:state', sessionId ?? '') as Promise<ExtendedState>,
    extendedOp: (sessionId, op) => t.invoke('extended:op', String(sessionId), op) as Promise<ExtendedReply>,
    extendedTemplate: (sessionId, op) => t.invoke('extended:template', String(sessionId), op) as Promise<ExtendedReply>,
    extendedPinMessage: (sessionId, ts) => t.invoke('extended:pinMessage', String(sessionId), Number(ts)) as Promise<ExtendedReply>,
    extendedPinFiles: (sessionId) => t.invoke('extended:pinFiles', String(sessionId)) as Promise<ExtendedReply | null>,
    extendedPinPaths: (sessionId, paths) => t.invoke('extended:pinPaths', String(sessionId), paths) as Promise<ExtendedReply>,
    extendedPinImage: (sessionId, pinId) => t.invoke('extended:pinImage', String(sessionId), String(pinId)) as Promise<string | null>,
    extendedNewChat: (templateId, folderId) =>
      (folderId === undefined
        ? t.invoke('extended:newChat', String(templateId ?? ''))
        : t.invoke('extended:newChat', String(templateId ?? ''), folderId)) as Promise<ChatSessionMeta>,
    extendedPopupPin: (pinned) => t.invoke('extended:popupPin', Boolean(pinned)) as Promise<boolean>,
    onExtendedChanged: (cb) => {
      t.on('extended:changed', (change: { sessionId: string }) => cb(change))
    },
    onExtendedPopupPin: (cb) => {
      t.on('extended:popupPin', (pinned: boolean) => cb(pinned))
    },
    pluginsList: () => t.invoke('plugins:list') as Promise<PluginsView>,
    pluginsUi: () => t.invoke('plugins:ui') as Promise<PluginUiView>,
    pluginsUiCall: (pluginId: string, controlId: string, op: 'set' | 'run', value?: string | number | boolean) =>
      t.invoke('plugins:ui-call', String(pluginId), String(controlId), op, value) as Promise<{ ok: boolean; error?: string; value?: string | number | boolean }>,
    pluginsMenuRun: (pluginId: string, id: string) =>
      t.invoke('plugins:menu-run', String(pluginId), String(id)) as Promise<{ ok: boolean; error?: string; value?: string }>,
    onPluginsUiChanged: (cb: () => void) => {
      t.on('plugins:ui-changed', () => cb())
    },
    pluginsInstall: (id) => t.invoke('plugins:install', String(id)) as Promise<PluginOpResult>,
    pluginsInstallFile: () => t.invoke('plugins:installFile') as Promise<PluginOpResult>,
    pluginsUpdate: (id) => t.invoke('plugins:update', String(id)) as Promise<PluginOpResult>,
    pluginsUninstall: (id, keepData) =>
      t.invoke('plugins:uninstall', String(id), Boolean(keepData)) as Promise<PluginOpResult>,
    pluginsSetEnabled: (id, enabled) =>
      t.invoke('plugins:setEnabled', String(id), Boolean(enabled)) as Promise<PluginOpResult>,
    pluginsSetSetting: (id, key, value) =>
      t.invoke('plugins:setSetting', String(id), String(key), value) as Promise<PluginOpResult>,
    pluginsResetSettings: (id) => t.invoke('plugins:resetSettings', String(id)) as Promise<PluginOpResult>,
    pluginsOpenFolder: (id) => t.send('plugins:openFolder', String(id)),
    pluginsRefresh: () => t.invoke('plugins:refresh') as Promise<PluginsView>,
    onPluginsChanged: (cb) => {
      t.on('plugins:changed', (view: PluginsView) => cb(view))
    },
    scheduleList: () => t.invoke('schedule:list') as Promise<ScheduleTask[]>,
    scheduleSave: draft => t.invoke('schedule:save', draft) as Promise<ScheduleResult>,
    scheduleRemove: id => t.invoke('schedule:remove', String(id)) as Promise<ScheduleResult>,
    scheduleSet: (id, patch) => t.invoke('schedule:set', String(id), patch) as Promise<ScheduleResult>,
    scheduleRun: id => t.invoke('schedule:run', String(id)) as Promise<ScheduleResult>,
    onScheduleChanged: cb => { t.on('schedule:changed', (tasks: ScheduleTask[]) => cb(tasks)) },

    mcpList: () => t.invoke('mcp:list') as Promise<McpView>,
    mcpSave: (draft) => t.invoke('mcp:save', draft) as Promise<McpOpResult>,
    mcpRemove: (id) => t.invoke('mcp:remove', String(id)) as Promise<McpOpResult>,
    mcpSet: (id, patch) => t.invoke('mcp:set', String(id), patch) as Promise<McpOpResult>,
    mcpRestart: (id) => t.invoke('mcp:restart', String(id)) as Promise<McpOpResult>,
    mcpSources: () => t.invoke('mcp:sources') as Promise<McpConfigSource[]>,
    mcpParse: (input) => t.invoke('mcp:parse', input) as Promise<{ items: McpImportItem[]; errors: string[] }>,
    mcpImport: (input) => t.invoke('mcp:import', input) as Promise<McpImportResult>,
    onMcpChanged: (cb) => {
      t.on('mcp:changed', (view: McpView) => cb(view))
    },
    pluginsInstallStaged: (token, grants) =>
      t.invoke('plugins:installStaged', String(token), Array.isArray(grants) ? grants.map(String) : []) as Promise<PluginOpResult>,
    pluginsDiscardStaged: (token) => t.invoke('plugins:discardStaged', String(token)) as Promise<PluginsView>,
    pluginsSetPermission: (id, permission, granted) =>
      t.invoke('plugins:setPermission', String(id), String(permission), Boolean(granted)) as Promise<PluginOpResult>,
    pluginsViewCall: (pluginId, viewId, method, data) =>
      t.invoke('plugins:view-call', String(pluginId), String(viewId), String(method), data) as Promise<{ ok: boolean; error?: string; data?: JsonValue }>,
    onPluginsViewMessage: (cb) => {
      t.on('plugins:view-message', (msg: { pluginId: string; view: string | null; message: JsonValue }) => cb(msg))
    },

    experienceOverview: () => t.invoke('experience:overview') as ReturnType<DeepeApi['experienceOverview']>,
    experienceList: (query) => t.invoke('experience:list', query ?? {}) as ReturnType<DeepeApi['experienceList']>,
    experienceGet: (id) => t.invoke('experience:get', String(id)) as ReturnType<DeepeApi['experienceGet']>,
    experienceSummaries: (ids) => t.invoke('experience:summaries', Array.isArray(ids) ? ids.map(String) : []) as ReturnType<DeepeApi['experienceSummaries']>,
    experienceEdit: (id, revision, draft) => t.invoke('experience:edit', String(id), Number(revision), draft) as ReturnType<DeepeApi['experienceEdit']>,
    experiencePin: (id, revision, pinned) => t.invoke('experience:pin', String(id), Number(revision), Boolean(pinned)) as ReturnType<DeepeApi['experiencePin']>,
    experienceArchive: (id, revision, archived, reason) => t.invoke('experience:archive', String(id), Number(revision), Boolean(archived), reason === undefined ? undefined : String(reason)) as ReturnType<DeepeApi['experienceArchive']>,
    experienceDelete: (id, revision) => t.invoke('experience:delete', String(id), Number(revision)) as ReturnType<DeepeApi['experienceDelete']>,
    experienceRestoreVersion: (id, revision, versionId) => t.invoke('experience:restoreVersion', String(id), Number(revision), String(versionId)) as ReturnType<DeepeApi['experienceRestoreVersion']>,
    experienceFeedback: (input) => t.invoke('experience:feedback', input) as ReturnType<DeepeApi['experienceFeedback']>,
    experienceProposals: (status) => t.invoke('experience:proposals', status) as ReturnType<DeepeApi['experienceProposals']>,
    experienceAcceptProposal: (proposalId) => t.invoke('experience:acceptProposal', String(proposalId)) as ReturnType<DeepeApi['experienceAcceptProposal']>,
    experienceResolveProposal: (proposalId) => t.invoke('experience:resolveProposal', String(proposalId)) as ReturnType<DeepeApi['experienceResolveProposal']>,
    experienceRejectProposal: (proposalId) => t.invoke('experience:rejectProposal', String(proposalId)) as ReturnType<DeepeApi['experienceRejectProposal']>,
    experienceReports: () => t.invoke('experience:reports') as ReturnType<DeepeApi['experienceReports']>,
    experienceRunReview: () => t.invoke('experience:runReview') as ReturnType<DeepeApi['experienceRunReview']>,
    experienceCancelReview: () => t.send('experience:cancelReview'),
    experienceClear: () => t.invoke('experience:clear') as ReturnType<DeepeApi['experienceClear']>,
    experienceExport: (password, includeArchived) => t.invoke('experience:export', String(password), Boolean(includeArchived)) as ReturnType<DeepeApi['experienceExport']>,
    experienceImportPreview: (password) => t.invoke('experience:importPreview', String(password)) as ReturnType<DeepeApi['experienceImportPreview']>,
    experienceImportConfirm: (token, strategy) => t.invoke('experience:importConfirm', String(token), strategy) as ReturnType<DeepeApi['experienceImportConfirm']>,
    onExperienceChanged: (cb) => {
      t.on('experience:changed', () => cb())
    },
    onExperienceReviewProgress: (cb) => {
      t.on('experience:reviewProgress', (progress: Parameters<typeof cb>[0]) => cb(progress))
    }
  }
}
