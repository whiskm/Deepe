import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, nativeImage, globalShortcut, ipcMain, powerMonitor, protocol, screen, session, shell } from 'electron'
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, normalize } from 'node:path'
import { homedir } from 'node:os'

protocol.registerSchemesAsPrivileged([
  { scheme: 'deepe', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  // файлы плагинов: HTML-окна, скины и страница песочницы (src/main/plugins/protocol.ts)
  { scheme: 'deepe-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])
import { refreshScheduler, removeSchedule, replaceSchedule, runSchedule, saveSchedule, scheduleAfterTurn, scheduleList, setSchedule, startScheduler, stopScheduler } from './scheduler'
import { VoiceEngine } from './voice'
import type { VoiceAction, VoicePhase } from '../shared/voice'
import { voiceSettings, get, getValues, exportSnapshot, importValues, loadSettings, rawStored, resetAll, setValue, bundle, spanSeconds } from './settings'
import { WALLPAPER_TYPES, WALLPAPER_MAX_MB, findCustomWallpaper, isFullBackup, makeFullBackup, parseFullBackup, readWallpaperBackup, writeWallpaperBackup } from './settingsBackup'
import { getState, loadState, saveState } from './state'
import {
  createSession,
  currentChatBusy,
  scheduledSession,
  preserveRunningTurn, resumeAfterRestart, runScheduledTurn,
  currentView,
  loadView,
  deleteSession,
  hasAttachment,
  addAttachments,
  addSystemExtension,
  postAssistantMessage,
  postSystemNotice,
  buildContext,
  removeSystemExtension,
  setUserInterceptor,
  attachmentRoom,
  removeAttachment,
  initChat,
  isBusy,
  listSessions,
  renameSession,
  listFolders,
  createFolder,
  renameFolder,
  deleteFolder,
  setFolderCollapsed,
  moveSession,
  readSession,
  resolveConfirmation,
  restoreChanges,
  chatProjectOp,
  sendLocalAssistant,
  sendLocalExchange,
  sendMessage,
  setAttachment,
  setLimitsListener,
  setTurnDelegate,
  stopGeneration,
  switchSession,
  answerLastPlainly,
  activeSession,
  ensureSession,
  reassignSessionProfile,
  sessionProfileId,
  sessionsWithProfile,
  setSessionProfileId,
  setChatExtension,
  updateMessageExperienceRating
} from './chat'
import {
  applyTemplateToNew,
  armExtended,
  configureExtended,
  disarmExtended,
  extendedEngine,
  extendedOp,
  extendedState,
  extendedTemplateOp,
  isPopupPinned,
  pinFiles,
  pinImage,
  pinMessage,
  setExtendedListeners,
  setPopupPinned
} from './extended'
import { immersionDelegate, immersionStatus, onImmersionToggled, recoverInterruptedTasks, stopIdleImmersion, takePlainAnswer } from './immersion'
import {
  applyProfileOp,
  applyRoleOp,
  deepeModelFor,
  getImmersionConfig,
  getProfile,
  importImmersionConfig,
  listModels,
  loadImmersionConfig,
  onImmersionConfig,
  onProfileDeleted,
  resetImmersionConfig,
  setImmersionEnabled,
  setImmersionLimits
} from './immersionStore'
import { immerseActive, immerseJournal, initImmerseMascot } from './immerseMascot'
import { effortLabel } from '../shared/effort'
import { plural } from '../shared/plural'
import { ROLE_BASE_LABELS, STANDARD_PROFILE_ID, parseProfileOp, parseRoleOp, roleUsage, type AdvisorCard, type ProfileOp } from '../shared/immersion'
import { ANIMATIONS, parseAppCommand, socialReaction, type AppCommand } from './commands'
import { implementAbilities, listAbilities, registerPluginAbility, runAbility, SETTINGS_SECTIONS, settingLine, trayAbilities, unregisterPluginAbility, type Args, type Pace, type Source, type Target } from '../shared/abilities'
import { SCHEMA, fieldByKey, fieldVisible, setFieldOptions, type FieldDef } from '../shared/schema'
import type { JsonValue } from '../shared/plugin-api'
import { brakeWalk, isWalking, setWalkSpeed, stopWalk, pointTarget, targetPoint, walkTo, WANDER_DISTANCE } from './motion'
import { coversPoint, initCover, restack, stopCover } from './cover'
import { activeChanges, applyChange, endOfTask, forgetActive, formatValue, historyText, initSelfSettings, revertChanges } from './selfsettings'
import { checkApiKey, fetchBalance } from './balance'
import { dropUpdateToken, getApiKey, hasApiKey, saveApiKey } from './secrets'
import { computeState, checkBudget, hasPassword as hasLimitsPassword, initLimits, limitsEditable, resetCounters, setPassword, unlockLimits, type LimitState } from './limits'
import { isLimitKey, limitText, resetText, type LimitId } from '../shared/limits'
import { byModel, dailyTotals, exportCsv, hourlyHeatmap, modeBreakdown, monthStart, onSpend, recent, recordSpend, summary } from './ledger'
import { briefMode } from './economy'
import { readEconomyStats, resetEconomyStats } from './economyStats'
import { attachShield, enterPilot, exitPilot, isPilotActive, isPilotPaused, onPanic, onPilotChange, shutdownPilot, setShieldFactory, togglePilot } from './pilot'
import { input } from './input'
import { lastForeground, onForeground, startForegroundWatcher, stopForegroundWatcher } from './watcher'
import { blocksWander, initKeepAway, onActiveWindow, stopKeepAway } from './keepAway'
import { clearPending, maxFiles, stageAttachment, stageImage } from './attachments'
import { cleanupOutFiles, outFilePath, saveOutFile, showOutFile } from './outFiles'
import { flushCheckpoints } from './checkpoints'
import { realPath, samePath } from './access'
import { probeSandbox } from './runCode'
import { noteSendingWindow, answerTransfer, pendingCards } from './sandboxTransferGate'
import { rollbackTransferById, startSandboxTransfers, transferStates } from './sandboxCheckTool'
import { exportChat, exportChatToDir } from './chatExport'
import { bindIpc, callRoute, phoneRoute, PHONE_DENIED, routeInvoke, routeSend } from './apiRoutes'
import { addDownload, downloadPath, inboxFile, remoteInboxDir } from './remoteFiles'
import { panelBundle } from './remoteBundle'
import { streamCompletion } from './llm'
import { estimateCost } from './pricing'
import {
  emitPluginEvent,
  emitRemoteEvent,
  initPlugins,
  discardStaged,
  guardViewNetwork,
  installFromCatalog,
  installStaged,
  openPluginFolder,
  pluginSettingsExport,
  pluginSettingsImport,
  pluginViewCall,
  servePluginFiles,
  setPluginPermission,
  stagePluginFile,
  stagedPluginId,
  pluginMenuEntries,
  pluginMenuRun,
  pluginUiCall,
  pluginsUiView,
  pluginsView,
  refreshPluginCatalog,
  resetPluginSettings,
  setPluginEnabled,
  setPluginSetting,
  setPluginsChangeListener,
  skinOptions,
  setPluginsNoteListener,
  stopPlugins,
  uninstallPlugin,
  updatePlugin
} from './plugins'
import { mcpExportSettings, mcpImport, mcpImportSettings, mcpParse, mcpRemove, mcpRestart, mcpSave, mcpSet, mcpSources, mcpView, setMcpChangeListener, startMcp, stopMcp } from './mcp'
import { draftFromUnknown, importFromUnknown, patchFromUnknown } from '../shared/mcp'
import { fallAsleep, hourly as activityHourly, persist as persistActivity, stats as activityStats, wakeUp } from './activity'
import { captureScreenNow, clickLoopGuard, clickRemember, describeDrag, describeInput, inputDiagnosticsReport, noteScreenLook, runTool, setAnimationHandler, setCaptureWrapper, setClickThrough, setSelfWindows, shotPoint, type CaptureKind, type SelfWindow } from './tools'
import { closeBrowser } from './browser'
import { stopAllJobs } from './jobs'
import { animationCatalog, buildShowcase, pluginAnimationsList, registerPluginAnimation, registerPluginMood, unregisterPluginAnimation, unregisterPluginMood } from '../shared/animations'
import { isTrustedExperienceWindow as isTrustedExperienceWindowIn } from './experienceAccess'
import {
  acceptExperienceProposal,
  archiveExperienceCard,
  buildEncryptedExperienceExport,
  cancelExperienceReview,
  clearExperienceOnly,
  confirmEncryptedExperienceImport,
  deleteExperienceCard,
  editExperienceCard,
  experience,
  getExperienceDetail,
  getExperienceOverview,
  getExperienceProposalsView,
  getExperienceReportsView,
  getExperienceSummariesByIds,
  listExperiencePage,
  migrateLegacyLessons,
  onExperienceChanged,
  onExperienceReviewProgress,
  pinExperienceCard,
  previewEncryptedExperienceImport,
  rejectExperienceProposal,
  resolveExperienceProposal,
  restoreExperienceVersion,
  runExperienceReview,
  shutdownExperienceLearning,
  shutdownExperienceReviewer,
  startExperienceReviewer,
  submitExperienceFeedback
} from './experience'
import { describeClickTrigger, findClickRule, hasClickRules, modsKey, modsOf, nextClickTarget, parseClickRules, type ClickCounterState, type ClickMod, type ClickMods, type ClickRule, type ClickRuleAction, type ClicksCatalog } from '../shared/clicks'
import { factAfter, memoryFacts, onMemoryChange, replaceFact } from './memory'
import { finishSetup, initWelcome, openWelcome, refreshTourCard, setCardHeight, tourHoldsPopup, tourOp, welcomeActive, welcomeEvent, welcomeSetupWindow, welcomeView } from './welcome'
import { SAMPLE_QUESTION, USER_NAME_FACT, USER_NAME_MAX, isTourEvent, shouldShowWelcome, type TourMode, type TourOp, type WelcomeKeyResult, type WelcomeMode } from '../shared/welcome'
import { API_KEYS_URL, findApiKey, maskApiKeyInText } from '../shared/keys'
import { applyUpdateSettings, check as checkUpdate, download as downloadUpdate, getUpdateState, initUpdater, install as installUpdate, onUpdateChange, shutdownUpdater } from './updater'
import type { AppStatus, AllSettingsImportResult, ChibiMenuEntry, ChibiMenuIcon, ConfirmChoice, PanelView, PluginOpResult, Presence, RemoteDownloadRef, SettingsBundle } from '../shared/api'
import {
  APP_ID,
  applyWindowIcon,
  besideChibi,
  chatWindowSize,
  chibiFromSaved,
  chibiSavePos,
  chibiSize,
  clampToDisplay,
  defaultChibiPos,
  displayFor,
  iconPath,
  keepOnDisplay,
  loadPage,
  preloadPath,
  windowIconPath,
  type ChatWindowKind
} from './windows'
import { boxOf, orbCircle, scaleKeyFor } from '../shared/layout'

let chibi: BrowserWindow | null = null
let panel: BrowserWindow | null = null
let popup: BrowserWindow | null = null
/** Строка быстрого вопроса над Дипи (src/renderer/mini). */
let mini: BrowserWindow | null = null
const chatPlacement = new WeakMap<BrowserWindow, 'beside' | 'manual'>()
/** Размер, который окну чата поставило само приложение: его изменение событием resize не пишется в настройки. */
const chatSizedByApp = new WeakMap<BrowserWindow, { width: number; height: number }>()
let shield: BrowserWindow | null = null
let tray: Tray | null = null
let topmostTimer: NodeJS.Timeout | null = null

let presence: Presence = 'hidden'
let working = false
let turnReaction: string | null = null
let sleepTimer: NodeJS.Timeout | null = null
let cursorTimer: NodeJS.Timeout | null = null
let lastActivity = Date.now()
let pendingPanelView: PanelView = 'chat'
let dragOffset: Electron.Point | null = null
let movedDuringDrag = false
let ignoringChibi = false
/** идёт клик Дипи насквозь через её модельку: окно персонажа пропускает мышь */
let clickThrough = 0
/** открыто окно выбора файлов: маленький диалог не прячется по потере фокуса */
let pickingFiles = false
/** Дипи спрятали по просьбе («спрячься»): «Любопытство» её не будит */
let hiddenOnPurpose = false
let lastHover = false
/** Последнее смещение курсора, отправленное Дипи (startCursorLoop). */
let lastCursor = ''
let capturing = false
let attaching = false
let popupOpenedAt = 0
let quitting = false

const webPrefs = {
  preload: preloadPath(),
  contextIsolation: true,
  sandbox: true,
  backgroundThrottling: false
}

/** Окна чата: спрятанное окно не тратит процессор на таймеры и отрисовку (Дипи рисуется всегда). */
const chatWebPrefs = { ...webPrefs, backgroundThrottling: true }

/** Спрятанная большая панель через столько минут закрывается совсем: окно Chromium держит около 100 МБ. */
const PANEL_RELEASE_MS = 10 * 60 * 1000
let pendingPanelSection: string | null = null

function devUrl(): string | undefined {
  return process.env['ELECTRON_RENDERER_URL']
}

function isAppUrl(url: string): boolean {
  const dev = devUrl()
  return url.startsWith('file://') || url.startsWith('deepe://') || (dev ? url.startsWith(dev) : false)
}

function openExternalSafe(url: string): void {
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) void shell.openExternal(url)
}

function broadcast(channel: string, ...args: unknown[]): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, ...args)
  }
  // панель на телефоне: события окна персонажа ей не нужны
  if (!channel.startsWith('chibi:')) emitRemoteEvent(channel, args)
}

function broadcastSettings(): void {
  const b = bundle()
  broadcast('settings:changed', b)
  emitPluginEvent('settings:changed', b)
}

/** Настройки поменялись (одно значение): событие плагинам с ключом. */
function emitSettingChange(key: string, value: unknown): void {
  emitPluginEvent('setting-changed', { key: String(key), value })
  if (key === 'plugins.catalogUrl') void refreshPluginCatalog()
}

let pendingConfirm: { type: string; payload: unknown } | null = null
/** Шаги, которые идут сейчас (id → инструмент): поза Дипи держится, пока не кончится последний. */
const runningTools = new Map<string, string>()

function toolToState(name: string): string {
  if (name.startsWith('ui_')) return 'pilot'
  switch (name) {
    case 'read_file':
    case 'list_dir':
    case 'file_search':
      return 'read'
    case 'write_file':
    case 'edit_file':
    case 'shell_run':
    case 'shell_job':
      return 'type'
    case 'web_fetch':
    case 'web_search':
    case 'deep_research':
    case 'browser':
      return 'search'
    case 'screen_capture':
    case 'screen_text':
      return 'look-screen'
    default:
      return 'thinking'
  }
}

/** Подпись над Дипи, например «📱 Задача с телефона». Пустая строка убирает её. */
let chibiBadgeText = ''
function setChibiBadge(text: string): void {
  if (chibiBadgeText === text) return
  chibiBadgeText = text
  if (chibi && !chibi.isDestroyed()) chibi.webContents.send('chibi:badge', text)
}

function chibiMode(mode: string): void {
  if (presence !== 'awake' && mode !== 'sleep') return
  if (chibi && !chibi.isDestroyed()) chibi.webContents.send('mode', mode)
}

function anyChatWindowVisible(): boolean {
  return Boolean(
    (panel && !panel.isDestroyed() && panel.isVisible() && panel.isFocused()) ||
      (popup && !popup.isDestroyed() && popup.isVisible()) ||
      (mini && !mini.isDestroyed() && mini.isVisible())
  )
}

function notifyScheduled(title: string, body: string, sessionId?: string): void {
  if (!get('ui.toasts') || quitting) return
  try {
    const toast = new Notification({ title, body, silent: !get('ui.sound') })
    toast.on('click', () => {
      if (!sessionId) { openSettingsSection('schedule'); return }
      const open = (): void => {
        if (switchSession(sessionId)) openPanel('chat')
      }
      if (isBusy() && !scheduledSession()) afterTurn.push(open)
      else open()
    })
    toast.show()
  } catch (err) { console.error('[schedule] Уведомление не показано', err) }
}

function notifyDone(): void {
  if (!Boolean(get('ui.toasts')) || anyChatWindowVisible()) return
  try {
    const name = String(get('character.name') || 'Deepe')
    const toast = new Notification({ title: name, body: 'Задача выполнена', silent: !Boolean(get('ui.sound')) })
    toast.on('click', () => {
      if (presence === 'awake') openPopup()
      else openPanel('chat')
    })
    toast.show()
  } catch (err) {
    console.error('[toast] failed', err)
  }
}

function sendChatEvent(channel: string, payload: unknown): void {
  const type = channel.startsWith('chat:') ? channel.slice(5) : channel
  // пользователь написал: пауза «Любопытства» начинается заново (короткий ответ — пауза вдвое)
  if (type === 'user') {
    const msg = (payload as { message?: { content?: unknown } } | null)?.message
    emitPluginEvent('contact', { text: typeof msg?.content === 'string' ? msg.content : '' })
    emitPluginEvent('chat-message', { role: 'user', content: typeof msg?.content === 'string' ? msg.content : '', sessionId: (payload as { sessionId?: string } | null)?.sessionId ?? '' })
  }
  if (type === 'assistant') {
    const msg = (payload as { message?: { content?: unknown } } | null)?.message
    emitPluginEvent('chat-message', { role: 'assistant', content: typeof msg?.content === 'string' ? msg.content : '', sessionId: (payload as { sessionId?: string } | null)?.sessionId ?? '' })
  }
  const event = { type, payload }
  const data = (payload ?? {}) as Record<string, unknown>
  const background = scheduledSession()
  const hidden = background && data.sessionId === background && activeSession() !== background && type !== 'session'
  if (type === 'confirm' && data.origin === 'schedule') notifyScheduled('Дипи ждёт разрешения', String(data.message || data.name), background)
  if (type === 'confirm' && !hidden) pendingConfirm = event
  if (type === 'confirmResolved') {
    const current = pendingConfirm?.payload as Record<string, unknown> | undefined
    if (!current || current.id === data.id) pendingConfirm = null
  }
  if (type === 'done' || type === 'error') pendingConfirm = null
  if (type === 'start' || type === 'done' || type === 'error') runningTools.clear()
  // задача с телефона: Дипи просыпается или выходит из укрытия, над ней подпись, пока ход идёт
  if (type === 'start' && data.origin === 'phone') wake()
  if (type === 'start') setChibiBadge(data.origin === 'phone' ? '📱 Задача с телефона' : '')
  if (type === 'done' || type === 'error') setChibiBadge('')
  // Чужая лента не должна сбросить ввод или перехватить фокус. При открытии
  // задачи chat:current вернёт весь журнал, включая ожидающую карточку.
  if (!hidden) {
    for (const win of [panel, popup, mini]) {
      if (win && !win.isDestroyed()) win.webContents.send('chat:event', event)
    }
    emitRemoteEvent('chat:event', [event])
  } else if (type === 'user' || type === 'done' || type === 'error') {
    broadcast('chat:event', { type: 'history', payload: {} })
  }
  // плагины слышат события чата: chat:event (общее) и chat:<тип> (кроме внутренних событий опыта)
  if (type !== 'experience') {
    emitPluginEvent('chat:event', event)
    if (type) emitPluginEvent(`chat:${type}`, payload)
  }
  if (type === 'tool') {
    // чтения одного ответа идут одновременно: поза последнего начатого шага, пока идёт хоть один
    const id = String(data.id ?? '')
    if (String(data.status) === 'start') runningTools.set(id, String(data.name ?? ''))
    else runningTools.delete(id)
    const names = [...runningTools.values()]
    chibiMode(names.length > 0 ? toolToState(names[names.length - 1]) : 'working')
  } else if (type === 'start' || type === 'confirmResolved') {
    chibiMode('working')
  } else if (type === 'confirm') {
    // пауза по TAB: Дипи только что отдала управление, поза «тянусь к кнопке» тут не к месту
    if (data.kind !== 'pause') chibiMode('permission')
  } else if (type === 'mood') {
    // в «Погружении» реакцию на итог показывает слой китов (immerseEnd)
    if (immerseActive()) return
    // эмоция, которую модель выбрала для ответа; none — без реакции
    const mood = String(data.mood ?? '')
    if (mood && mood !== 'none' && get('character.reactToMessages') !== false && !turnReaction) chibiMode(mood)
  } else if (type === 'done') {
    if (data.local) return
    // задача «Погружения» ждёт ответа: маскот в позе ожидания, тоста «Задача выполнена» нет
    if (data.paused) return
    if (data.aborted) {
      chibiMode('awake')
      return
    }
    // без радостного прыжка после каждого ответа: эмоцию выбрала модель (событие mood) или быстрая реакция на сообщение
    chibiMode('done')
    if (data.origin !== 'schedule') notifyDone()
  } else if (type === 'error') {
    // «Погружение» без вариантов ждёт выбора: слой китов остаётся, грусть покажет immerseEnd
    if (data.immersionPlain) return
    // жёсткий порог «Погружения»: киты уже уплыли (immerseEnd('stop')), дальше — реакция на лимит
    if (data.immersionLimit) {
      chibiMode('low-limit')
      return
    }
    chibiMode('error')
  }
}

function broadcastLimits(state: LimitState): void {
  broadcast('limits:changed', state)
}

function broadcastPresence(): void {
  broadcast('presence:changed', presence)
  emitPluginEvent('presence:changed', presence)
}

function createChibi(): BrowserWindow {
  const savedPos = getState().chibiPos
  const display = savedPos ? screen.getDisplayNearestPoint(savedPos) : screen.getPrimaryDisplay()
  const size = chibiSize(display)
  // сохраняется угол самой Дипи, окно вокруг неё шире на прозрачные поля
  const fromSaved = savedPos ? chibiFromSaved(savedPos, size.width, size.height) : null
  const pos = fromSaved ? clampToDisplay(fromSaved.x, fromSaved.y, size.width, size.height) : defaultChibiPos(size.width, size.height)
  chibi = new BrowserWindow({
    width: size.width,
    height: size.height,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // showInactive оставляет фокус у текущего приложения. При явном клике
    // Windows должна уметь активировать окно и доставить первый pointerdown.
    focusable: true,
    show: false,
    alwaysOnTop: true,
    webPreferences: webPrefs
  })
  chibi.setAlwaysOnTop(true, 'screen-saver')
  chibi.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // клик по Дипи под большим окном поднимает её окно: возвращаем под большое
  chibi.on('focus', () => restack())
  // строка быстрого вопроса идёт за Дипи: перетаскивание, прогулка, смена размера
  chibi.on('move', () => {
    if (mini && !mini.isDestroyed() && mini.isVisible()) placeMini()
  })
  chibi.on('hide', () => {
    hideMini()
    stopDrag(true)
    chibi?.setIgnoreMouseEvents(false)
    ignoringChibi = false
  })
  const pet = chibi
  pet.webContents.on('did-finish-load', () => {
    // новая страница (смена скина) ещё не знает, где курсор
    lastCursor = ''
    pet.webContents.send('chibi:plugin-anim', { add: pluginAnimationsList().map(({ name, css }) => ({ name, css: css ?? '' })) })
  })
  loadPage(chibi, 'chibi')
  chibi.on('closed', () => {
    chibi = null
  })
  return chibi
}

function mascotRoot(): string {
  return app.isPackaged
    ? join(__dirname, '../renderer/mascot')
    : join(app.getAppPath(), 'src', 'renderer', 'public', 'mascot')
}

function registerMascotProtocol(): void {
  protocol.handle('deepe', async (request) => {
    try {
      const url = new URL(request.url)
      // свои обои окна приложения: deepe://wallpaper/custom?v=… (параметр v только сбрасывает кэш)
      if (url.host === 'wallpaper') {
        const file = url.pathname === '/custom' ? customWallpaper() : null
        if (!file) return new Response('not found', { status: 404 })
        return new Response((await readFile(file)) as unknown as BodyInit, {
          headers: { 'content-type': WALLPAPER_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-cache' }
        })
      }
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      const root = normalize(mascotRoot())
      const file = normalize(join(root, relative))
      if (!file.startsWith(root)) return new Response('forbidden', { status: 403 })
      const data = await readFile(file)
      const ext = extname(file).toLowerCase()
      const mime =
        ext === '.webp'
          ? 'image/webp'
          : ext === '.json'
            ? 'application/json'
            : ext === '.js'
              ? 'text/javascript'
              : ext === '.png'
                ? 'image/png'
                : 'application/octet-stream'
      return new Response(data as unknown as BodyInit, {
        headers: {
          'content-type': mime,
          'access-control-allow-origin': '*',
          'cache-control': 'no-cache'
        }
      })
    } catch {
      return new Response('not found', { status: 404 })
    }
  })
}

function createShield(): BrowserWindow {
  const display = screen.getPrimaryDisplay()
  shield = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    alwaysOnTop: true,
    webPreferences: webPrefs
  })
  shield.setAlwaysOnTop(true, 'screen-saver')
  // щит только рисует рамку; ввод пользователя блокирует helper, клики Deepe проходят насквозь
  shield.setIgnoreMouseEvents(true)
  const own = shield
  // рамка создаётся при входе в управление ПК: состояние, отправленное до загрузки страницы, повторяем
  own.webContents.on('did-finish-load', () => {
    if (isPilotActive() && !own.isDestroyed()) own.webContents.send('shield:state', { active: true })
  })
  loadPage(shield, 'shield')
  attachShield(shield)
  shield.on('closed', () => {
    shield = null
  })
  return shield
}

/** Большое окно: float (окно у Дипи, рамку рисует CSS) или app (обычное окно приложения «На весь экран»). */
type PanelShell = 'float' | 'app'

/** Какое большое окно откроется: последний выбор кнопками «На весь экран» и «Вернуть в окно» (state.json). */
function panelShell(): PanelShell {
  return getState().panelShell === 'app' ? 'app' : 'float'
}

const panelShells = new WeakMap<BrowserWindow, PanelShell>()

/** Окно приложения «На весь экран»: обычное окно Windows, Дипи его не обходит и не прячется под ним. */
function isAppWindow(win: BrowserWindow | null): boolean {
  return Boolean(win && !win.isDestroyed() && panelShells.get(win) === 'app')
}

/** Окно приложения: не меньше 720 × 520, шапка 48 px с родными кнопками Windows справа. */
const APP_MIN_WIDTH = 720
const APP_MIN_HEIGHT = 520
const APP_TITLEBAR_HEIGHT = 48

/**
 * Родные кнопки окна приложения (свернуть, развернуть, закрыть) поверх шапки. Фон прозрачный: под ним
 * обои и шапка окна, значки светлые в тёмной теме и тёмные в светлой.
 */
function appTitleBarOverlay(): Electron.TitleBarOverlay {
  const light = get('ui.theme') === 'light'
  return { color: '#00000000', symbolColor: light ? '#1b2a4a' : '#e9eeff', height: APP_TITLEBAR_HEIGHT }
}

/** Цвет окна приложения до первой отрисовки: без белой вспышки. */
function appBackground(): string {
  return get('ui.theme') === 'light' ? '#e9eefa' : '#0a1330'
}

/**
 * Границы окна приложения: сохранённые, если окно хоть краем на подключённом мониторе. Первый раз
 * окно 80% рабочей области монитора Дипи по центру и развёрнуто.
 */
function appWindowPlacement(): { bounds: Electron.Rectangle; maximized: boolean } {
  const saved = getState().appBounds
  if (saved) {
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 8 && saved.y < a.y + a.height - 80
    )
    if (visible) {
      // окно растянули шире или выше монитора: не больше рабочей области и целиком на ней
      const area = screen.getDisplayMatching(saved).workArea
      const width = Math.min(area.width, Math.max(APP_MIN_WIDTH, saved.width))
      const height = Math.min(area.height, Math.max(APP_MIN_HEIGHT, saved.height))
      return {
        bounds: { x: width < saved.width ? area.x : saved.x, y: height < saved.height ? area.y : saved.y, width, height },
        maximized: getState().appMaximized === true
      }
    }
  }
  const area = displayFor(chibiBounds()).workArea
  const width = Math.min(area.width, Math.max(APP_MIN_WIDTH, Math.round(area.width * 0.8)))
  const height = Math.min(area.height, Math.max(APP_MIN_HEIGHT, Math.round(area.height * 0.82)))
  return {
    bounds: { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height },
    maximized: true
  }
}

/** Окно приложения передвинули, растянули, развернули: границы и развёрнутость пишутся в state.json. */
function rememberAppPlacement(win: BrowserWindow): void {
  if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return
  const maximized = win.isMaximized()
  // у развёрнутого окна getNormalBounds: размер, к которому оно вернётся
  const b = maximized ? win.getNormalBounds() : win.getBounds()
  saveState({ appBounds: { x: b.x, y: b.y, width: b.width, height: b.height }, appMaximized: maximized })
}

/** Тема сменилась: значки родных кнопок и фон окна приложения под новую тему. */
function applyAppChrome(win: BrowserWindow): void {
  try {
    if (process.platform !== 'darwin') win.setTitleBarOverlay(appTitleBarOverlay())
    win.setBackgroundColor(appBackground())
  } catch (err) {
    console.error('[panel] cannot update app title bar', err)
  }
}

/** Свои обои окна приложения: копия выбранной картинки в папке данных Deepe (оригинал можно удалить). */
function wallpaperDir(): string {
  return join(app.getPath('userData'), 'wallpaper')
}

/** Файл своих обоев (custom.<расширение>) или null, если его нет. */
function customWallpaper(): string | null {
  return findCustomWallpaper(app.getPath('userData'))
}

/** «Выбрать картинку…»: окно выбора файла, копия в папку данных, настройка «Обои» становится «Своя картинка». */
async function pickWallpaper(): Promise<{ ok: boolean; canceled?: boolean; error?: string; bundle?: SettingsBundle }> {
  try {
    const parent = panel && !panel.isDestroyed() ? panel : undefined
    const options: Electron.OpenDialogOptions = {
      title: 'Обои окна Deepe',
      filters: [{ name: 'Картинки', extensions: Object.keys(WALLPAPER_TYPES).map((e) => e.slice(1)) }],
      properties: ['openFile']
    }
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
    const source = picked.filePaths[0]
    const ext = extname(source).toLowerCase()
    if (!WALLPAPER_TYPES[ext]) return { ok: false, error: 'Нужна картинка: JPG, PNG, WebP, GIF, BMP или AVIF' }
    const size = statSync(source).size
    if (size > WALLPAPER_MAX_MB * 1024 * 1024) return { ok: false, error: `Картинка больше ${WALLPAPER_MAX_MB} МБ` }
    mkdirSync(wallpaperDir(), { recursive: true })
    const old = customWallpaper()
    const target = join(wallpaperDir(), `custom${ext}`)
    copyFileSync(source, target)
    if (old && old !== target) rmSync(old, { force: true })
    setValue('ui.wallpaper', 'custom')
    applySettings()
    emitSettingChange('ui.wallpaper', 'custom')
    return { ok: true, bundle: bundle() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function createPanel(shell: PanelShell = panelShell()): BrowserWindow {
  const isApp = shell === 'app'
  const place = isApp ? appWindowPlacement() : null
  const size = chatWindowSize('panel', displayFor(chibiBounds()))
  const win = isApp
    ? new BrowserWindow({
        icon: windowIconPath(),
        ...place!.bounds,
        minWidth: APP_MIN_WIDTH,
        minHeight: APP_MIN_HEIGHT,
        title: 'Deepe',
        show: false,
        // своя шапка на всю ширину, справа родные кнопки Windows: снап-раскладки, Win+стрелки, двойной клик
        titleBarStyle: 'hidden',
        ...(process.platform === 'darwin' ? {} : { titleBarOverlay: appTitleBarOverlay() }),
        backgroundColor: appBackground(),
        webPreferences: chatWebPrefs
      })
    : new BrowserWindow({
        icon: windowIconPath(),
        width: size.width,
        height: size.height,
        frame: false,
        transparent: true,
        // скругление делает только CSS (18px): Windows 11 иначе скругляет окно само (~8px)
        // и обрезает угол; прямоугольная тень окна вокруг уголков даёт тёмные «квадраты»
        roundedCorners: false,
        hasShadow: false,
        resizable: true,
        minWidth: 380,
        minHeight: 520,
        show: false,
        skipTaskbar: false,
        backgroundColor: '#00000000',
        alwaysOnTop: Boolean(get('system.alwaysOnTopPanel')),
        webPreferences: chatWebPrefs
      })
  panel = win
  panelShells.set(win, shell)
  // кнопка большого чата на панели задач: значок Дипи или сферы
  applyWindowIcon(win)
  if (isApp) {
    if (place!.maximized) appStartsMaximized.add(win)
    loadPage(win, 'panel', { shell: 'app' })
  } else {
    chatSizedByApp.set(win, size)
    loadPage(win, 'panel')
  }
  const own = win
  watchVoiceWindow(win)
  let sizeTimer: NodeJS.Timeout | null = null
  const remember = (): void => {
    if (sizeTimer) clearTimeout(sizeTimer)
    sizeTimer = setTimeout(() => {
      sizeTimer = null
      // окно у Дипи: размер в настройках «Большое окно чата»; окно приложения: границы в state.json
      if (isApp) rememberAppPlacement(own)
      else rememberPanelSize(own)
    }, 400)
  }
  // окно растянули за край: размер запоминается, когда мышь отпустили
  own.on('resize', remember)
  if (isApp) {
    own.on('move', remember)
    own.on('maximize', remember)
    own.on('unmaximize', remember)
  }
  let release: NodeJS.Timeout | null = null
  own.on('hide', () => {
    if (release) clearTimeout(release)
    release = setTimeout(() => {
      release = null
      // пока идёт задача, панель остаётся: в ней могут ждать карточки подтверждения
      if (!own.isDestroyed() && !own.isVisible() && !working) own.destroy()
    }, PANEL_RELEASE_MS)
  })
  own.on('show', () => {
    if (release) clearTimeout(release)
    release = null
  })
  // окно подняли кликом: Дипи, если она под ним, снова прямо под ним, а не под другими окнами
  own.on('focus', () => restack())
  own.on('show', () => restack())
  own.webContents.on('did-finish-load', () => {
    if (own.isDestroyed()) return
    own.webContents.send('panel:view', pendingPanelView)
    if (pendingPanelSection) own.webContents.send('panel:section', pendingPanelSection)
    pendingPanelSection = null
  })
  // крестик и Alt+F4 прячут панель, а не уничтожают её
  own.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    own.hide()
  })
  own.on('closed', () => {
    if (release) clearTimeout(release)
    if (sizeTimer) clearTimeout(sizeTimer)
    // при смене оболочки панель уже новое окно: старое его не обнуляет
    if (panel === own) panel = null
  })
  return win
}

/** Окна приложения, которые при первом показе разворачиваются (сохранено развёрнутым или первый запуск). */
const appStartsMaximized = new WeakSet<BrowserWindow>()

function createPopup(): BrowserWindow {
  const size = chatWindowSize('popup', displayFor(chibiBounds()))
  popup = new BrowserWindow({
    width: size.width,
    height: size.height,
    frame: false,
    transparent: true,
    roundedCorners: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: chatWebPrefs
  })
  popup.setAlwaysOnTop(true, 'screen-saver')
  popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  chatSizedByApp.set(popup, size)
  const win = popup
  watchVoiceWindow(win)
  win.on('will-move', () => chatPlacement.set(win, 'manual'))
  loadPage(popup, 'popup')
  popup.on('blur', () => {
    // закреплённый мини-чат (кнопка 📌, плагин «Расширенные возможности») и шаг обучения в нём (src/main/welcome.ts)
    // не прячутся при клике мимо
    if (capturing || pendingConfirm || pickingFiles || isPopupPinned() || tourHoldsPopup()) return
    if (Date.now() - popupOpenedAt < 800) return
    setTimeout(() => {
      if (popup && !popup.isDestroyed() && !capturing && !dragOffset && !popup.isFocused() && !pendingConfirm && !isPopupPinned() && !tourHoldsPopup()) popup.hide()
    }, 240)
  })
  popup.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    popup?.hide()
  })
  popup.on('closed', () => {
    popup = null
  })
  return popup
}

function chibiBounds(): Electron.Rectangle | null {
  return chibi && !chibi.isDestroyed() ? chibi.getBounds() : null
}

/** При закрытии окна чата скрываются и сами сохраняют свои границы до следующего открытия. */
function positionChatForOpen(win: BrowserWindow, gap: number): void {
  const { x, y, width, height } = win.getBounds()
  // Если сохранённое окно осталось на отключённом мониторе, возвращаем его к персонажу.
  if (chatPlacement.has(win) && screen.getAllDisplays().some(({ workArea: a }) =>
    x < a.x + a.width && x + width > a.x && y < a.y + a.height && y + height > a.y
  )) return
  const pos = besideChibi(presence === 'awake' ? chibiBounds() : null, width, height, gap)
  win.setPosition(pos.x, pos.y)
  chatPlacement.set(win, 'beside')
}

/**
 * Окно чата получает размер из настроек. Окно рядом с Дипи встаёт рядом с ней заново, перенесённое
 * остаётся на месте и отходит от края монитора, если выросло. Развёрнутое на весь экран не трогается.
 */
function fitChatWindow(win: BrowserWindow | null, kind: ChatWindowKind): void {
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen() || isAppWindow(win)) return
  const b = win.getBounds()
  const display = displayFor(b)
  const size = chatWindowSize(kind, display)
  if (size.width === b.width && size.height === b.height) return
  const pos =
    chatPlacement.get(win) === 'beside'
      ? besideChibi(presence === 'awake' ? chibiBounds() : null, size.width, size.height, kind === 'popup' ? 12 : 14)
      : keepOnDisplay({ x: b.x, y: b.y, ...size }, display)
  chatSizedByApp.set(win, size)
  win.setBounds({ ...pos, ...size })
}

/** Большое окно растянули мышью: новый размер пишется в настройки «Большое окно чата». */
function rememberPanelSize(win: BrowserWindow): void {
  if (win.isDestroyed() || !win.isVisible() || win.isMaximized() || win.isFullScreen()) return
  const { width, height } = win.getBounds()
  // разница в 2 px: округление при масштабе экрана 125% и 150%
  const near = (a: { width: number; height: number } | undefined): boolean =>
    Boolean(a && Math.abs(a.width - width) <= 2 && Math.abs(a.height - height) <= 2)
  if (near(chatSizedByApp.get(win)) || near({ width: Number(get('ui.panelWidth')), height: Number(get('ui.panelHeight')) })) return
  chatSizedByApp.set(win, { width, height })
  setValue('ui.panelWidth', width)
  setValue('ui.panelHeight', height)
  emitSettingChange('ui.panelWidth', width)
  emitSettingChange('ui.panelHeight', height)
  broadcastSettings()
}

/** Окна чата, спрятанные на время управления ПК (настройка agent.hideChatInPilot). */
let pilotHidden: BrowserWindow[] = []

/** Управление ПК началось: окна чата не закрывают экран и не попадают на снимки Дипи. */
function hideChatForPilot(): void {
  if (get('agent.hideChatInPilot') === false) return
  for (const win of [popup, panel, mini]) {
    if (!win || win.isDestroyed() || !win.isVisible() || pilotHidden.includes(win)) continue
    pilotHidden.push(win)
    win.hide()
  }
}

/**
 * Управление ПК закончилось: спрятанные окна возвращаются без фокуса, клавиатура остаётся у программы.
 * На паузе и при вопросе кнопки ждут в карточке чата: мини-чат появляется, даже если до режима окон не было.
 */
function restoreChatAfterPilot(reason: string | undefined): void {
  const back = pilotHidden.filter((win) => !win.isDestroyed())
  pilotHidden = []
  for (const win of back) {
    if (win === mini) placeMini()
    win.showInactive()
  }
  const visible = [popup, panel, mini].some((win) => win && !win.isDestroyed() && win.isVisible())
  if ((reason === 'pause' || reason === 'confirm') && !visible) showPopupQuiet()
}

/** Мини-чат без фокуса: карточка паузы или вопроса во время задачи. */
function showPopupQuiet(): void {
  if (capturing) return
  if (!popup || popup.isDestroyed()) createPopup()
  else fitChatWindow(popup, 'popup')
  popupOpenedAt = Date.now()
  positionChatForOpen(popup!, 12)
  popup!.setAlwaysOnTop(true, 'screen-saver')
  popup!.showInactive()
  if (pendingConfirm) popup!.webContents.send('chat:event', pendingConfirm)
}

function openPopup(): void {
  if (capturing) return
  touchActivity()
  if (!popup || popup.isDestroyed()) createPopup()
  else fitChatWindow(popup, 'popup')
  popupOpenedAt = Date.now()
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[popup] open')
  positionChatForOpen(popup!, 12)
  popup!.setAlwaysOnTop(true, 'screen-saver')
  popup!.show()
  popup!.moveTop()
  popup!.focus()
  popup!.webContents.send('popup:focus')
  if (pendingConfirm) popup!.webContents.send('chat:event', pendingConfirm)
  welcomeEvent('popup')
}

/**
 * Одна кнопка между окнами диалога: из маленького в большое и обратно. Окно, из которого перешли,
 * закрывается, поэтому два открытых окна этой кнопкой сводятся в одно. Чат тот же: оба показывают текущий.
 * Большое окно открывается в последней оболочке: у Дипи или окном приложения «На весь экран».
 */
function switchChatWindow(to: 'popup' | 'panel'): void {
  if (to === 'panel') {
    hidePopup()
    openPanel('chat')
    return
  }
  if (panel && !panel.isDestroyed()) panel.hide()
  openPopup()
}

/**
 * Кнопки «На весь экран» и «Вернуть в окно»: большое окно меняет оболочку на той же вкладке и том же
 * разделе настроек. Новое окно встаёт на место старого, старое закрывается, когда новое показалось.
 */
function switchPanelShell(shell: PanelShell, view: PanelView, section: string | null, opts: { keepDialog?: boolean; remember?: boolean } = {}): void {
  if (opts.remember !== false) saveState({ panelShell: shell })
  const old = panel && !panel.isDestroyed() ? panel : null
  if (old && panelShells.get(old) === shell) {
    openPanel(view)
    return
  }
  if (!opts.keepDialog) hidePopup()
  panel = null
  pendingPanelSection = section
  const next = openPanel(view, shell)
  if (!old) return
  const drop = (): void => {
    if (!old.isDestroyed()) old.destroy()
  }
  next.once('show', drop)
  // окно не показалось (ошибка загрузки): старое всё равно уходит, чтобы не висело два
  setTimeout(drop, 5000)
}

function hidePopup(): void {
  if (popup && !popup.isDestroyed()) popup.hide()
}

function togglePopup(): void {
  if (popup && !popup.isDestroyed() && popup.isVisible()) {
    hidePopup()
    return
  }
  openPopup()
}

/* ---------------------- строка быстрого вопроса ---------------------- */

/** Ширина строки и зазор до силуэта Дипи. Высоту строка сообщает сама (mini:size): строка, карточка ответа. */
const MINI_WIDTH = 400
const MINI_GAP = 2
let miniHeight = 64
let miniSide: 'above' | 'below' | 'beside' = 'above'
let miniOpenedAt = 0

function createMini(): BrowserWindow {
  const win = new BrowserWindow({
    width: MINI_WIDTH,
    height: miniHeight,
    frame: false,
    transparent: true,
    roundedCorners: false,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: chatWebPrefs
  })
  mini = win
  watchVoiceWindow(win)
  win.setAlwaysOnTop(true, 'screen-saver')
  loadPage(win, 'mini')
  win.on('blur', () => {
    // задача идёт или ждёт ответа: строка остаётся, в ней «Остановить» и карточка вопроса
    if (working || pendingConfirm || capturing || pickingFiles) return
    if (Date.now() - miniOpenedAt < 600) return
    setTimeout(() => {
      if (!win.isDestroyed() && !win.isFocused() && !working && !pendingConfirm && !capturing && !dragOffset) win.hide()
    }, 200)
  })
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
  })
  win.on('closed', () => {
    if (mini === win) mini = null
  })
  return win
}

/**
 * Строка над Дипи по центру её силуэта. Сверху нет места (Дипи у верхнего края): под ней.
 * И снизу тесно: сбоку, слева или справа. Сторону узнаёт строка (mini:side): под Дипи карточка ниже строки.
 */
function placeMini(): void {
  if (!mini || mini.isDestroyed()) return
  const cb = chibiBounds()
  const area = displayFor(cb).workArea
  const width = Math.min(MINI_WIDTH, area.width - 16)
  const height = Math.min(miniHeight, area.height - 16)
  const b = cb ? boxOf(cb) : { x: area.x + area.width - 220, y: area.y + area.height - 220, width: 180, height: 200 }
  const clampX = (x: number): number => Math.min(Math.max(x, area.x + 8), area.x + area.width - width - 8)
  const clampY = (y: number): number => Math.min(Math.max(y, area.y + 8), area.y + area.height - height - 8)
  let side: 'above' | 'below' | 'beside'
  let x = clampX(b.x + b.width / 2 - width / 2)
  let y: number
  if (b.y - MINI_GAP - height >= area.y + 8) {
    side = 'above'
    y = b.y - MINI_GAP - height
  } else if (b.y + b.height + MINI_GAP + height <= area.y + area.height - 8) {
    side = 'below'
    y = b.y + b.height + MINI_GAP
  } else {
    side = 'beside'
    x = clampX(b.x - MINI_GAP - width >= area.x + 8 ? b.x - MINI_GAP - width : b.x + b.width + MINI_GAP)
    y = clampY(b.y + b.height / 2 - height / 2)
  }
  mini.setBounds({ x: Math.round(x), y: Math.round(y), width, height })
  if (side !== miniSide) {
    miniSide = side
    mini.webContents.send('mini:side', side)
  }
}

function openMini(startVoice = false): void {
  if (capturing) return
  touchActivity()
  const fresh = !mini || mini.isDestroyed()
  const win = fresh ? createMini() : mini!
  miniOpenedAt = Date.now()
  placeMini()
  const show = (): void => {
    if (win.isDestroyed()) return
    win.webContents.send('mini:side', miniSide)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.show()
    win.moveTop()
    win.focus()
    win.webContents.send('mini:open')
    if (startVoice) win.webContents.send('voice:toggle')
    if (pendingConfirm) win.webContents.send('chat:event', pendingConfirm)
  }
  if (fresh) win.once('ready-to-show', show)
  else show()
}

function hideMini(): void {
  if (mini && !mini.isDestroyed()) mini.hide()
}

function toggleMini(): void {
  if (mini && !mini.isDestroyed() && mini.isVisible()) hideMini()
  else openMini()
}

/* ------------------------- окна чата: действия из правил и app_control ------------------------- */

function miniIsVisible(): boolean {
  return Boolean(mini && !mini.isDestroyed() && mini.isVisible())
}

function popupIsVisible(): boolean {
  return Boolean(popup && !popup.isDestroyed() && popup.isVisible())
}

function bigIsVisible(): boolean {
  return Boolean(panel && !panel.isDestroyed() && panel.isVisible())
}

/** Открыть большое окно в нужной оболочке: у Дипи (float) или окно приложения (app). Диалог не закрывается. */
function openBigWindow(shell: PanelShell): void {
  if (presence !== 'awake') wake()
  const current = panel && !panel.isDestroyed() ? panel : null
  if (current && panelShells.get(current) === shell) {
    openPanel('chat')
    return
  }
  // выбор оболочки действием не меняет сохранённый выбор кнопок «На весь экран» / «Вернуть в окно»
  switchPanelShell(shell, 'chat', null, { keepDialog: true, remember: false })
}

function closeChatWindow(kind: 'mini' | 'dialog' | 'big', source: Source): string {
  const wasOpen = kind === 'mini' ? miniIsVisible() : kind === 'dialog' ? popupIsVisible() : bigIsVisible()
  const name = kind === 'mini' ? 'Строка быстрого вопроса' : kind === 'dialog' ? 'Маленькое окно чата' : 'Большое окно'
  if (!wasOpen) return `${name} и так ${kind === 'mini' ? 'закрыта' : 'закрыто'}.`
  if (kind === 'mini') hideMini()
  else if (kind === 'dialog') hidePopup()
  else panel?.hide()
  // окно мешало задаче: после ответа оно возвращается, чтобы пользователь его увидел
  if (source === 'agent' && working) {
    afterTurn.push(() => {
      if (kind === 'mini' && mini && !mini.isDestroyed() && !mini.isVisible()) openMini()
      if (kind === 'dialog' && popup && !popup.isDestroyed() && !popup.isVisible()) openPopup()
      if (kind === 'big' && panel && !panel.isDestroyed() && !panel.isVisible()) panel.showInactive()
    })
  }
  return `Закрыла ${kind === 'mini' ? 'строку быстрого вопроса' : kind === 'dialog' ? 'маленькое окно чата' : 'большое окно'}.${source === 'agent' && working ? ' Открою снова, когда закончу задачу.' : ''}`
}

/**
 * Клик по Дипи без правил «Расширенные возможности» → «Настройка кликов»: настройка «Клик по Дипи
 * открывает» (ui.clickOpens). Пока идёт «Знакомство» и пока нет ключа API, всегда маленькое окно:
 * обучение показывает его, а ключ вставляется в его поле.
 */
function openOnClick(): void {
  const mode = welcomeActive() || !hasApiKey() ? 'popup' : String(get('ui.clickOpens'))
  if (mode === 'panel') openPanel('chat')
  else if (mode === 'mini') toggleMini()
  else togglePopup()
}

/* ---------- «Расширенные возможности» → «Настройка кликов» ---------- */

function clickRules(): ClickRule[] {
  return parseClickRules(get('clicks.rules'))
}

function readClickMods(raw: unknown): ClickMods {
  if (!raw || typeof raw !== 'object') return {}
  const m = raw as Record<string, unknown>
  return { ctrl: m.ctrl === true, alt: m.alt === true, shift: m.shift === true }
}

interface ClickSeries {
  count: number
  mods: string
  list: ClickMod[]
  timer: NodeJS.Timeout | null
}

let clickSeries: ClickSeries | null = null

function sendClickCounter(state: ClickCounterState | null): void {
  if (chibi && !chibi.isDestroyed()) chibi.webContents.send('clicks:counter', state)
}

/** Сбросить незаконченную серию кликов (настройки поменялись, персонаж спрятался). */
function resetClickSeries(): void {
  if (clickSeries?.timer) clearTimeout(clickSeries.timer)
  clickSeries = null
  sendClickCounter(null)
}

async function runClickActions(actions: ClickRuleAction[]): Promise<void> {
  for (const action of actions) {
    try {
      if (action.type === 'animation') {
        showAnimations([action.name], Number(action.seconds) || 0)
      } else {
        await runAbility(action.name, (action.args ?? {}) as Args, 'user')
      }
    } catch (err) {
      console.error('[clicks] действие не выполнено:', action.name, err)
    }
  }
}

/** Серия кликов закончилась: выполнить правило (точное число или ближайшее меньшее). */
function flushClickSeries(): void {
  const series = clickSeries
  if (!series) return
  if (series.timer) clearTimeout(series.timer)
  clickSeries = null
  const rule = findClickRule(clickRules(), series.list, series.count)
  if (!rule) {
    sendClickCounter(null)
    return
  }
  if (get('clicks.counterAfterAction') !== false) sendClickCounter(null)
  void runClickActions(rule.actions)
}

/**
 * Клик по Дипи: знакомство и отсутствие ключа — малое окно, как раньше. Есть правила кликов —
 * копим серию до паузы clicks.delay и показываем счётчик; нет правил — ui.clickOpens.
 */
function handleChibiClick(mods: ClickMods): void {
  if (welcomeActive() || !hasApiKey()) {
    openOnClick()
    return
  }
  const rules = clickRules()
  if (!hasClickRules(rules)) {
    openOnClick()
    return
  }
  const list = modsOf(mods)
  const key = modsKey(list)
  // модификаторы сменились: прошлая серия завершается сразу, без ожидания паузы
  if (clickSeries && clickSeries.mods !== key) flushClickSeries()
  // новый клик откладывает конец серии: пауза clicks.delay считается после последнего клика.
  // Без отмены прошлого таймера серию обрывал таймер первого клика — через delay от её начала
  if (clickSeries?.timer) clearTimeout(clickSeries.timer)
  const count = Math.min(99, (clickSeries?.count ?? 0) + 1)
  const series: ClickSeries = { count, mods: key, list, timer: null }
  const delay = Math.max(150, Number(get('clicks.delay') ?? 400) || 400)
  series.timer = setTimeout(flushClickSeries, delay)
  clickSeries = series
  if (get('clicks.showCounter') !== false) {
    sendClickCounter({ count, target: nextClickTarget(rules, list, count), mods: list })
  }
}

function startTopmostGuard(): void {
  if (topmostTimer) clearInterval(topmostTimer)
  topmostTimer = setInterval(() => {
    // Дипи «поверх всех» или под большим окном, если зашла под него (src/main/cover.ts)
    restack()
    if (popup && !popup.isDestroyed() && popup.isVisible()) popup.setAlwaysOnTop(true, 'screen-saver')
    if (mini && !mini.isDestroyed() && mini.isVisible()) mini.setAlwaysOnTop(true, 'screen-saver')
    if (isPilotActive() && shield && !shield.isDestroyed() && shield.isVisible()) shield.setAlwaysOnTop(true, 'screen-saver')
  }, 5000)
}

function touchActivity(): void {
  lastActivity = Date.now()
}

function clearSleepTimer(): void {
  if (sleepTimer) clearTimeout(sleepTimer)
  sleepTimer = null
}

function resetSleepTimer(): void {
  clearSleepTimer()
  if (presence !== 'awake' || working || isPilotActive()) return
  // «Засыпать через»: точное время или случайное из диапазона, заново после каждого действия
  const timeout = spanSeconds('presence.sleepAfter') * 1000
  const remaining = lastActivity + timeout - Date.now()
  const check = (): void => {
    // перетаскивание, снимок, мастер или обучение на экране: не засыпать
    if (recording || dragOffset || capturing || welcomeActive()) touchActivity()
    // идёт (прогулка, «Не мешать работе»): засыпает, когда дойдёт, а не посреди пути
    if (isWalking()) {
      sleepTimer = setTimeout(check, 1000)
      return
    }
    if (Date.now() - lastActivity >= timeout) goSleep()
    else resetSleepTimer()
  }
  sleepTimer = setTimeout(check, Math.max(0, remaining))
}

function wake(): void {
  clearHideTimer()
  hiddenOnPurpose = false
  if (!chibi || chibi.isDestroyed()) createChibi()
  const wasAsleep = presence !== 'awake'
  presence = 'awake'
  if (!chibi!.isVisible()) chibi!.showInactive()
  if (wasAsleep) {
    wakeUp()
    chibiMode('wake')
    broadcastPresence()
    rebuildTray()
  }
  touchActivity()
  resetSleepTimer()
}

function goSleep(): void {
  if (presence !== 'awake') return
  stopWalk('sleep')
  clearSleepTimer()
  stopDrag(true)
  presence = 'asleep'
  hidePopup()
  hideMini()
  fallAsleep()
  chibiMode('sleep')
  broadcastPresence()
  rebuildTray()
  // «Прятаться после сна через»: 0 — спит на экране, пока не разбудят
  const vanish = spanSeconds('presence.vanishAfter')
  if (vanish <= 0) return
  sleepTimer = setTimeout(() => {
    sleepTimer = null
    if (presence !== 'asleep') return
    presence = 'hidden'
    chibi?.hide()
    broadcastPresence()
    rebuildTray()
  }, vanish * 1000)
}

/** Настройки на нужном блоке: «Управлять профилями…» у поля ввода, инструмент open_settings. */
function openSettingsSection(section: string): void {
  // окно, которое ещё грузится, получит раздел при загрузке: сообщение до неё потерялось бы
  const loading = !panel || panel.isDestroyed() || panel.webContents.isLoading()
  if (loading) pendingPanelSection = section
  openPanel('settings')
  if (!loading) panel?.webContents.send('panel:section', section)
}

/** Профиль погружения чата: запись в index.json и рассылка окнам, где этот чат открыт. */
function setChatProfile(sessionId: string, profileId: string): { ok: boolean; profileId: string } {
  if (!setSessionProfileId(sessionId, profileId)) return { ok: false, profileId: sessionProfileId(sessionId) }
  const resolved = sessionProfileId(sessionId)
  broadcast('immersion:chatProfile', { sessionId, profileId: resolved })
  return { ok: true, profileId: resolved }
}

function openPanel(view: PanelView = 'chat', shell: PanelShell = panelShell()): BrowserWindow {
  pendingPanelView = view
  // панель создаётся при первом открытии и показывается после первой отрисовки: без пустой рамки.
  // Вкладку новое окно берёт из pendingPanelView при загрузке. Повтор вкладки в ready-to-show под
  // нагрузкой приходил после переключения на другую вкладку и возвращал окно на прежнюю.
  const fresh = !panel || panel.isDestroyed()
  const win = fresh ? createPanel(shell) : panel!
  // окно у Дипи встаёт рядом с ней; окно приложения открывается там, где его оставили
  if (!isAppWindow(win)) positionChatForOpen(win, 14)
  if (fresh) {
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return
      if (appStartsMaximized.has(win)) win.maximize()
      win.show()
      win.focus()
      welcomeEvent('panel')
    })
    return win
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (!win.webContents.isLoading()) win.webContents.send('panel:view', view)
  welcomeEvent('panel')
  return win
}

/** Аварийный возврат: остановить задачу и снять блокировку ввода. */
function panic(): void {
  cancelVoice()
  const wasPilot = isPilotActive()
  stopGeneration()
  exitPilot('panic')
  if (shield && !shield.isDestroyed()) shield.hide()
  if (wasPilot || working) chibiMode('relieved')
  console.log('[panic] stopped task and released input')
}

/** Оба окна показывают вложения общего чата. Только глобальному хоткею нужно открыть диалог. */
async function attachScreenshot(source: 'chat' | 'hotkey'): Promise<void> {
  if (attaching || capturing) return
  if (isBusy()) {
    if (source === 'hotkey') openPopup()
    return
  }
  attaching = true
  try {
    const shot = await captureScreenNow()
    if (source === 'hotkey') {
      if (presence !== 'awake') wake()
      if (!popup?.isVisible()) openPopup()
    }
    if (shot) {
      setAttachment(shot)
      welcomeEvent('screen')
    } else sendChatEvent('chat:error', { message: 'Не удалось сделать снимок экрана.' })
  } finally {
    attaching = false
  }
}

/**
 * Снимок экрана. Снимок самой Дипи (agent): она видит себя, маленький диалог и большое окно, скрыта только рамка
 * управления ПК (настройка vision.seeSelf). Снимок по горячей клавише (hotkey): диалог прячется, чтобы не закрывать
 * экран; моделька видна по настройке vision.hotkeyShowsDeepe. Скрытые окна исключаются из захвата (Windows),
 * DOM и фокус диалога сохраняются.
 */
async function withCaptureWindows<T>(kind: CaptureKind, take: () => Promise<T>): Promise<T> {
  if (capturing) throw new Error('Снимок экрана уже выполняется.')
  capturing = true
  touchActivity()
  const seeSelf = kind === 'agent' && get('vision.seeSelf') !== false
  const showDeepe = kind === 'agent' ? seeSelf : get('vision.hotkeyShowsDeepe') !== false
  const dialog = !seeSelf && popup?.isVisible() ? popup : null
  const focused = dialog?.isFocused()
  // строка быстрого вопроса тоже уходит со снимка: она над Дипи и закрывает экран
  const quick = !seeSelf && mini?.isVisible() ? mini : null
  const quickFocused = quick?.isFocused()
  const hidden = (seeSelf ? [shield] : showDeepe ? [panel, popup, mini, shield] : [chibi, panel, popup, mini, shield]).filter(
    (win): win is BrowserWindow => Boolean(win && !win.isDestroyed())
  )
  try {
    dialog?.hide()
    quick?.hide()
    if (process.platform === 'win32') {
      for (const win of hidden) win.setContentProtection(true)
    }
    // Windows применяет исключения при следующей композиции рабочего стола.
    return await take()
  } finally {
    if (process.platform === 'win32') {
      for (const win of hidden) if (!win.isDestroyed()) win.setContentProtection(false)
    }
    capturing = false
    if (dialog && !dialog.isDestroyed() && !quitting) {
      if (focused) dialog.show()
      else dialog.showInactive()
    }
    if (quick && !quick.isDestroyed() && !quitting) {
      if (quickFocused) quick.show()
      else quick.showInactive()
    }
  }
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, 50) : []
}

/** Что не прикрепилось: строкой в ленте окна чата. */
function reportAttachErrors(errors: string[]): void {
  if (errors.length > 0) sendChatEvent('chat:notice', { message: errors.join(' ') })
}

/** Файлы по путям → вложения следующего сообщения (пределы из «Файлы в чате»). Ответ: что не прикрепилось. */
async function attachPaths(paths: string[]): Promise<string[]> {
  const errors: string[] = []
  for (const path of paths) {
    if (attachmentRoom() <= 0) {
      errors.push(`Не больше ${maxFiles()} файлов в одном сообщении (Настройки → Файлы в чате).`)
      break
    }
    const att = await stageAttachment(path).catch((err: unknown) => `«${basename(path)}»: не удалось приложить (${err instanceof Error ? err.message : String(err)}).`)
    if (typeof att === 'string') errors.push(att)
    else errors.push(...addAttachments([att]))
  }
  reportAttachErrors(errors)
  return errors
}

/** Вложения с телефона: только файлы из папки входящих (userData/remote-inbox). */
async function attachInboxFiles(paths: string[]): Promise<string[]> {
  const valid: string[] = []
  const errors: string[] = []
  for (const path of paths) {
    const file = await inboxFile(path)
    if (file) valid.push(file)
    else errors.push(`Файл с телефона не найден: ${basename(String(path))}`)
  }
  reportAttachErrors(errors)
  return valid.length > 0 ? [...errors, ...(await attachPaths(valid))] : errors
}

/** Ctrl+V картинки: первая картинка из буфера обмена (асинхронный clipboard Electron 45). */
async function pasteImage(): Promise<void> {
  try {
    for (const item of await clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'))
      if (!type) continue
      const blob = await item.getType(type)
      if (!(blob instanceof Blob)) continue
      const img = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))
      const stamp = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }).replace(':', '-')
      const att = await stageImage(img, `Картинка из буфера ${stamp}.png`)
      if (typeof att === 'string') break
      reportAttachErrors(addAttachments([att]))
      return
    }
    sendChatEvent('chat:notice', { message: 'В буфере обмена нет картинки.' })
  } catch (err) {
    sendChatEvent('chat:notice', { message: `Не удалось взять картинку из буфера: ${err instanceof Error ? err.message : String(err)}` })
  }
}

/** «Закреплено → Файлы…» (плагин «Расширенные возможности»): окно выбора, файлы закрепляются в чате. */
async function pickPinFiles(parent: BrowserWindow | null, sessionId: string): Promise<ReturnType<typeof pinFiles> | null> {
  const options: Electron.OpenDialogOptions = {
    title: 'Закрепить файлы или картинки в чате',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Картинки, текст, PDF и Word', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'pdf', 'docx', 'txt', 'md', 'csv', 'json', 'log', 'xml', 'yaml', 'yml', 'ini', 'ts', 'js', 'py', 'cs', 'html', 'css'] },
      { name: 'Все файлы', extensions: ['*'] }
    ]
  }
  pickingFiles = true
  try {
    const res = parent && parent !== popup ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    return res.canceled ? null : await pinFiles(sessionId, res.filePaths)
  } finally {
    pickingFiles = false
    if (parent === popup) openPopup()
  }
}

/**
 * Диалог «Папка проекта». Корень диска, папка профиля и системные папки не подходят: Дипи получила
 * бы доступ ко всему их содержимому.
 */
async function pickProjectDir(parent: BrowserWindow | null): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: 'Папка проекта этого чата',
    buttonLabel: 'Выбрать папку',
    properties: ['openDirectory', 'createDirectory']
  }
  const res = parent && parent !== popup ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
  if (res.canceled || !res.filePaths[0]) return null
  const dir = await realPath(res.filePaths[0])
  const broad = [homedir(), process.env.SystemRoot ?? 'C:\\Windows', process.env.ProgramFiles ?? '', process.env['ProgramFiles(x86)'] ?? '']
  if (dirname(dir) === dir || broad.some((b) => b && samePath(b, dir))) {
    throw new Error(`Папка ${dir} слишком широкая для проекта: Дипи получила бы доступ ко всему внутри. Выберите папку самого проекта.`)
  }
  return dir
}

/** 📎: окно выбора файлов Windows. */
async function pickFiles(parent: BrowserWindow | null): Promise<void> {
  const options: Electron.OpenDialogOptions = {
    title: 'Прикрепить файлы или фото',
    properties: ['openFile', 'multiSelections'],
    // любой файл: тексты и документы читаются, архивы распаковываются, остальное приходит путём
    filters: [
      { name: 'Все файлы', extensions: ['*'] },
      { name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
      { name: 'Документы и таблицы', extensions: ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'txt', 'md', 'csv', 'json'] },
      { name: 'Архивы', extensions: ['zip', 'tar', 'gz', 'tgz'] }
    ]
  }
  // маленький диалог прячется при потере фокуса: окно выбора открываем без родителя, диалог держим открытым
  pickingFiles = true
  try {
    const res = parent && parent !== popup ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    if (!res.canceled) await attachPaths(res.filePaths)
  } finally {
    pickingFiles = false
    if (parent === popup) openPopup()
  }
}

/** Окна Дипи для пояснения к её снимку: моделька (силуэт) и открытые окна чата. */
function selfWindowsForShot(): SelfWindow[] {
  const out: SelfWindow[] = []
  // «Видеть себя» выключено: на снимке её нет, и пояснения о ней тоже
  if (get('vision.seeSelf') === false) return out
  if (chibi && !chibi.isDestroyed() && chibi.isVisible()) {
    const box = boxOf(chibi.getBounds())
    const orb = get('character.form') === 'orb' ? orbCircle(box) : null
    out.push({
      // у сферы на снимке занят только её круг
      label: orb ? 'Ты (сфера Дипи)' : 'Ты (моделька Дипи)',
      bounds: orb ? { x: Math.round(orb.x - orb.r), y: Math.round(orb.y - orb.r), width: Math.round(orb.r * 2), height: Math.round(orb.r * 2) } : box,
      hint: 'Клик по тебе проходит в окно под тобой, но на снимке ты его закрываешь: чтобы увидеть, что под тобой, отойди (app_control walk или move) и сними экран снова.'
    })
  }
  if (popup && !popup.isDestroyed() && popup.isVisible()) {
    out.push({ label: 'Твой маленький диалог', bounds: popup.getBounds(), hint: 'Если мешает, закрой: app_control close_windows, which=dialog.' })
  }
  if (panel && !panel.isDestroyed() && panel.isVisible() && !panel.isMinimized()) {
    out.push({ label: 'Твоё большое окно', bounds: panel.getBounds(), hint: 'Если мешает, закрой: app_control close_windows, which=panel.' })
  }
  return out
}

/** Клик насквозь через модельку: окно Дипи пропускает мышь, пока идёт клик (цикл курсора это учитывает). */
async function withChibiPassThrough<T>(fn: () => Promise<T>): Promise<T> {
  clickThrough += 1
  if (chibi && !chibi.isDestroyed()) {
    chibi.setIgnoreMouseEvents(true)
    ignoringChibi = true
  }
  try {
    // Windows пересчитывает окно под курсором при следующем движении мыши
    await new Promise((resolve) => setTimeout(resolve, 30))
    return await fn()
  } finally {
    clickThrough -= 1
  }
}

/* ------------------------------ возможности ------------------------------ */

const TARGET_RU: Record<Target, string> = {
  left: 'влево',
  right: 'вправо',
  'left-edge': 'к левому краю',
  'right-edge': 'к правому краю',
  center: 'в центр экрана',
  'bottom-left': 'в левый нижний угол',
  'bottom-right': 'в правый нижний угол',
  'top-left': 'в левый верхний угол',
  'top-right': 'в правый верхний угол',
  cursor: 'к курсору',
  home: 'на своё место',
  random: 'немного прогуляться',
  point: 'в указанное место'
}

/** to=point: точка x, y последнего снимка в координатах экрана. Ошибка — строка для модели. */
function pointArg(args: Args): Electron.Point | string {
  const x = Number(args.x)
  const y = Number(args.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Для to=point нужны x и y в пикселях последнего снимка.'
  return shotPoint(x, y)
}

/** Пойти (или мгновенно встать) так, чтобы центр модельки оказался в точке p. Возвращает длительность ходьбы в мс. */
function goToPoint(p: Electron.Point, pace: Pace, jump: boolean): number {
  if (!chibi || chibi.isDestroyed() || !chibi.isVisible()) return -1
  const b = chibi.getBounds()
  const display = screen.getDisplayNearestPoint(p)
  // на другой монитор не дойти: перепрыгиваем
  if (jump || display.id !== displayFor(b).id) {
    const size = chibiSize(display)
    const at = pointTarget({ ...b, width: size.width, height: size.height }, display, p)
    chibi.setBounds({ x: at.x, y: at.y, width: size.width, height: size.height })
    afterMove()
    return 0
  }
  return walkTo(chibi, pointTarget(b, display, p), pace, () => afterMove(), Number(get('walk.speed')) || 1)
}

let hideTimer: NodeJS.Timeout | null = null
let wanderTimer: NodeJS.Timeout | null = null
/** Действия модели, которые нельзя делать посреди ответа (новый чат, выход): выполняются, когда ответ закончен. */
const afterTurn: Array<() => void> = []

function clearHideTimer(): void {
  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = null
}

function minutesText(n: number): string {
  if (n % 60 === 0) {
    const h = n / 60
    return h === 1 ? 'час' : `${h} ${h % 10 >= 2 && h % 10 <= 4 && (h % 100 < 12 || h % 100 > 14) ? 'часа' : 'часов'}`
  }
  const word = n % 10 === 1 && n % 100 !== 11 ? 'минуту' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'минуты' : 'минут'
  return `${n} ${word}`
}

/** Спрятаться сразу: окно исчезает, с minutes возвращается само. */
function hideNow(minutes?: number): string {
  stopWalk('hide')
  clearHideTimer()
  if (presence === 'hidden' && !minutes) return 'Я и так спрятана.'
  clearSleepTimer()
  stopDrag(true)
  hidePopup()
  if (presence === 'awake') fallAsleep()
  presence = 'hidden'
  hiddenOnPurpose = true
  chibi?.hide()
  broadcastPresence()
  rebuildTray()
  if (minutes) {
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (presence !== 'awake') wake()
    }, minutes * 60_000)
    return `Прячусь. Вернусь через ${minutesText(minutes)}.`
  }
  const hotkey = String(get('hotkeys.toggle') || '').trim()
  return `Прячусь. Позови меня: «покажись» в панели, клик по значку в трее${hotkey ? ` или ${hotkey}` : ''}.`
}

/** Мониторы по порядку: основной первый, остальные слева направо. */
function orderedDisplays(): Electron.Display[] {
  const primary = screen.getPrimaryDisplay()
  const others = screen
    .getAllDisplays()
    .filter((d) => d.id !== primary.id)
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
  return [primary, ...others]
}

/** Персонаж ушёл с места: диалог следует за ним до первого ручного перемещения диалога. */
function afterMove(): void {
  if (!chibi || chibi.isDestroyed()) return
  const b = chibi.getBounds()
  saveState({ chibiPos: chibiSavePos(b) })
  if (popup && !popup.isDestroyed() && popup.isVisible() && chatPlacement.get(popup) === 'beside') {
    const { width, height } = popup.getBounds()
    const pos = besideChibi(b, width, height)
    popup.setBounds({ x: pos.x, y: pos.y, width, height })
  }
}

/** Пойти к цели. Возвращает длительность в мс, 0 — уже на месте, -1 — некому идти. */
function startWalk(to: Target, pace: Pace): number {
  if (!chibi || chibi.isDestroyed() || !chibi.isVisible()) return -1
  const b = chibi.getBounds()
  const distance = WANDER_DISTANCE[String(get('walk.distance'))] ?? WANDER_DISTANCE.medium
  const point = targetPoint(to, b, displayFor(b), undefined, distance)
  return walkTo(
    chibi,
    point,
    pace,
    (reason) => {
      if (process.env['DEEPE_DEBUG_WALK']) console.log('[walk] end', reason, JSON.stringify(chibi?.getBounds()))
      afterMove()
    },
    Number(get('walk.speed')) || 1
  )
}

/** Мгновенно встать в точку, в том числе на другом мониторе. */
function jumpTo(to: Target, display: Electron.Display): void {
  if (!chibi || chibi.isDestroyed()) return
  const b = chibi.getBounds()
  const size = chibiSize(display)
  const same = displayFor(b).id === display.id
  // «влево»/«куда-нибудь» на чужом мониторе не имеют смысла: встаём на обычное место
  const target: Target = !same && ['left', 'right', 'random'].includes(to) ? 'home' : to
  const from = same ? b : { x: display.workArea.x, y: display.workArea.y, width: size.width, height: size.height }
  const p = targetPoint(target, { ...from, width: size.width, height: size.height }, display)
  chibi.setBounds({ x: p.x, y: p.y, width: size.width, height: size.height })
  afterMove()
}

function updateText(st = getUpdateState()): string {
  switch (st.status) {
    case 'idle':
      return 'ещё не проверялись'
    case 'checking':
      return 'проверяю…'
    case 'available':
      return `есть версия ${st.version ?? ''}, скачиваю`.replace('  ', ' ')
    case 'downloading':
      return `скачиваю обновление, ${Math.round(st.percent ?? 0)}%`
    case 'downloaded':
      return `версия ${st.version ?? ''} скачана, можно установить`
    case 'none':
      return 'новых версий нет'
    case 'error':
      return `ошибка: ${st.message ?? 'неизвестно'}`
    default:
      return st.message ?? 'выключены'
  }
}

/** Где на мониторе стоит персонаж, словами. */
function placeText(b: Electron.Rectangle, d: Electron.Display): string {
  const wa = d.workArea
  const fx = (b.x + b.width / 2 - wa.x) / wa.width
  const fy = (b.y + b.height / 2 - wa.y) / wa.height
  const col = fx < 0.33 ? 'слева' : fx > 0.66 ? 'справа' : 'по центру'
  const row = fy < 0.33 ? 'вверху' : fy > 0.66 ? 'внизу' : 'посередине'
  return row === 'посередине' && col === 'по центру' ? 'в центре' : `${row} ${col}`
}

async function statusText(brief = false): Promise<string> {
  const b = chibiBounds()
  const displays = orderedDisplays()
  const d = displayFor(b)
  const index = displays.findIndex((x) => x.id === d.id) + 1
  const presenceRu = presence === 'awake' ? 'на экране' : presence === 'asleep' ? 'сплю' : 'спрятана'
  const spend = summary()
  const limits = computeState()
  const balance = await fetchBalance(false)
  if (brief) {
    // «Экономия» → краткие ответы инструментов: только главное, без окна, «Погружения», обновлений и памяти
    return [
      `Версия ${app.getVersion()}.`,
      `Состояние: ${presenceRu}${isWalking() ? ', иду' : ''}${isPilotActive() ? ', управляю ПК' : ''}${working ? ', работаю над задачей' : ''}.`,
      balance.ok
        ? `Баланс DeepSeek: ${balance.total ?? '?'} ${balance.currency ?? ''}`.trimEnd() + '.'
        : balance.error === 'no-key'
          ? 'Баланс: нет API-ключа.'
          : 'Баланс: не удалось узнать.',
      `Траты: сегодня $${spend.today.cost.toFixed(4)}, за месяц $${spend.month.cost.toFixed(4)}.`,
      limitsLine(limits),
      'Полностью: status с brief: false.'
    ].join('\n')
  }
  const lines = [
    `Версия ${app.getVersion()}.`,
    `Состояние: ${presenceRu}${isWalking() ? ', иду' : ''}${isPilotActive() ? ', управляю ПК' : ''}${working ? ', работаю над задачей' : ''}.`,
    b ? `Экран: монитор ${index} из ${displays.length}, ${placeText(b, d)}; окно ${b.width}×${b.height}, размер ${get(scaleKeyFor(get('character.form')))}×, облик: ${get('character.form') === 'orb' ? 'сфера' : 'моделька'}.` : 'Окна персонажа нет.',
    balance.ok
      ? `Баланс DeepSeek: ${balance.total ?? '?'} ${balance.currency ?? ''}`.trimEnd() + '.'
      : balance.error === 'no-key'
        ? 'Баланс: нет API-ключа.'
        : `Баланс: не удалось узнать (${balance.error ?? 'ошибка'}).`,
    `Траты: сегодня $${spend.today.cost.toFixed(4)} (${spend.today.requests} запросов), за месяц $${spend.month.cost.toFixed(4)}.`,
    limitsLine(limits),
    `«Погружение»: ${getImmersionConfig().enabled ? 'включено' : 'выключено'}${activeSession() ? `, профиль этого чата «${getProfile(sessionProfileId(activeSession() ?? '')).name}»` : ''} (подробно: get_settings section=immersion).`,
    `Обновления: ${updateText()}.`,
    `Память: ${memoryFacts().length} фактов.`,
    `Мои изменения настроек: ${activeChanges().length > 0 ? activeChanges().map((c) => `${c.label} ${c.before} → ${c.after}`).join('; ') : 'нет'}.`
  ]
  return lines.join('\n')
}

/** Лимиты одной строкой для status: остаток каждого включённого лимита и когда обнулится. */
function limitsLine(state: LimitState): string {
  if (!state.enabled) return 'Лимиты выключены.'
  const on = state.limits.filter((l) => l.enabled)
  if (on.length === 0) return 'Лимиты включены, но ни один не задан.'
  const parts = on.map((l) => {
    const reset = l.kind !== 'rolling' && l.resetsAt ? `, обнулится ${resetText(l.resetsAt)}` : l.idle ? ', окно откроет первый запрос' : ''
    return `«${l.title}» ${limitText(l)}: потрачено $${l.spent.toFixed(4)}, осталось ${Math.round(l.percent)}%${l.exceeded ? ' (исчерпан)' : ''}${reset}`
  })
  return `Лимиты${state.hasPassword ? ' (защищены паролем)' : ''}: ${parts.join('; ')}.`
}

/** Уровень участника словами: «как в чате (high)», «без размышления», «max». */
function effortWords(effort: string): string {
  if (effort === 'inherit') return `как в чате (${get('model.thinking') === false ? 'без размышления' : effortLabel(String(get('model.reasoningEffort') ?? 'high'))})`
  return effort === 'none' ? 'без размышления' : effort
}

/** «Погружение» для get_settings: только чтение, меняет пользователь в Настройки → Погружение. */
function immersionSettingsText(): string {
  const cfg = getImmersionConfig()
  const chatModel = String(get('model.chatModel') ?? '')
  const sessionId = activeSession()
  const chatProfile = sessionId ? getProfile(sessionProfileId(sessionId)) : null
  const names = new Map(cfg.profiles.map((p) => [p.id, p.name]))
  const lim = cfg.limits
  const lines = [
    'Погружение (immersion): видишь всё, меняет пользователь (Настройки → Погружение; тумблер и выбор профиля — у поля ввода в чате).',
    `- Тумблер «Погружение» в чате: ${cfg.enabled ? 'включён' : 'выключен'}. Режим: аналитики готовят варианты, проверяющие ищут ошибки, ты сверяешь и отвечаешь сама.`,
    `- Профиль этого чата: ${chatProfile ? `«${chatProfile.name}»` : 'нет активного чата'}; новый чат получит «${names.get(cfg.lastProfileId) ?? 'Стандартный'}».`,
    `- Для всех профилей: шаги Дипи ${lim.steps.unlimited ? 'без ограничения' : `не больше ${lim.steps.limit}`}; повторные консультации ${lim.consult.mode === 'off' ? 'выключены' : lim.consult.mode === 'limit' ? `не больше ${lim.consult.limit} на задачу` : 'по твоему решению без ограничения'}; напоминание о расходе ${lim.remindEveryUsd === null ? 'выключено' : `каждые $${lim.remindEveryUsd}`}. Деньги — в разделе limits (недельный и «Погружение»).`,
    `- Профили (${cfg.profiles.length}):`
  ]
  const roleNames = new Map(cfg.roles.map((r) => [r.id, r.name]))
  // роль и фокус карточки: «, роль «Факты и логика», фокус: цена»
  const shape = (c: AdvisorCard): string => `${c.roleId && roleNames.has(c.roleId) ? `, роль «${roleNames.get(c.roleId)}»` : ''}${c.focus ? `, фокус: ${c.focus}` : ''}`
  for (const p of cfg.profiles) {
    const analysts = p.analysts.map((a, i) => `А${i + 1} ${a.model || `как в чате (${chatModel})`}, ${effortWords(a.effort)}${shape(a)}`).join('; ')
    const rounds = p.rounds.map((r, ri) => r.reviewers.map((c, i) => `П${ri + 1}.${i + 1} ${c.model || `как в чате (${chatModel})`}, ${effortWords(c.effort)}${shape(c)}`).join('; ')).join(' | ')
    const lead = deepeModelFor(p)
    const helpers = p.helpers.enabled
      ? `помощники от тебя: до ${p.helpers.max} на задачу, ${p.helpers.model || `как в чате (${chatModel})`}, ${effortWords(p.helpers.effort)}`
      : 'помощники от тебя выключены'
    lines.push(
      `  «${p.name}»: аналитики: ${analysts}; проверка: ${rounds || 'нет'}; ты (ведущая): ${lead.model}, уровень ${p.deepe.effort}${lead.effort && lead.effort !== p.deepe.effort ? ` (в запросе ${lead.effort})` : ''}, лимит токенов ${p.deepe.maxTokens ?? 'авто'}; разведение по фокусу ${p.spread ? 'включено' : 'выключено'}; ${helpers}.`
    )
  }
  lines.push(`- Роли участников (${cfg.roles.length}, одни на все профили; основа: Вариант ставится на место аналитика, Проверка на место проверяющего, Свободная на любое место и отвечает заметкой):`)
  for (const r of cfg.roles) {
    const used = roleUsage(cfg, r.id)
    lines.push(
      `  «${r.name}» · ${ROLE_BASE_LABELS[r.base]} · ${used.cards > 0 ? `назначена: ${plural(used.cards, 'карточка', 'карточки', 'карточек')} (${used.profiles.map((n) => `«${n}»`).join(', ')})` : 'не назначена'} · ${r.prompt.replace(/\s+/g, ' ').slice(0, 160)}${r.prompt.length > 160 ? '…' : ''}`
    )
  }
  if (cfg.drafts.length > 0) lines.push(`- Помощники, которых ты создавала (черновики, пользователь может сохранить их ролью): ${cfg.drafts.map((d) => `«${d.name}» (${d.source})`).join(', ')}.`)
  return lines.join('\n')
}

/** Условие поля словами: нужно «Облик» = Сфера без модельки. */
function showIfText(f: FieldDef): string {
  return (f.showIf ?? [])
    .map((c) => {
      const dep = fieldByKey(c.key)
      return `нужно «${dep?.label ?? c.key}» = ${c.values.map((v) => formatValue(dep, v)).join(' или ')}`
    })
    .join(', ')
}

/**
 * get_settings: каждая настройка с текущим значением, вариантами, пояснением и пометкой, кто её меняет.
 * Значения ключа и адреса API не показываем. Всё собирается из схемы, новые настройки попадают сюда сами.
 */
function settingsText(section?: string, brief = false): string {
  const ids = SETTINGS_SECTIONS.map((s) => s.id)
  if (section && !ids.includes(section)) return `Нет раздела ${section}. Разделы: ${ids.join(', ')}.`
  const sections = section ? SCHEMA.filter((s) => s.id === section) : SCHEMA
  if (brief) {
    // «Экономия» → краткие ответы инструментов: ключ = значение, без пояснений, вариантов и условий
    if (section === 'immersion') return immersionSettingsText()
    const rows: string[] = []
    if (!section) rows.push(`immersion: ${getImmersionConfig().enabled ? 'включено' : 'выключено'} (подробно: section=immersion)`)
    for (const sec of sections) {
      if (sec.id === 'limits') rows.push(limitsLine(computeState()) + (hasLimitsPassword() ? ' (защищено паролем)' : ''))
      const parts = sec.fields
        .filter((f) => f.type !== 'password' && f.key !== 'model.baseUrl')
        .map((f) => `${f.key}=${formatValue(f, get(f.key))}`)
      if (parts.length > 0) rows.push(`${sec.id}: ${parts.join('; ')}`)
    }
    return `Настройки (кратко; полная форма — get_settings с brief: false):\n${rows.join('\n')}`
  }
  const lines: string[] = [
    'Пометки. «Меняешь сама через карточку»: set_setting, пользователь подтверждает в карточке. «Защитная»: так же, но нельзя, если в этом чате ты уже читала внешний текст (сайт, файл, вывод команды). «Только пользователь»: предложи открыть настройки (open_settings).'
  ]
  const locked = hasLimitsPassword()
  for (const sec of sections) {
    lines.push('', `${sec.title} (${sec.id}):${sec.id === 'limits' && locked ? ' защищены паролем, меняет и сбрасывает только пользователь.' : ''}`)
    if (sec.description) lines.push(`  ${sec.description}`)
    if (sec.id === 'limits') lines.push(`- Сейчас: ${limitsLine(computeState())}`)
    for (const f of sec.fields) {
      if (f.type === 'password' || f.key === 'model.baseUrl') {
        lines.push(`- ${f.key} (${f.label}): значение скрыто; только пользователь`)
        continue
      }
      const value = formatValue(f, get(f.key))
      if (sec.id === 'limits' && locked) {
        lines.push(`- ${f.key} (${f.label}) = ${value}; только пользователь (пароль лимитов)`)
        continue
      }
      // поле с условием (showIf) сейчас ничего не меняет: Дипи не предлагает его зря
      const idle = fieldVisible(f, getValues()) ? '' : `; сейчас не действует (${showIfText(f)})`
      lines.push(`- ${settingLine(f)}. Сейчас: ${value}${idle}`)
    }
    // «Погружение» живёт в своём файле, а в настройках — сразу после модели
    if (sec.id === 'model' && !section) lines.push(immersionSettingsText())
  }
  if (section === 'immersion') lines.push(immersionSettingsText())
  return lines.join('\n')
}

/** Выход и перезапуск: модель сначала договаривает, пользователь из трея или чата — сразу. */
function later(source: Source, fn: () => void): void {
  if (source === 'agent' && working) afterTurn.push(() => setTimeout(fn, 800))
  else setTimeout(fn, 900)
}

function registerAbilityHandlers(): void {
  const missing = implementAbilities({
    hide: (args) => hideNow(typeof args.minutes === 'number' ? args.minutes : undefined),
    show: () => {
      if (presence === 'awake') return 'Я тут!'
      wake()
      return 'Я тут!'
    },
    sleep: () => {
      if (presence === 'hidden') return 'Я спрятана. Сначала позови меня («покажись»).'
      if (presence === 'asleep') return 'Я уже сплю.'
      stopWalk('sleep')
      goSleep()
      return 'Ухожу в режим ожидания.'
    },
    wake: () => {
      wake()
      return 'Просыпаюсь.'
    },
    walk: (args, source) => {
      if (get('walk.enabled') === false) {
        return 'Ходьба выключена в настройках (Прогулки → Ходить по экрану). Перепрыгнуть в угол или на другой монитор могу (move).'
      }
      if (dragOffset) return 'Меня держат мышкой.'
      const to = (args.to as Target | undefined) ?? 'random'
      const pace = (args.pace as Pace | undefined) ?? 'walk'
      // во время управления ПК ходит только сама Дипи, чтобы отойти от нужного места
      if (isPilotActive() && (source !== 'agent' || to !== 'point')) {
        return 'Сейчас я управляю компьютером: могу только отойти в точку снимка (to=point с x и y).'
      }
      if (source !== 'tray') touchActivity()
      welcomeEvent('walk')
      if (to === 'point') {
        const p = pointArg(args)
        if (typeof p === 'string') return p
        if (presence !== 'awake') wake()
        const ms = goToPoint(p, pace, false)
        if (ms < 0) return 'Не вижу себя на экране.'
        if (ms === 0) return 'Стою в этом месте.'
        return `${pace === 'run' ? 'Бегу' : 'Иду'} в указанное место (около ${Math.max(1, Math.round(ms / 1000))} с). Сделай новый снимок, когда дойду.`
      }
      // курсор на другом мониторе: туда не дойти, перепрыгиваем
      if (to === 'cursor' && chibi && !chibi.isDestroyed()) {
        const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
        if (cursorDisplay.id !== displayFor(chibi.getBounds()).id) {
          if (presence !== 'awake') wake()
          jumpTo('cursor', cursorDisplay)
          return 'Курсор на другом мониторе: перепрыгнула к нему.'
        }
      }
      const verb = pace === 'run' ? 'Бегу' : 'Иду'
      if (presence !== 'awake') {
        wake()
        // сначала доиграть пробуждение, потом идти
        setTimeout(() => startWalk(to, pace), 1400)
        return `${verb} ${TARGET_RU[to]}.`
      }
      const ms = startWalk(to, pace)
      if (ms < 0) return 'Не вижу себя на экране.'
      if (ms === 0) return 'Я уже здесь.'
      return `${verb} ${TARGET_RU[to]} (около ${Math.max(1, Math.round(ms / 1000))} с).`
    },
    stop_walk: () => {
      if (!isWalking()) return 'Я и так стою.'
      // тормозит на ходу и встаёт, а не перебирает ногами на месте
      brakeWalk()
      return 'Стою.'
    },
    move: (args) => {
      // прыжок: прогулка обрывается сразу
      stopWalk('stopped', true)
      if (presence !== 'awake') wake()
      if (!chibi || chibi.isDestroyed()) return 'Не вижу себя на экране.'
      const displays = orderedDisplays()
      let display = displayFor(chibi.getBounds())
      if (typeof args.display === 'number') {
        const picked = displays[args.display - 1]
        if (!picked) return `Монитора ${args.display} нет: подключено ${displays.length}.`
        display = picked
      }
      let to = args.to as Target | undefined
      if (!to && typeof args.display !== 'number') return 'Куда переместиться? Укажи to или display.'
      if (to === 'point') {
        const p = pointArg(args)
        if (typeof p === 'string') return p
        goToPoint(p, 'walk', true)
        chibiMode('surprised')
        return 'Готово: переместилась в указанное место.'
      }
      if (to === 'cursor') display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      to = to ?? 'home'
      jumpTo(to, display)
      chibiMode('surprised')
      const where = typeof args.display === 'number' ? ` на монитор ${args.display}` : ''
      return `Готово: переместилась${where} ${TARGET_RU[to]}.`.replace(' на своё место', ', на обычное место')
    },
    open_settings: (args) => {
      hidePopup()
      if (typeof args.section === 'string') openSettingsSection(args.section)
      else openPanel('settings')
      const section = SETTINGS_SECTIONS.find((s) => s.id === args.section)
      return section ? `Открыла настройки, раздел «${section.title}».` : 'Открыла настройки.'
    },
    open_stats: () => {
      hidePopup()
      openPanel('stats')
      return 'Открыла статистику.'
    },
    tutorial: (args, source) => {
      const tour: WelcomeMode = args.tour === 'full' || args.tour === 'setup' ? args.tour : 'simple'
      // обучение начинается после ответа: первый шаг закрывает окна чата
      later(source, () => openWelcome(tour))
      return tour === 'setup' ? 'Открываю быструю настройку.' : tour === 'full' ? 'Начинаем полное обучение: карточка с заданием появится рядом.' : 'Начинаем обучение: карточка с подсказкой появится рядом.'
    },
    open_mini: () => {
      if (presence !== 'awake') wake()
      openMini()
      return 'Открыла строку быстрого вопроса.'
    },
    close_mini: (_args, source) => closeChatWindow('mini', source),
    toggle_mini: () => {
      if (miniIsVisible()) return closeChatWindow('mini', 'user')
      if (presence !== 'awake') wake()
      openMini()
      return 'Открыла строку быстрого вопроса.'
    },
    open_dialog: () => {
      if (presence !== 'awake') wake()
      openPopup()
      return 'Открыла маленькое окно чата.'
    },
    close_dialog: (_args, source) => closeChatWindow('dialog', source),
    toggle_dialog: () => {
      if (popupIsVisible()) return closeChatWindow('dialog', 'user')
      if (presence !== 'awake') wake()
      openPopup()
      return 'Открыла маленькое окно чата.'
    },
    open_chat: () => {
      openBigWindow('float')
      return 'Открыла большое окно у Дипи.'
    },
    close_chat: (_args, source) => closeChatWindow('big', source),
    toggle_chat: () => {
      if (bigIsVisible()) return closeChatWindow('big', 'user')
      openBigWindow('float')
      return 'Открыла большое окно у Дипи.'
    },
    open_app: () => {
      openBigWindow('app')
      return 'Открыла окно приложения.'
    },
    close_app: (_args, source) => closeChatWindow('big', source),
    toggle_app: () => {
      if (isAppWindow(panel) && bigIsVisible()) return closeChatWindow('big', 'user')
      openBigWindow('app')
      return 'Открыла окно приложения.'
    },
    close_windows: (args, source) => {
      const which = args.which === 'dialog' || args.which === 'panel' ? args.which : 'all'
      const closeDialog = which !== 'panel' && Boolean(popup && !popup.isDestroyed() && popup.isVisible())
      const closePanel = which !== 'dialog' && Boolean(panel && !panel.isDestroyed() && panel.isVisible())
      if (!closeDialog && !closePanel) return which === 'all' ? 'Мои окна и так закрыты.' : 'Это окно и так закрыто.'
      if (closeDialog) hidePopup()
      if (closePanel) panel?.hide()
      // окна мешали задаче: после ответа они возвращаются, чтобы пользователь его увидел
      if (source === 'agent' && working) {
        afterTurn.push(() => {
          if (closePanel && panel && !panel.isDestroyed() && !panel.isVisible()) panel.showInactive()
          if (closeDialog && popup && !popup.isDestroyed() && !popup.isVisible()) openPopup()
        })
      }
      const what = closeDialog && closePanel ? 'маленький диалог и большое окно' : closeDialog ? 'маленький диалог' : 'большое окно'
      return `Закрыла ${what}.${source === 'agent' && working ? ' Открою снова, когда закончу задачу.' : ''}`
    },
    set_setting: (args, source) => {
      // «стань больше» в облике «Сфера» меняет размер сферы: у неё свой размер
      const sized = source !== 'agent' && args.key === 'character.scale' ? { ...args, key: scaleKeyFor(get('character.form')) } : args
      return applyChange(sized, source === 'agent' ? 'agent' : 'chat')
    },
    get_settings: (args) => settingsText(typeof args.section === 'string' ? args.section : undefined, briefMode(args)),
    undo_settings: (args) => revertChanges(typeof args.key === 'string' && args.key ? args.key : undefined),
    settings_history: () => historyText(),
    new_chat: (_args, source) => {
      if (source === 'agent' && working) {
        afterTurn.push(() => createSession())
        return 'Новый чат откроется, когда я закончу этот ответ.'
      }
      // сначала в чате появится ответ, потом окна переключатся на пустой чат
      setTimeout(() => createSession(), 700)
      return 'Начинаю новый чат.'
    },
    status: (args) => statusText(briefMode(args)),
    version: () => `Версия ${app.getVersion()}.`,
    check_update: async () => `Обновления: ${updateText(await checkUpdate(true))}.`,
    install_update: (_args, source) => {
      if (getUpdateState().status !== 'downloaded') return `Нечего устанавливать: ${updateText()}.`
      later(source, () => installUpdate())
      return 'Устанавливаю обновление и перезапускаюсь.'
    },
    restart: (_args, source) => {
      later(source, () => {
        app.relaunch()
        app.quit()
      })
      return 'Перезапускаюсь.'
    },
    quit: (_args, source) => {
      later(source, () => app.quit())
      return 'Выключаюсь. Пока!'
    },
    pilot_start: (_args, source) => {
      stopWalk('pilot')
      void enterPilot(source === 'agent' ? 'agent' : 'user-command')
      return 'Включаю управление компьютером. TAB вернёт управление.'
    },
    pilot_stop: (_args, source) => {
      exitPilot(source === 'agent' ? 'agent-stop' : 'user')
      return 'Возвращаю управление.'
    }
  })
  if (missing.length > 0) console.error('[abilities] нет обработчика:', missing.join(', '))
}

/** Быстрая команда из чата (без модели): жест-анимация, показ всех анимаций или возможность. */
async function runQuickCommand(command: AppCommand): Promise<string> {
  if (Object.hasOwn(ANIMATIONS, command.action)) {
    const animation = ANIMATIONS[command.action as keyof typeof ANIMATIONS]
    if (presence !== 'awake') wake()
    chibiMode(animation.mode)
    return animation.reply
  }
  if (command.action === 'animations_all') return showAnimations(['all'], 0)
  return await runAbility(command.action, command.args ?? {}, 'user')
}

/** Иногда сама прохаживается, когда ничего не происходит (Настройки → Персонаж → Гулять по экрану). */
function scheduleWander(): void {
  if (wanderTimer) clearTimeout(wanderTimer)
  const devSec = Number(process.env['DEEPE_WANDER_SEC'])
  // «Гулять примерно раз в»: каждый раз случайное время из диапазона, чтобы прогулки не шли по часам
  const ms = devSec > 0 ? devSec * 1000 : spanSeconds('walk.wanderEvery') * 1000
  wanderTimer = setTimeout(() => {
    scheduleWander()
    if (get('walk.enabled') === false || get('walk.wander') === false) return
    if (presence !== 'awake' || working || isPilotActive() || dragOffset || capturing || isWalking() || lastHover) return
    // мастер и обучение: Дипи стоит на месте, карточка и подсветка не убегают
    if (welcomeActive()) return
    // идёт показ анимаций: lastActivity сдвинут в будущее до его конца
    if (Date.now() < lastActivity) return
    if (popup && !popup.isDestroyed() && popup.isVisible()) return
    if (panel && !panel.isDestroyed() && panel.isVisible() && panel.isFocused()) return
    const runChance = Math.min(100, Math.max(0, Number(get('walk.runChance') ?? 15))) / 100
    // «Не мешать работе»: сама в активное окно другой программы не гуляет
    if (chibi && !chibi.isDestroyed()) {
      const b = chibi.getBounds()
      const distance = WANDER_DISTANCE[String(get('walk.distance'))] ?? WANDER_DISTANCE.medium
      if (blocksWander(b, targetPoint('random', b, displayFor(b), undefined, distance))) return
    }
    startWalk('random', Math.random() < runChance ? 'run' : 'walk')
  }, ms)
}

const KEY_GREETING = [
  'Привет! Я Дипи 👋 Чтобы мы могли поговорить, мне нужен API-ключ DeepSeek.',
  '',
  `1. Открой [platform.deepseek.com/api_keys](${API_KEYS_URL}) и нажми «Create new API key».`,
  '2. Скопируй ключ (он начинается с `sk-`) и вставь его сюда, в поле ниже, обычным сообщением.',
  '',
  'Ключ сохранится зашифрованным только на этом компьютере. В историю чата и модели он не попадёт.'
].join('\n')

const NEED_KEY_REPLY = `Я пока без ключа и не могу ответить 🙈 Вставь сюда API-ключ DeepSeek (начинается с \`sk-\`), и начнём. Взять его: [platform.deepseek.com/api_keys](${API_KEYS_URL})`

/** Первый запуск без ключа: Дипи просыпается, открывает диалог и сама просит ключ. */
function startKeyOnboarding(): void {
  if (hasApiKey() || getState().keyGreeted) return
  saveState({ keyGreeted: true })
  setTimeout(() => {
    if (hasApiKey()) return
    if (presence !== 'awake') wake()
    sendLocalAssistant(KEY_GREETING)
    setTimeout(() => {
      openPopup()
      chibiMode('greet')
    }, 900)
  }, 1200)
}

/** Ключ из сообщения: проверяем запросом баланса, сохраняем, в чате остаётся маска. */
async function acceptKeyFromChat(value: string, key: string): Promise<{ ok: boolean; sessionId?: string; local?: boolean; error?: string }> {
  const hadKey = hasApiKey()
  const masked = maskApiKeyInText(value, hadKey)
  const check = await checkApiKey(key)
  let reply: string
  if (check.ok) {
    saveApiKey(key)
    void fetchBalance(true)
    const balance = check.total ? ` На балансе ${check.total} ${check.currency ?? ''}.`.trimEnd() : ''
    reply = `${hadKey ? 'Новый ключ принят' : 'Ключ принят'} ✅${balance} Теперь можем общаться: спрашивай что угодно!`
    chibiMode('happy')
  } else if (check.status === 401 || check.status === 403) {
    reply = `DeepSeek не принял этот ключ (HTTP ${check.status}). Проверь, что он скопирован целиком, и пришли ещё раз. Ключи здесь: [platform.deepseek.com/api_keys](${API_KEYS_URL})`
    chibiMode('confused')
  } else {
    // сеть или нестандартный Base URL: ключ сохраняем, проверка случится на первом запросе
    saveApiKey(key)
    reply = `Ключ сохранила, но проверить не вышло (${check.error ?? 'неизвестная ошибка'}). Попробуй что-нибудь спросить.`
  }
  broadcastSettings()
  const result = sendLocalExchange(masked, reply)
  return { ok: true, sessionId: result.sessionId, local: true }
}

/** Ключ из мастера: та же проверка, что у ключа из чата, но ответ уходит в окно мастера. */
async function acceptKeyFromWelcome(value: string): Promise<WelcomeKeyResult> {
  const key = findApiKey(value, false)
  if (!key) return { ok: false, saved: false, text: 'Это не похоже на ключ DeepSeek: он начинается с sk- и состоит из букв и цифр.' }
  const check = await checkApiKey(key)
  if (check.ok) {
    saveApiKey(key)
    void fetchBalance(true)
    broadcastSettings()
    const balance = check.total ? ` На балансе ${check.total} ${check.currency ?? ''}.`.trimEnd() : ''
    chibiMode('happy')
    return { ok: true, saved: true, text: `Ключ принят.${balance}` }
  }
  if (check.status === 401 || check.status === 403) {
    return { ok: false, saved: false, text: `DeepSeek не принял ключ (HTTP ${check.status}). Проверь, что он скопирован целиком.` }
  }
  // сеть или свой адрес API: ключ сохраняем, проверка случится на первом вопросе
  saveApiKey(key)
  broadcastSettings()
  return { ok: true, saved: true, text: `Ключ сохранён, но проверить не вышло (${check.error ?? 'неизвестная ошибка'}).` }
}

/** «Знакомство»: окна, которые показывает обучение, и действия, которые оно просит (src/main/welcome.ts). */
function setupWelcome(): void {
  initWelcome({
    webPreferences: webPrefs,
    chibi: () => chibi,
    popup: () => popup,
    panel: () => panel,
    menu: () => menuWin,
    showPopup: () => {
      if (popup && !popup.isDestroyed() && popup.isVisible()) popup.moveTop()
      else openPopup()
    },
    hidePopup,
    openPanel: (view) => openPanel(view),
    hidePanel: () => {
      if (panel && !panel.isDestroyed()) panel.hide()
    },
    wake,
    mode: chibiMode,
    hasKey: hasApiKey,
    limitsLocked: () => !limitsEditable(),
    userName: () => factAfter(USER_NAME_FACT),
    ask: (text) => {
      if (isBusy() || !hasApiKey()) return
      try {
        sendMessage(text)
      } catch (err) {
        console.error('[welcome] sample question failed', err)
      }
    },
    finished: startKeyOnboarding,
    quitting: () => quitting
  })
}

/** Проигрывает анимации по очереди (просьба из чата). Возвращает текст для модели и пользователя. */
function showAnimations(names: string[], seconds: number): string {
  const { items, unknown } = buildShowcase(names, seconds || undefined)
  const missing = unknown.length > 0 ? ` Таких анимаций нет: ${unknown.join(', ')}.` : ''
  if (items.length === 0) return `Нечего показывать.${missing}`
  const wasAwake = presence === 'awake'
  if (!wasAwake) wake()
  const send = (): void => {
    if (chibi && !chibi.isDestroyed()) chibi.webContents.send('chibi:showcase', items)
  }
  // после пробуждения даём доиграть потягивание
  if (wasAwake) send()
  else setTimeout(send, 600)
  const totalMs = items.reduce((sum, item) => sum + item.ms, 0)
  // пока идёт показ, не засыпаем: считаем его активностью до самого конца
  lastActivity = Math.max(lastActivity, Date.now() + totalMs)
  resetSleepTimer()
  const total = Math.round(totalMs / 1000)
  const n = items.length
  const word = n % 10 === 1 && n % 100 !== 11 ? 'анимацию' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'анимации' : 'анимаций'
  const list = n > 8 ? `${n} ${word}` : items.map((item) => item.name).join(', ')
  return `Показываю: ${list} (около ${total} с).${missing}`
}

function moveDrag(): void {
  if (!dragOffset || !chibi || chibi.isDestroyed()) return
  const cursor = screen.getCursorScreenPoint()
  const b = chibi.getBounds()
  const target = clampToDisplay(cursor.x - dragOffset.x, cursor.y - dragOffset.y, b.width, b.height)
  if (target.x === b.x && target.y === b.y) return
  movedDuringDrag = true
  if (presence === 'asleep') wake()
  chibi.setPosition(target.x, target.y)
  chibi.webContents.send('drag:delta', target.x - b.x)
}

function stopDrag(save: boolean): void {
  if (!dragOffset) return
  dragOffset = null
  if (save && movedDuringDrag && chibi && !chibi.isDestroyed()) {
    const b = chibi.getBounds()
    saveState({ chibiPos: chibiSavePos(b) })
    const size = chibiSize(displayFor(b))
    if (size.width !== b.width || size.height !== b.height) chibi.setSize(size.width, size.height)
  }
  // Дипи унесли со строкой над ней: фокус обратно строке, клик мимо снова её закрывает
  if (movedDuringDrag && mini && !mini.isDestroyed() && mini.isVisible()) mini.focus()
  touchActivity()
}

function setWorking(value: boolean): void {
  working = value
  if (value) {
    if (presence !== 'awake') wake()
    chibiMode('working')
    if (sleepTimer) clearTimeout(sleepTimer)
    sleepTimer = null
  } else {
    // реакции (радость/грусть) доигрывают сами, рендерер вернёт персонажа в покой
    turnReaction = null
    welcomeEvent('answer')
    // настройки, изменённые «до конца задачи», возвращаются
    endOfTask()
    // новый чат, выход и т.п., о которых модель попросила посреди ответа
    for (const fn of afterTurn.splice(0)) {
      try {
        fn()
      } catch (err) {
        console.error('[abilities] after turn failed', err)
      }
    }
    if (presence === 'awake') chibiMode('awake')
    touchActivity()
    if (presence === 'awake') resetSleepTimer()
  }
  rebuildTray()
}

/**
 * Меню по правому клику на модельке: окна чата, настройки, статистика, сон и «Спрятать».
 * Своё окно menu в стиле окон диалога (системное меню Windows выглядит чужим). Пункты собираются при каждом
 * открытии: «Усыпить» или «Разбудить», «Остановить задачу» только во время задачи.
 */
interface MenuAction {
  id: string
  label: string
  icon: ChibiMenuIcon
  danger?: boolean
  run: () => void
}

let menuWin: BrowserWindow | null = null
let menuActions: MenuAction[] = []
let menuOpenedAt = 0

function chibiMenuActions(): Array<MenuAction | null> {
  const asleep = presence === 'asleep'
  const items: Array<MenuAction | null> = [
    {
      id: 'mini',
      label: 'Быстрый вопрос',
      icon: 'quick',
      run: () => {
        if (presence !== 'awake') wake()
        // без ключа вопрос некуда отправить: ключ вставляется в маленьком окне
        if (!hasApiKey() || welcomeActive()) openPopup()
        else openMini()
      }
    },
    // второе окно остаётся открытым: оба окна можно держать сразу
    {
      id: 'popup',
      label: 'Открыть маленький чат',
      icon: 'chat',
      run: () => {
        if (presence !== 'awake') wake()
        openPopup()
      }
    },
    { id: 'panel', label: 'Открыть большой чат', icon: 'window', run: () => openPanel('chat') },
    null,
    { id: 'plugins', label: 'Плагины', icon: 'plugins', run: () => openPanel('plugins') },
    { id: 'settings', label: 'Настройки', icon: 'settings', run: () => openPanel('settings') },
    { id: 'stats', label: 'Статистика', icon: 'stats', run: () => openPanel('stats') },
    null,
    // пункты плагинов (host.ui.menuItem)
    ...pluginMenuEntries().map((e) => ({ ...e, icon: (e.icon as ChibiMenuIcon | undefined) ?? 'plugins' })),
    null,
    asleep
      ? { id: 'wake', label: 'Разбудить', icon: 'wake', run: () => wake() }
      : { id: 'sleep', label: 'Усыпить', icon: 'sleep', run: () => void runAbility('sleep', {}, 'tray') },
    { id: 'hide', label: 'Спрятать', icon: 'hide', run: () => void runAbility('hide', {}, 'tray') }
  ]
  if (working) items.push(null, { id: 'stop', label: 'Остановить задачу', icon: 'stop', danger: true, run: () => stopGeneration() })
  return items
}

function createMenuWindow(): BrowserWindow {
  menuWin = new BrowserWindow({
    width: 240,
    height: 260,
    frame: false,
    transparent: true,
    roundedCorners: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: webPrefs
  })
  menuWin.setAlwaysOnTop(true, 'screen-saver')
  menuWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  loadPage(menuWin, 'menu')
  // клик мимо меню: окно теряет фокус и закрывается, как системное меню
  menuWin.on('blur', () => {
    if (Date.now() - menuOpenedAt < 150) return
    hideChibiMenu()
  })
  menuWin.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    hideChibiMenu()
  })
  menuWin.on('closed', () => {
    menuWin = null
  })
  return menuWin
}

function hideChibiMenu(): void {
  if (menuWin && !menuWin.isDestroyed() && menuWin.isVisible()) menuWin.hide()
}

function showChibiMenu(): void {
  if (!chibi || chibi.isDestroyed()) return
  touchActivity()
  welcomeEvent('menu')
  const win = menuWin && !menuWin.isDestroyed() ? menuWin : createMenuWindow()
  const list = chibiMenuActions()
  menuActions = list.filter((a): a is MenuAction => a !== null)
  const entries: ChibiMenuEntry[] = list.map((a) => (a ? { id: a.id, label: a.label, icon: a.icon, danger: a.danger } : { separator: true }))
  // окно показывается после menu:ready, когда известен размер меню
  const send = (): void => win.webContents.send('menu:items', entries)
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
  else send()
}

/** Меню готово: окно под курсором, в пределах рабочей области монитора (у края открывается влево или вверх). */
function placeChibiMenu(width: number, height: number): void {
  const win = menuWin
  if (!win || win.isDestroyed() || width <= 0 || height <= 0) return
  // поля под тень по 10 px: угол самого меню встаёт ровно под курсор
  const pad = 10
  const cursor = screen.getCursorScreenPoint()
  const area = screen.getDisplayNearestPoint(cursor).workArea
  let x = cursor.x - pad
  let y = cursor.y - pad
  if (x + width - pad > area.x + area.width) x = cursor.x - width + pad
  if (y + height - pad > area.y + area.height) y = cursor.y - height + pad
  x = Math.max(area.x - pad, Math.min(x, area.x + area.width - width + pad))
  y = Math.max(area.y - pad, Math.min(y, area.y + area.height - height + pad))
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) })
  menuOpenedAt = Date.now()
  win.setAlwaysOnTop(true, 'screen-saver')
  win.show()
  win.moveTop()
  win.focus()
  // обучение: карточка уходит с места меню
  refreshTourCard()
}

function pickChibiMenu(id: string): void {
  const action = menuActions.find((a) => a.id === id)
  hideChibiMenu()
  menuActions = []
  action?.run()
}

/** Подменю с возможностями из abilities.ts (поле tray), только те, что сейчас имеют смысл. */
function trayActions(): Electron.MenuItemConstructorOptions[] {
  const fits: Record<string, () => boolean> = {
    hide: () => presence !== 'hidden',
    sleep: () => presence === 'awake',
    walk: () => presence === 'awake' && !isPilotActive() && get('walk.enabled') !== false,
    undo_settings: () => activeChanges().length > 0
  }
  return trayAbilities()
    .filter((a) => fits[a.name]?.() ?? true)
    .map((a) => ({ label: a.title, click: () => void runAbility(a.name, a.args, 'tray') }))
}

/** Значок в трее: лицо Дипи, у облика «Сфера» маленькая сфера. */
function trayIconName(): 'tray.png' | 'tray-orb.png' {
  return get('character.form') === 'orb' ? 'tray-orb.png' : 'tray.png'
}
let trayIcon: 'tray.png' | 'tray-orb.png' | '' = ''

function rebuildTray(): void {
  const icon = trayIconName()
  if (tray && trayIcon !== icon) {
    trayIcon = icon
    tray.setImage(iconPath(icon))
  }
  if (!tray) {
    try {
      trayIcon = icon
      tray = new Tray(iconPath(icon))
      tray.setToolTip('Deepe')
      tray.on('click', () => {
        if (presence === 'awake') openPanel('chat')
        else wake()
      })
    } catch (err) {
      console.error('[tray] cannot create tray icon', err)
      tray = null
      return
    }
  }
  const name = String(get('character.name') || 'Deepe')
  const statusText = isPilotActive() ? 'Управляю ПК' : isPilotPaused() ? 'Пауза управления ПК' : working ? 'Работаю…' : presence === 'awake' ? 'На экране' : presence === 'hidden' ? 'Спряталась' : 'Дремлю'
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: `${name} — ${statusText}`, enabled: false },
    { type: 'separator' },
    { label: presence === 'awake' ? 'Открыть диалог' : 'Разбудить', click: () => (presence === 'awake' ? openPopup() : wake()) },
    { label: 'Показать панель', click: () => openPanel('chat') },
    { label: 'Пауза задач по расписанию', type: 'checkbox', checked: !get('schedule.enabled'), click: item => {
      setValue('schedule.enabled', !item.checked)
      applySettings()
      emitSettingChange('schedule.enabled', !item.checked)
    } },
    { label: 'Плагины', click: () => openPanel('plugins') },
    { label: 'Настройки', click: () => openPanel('settings') },
    { label: 'Статистика', click: () => openPanel('stats') },
    { label: name, submenu: trayActions() }
  ]
  if (working) items.push({ label: 'Остановить задачу', click: () => stopGeneration() })
  if (isPilotActive()) items.push({ label: 'Вернуть управление', click: () => exitPilot('user') })
  if (isPilotPaused()) items.push({ label: 'Продолжить управление ПК', click: () => togglePilot() })
  items.push(
    { type: 'separator' },
    ...(getUpdateState().status === 'downloaded'
      ? [{ label: `Установить обновление ${getUpdateState().version ?? ''}`, click: () => installUpdate() }]
      : []),
    { type: 'separator' },
    { label: 'Выход', click: () => app.quit() }
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
  tray.setToolTip(`${name} — ${statusText}`)
}

function applyAutostart(): void {
  if (!app.isPackaged) return
  try {
    const wanted = Boolean(get('system.autostart'))
    const portableExe = process.env['PORTABLE_EXECUTABLE_FILE']
    const current = app.getLoginItemSettings({ path: portableExe || process.execPath, args: ['--autostart'] })
    if (current.openAtLogin === wanted) return
    app.setLoginItemSettings({
      openAtLogin: wanted,
      path: portableExe || process.execPath,
      args: ['--autostart']
    })
  } catch (err) {
    console.error('[autostart] failed', err)
  }
}

let voice: VoiceEngine
let voiceDownload: Promise<void> | undefined
let voiceRecognition: Promise<string> | undefined
/** Идёт проверка распознавания из настроек: запись и голосовой ввод на это время заняты. */
let voiceTrial = false
let recording: {
  win: BrowserWindow
  settings: ReturnType<typeof voiceSettings>
  session: ReturnType<typeof activeSession>
  abort: AbortController
} | undefined

function showVoicePhase(phase: VoicePhase, level = 0): void {
  if (chibi && !chibi.isDestroyed()) chibi.webContents.send('voice:active', phase, level)
}

function cancelVoice(notify = true): void {
  if (!recording) return
  const { win, abort } = recording
  recording = undefined
  abort.abort()
  showVoicePhase('idle')
  if (notify && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('voice:cancelled')
}

function watchVoiceWindow(win: BrowserWindow): void {
  const release = (): void => { if (recording?.win === win) cancelVoice() }
  win.on('hide', release)
  win.on('minimize', release)
  win.on('closed', release)
  win.webContents.on('render-process-gone', release)
  win.webContents.on('did-start-loading', release)
}

function voiceHotkey(): void {
  if (capturing || quitting) return
  const visible = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized()
  const chats = [panel, popup].filter(visible)
  const target = recording?.win ?? chats.find(w => w.isFocused()) ?? chats[0] ?? (visible(mini) ? mini : null)
  if (!target) {
    if (presence !== 'awake') wake()
    openMini(true)
    return
  }
  target.focus()
  target.webContents.send('voice:toggle')
}

function notifyVoiceStatus(): void {
  if (panel && !panel.isDestroyed()) panel.webContents.send('voice:statusChanged', voice.status(voiceSettings().model))
}

async function manageVoice(action: VoiceAction): Promise<void> {
  const { model } = voiceSettings()
  if (action === 'cancel') return voice.cancel()
  if (recording || voiceRecognition) throw Error('Сначала завершите голосовой ввод')
  if (action === 'remove') {
    await voice.remove(model)
    notifyVoiceStatus()
  } else if (action === 'install') {
    if (voiceDownload) return voiceDownload
    voiceDownload = voice.install(model, notifyVoiceStatus).finally(() => { voiceDownload = undefined })
    await voiceDownload
  }
}

let registeredHotkeys = ''
const hotkeyErrors: string[] = []

function registerHotkeys(): void {
  const wanted: Array<[string, string, () => void]> = [
    [String(get('hotkeys.toggle') || ''), 'Разбудить / усыпить', () => (presence === 'awake' ? goSleep() : wake())],
    [String(get('hotkeys.pilot') || ''), 'Управление ПК', () => togglePilot()],
    [String(get('hotkeys.screenshot') || ''), 'Снимок экрана', () => void attachScreenshot('hotkey')],
    [String(get('hotkeys.panic') || ''), 'Аварийный возврат', () => panic()],
    [String(get('voice.hotkey') || ''), 'Голосовой ввод', voiceHotkey]
  ]
  // горячие клавиши правил «Расширенные возможности» → «Настройка кликов»
  for (const rule of clickRules()) {
    if (!rule.enabled || rule.trigger.kind !== 'hotkey') continue
    wanted.push([rule.trigger.accelerator, `Правило «${describeClickTrigger(rule.trigger)}»`, () => void runClickActions(rule.actions)])
  }
  const signature = wanted.map(([accelerator]) => accelerator).join('|') + '#' + String(get('clicks.rules') || '')
  if (signature === registeredHotkeys) return
  registeredHotkeys = signature
  globalShortcut.unregisterAll()
  hotkeyErrors.length = 0
  const used = new Set<string>()
  for (const [raw, label, handler] of wanted) {
    const accelerator = raw.trim()
    if (!accelerator) continue
    if (used.has(accelerator.toLowerCase())) {
      hotkeyErrors.push(`${label}: ${accelerator} уже занят другим хоткеем Deepe`)
      continue
    }
    used.add(accelerator.toLowerCase())
    try {
      if (!globalShortcut.register(accelerator, handler)) {
        hotkeyErrors.push(`${label}: ${accelerator} занят другой программой`)
      }
    } catch {
      hotkeyErrors.push(`${label}: «${accelerator}» — неверный формат`)
    }
  }
  if (hotkeyErrors.length > 0) console.error('[hotkey]', hotkeyErrors.join('; '))
}

/** Можно ли сейчас подойти с вопросом/сообщением от лица Дипи. */
function canApproach(): boolean {
  return (
    !working &&
    !isPilotActive() &&
    !dragOffset &&
    !capturing &&
    !(presence === 'hidden' && hiddenOnPurpose) &&
    !(popup && !popup.isDestroyed() && popup.isVisible()) &&
    // пользователь пишет в большом окне: вопрос подождёт
    !(panel && !panel.isDestroyed() && panel.isVisible() && panel.isFocused())
  )
}

/** Сообщение от лица Дипи в текущий чат + маленький диалог; false — не вышло (началась задача). */
function deliverMessage(text: string): boolean {
  if (isBusy()) return false
  // спала или пряталась: сначала просыпается (анимация пробуждения), потом машет
  const wasAwake = presence === 'awake'
  if (!wasAwake) wake()
  if (!postAssistantMessage(text)) return false
  openPopup()
  // вопрос, а не реакция на сообщение: машет, как при приветствии
  setTimeout(() => chibiMode('greet'), wasAwake ? 0 : 1400)
  return true
}

/** Данные из окна плагина: только то, что переживает JSON. */
function toJsonValue(value: unknown): JsonValue {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as JsonValue
  } catch {
    return null
  }
}

/** Ключи, которые плагины не видят: адрес и ключ API. Текст памяти: только через разрешение memory. */
const PLUGIN_HIDDEN_KEYS = new Set(['model.apiKey', 'model.baseUrl', 'memory.notes'])

/**
 * Настройка приложения для плагина с разрешением app.settings. Локальный плагин не видит секреты
 * и пароли и меняет только то, что может предложить сама Дипи, кроме защитных настроек.
 */
function pluginSettingRead(key: string, trust: 'official' | 'local' = 'official'): string | number | boolean | undefined {
  const field = fieldByKey(key)
  if (trust === 'local' && (!field || PLUGIN_HIDDEN_KEYS.has(key) || field.type === 'password')) return undefined
  const v = get(key)
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : undefined
}

function pluginSettingWrite(key: string, value: string | number | boolean, trust: 'official' | 'local' = 'official'): void {
  const field = fieldByKey(key)
  if (!field) throw new Error(`Нет такой настройки: ${key}`)
  if (trust === 'local' && (field.agent !== 'ask' || PLUGIN_HIDDEN_KEYS.has(key))) {
    throw new Error(`«${field.label}» локальный плагин менять не может: её меняет только пользователь`)
  }
  setValue(key, value)
  applySettings()
  broadcastSettings()
}

/** Варианты настройки «Скин»: скины включённых плагинов. true: список изменился. */
function syncSkinOptions(): boolean {
  return setFieldOptions('character.skin', [
    { value: '', label: 'Дипи (стандартный)' },
    ...skinOptions().map((s) => ({ value: s.value, label: `${s.name} · ${s.pluginName}` }))
  ])
}

/** Система плагинов: каталог, установка, настройки; изменения рассылаются окнам и заметками в чат. */
/* ---------- отдельные окна HTML-окон плагинов (слот window, host.ui.openWindow) ---------- */

const pluginWindows = new Map<string, BrowserWindow>()

function openPluginWindow(view: { pluginId: string; viewId: string; title: string }, options: { width: number; height: number; onTop: boolean }): boolean {
  const key = `${view.pluginId}/${view.viewId}`
  const existing = pluginWindows.get(key)
  if (existing && !existing.isDestroyed()) {
    existing.setAlwaysOnTop(options.onTop)
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return true
  }
  const light = get('ui.theme') === 'light'
  const win = new BrowserWindow({
    icon: windowIconPath(),
    title: view.title,
    width: options.width,
    height: options.height,
    minWidth: 320,
    minHeight: 240,
    alwaysOnTop: options.onTop,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: light ? '#f7f5fd' : '#17142a',
    webPreferences: chatWebPrefs
  })
  win.setMenu(null)
  applyWindowIcon(win)
  pluginWindows.set(key, win)
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (pluginWindows.get(key) === win) pluginWindows.delete(key)
  })
  loadPage(win, 'plugin-window', { plugin: view.pluginId, view: view.viewId })
  return true
}

function closePluginWindows(pluginId: string, viewId: string | null): void {
  for (const [key, win] of pluginWindows) {
    if (key === `${pluginId}/${viewId}` || (viewId === null && key.startsWith(`${pluginId}/`))) {
      pluginWindows.delete(key)
      if (!win.isDestroyed()) win.destroy()
    }
  }
}

function startPlugins(): Promise<void> {
  setPluginsChangeListener((view) => {
    broadcast('plugins:changed', view)
    // окна настроек видят новые варианты скина, чиби: сменившийся скин
    if (syncSkinOptions()) broadcastSettings()
  })
  // Дипи не остаётся в неведении: смена состояния плагинов приходит заметкой в чат и в контекст
  setPluginsNoteListener((text) => postSystemNotice(text))
  return initPlugins({
    canAsk: () => canApproach(),
    send: (text) => deliverMessage(text),
    capture: () => captureScreenNow(),
    getSetting: (key, trust) => pluginSettingRead(key, trust),
    setSetting: (key, value, trust) => pluginSettingWrite(key, value, trust),
    getStoredSetting: (key) => {
      const v = rawStored(key)
      return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : undefined
    },
    memoryFacts: (n) => memoryFacts().slice(0, n),
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    /* окна и UIA (хелпер v5): ядро отдаёт сырые данные, текст ответа модели пишет плагин («Пилот+») */
    windowFocus: async (query) => {
      const out = await input.focusWindow(query)
      return {
        missing: out.missing,
        ok: out.ok,
        name: out.result?.window?.title || '',
        rect: out.result?.rect,
        client: out.result?.client,
        focused: out.result?.focused,
        reason: out.result?.reason
      }
    },
    windowRect: async (query) => {
      const out = await input.windowRect(query)
      return { missing: out.missing, ok: out.ok, name: out.result?.window?.title || '', rect: out.result?.rect, client: out.result?.client, reason: out.result?.reason }
    },
    windowElements: async (query, depth, wake) => {
      const out = await input.uiaElements(query, depth, wake)
      // список элементов окна тоже взгляд на экран: после паузы и двух промахов клик ждёт его или снимок
      if (out.ok) noteScreenLook()
      return {
        missing: out.missing,
        ok: out.ok,
        reason: out.result?.reason,
        elements: out.result?.elements ?? [],
        calib: out.result?.calibDx !== undefined && out.result?.calibDy !== undefined ? [out.result.calibDx, out.result.calibDy] : undefined
      }
    },
    windowClickElement: async (query, kind, needle, button, force, wake) => {
      const out = await input.uiaClick(query, kind, needle, button, force, wake)
      const r = out.result
      return {
        missing: out.missing,
        ok: out.ok,
        reason: r?.reason,
        message: r?.message !== undefined ? String(r.message) : undefined,
        changed: r?.changed,
        element: r?.element,
        elementType: r?.elementType,
        elementRect: r?.elementRect,
        invoked: r?.invoked,
        method: r?.method,
        summary: describeInput(`Клик по элементу ${r?.element ? `«${r.element}»` : `«${needle}»`} в окне «${query}»`, out)
      }
    },
    windowClick: async (query, x, y, button, count, force) => {
      const rc = await input.windowRect(query)
      if (rc.missing) return { missing: true, ok: false, reason: 'helper', summary: '' }
      if (!rc.result?.ok || !rc.result.client) return { missing: false, ok: false, reason: 'no-window', summary: '' }
      const [cx, cy] = rc.result.client
      const point: [number, number] = [cx + Math.round(x), cy + Math.round(y)]
      const out = await input.clickPhysical(point[0], point[1], button, count, force)
      const name = rc.result.window?.title || query
      return { missing: out.missing, ok: out.ok, reason: out.result?.reason, changed: out.result?.changed, point, summary: describeInput(`Клик (${Math.round(x)}, ${Math.round(y)}) в окне «${name}»`, out) }
    },
    windowDrag: async (query, x1, y1, x2, y2, button, force) => {
      const rc = await input.windowRect(query)
      if (rc.missing) return { missing: true, ok: false, reason: 'helper', summary: '' }
      if (!rc.result?.ok || !rc.result.client) return { missing: false, ok: false, reason: 'no-window', summary: '' }
      const [cx, cy] = rc.result.client
      const from: [number, number] = [cx + x1, cy + y1]
      const point: [number, number] = [cx + x2, cy + y2]
      const out = await input.dragPhysical(from[0], from[1], point[0], point[1], button, force)
      const name = rc.result.window?.title || query
      const r = out.result
      return {
        missing: out.missing,
        ok: out.ok,
        reason: r?.reason,
        changed: r?.changed,
        changedFrom: r?.changedFrom,
        from,
        point,
        summary: describeDrag(`Перетаскивание (${x1}, ${y1}) в (${x2}, ${y2}) в окне «${name}»`, out)
      }
    },
    /* режим управления ПК и общая память кликов */
    pilotActive: () => isPilotActive(),
    pilotEnsure: () => enterPilot('agent'),
    clickGuard: (x, y, force) => clickLoopGuard(x, y, force),
    clickRemember: (x, y, changed) => clickRemember(x, y, changed),
    /* разговор, экран и модель — для плагинов вроде «Любопытства» */
    chatRecent: (n) => {
      const id = activeSession()
      if (!id) return []
      return readSession(id)
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.notice)
        .slice(-Math.max(1, n))
        .map((m) => ({ role: m.role, text: String(m.content ?? '').slice(0, 200) }))
    },
    windowForeground: () => {
      const fg = lastForeground()
      return fg ? { title: fg.title, fullscreen: fg.fullscreen } : null
    },
    llmComplete: async (opts) => {
      const apiKey = getApiKey()
      if (!apiKey) return null
      const budget = checkBudget('chat')
      if (!budget.allowed || budget.needsApproval) return null
      const model = String(opts.model ?? get('model.chatModel') ?? 'deepseek-flash')
      const content = opts.image
        ? [
            { type: 'text', text: String(opts.user ?? '') },
            { type: 'image_url', image_url: { url: `data:${opts.image.mime};base64,${opts.image.data}` } }
          ]
        : String(opts.user ?? '')
      const result = await streamCompletion({
        baseUrl: String(get<string>('model.baseUrl') ?? 'https://api.deepseek.com'),
        apiKey,
        model,
        messages: [
          { role: 'system', content: String(opts.system ?? '') },
          { role: 'user', content: content as never }
        ],
        temperature: Number(opts.temperature ?? 0.9),
        maxTokens: Number(opts.maxTokens ?? 120),
        thinking: Boolean(opts.thinking),
        signal: AbortSignal.timeout(60_000)
      })
      recordSpend({
        ts: Date.now(),
        model,
        kind: opts.kind === 'vision' ? 'vision' : 'chat',
        tokensIn: Number(result.usage.prompt_tokens ?? 0),
        tokensOut: Number(result.usage.completion_tokens ?? 0),
        cacheHit: Number(result.usage.prompt_cache_hit_tokens ?? 0),
        costUsd: estimateCost(model, result.usage),
        label: String(opts.label ?? 'plugin'),
        mode: 'chat',
        effort: 'none'
      })
      const text = result.content.trim()
      return text || null
    },
    /* режим «Погружение»: движок в приложении, включает и управляет только плагин */
    turnDelegate: (armed) => setTurnDelegate(armed ? { prepare: immersionDelegate, stopIdle: stopIdleImmersion } : null),
    immersionConfig: () => {
      loadImmersionConfig()
      const cfg = getImmersionConfig()
      return { enabled: cfg.enabled, profiles: cfg.profiles.map((p) => ({ id: p.id, name: p.name })) }
    },
    immersionSetEnabled: async (enabled) => {
      loadImmersionConfig()
      const cfg = await setImmersionEnabled(Boolean(enabled))
      onImmersionToggled(cfg.enabled)
      return { enabled: cfg.enabled, profiles: cfg.profiles.map((p) => ({ id: p.id, name: p.name })) }
    },
    immersionRecover: () => recoverInterruptedTasks(),
    pluginSettingsReset: (id) => {
      // «Сбросить всё» у «Погружения»: профили, роли, черновики, лимиты и тумблер возвращаются к исходным
      if (id !== 'deepe.immersion') return
      loadImmersionConfig()
      onImmersionToggled(resetImmersionConfig().enabled)
    },
    /* «Расширенные возможности»: движок в приложении, включает только плагин */
    extendedArm: (config) => armExtended(config),
    extendedDisarm: () => disarmExtended(),
    extendedConfigure: (config) => {
      configureExtended(config)
    },
    /* универсальные возможности плагинов */
    setUserInterceptor: (next) => setUserInterceptor(next),
    addSystemExtension: (id, text) => addSystemExtension(id, text),
    removeSystemExtension: (id) => removeSystemExtension(id),
    runTool: (name, args) => runTool(name, JSON.stringify(args ?? {})),
    runAbility: (action, args) => runAbility(action, (args ?? {}) as Args, 'agent'),
    pluginsUiChanged: () => broadcast('plugins:ui-changed'),
    pluginsViewMessage: (pluginId, view, message) => broadcast('plugins:view-message', { pluginId, view, message }),
    pluginsChanged: () => broadcast('plugins:ui-changed'),
    pluginWindowOpen: (view, options) => openPluginWindow(view, options),
    pluginWindowClose: (pluginId, viewId) => closePluginWindows(pluginId, viewId),
    /* персонаж, эмоции, действия плагинов */
    chibiMode: (mode) => chibiMode(mode),
    chibiShowcase: (names, seconds) => showAnimations(names, seconds),
    chibiAnimAdd: (info) => {
      const ok = registerPluginAnimation(info as never)
      if (ok && chibi && !chibi.isDestroyed()) chibi.webContents.send('chibi:plugin-anim', { add: [{ name: info.name, css: info.css ?? '' }] })
      return ok
    },
    chibiAnimRemove: (name) => {
      unregisterPluginAnimation(String(name))
      if (chibi && !chibi.isDestroyed()) chibi.webContents.send('chibi:plugin-anim', { remove: [String(name)] })
    },
    moodRegister: (mood) => registerPluginMood(mood),
    moodUnregister: (name) => unregisterPluginMood(String(name)),
    abilityRegister: (def) => registerPluginAbility(def as never),
    abilityUnregister: (name) => unregisterPluginAbility(String(name)),
    /* удалённое подключение: телефон вызывает те же каналы, что окна ПК */
    remoteCall: (channel, args, device, via) => callRoute(channel, args, device, via),
    remoteBundle: () => panelBundle(join(__dirname, '../renderer')),
    remoteFilePath: async (ref) => (ref.kind === 'out' ? (await outFilePath(ref.id))?.path ?? null : downloadPath(ref.token)),
    remoteInbox: async () => remoteInboxDir(),
    remoteAttach: (paths) => attachInboxFiles(paths)
  })
}

function applySettings(): void {
  if (recording && !get('voice.enabled')) cancelVoice()
  refreshScheduler()
  if (chibi && !chibi.isDestroyed()) {
    restack()
    const b = chibi.getBounds()
    const size = chibiSize(displayFor(b))
    // новый размер (облик, размер модельки или сферы): персонаж остаётся стоять на том же месте, по низу и центру
    const x = size.width !== b.width ? Math.round(b.x + (b.width - size.width) / 2) : b.x
    const y = size.height !== b.height ? b.y + b.height - size.height : b.y
    const pos = clampToDisplay(x, y, size.width, size.height)
    if (pos.x !== b.x || pos.y !== b.y || size.width !== b.width || size.height !== b.height) {
      chibi.setBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height })
      // сохраняется угол самой Дипи: после перезапуска она встанет туда же при новом размере
      if (size.width !== b.width || size.height !== b.height) saveState({ chibiPos: chibiSavePos(chibi.getBounds()) })
    }
  }
  if (panel && !panel.isDestroyed()) {
    // «Панель поверх окон» только у окна рядом с Дипи; окно приложения обычное, как у других программ
    if (isAppWindow(panel)) applyAppChrome(panel)
    else panel.setAlwaysOnTop(Boolean(get('system.alwaysOnTopPanel')))
  }
  // размеры окон чата из настроек: открытые окна меняются сразу
  fitChatWindow(popup, 'popup')
  fitChatWindow(panel, 'panel')
  // облик сменился: значок на панели задач у большого чата, мастера и окон плагинов тоже
  for (const win of [panel, welcomeSetupWindow(), ...pluginWindows.values()]) applyWindowIcon(win)
  if (popup && !popup.isDestroyed()) popup.setAlwaysOnTop(true, 'screen-saver')
  if (presence === 'awake' && !working) resetSleepTimer()
  registerHotkeys()
  applyAutostart()
  applyUpdateSettings()
  // ходьбу выключили посреди прогулки: останавливаемся; новый интервал прогулок применяется сразу
  if (get('walk.enabled') === false) brakeWalk()
  if (wanderTimer) scheduleWander()
  broadcastSettings()
  rebuildTray()
}

/**
 * Побочные действия после массовой смены настроек (импорт, сброс): то же, что делает settings:set
 * для каждого изменившегося ключа. Сравнение с before — чтобы не трогать то, что не поменялось.
 */
function afterBulkSettingsChange(before: Record<string, string | number | boolean>): void {
  const after = getValues()
  const changed = (key: string): boolean => before[key] !== after[key]
  if (changed('voice.enabled')) {
    if (after['voice.enabled'] === true) void manageVoice('install').catch(err => console.error('[voice]', err))
    else voice.cancel()
  }
  if (changed('voice.model')) notifyVoiceStatus()
  if (changed('clicks.rules')) resetClickSeries()
  if (Object.keys(after).some(key => isLimitKey(key) && changed(key))) broadcastLimits(computeState())
  for (const key of Object.keys(after)) if (changed(key)) emitSettingChange(key, after[key])
}

/**
 * Попадание курсора в персонажа: эллипс по центру рамки Дипи, у облика «Сфера» её круг.
 * Поля окна вокруг пропускают клики.
 */
function overChibi(p: Electron.Point, win: Electron.Rectangle): boolean {
  const b = boxOf(win)
  if (get('character.form') === 'orb') {
    const o = orbCircle(b)
    // запас 2% на увеличение под курсором
    return Math.hypot(p.x - o.x, p.y - o.y) <= o.r * 1.02
  }
  const cx = b.x + b.width / 2
  const cy = b.y + b.height * 0.52
  const rx = b.width * 0.45
  const ry = b.height * 0.47
  const nx = (p.x - cx) / rx
  const ny = (p.y - cy) / ry
  return nx * nx + ny * ny <= 1
}

/** Окна приложения закрывают Дипи; закрыли дольше 5 с — она выходит на видное место (src/main/cover.ts). */
function startCover(): void {
  initCover({
    chibi: () => chibi,
    // окно приложения «На весь экран» обычное: Дипи над ним, как над окнами других программ
    windows: () => [isAppWindow(panel) ? null : panel, popup, mini],
    overlays: () => [menuWin],
    dragging: () => dragOffset !== null,
    canLeave: () =>
      presence === 'awake' &&
      !dragOffset &&
      !capturing &&
      !isWalking() &&
      !isPilotActive() &&
      get('walk.avoidWindows') !== false,
    leave: (to) => {
      if (!chibi || chibi.isDestroyed()) return
      if (get('walk.enabled') === false) {
        // ходьба выключена: перепрыгивает, как по просьбе «перейди в угол»
        chibi.setPosition(to.x, to.y)
        afterMove()
        if (!working) chibiMode('surprised')
        return
      }
      walkTo(
        chibi,
        to,
        'walk',
        (reason) => {
          if (process.env['DEEPE_DEBUG_WALK']) console.log('[walk] out of cover', reason, JSON.stringify(chibi?.getBounds()))
          afterMove()
        },
        Number(get('walk.speed')) || 1
      )
    }
  })
}

/** «Не мешать работе» (src/main/keepAway.ts): отходит в сторону от активного окна другой программы. */
function startKeepAway(): void {
  initKeepAway({
    chibi: () => chibi,
    enabled: () => get('walk.keepAway') === true,
    canMove: () =>
      presence === 'awake' &&
      !working &&
      !dragOffset &&
      !capturing &&
      !isWalking() &&
      !isPilotActive() &&
      !(popup && !popup.isDestroyed() && popup.isVisible()),
    delayMs: () => spanSeconds('walk.keepAwayDelay') * 1000,
    go: (to) => {
      if (!chibi || chibi.isDestroyed()) return
      if (get('walk.enabled') === false) {
        chibi.setPosition(to.x, to.y)
        afterMove()
        return
      }
      walkTo(chibi, to, 'walk', () => afterMove(), Number(get('walk.speed')) || 1)
    }
  })
  onForeground(onActiveWindow)
}

function startCursorLoop(): void {
  if (cursorTimer) clearInterval(cursorTimer)
  cursorTimer = setInterval(() => {
    const p = screen.getCursorScreenPoint()
    if (!chibi || chibi.isDestroyed() || !chibi.isVisible()) return
    const b = chibi.getBounds()
    const box = boxOf(b)
    const dx = p.x - (box.x + box.width / 2)
    const dy = p.y - (box.y + box.height * 0.42)
    const dist = Math.hypot(dx, dy)

    // курсор над окном приложения, которое её закрывает: на Дипи не наводят
    const over = overChibi(p, b) && !coversPoint(p)
    // За пределами окна оно уже готово к следующему быстрому клику.
    // Сквозными делаем лишь прозрачные поля, пока мышь действительно над ними.
    const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
    const ignore = clickThrough > 0 || (inside && !over && !dragOffset)
    if (ignore !== ignoringChibi) {
      ignoringChibi = ignore
      chibi.setIgnoreMouseEvents(ignore)
    }
    if (over !== lastHover) {
      lastHover = over
      chibi.webContents.send('hover', over)
    }

    if (!get('character.followCursor')) {
      lastCursor = ''
      return
    }
    // курсор и Дипи на месте: взгляду нечего обновлять, лишние 18 сообщений в секунду не нужны
    const key = `${dx},${dy}`
    if (key === lastCursor) return
    lastCursor = key
    chibi.webContents.send('cursor', { dx, dy, dist })
  }, 55)
}

function runDevHooks(): void {
  // в упакованной сборке хуки выключены, кроме явной отладки: DEEPE_DEBUG_SCRIPT=1
  if (app.isPackaged && !process.env['DEEPE_DEBUG_SCRIPT']) return
  if (process.env['DEEPE_WAKE']) wake()
  const panelView = process.env['DEEPE_PANEL']
  if (panelView) openPanel(panelView as PanelView)
  if (process.env['DEEPE_PILOT']) {
    setTimeout(() => {
      void enterPilot('dev')
    }, 900)
  }
  if (process.env['DEEPE_POPUP']) {
    setTimeout(() => openPopup(), 700)
  }
  if (process.env['DEEPE_UPDATE_CHECK']) {
    setTimeout(() => {
      void checkUpdate(true)
    }, 3000)
  }
  if (process.env['DEEPE_SLEEP_AFTER']) {
    setTimeout(() => goSleep(), Number(process.env['DEEPE_SLEEP_AFTER']))
  }
  const devWalk = process.env['DEEPE_WALK']
  if (devWalk) {
    // DEEPE_WALK=left:run — пройтись через 2.5 с после старта (проверка ходьбы)
    const [to, pace] = devWalk.split(':')
    setTimeout(() => void runAbility('walk', { to, pace: pace || 'walk' }, 'user').then((r) => console.log('[dev] walk:', r)), Number(process.env['DEEPE_WALK_DELAY'] ?? 2500))
  }
  const devMode = process.env['DEEPE_MODE']
  if (devMode) {
    setTimeout(() => chibiMode(devMode), 900)
  }

  const testMessage = process.env['DEEPE_TEST_MESSAGE']
  if (testMessage) {
    setTimeout(() => {
      try {
        sendMessage(testMessage)
      } catch (err) {
        console.error('[dev] test message failed', err)
      }
    }, Number(process.env['DEEPE_TEST_DELAY'] ?? 1500))
  }

  // DEEPE_TEST_SCRIPT='[{"at":1500,"send":"текст"},{"at":9000,"stop":true},{"at":12000,"immersion":false},{"at":15000,"plain":true}]'
  // сценарий проверки на заглушке: отправка, остановка, тумблер «Погружения», «Ответить в обычном режиме»
  const script = process.env['DEEPE_TEST_SCRIPT']
  if (script) {
    try {
      const steps = JSON.parse(script) as Array<{
        at: number
        send?: string
        stop?: boolean
        immersion?: boolean
        plain?: boolean
        quit?: boolean
        mode?: string
        popup?: boolean
        shot?: boolean
        panel?: string
        eval?: { target: 'chibi' | 'popup' | 'panel' | 'menu'; code: string }
        capture?: { target: 'chibi' | 'popup' | 'panel' | 'menu'; file: string }
        /** профили погружения: действие из настроек, новый чат, переход в чат, выбор профиля по имени, сводка */
        profile?: ProfileOp
        newChat?: boolean
        switchChat?: string
        chatProfile?: string
        dump?: boolean
        /** поставить окно: проверка порядка окон и выхода Дипи из-за окна */
        place?: { target: 'chibi' | 'popup' | 'panel'; x: number; y: number; width?: number; height?: number }
        /** активное окно другой программы, как его прислал бы helper (Linux: координаты экрана) */
        fg?: { x: number; y: number; w: number; h: number; max?: boolean; own?: boolean }
        /** напечатать границы окон и «поверх всех» */
        where?: boolean
        /** открыть меню правого клика; pick: выбрать пункт по id */
        menu?: boolean
        pick?: string
        /** выполнить код в главном процессе (для смоук-тестов инструментов); результат печатается в [dev] main */
        main?: string
      }>
      const windowOf = (name: string): BrowserWindow | null => (name === 'chibi' ? chibi : name === 'popup' ? popup : name === 'menu' ? menuWin : panel)
      for (const step of steps) {
        setTimeout(() => {
          void (async () => {
            try {
              if (typeof step.immersion === 'boolean') {
                const cfg = await setImmersionEnabled(step.immersion)
                onImmersionToggled(cfg.enabled)
                console.log('[dev] immersion', cfg.enabled)
              }
              if (step.profile) {
                // в сценарии профиль можно назвать по имени: id заранее не известен
                const named = getImmersionConfig().profiles.find((p) => 'id' in step.profile! && p.name === step.profile.id)
                const op = parseProfileOp(named ? { ...step.profile, id: named.id } : step.profile)
                const r = op ? await applyProfileOp(op) : { ok: false as const, error: 'неверное действие' }
                console.log('[dev] profile', step.profile.op, r.ok ? r.id : r.error)
              }
              if (step.newChat) console.log('[dev] new chat', createSession().id)
              if (step.switchChat) {
                const all = listSessions()
                const target = all.find((s) => s.id === step.switchChat || s.title.startsWith(String(step.switchChat)))
                console.log('[dev] switch chat', target ? switchSession(target.id)?.id : 'не найден')
              }
              if (step.chatProfile) {
                const cfg = getImmersionConfig()
                const target = cfg.profiles.find((p) => p.name === step.chatProfile || p.id === step.chatProfile)
                const sessionId = activeSession() ?? ensureSession().id
                console.log('[dev] chat profile', sessionId, target ? setChatProfile(sessionId, target.id).profileId : 'нет профиля')
              }
              if (step.dump) {
                const cfg = getImmersionConfig()
                const names = new Map(cfg.profiles.map((p) => [p.id, p.name]))
                console.log('[dev] profiles', JSON.stringify(cfg.profiles.map((p) => ({ id: p.id, name: p.name, analysts: p.analysts.map((a) => a.model || '-'), rounds: p.rounds.length, deepe: p.deepe.model }))), 'last', cfg.lastProfileId)
                console.log('[dev] chats', JSON.stringify(listSessions().map((s) => ({ id: s.id, title: s.title, profile: names.get(sessionProfileId(s.id)) }))), 'active', activeSession())
              }
              if (step.send !== undefined) {
                const r = sendMessage(step.send)
                console.log('[dev] sent', JSON.stringify(step.send).slice(0, 60), r.sessionId)
              }
              if (step.stop) {
                stopGeneration()
                console.log('[dev] stop')
              }
              if (step.plain) {
                const sessionId = takePlainAnswer()
                if (sessionId) answerLastPlainly(sessionId)
                console.log('[dev] plain', sessionId)
              }
              if (step.place) {
                const win = windowOf(step.place.target)
                if (win && !win.isDestroyed()) {
                  const b = win.getBounds()
                  win.setBounds({ x: step.place.x, y: step.place.y, width: step.place.width ?? b.width, height: step.place.height ?? b.height })
                }
              }
              if (step.menu) showChibiMenu()
              if (step.pick) pickChibiMenu(step.pick)
              if (step.fg) {
                onActiveWindow({ fullscreen: false, title: 'тест', rect: { x: step.fg.x, y: step.fg.y, width: step.fg.w, height: step.fg.h }, maximized: Boolean(step.fg.max), own: Boolean(step.fg.own) })
                console.log('[dev] fg', JSON.stringify(step.fg))
              }
              if (step.where) {
                const info = (['chibi', 'panel', 'popup'] as const).map((name) => {
                  const win = windowOf(name)
                  if (!win || win.isDestroyed()) return `${name}: нет`
                  return `${name}: ${JSON.stringify(win.getBounds())} ${win.isVisible() ? 'видно' : 'скрыто'}${win.isAlwaysOnTop() ? ' поверх всех' : ''}`
                })
                console.log('[dev] where', info.join(' | '), isWalking() ? '| идёт' : '')
              }
              if (step.mode) chibiMode(step.mode)
              if (step.shot) await attachScreenshot('hotkey')
              if (step.popup) openPopup()
              if (step.panel) openPanel(step.panel as PanelView)
              if (step.eval) {
                const win = windowOf(step.eval.target)
                if (win && !win.isDestroyed()) console.log(`[dev] eval ${step.eval.target}:`, String(await win.webContents.executeJavaScript(step.eval.code)).slice(0, 3000))
              }
              if (step.main) {
                // прямой вызов инструментов из главного процесса — для смоук-тестов.
                // Коду доступны: runTool, screen, get (настройки), pluginsView, clipboard,
                // postSystemNotice, buildContext. Результат — в [dev] main.
                const fn = Function('runTool', 'screen', 'get', 'pluginsView', 'clipboard', 'postSystemNotice', 'buildContext', `"use strict"; return (${step.main})`)
                const value = await fn(runTool, screen, get, pluginsView, clipboard, postSystemNotice, buildContext)
                console.log('[dev] main:', String(value).slice(0, 4000))
              }
              if (step.capture) {
                const win = windowOf(step.capture.target)
                if (win && !win.isDestroyed()) writeFileSync(step.capture.file, (await win.webContents.capturePage()).toPNG())
              }
              if (step.quit) {
                console.log('[dev] immerse journal:', JSON.stringify(immerseJournal()))
                app.quit()
              }
            } catch (err) {
              console.error('[dev] script step failed', err instanceof Error ? err.message : err)
            }
          })()
        }, step.at)
      }
    } catch (err) {
      console.error('[dev] bad DEEPE_TEST_SCRIPT', err)
    }
  }

  const target = process.env['DEEPE_CAPTURE']
  if (!target) return
  setTimeout(() => {
    void (async () => {
      const evalCode = process.env['DEEPE_EVAL']
      const evalTarget =
        process.env['DEEPE_EVAL_TARGET'] === 'chibi'
          ? chibi
          : process.env['DEEPE_EVAL_TARGET'] === 'popup'
            ? popup
            : panel
      if (evalCode && evalTarget && !evalTarget.isDestroyed()) {
        try {
          const result = await evalTarget.webContents.executeJavaScript(evalCode)
          console.log('[dev] eval result:', String(result).slice(0, 4000))
          await new Promise((resolve) => setTimeout(resolve, 500))
        } catch (err) {
          console.error('[dev] eval failed', err)
        }
      }
      const targets: Record<string, BrowserWindow | null> = { chibi, panel, shield, popup }
      const which = targets[process.env['DEEPE_CAPTURE_TARGET'] ?? 'chibi']
      if (!which || which.isDestroyed()) return
      try {
        const image = await which.webContents.capturePage()
        writeFileSync(target, image.toPNG())
      } catch (err) {
        console.error('[dev] capture failed', err)
      } finally {
        if (process.env['DEEPE_CAPTURE_EXIT']) app.quit()
      }
    })()
  }, Number(process.env['DEEPE_CAPTURE_DELAY'] ?? 2200))
}

const PRESETS: Record<string, Record<string, string | number | boolean>> = {
  safe: {
    'agent.confirmations': 'always',
    'agent.shellMode': 'off',
    'limits.enabled': true,
    'limits.chat.enabled': true,
    'limits.chat.usd': 0.1,
    'limits.chat.hours': 24,
    'limits.chat.mode': 'hard',
    'limits.week.enabled': true,
    'limits.week.usd': 1,
    'limits.week.mode': 'hard',
    'limits.immersion.mode': 'hard',
    'agent.autoReturnSec': 30
  },
  balanced: {
    'agent.confirmations': 'dangerous',
    'agent.shellMode': 'readonly',
    'limits.enabled': true,
    'limits.chat.enabled': true,
    'limits.chat.usd': 1,
    'limits.chat.hours': 24,
    'limits.chat.mode': 'soft',
    'limits.week.enabled': true,
    'limits.week.usd': 1,
    'limits.week.mode': 'soft',
    'limits.immersion.mode': 'soft',
    'agent.autoReturnSec': 60
  },
  max: {
    'agent.confirmations': 'dangerous',
    'agent.shellMode': 'full',
    'limits.enabled': false,
    'agent.autoReturnSec': 120
  }
}

function exportsDir(): string {
  const dir = join(app.getPath('userData'), 'exports')
  mkdirSync(dir, { recursive: true })
  return dir
}

function exportSettingsFile(): { ok: boolean; path?: string; error?: string } {
  try {
    const stamp = new Date().toISOString().slice(0, 10)
    const file = join(exportsDir(), `deepe-settings-${stamp}.json`)
    writeFileSync(file, JSON.stringify({ ...exportSnapshot(), exportedAt: Date.now() }, null, 2), 'utf8')
    return { ok: true, path: file }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function exportStatsFile(): { ok: boolean; path?: string; rows?: number; error?: string } {
  try {
    const stamp = new Date().toISOString().slice(0, 10)
    const file = join(exportsDir(), `deepe-stats-${stamp}.csv`)
    const rows = exportCsv(file)
    return { ok: true, path: file, rows }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function importSettingsFile(file: string): { ok: boolean; count?: number; skipped?: number; bundle?: SettingsBundle; error?: string } {
  try {
    const before = getValues()
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    if (isFullBackup(parsed)) return { ok: false, error: 'Это полный файл настроек. Нажмите «Импорт всего».' }
    // лимиты под паролем импорт не меняет
    const result = importValues(parsed, limitsEditable() ? undefined : isLimitKey)
    forgetActive('импорт настроек')
    applySettings()
    afterBulkSettingsChange(before)
    return { ok: true, count: result.count, skipped: result.skipped, bundle: bundle() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Полный файл настроек: все поля схемы и отдельные хранилища — «Погружение», расписание,
 * серверы MCP, настройки плагинов и свои обои. Ключ API и секреты MCP не пишутся.
 */
function exportAllSettingsFile(): { ok: boolean; path?: string; error?: string } {
  try {
    const stamp = new Date().toISOString().slice(0, 10)
    const file = join(exportsDir(), `deepe-full-${stamp}.json`)
    const data = makeFullBackup(
      {
        settings: exportSnapshot(),
        immersion: getImmersionConfig(),
        schedule: { version: 1, tasks: scheduleList() },
        mcp: mcpExportSettings(),
        plugins: pluginSettingsExport(),
        wallpaper: readWallpaperBackup(app.getPath('userData'))
      },
      { now: Date.now(), appVersion: app.getVersion() }
    )
    writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
    return { ok: true, path: file }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function importAllSettingsFile(file: string): Promise<AllSettingsImportResult> {
  const warnings: string[] = []
  const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
  try {
    const before = getValues()
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown
    const full = parseFullBackup(parsed)
    // 1. Обычные настройки: лимиты под паролем не меняются.
    const result = importValues(full.settings, limitsEditable() ? undefined : isLimitKey)
    // 2. Профили и роли «Погружения».
    let profiles = 0
    if (full.immersion) {
      try {
        profiles = importImmersionConfig(full.immersion).profiles.length
      } catch (err) {
        warnings.push(`Погружение: ${errText(err)}`)
      }
    }
    // 3. Задачи по расписанию.
    let schedules = 0
    if (full.schedule) {
      try {
        schedules = replaceSchedule(full.schedule)
      } catch (err) {
        warnings.push(`Расписание: ${errText(err)}`)
      }
    }
    // 4. Серверы MCP (без секретов: значения переменных и заголовков нужно ввести заново).
    let mcpServers = 0
    if (full.mcp) {
      try {
        const r = await mcpImportSettings(full.mcp)
        if (r.ok) mcpServers = r.count ?? 0
        else warnings.push(`MCP: ${r.error ?? 'не импортированы'}`)
      } catch (err) {
        warnings.push(`MCP: ${errText(err)}`)
      }
    }
    // 5. Настройки плагинов (сами плагины не устанавливаются).
    let plugins = 0
    if (full.plugins) {
      try {
        const r = await pluginSettingsImport(full.plugins)
        if (r.ok) plugins = r.count ?? 0
        else warnings.push(`Плагины: ${r.error ?? 'не импортированы'}`)
      } catch (err) {
        warnings.push(`Плагины: ${errText(err)}`)
      }
    }
    // 6. Своя картинка обоев.
    let wallpaper = false
    if (full.wallpaper) {
      try {
        wallpaper = writeWallpaperBackup(app.getPath('userData'), full.wallpaper)
      } catch (err) {
        warnings.push(`Обои: ${errText(err)}`)
      }
    }
    forgetActive('импорт настроек')
    applySettings()
    afterBulkSettingsChange(before)
    return {
      ok: true,
      count: result.count,
      skipped: result.skipped,
      bundle: bundle(),
      parts: { schedules, mcpServers, plugins, profiles, wallpaper },
      ...(warnings.length > 0 ? { warnings } : {})
    }
  } catch (err) {
    return { ok: false, error: errText(err) }
  }
}

/** Ответ экспорта с токеном скачивания для телефона. */
function withDownload<T extends { ok: boolean; path?: string }>(result: T): T & { download?: RemoteDownloadRef } {
  return result.ok && result.path ? { ...result, download: addDownload(result.path) } : result
}

/** Первый шаг установки плагина из файла: окно покажет разрешения и завершит установку plugins:installStaged. */
async function stagePluginResult(file: string): Promise<PluginOpResult> {
  const staged = await stagePluginFile(file)
  return staged.ok ? { ok: true, staged: staged.staged, view: pluginsView() } : { ok: false, error: staged.error, view: pluginsView() }
}

function registerIpc(): void {
  voice = new VoiceEngine(join(app.getPath('userData'), 'voice'))
  routeInvoke('voice:status', () => voice.status(voiceSettings().model))
  routeInvoke('voice:manage', (ctx, action: VoiceAction) => {
    if (!ctx.win || ctx.win !== panel) throw Error('Откройте настройки голосового ввода')
    return manageVoice(action)
  })
  routeInvoke('voice:begin', ({ win }) => {
    if (!win || ![panel, popup, mini].includes(win) || !win.isVisible() || win.isMinimized() || quitting) return null
    if (recording || voiceRecognition || voiceTrial) throw Error('Голосовой ввод уже занят')
    const settings = voiceSettings()
    const state = voice.status(settings.model)
    if (!settings.enabled || !state.engineReady || !state.modelReady || state.progress !== null) {
      openSettingsSection('voice')
      return null
    }
    touchActivity()
    recording = { win, settings, session: activeSession(), abort: new AbortController() }
    return settings
  })
  routeSend('voice:listening', ({ win }, level: number) => {
    if (recording?.win === win && !voiceRecognition && Number.isFinite(level)) {
      showVoicePhase('listening', Math.max(0, Math.min(1, level)))
    }
  })
  routeSend('voice:cancel', ({ win }) => {
    if (recording?.win === win) cancelVoice(false)
  })
  routeInvoke('voice:transcribe', async ({ win }, wav: ArrayBuffer) => {
    const owner = recording
    if (!owner || owner.win !== win || voiceRecognition) throw Error('Запись не активна')
    showVoicePhase('recognizing')
    let recognized = false
    try {
      voiceRecognition = voice.recognize(wav, owner.settings, owner.abort.signal)
      const text = await voiceRecognition
      if (recording !== owner || owner.session !== activeSession()) throw Error('Чат сменился. Повторите запись.')
      recognized = true
      return text
    } finally {
      if (owner === recording) {
        recording = undefined
        showVoicePhase(recognized ? 'ready' : 'idle')
      }
      voiceRecognition = undefined
      notifyVoiceStatus()
    }
  })
  /** Проверка распознавания в настройках: короткая запись → текст, без чата и без метки [голосом]. */
  routeInvoke('voice:test', async (ctx, wav: ArrayBuffer) => {
    if (ctx.origin !== 'pc') throw Error(PHONE_DENIED)
    if (recording || voiceRecognition || voiceTrial) throw Error('Сейчас идёт голосовой ввод')
    const settings = voiceSettings()
    const state = voice.status(settings.model)
    if (!state.engineReady || !state.modelReady || state.progress !== null) throw Error('Сначала скачайте движок и модель Whisper')
    voiceTrial = true
    const started = Date.now()
    try {
      const text = await voice.recognize(wav, settings, new AbortController().signal)
      return { text, ms: Date.now() - started, model: settings.model }
    } finally {
      voiceTrial = false
    }
  })
  routeInvoke('settings:get', () => bundle())
  routeInvoke('settings:set', (ctx, key: string, value: string | number | boolean) => {
    if (String(key).startsWith('voice.') && ctx.origin !== 'pc') throw Error(PHONE_DENIED)
    // лимиты под паролем: без разблокировки значение не меняется, окно получает прежнее
    if (isLimitKey(String(key)) && !limitsEditable()) return bundle()
    setValue(key, value)
    if (key === 'clicks.rules') resetClickSeries()
    applySettings()
    emitSettingChange(key, value)
    if (key === 'voice.enabled' && !value) voice.cancel()
    if (key === 'voice.enabled' && value === true) {
      void manageVoice('install').catch(err => console.error('[voice]', err))
    }
    if (key === 'voice.model') notifyVoiceStatus()
    if (isLimitKey(String(key))) broadcastLimits(computeState())
    return bundle()
  })
  routeInvoke('settings:reset', () => {
    const before = getValues()
    forgetActive('сброс настроек')
    // лимиты под паролем сброс всех настроек не трогает
    const kept = limitsEditable() ? [] : Object.entries(before).filter(([key]) => isLimitKey(key))
    resetAll()
    for (const [key, value] of kept) setValue(key, value)
    applySettings()
    broadcastLimits(computeState())
    afterBulkSettingsChange(before)
    return bundle()
  })
  routeInvoke('settings:applyPreset', (_ctx, name: string) => {
    const preset = PRESETS[String(name)]
    if (preset) {
      for (const [key, value] of Object.entries(preset)) {
        if (isLimitKey(key) && !limitsEditable()) continue
        setValue(key, value)
      }
      applySettings()
      broadcastLimits(computeState())
    }
    return bundle()
  })
  routeInvoke('settings:hotkeyErrors', () => [...hotkeyErrors])
  /* «Расширенные возможности» → «Настройка кликов»: действия (в т.ч. плагинов) и анимации для конструктора */
  routeInvoke('clicks:catalog', (): ClicksCatalog => ({
    abilities: listAbilities(),
    animations: animationCatalog().map((a) => ({ name: a.name, ru: a.ru, kind: a.kind }))
  }))
  routeInvoke('app:status', (): AppStatus => {
    const d = screen.getPrimaryDisplay()
    return {
      presence,
      version: app.getVersion(),
      display: { width: d.bounds.width, height: d.bounds.height },
      busy: currentChatBusy(),
      pilot: isPilotActive(),
      pilotPaused: isPilotPaused()
    }
  })

  routeInvoke('chat:list', () => listSessions())
  routeInvoke('chat:rename', (_ctx, id: string, title: string) => renameSession(String(id), String(title ?? '')))
  routeInvoke('chat:folders', () => listFolders())
  routeInvoke('chat:folderCreate', (_ctx, name: string, parentId?: string | null) => createFolder(String(name ?? ''), parentId ? String(parentId) : null))
  routeInvoke('chat:folderRename', (_ctx, id: string, name: string) => renameFolder(String(id), String(name ?? '')))
  routeInvoke('chat:folderDelete', (_ctx, id: string, deleteChats?: boolean) => deleteFolder(String(id), deleteChats === true))
  routeInvoke('chat:folderCollapse', (_ctx, id: string, collapsed?: boolean) => setFolderCollapsed(String(id), collapsed === true))
  routeInvoke('chat:move', (_ctx, id: string, folderId?: string | null) => moveSession(String(id), folderId ? String(folderId) : null))
  // folderId: папка для нового чата; null — общий список; без аргумента — папка открытого чата
  routeInvoke('chat:new', (_ctx, folderId?: string | null) => createSession(folderId))
  /* «Расширенные возможности»: данные чата, шаблоны, закреплённое, закрепление мини-чата */
  routeInvoke('extended:state', (_ctx, sessionId?: string) => extendedState(String(sessionId ?? '')))
  routeInvoke('extended:op', (_ctx, sessionId: string, op: unknown) => extendedOp(sessionId, op))
  routeInvoke('extended:template', (_ctx, sessionId: string, op: unknown) => extendedTemplateOp(sessionId, op))
  routeInvoke('extended:pinMessage', (_ctx, sessionId: string, ts: number) => pinMessage(sessionId, Number(ts)))
  routeInvoke('extended:pinFiles', (ctx, sessionId: string) => pickPinFiles(ctx.win, String(sessionId ?? '')))
  routeInvoke('extended:pinPaths', (_ctx, sessionId: string, paths: unknown) => pinFiles(sessionId, stringList(paths)))
  routeInvoke('extended:pinImage', (_ctx, sessionId: string, pinId: string) => pinImage(sessionId, String(pinId ?? '')))
  routeInvoke('extended:newChat', (_ctx, templateId: string, folderId?: string | null) => {
    const meta = createSession(folderId)
    applyTemplateToNew(meta.id, String(templateId ?? ''))
    return meta
  })
  routeInvoke('extended:popupPin', (_ctx, pinned: boolean) => setPopupPinned(Boolean(pinned)))
  routeInvoke('chat:load', (_ctx, id: string) => loadView(String(id)))
  routeInvoke('chat:delete', (_ctx, id: string) => deleteSession(String(id)))
  routeInvoke('chat:send', async (ctx, text: string, voice?: boolean) => {
    const value = String(text ?? '')
    const origin = ctx.origin === 'phone' ? ('phone' as const) : undefined
    // надиктованный голосом текст: модели уходит с пометкой [голосом] (метка ставится только окнами ПК)
    const dictation = !origin && voice === true
    touchActivity()
    // ключ, вставленный прямо в чат, сохраняем и в историю/модель не отправляем
    const pastedKey = findApiKey(value, hasApiKey())
    if (pastedKey) {
      if (isBusy()) return { ok: false, error: 'Подожди, пока я закончу, и пришли ключ ещё раз.' }
      return await acceptKeyFromChat(value, pastedKey)
    }
    const command = hasAttachment() ? null : parseAppCommand(value)
    if (command?.action === 'input_diag' && !isBusy()) {
      try {
        const report = await inputDiagnosticsReport()
        const result = sendLocalExchange(value.trim(), report, origin)
        return { ok: true, sessionId: result.sessionId, local: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (command && !isBusy()) {
      try {
        const reply = (await runQuickCommand(command)) || command.reply
        const result = sendLocalExchange(value.trim(), reply, origin)
        return { ok: true, sessionId: result.sessionId, local: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (isBusy()) return { ok: false, error: 'Deepe ещё не закончила' }
    if (!hasApiKey()) {
      // без ключа модель недоступна: Дипи сама объясняет, что делать (быстрые команды выше работают и без ключа)
      const result = sendLocalExchange(value.trim() || 'Снимок экрана', NEED_KEY_REPLY, origin)
      return { ok: true, sessionId: result.sessionId, local: true }
    }
    // мгновенная реакция на явную похвалу или ругань; тогда тег эмоции из ответа второй раз не играет
    turnReaction = get('character.reactToMessages') !== false ? socialReaction(value) : null
    if (turnReaction) {
      if (presence !== 'awake') wake()
      chibiMode(turnReaction)
    }
    try {
      // карточка переноса этапа 6 уходит только окну ленты чата на ПК, из которого отправлено сообщение;
      // ход забирает окно синхронно в sendMessage, остаток сбрасывается, чтобы его не взял другой ход
      noteSendingWindow(!origin && ctx.win && (ctx.win === panel || ctx.win === popup) ? ctx.win.id : null)
      const result = sendMessage(value, { origin, voice: dictation })
      return result.quiet ? { ok: true, sessionId: result.sessionId, quiet: true } : { ok: true, sessionId: result.sessionId }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      noteSendingWindow(null)
    }
  })
  routeInvoke('chat:current', () => currentView())
  // карточка файла Дипи: «Сохранить» и «Показать в папке» — только по id, путь в окно не отдаётся
  routeInvoke('chat:saveFile', (ctx, id: string) => saveOutFile(ctx.win, String(id ?? '')))
  routeInvoke('chat:showFile', (_ctx, id: string) => showOutFile(String(id ?? '')))
  // «Откатить» / «Вернуть» под ответом: точка текущего чата по id, путь из окна не приходит
  routeInvoke('chat:restoreChanges', (_ctx, checkpoint: string) => restoreChanges(String(checkpoint ?? '')))
  // перенос из изолированной копии (этап 6): только окна ПК, телефону эти каналы закрыты (phoneRules)
  routeSend('sandbox:transferAnswer', (ctx, planId: unknown, digest: unknown, approved: unknown) => {
    answerTransfer({ windowId: ctx.win?.id ?? null, phone: ctx.origin === 'phone' }, planId, digest, approved)
  })
  routeInvoke('sandbox:transferRollback', (ctx, id: unknown) => ctx.origin === 'phone' || !ctx.win
    ? { ok: false, error: 'Откат переноса только в окне на ПК' }
    : rollbackTransferById(String(id ?? '')))
  routeInvoke('sandbox:transferStates', (ctx, ids: unknown) => ctx.origin === 'phone' ? {} : transferStates(Array.isArray(ids) ? ids.map(String) : []))
  routeInvoke('sandbox:transferPending', ctx => ctx.origin === 'phone' || !ctx.win ? [] : pendingCards(ctx.win.id))
  // «Папка проекта»: путь выбирает только диалог Windows, из окна приходит одно действие
  routeInvoke('chat:project', (ctx, op: string) => chatProjectOp(String(op ?? ''), () => pickProjectDir(ctx.win)))
  routeInvoke('chat:export', (ctx, id: string) => exportChat(ctx.win, String(id ?? '')))
  routeInvoke('immersion:get', () => getImmersionConfig())
  routeInvoke('immersion:profile', (_ctx, raw: unknown) => {
    const op = parseProfileOp(raw)
    return op ? applyProfileOp(op) : { ok: false, error: 'Неизвестное действие с профилем' }
  })
  routeInvoke('immersion:role', (_ctx, raw: unknown) => {
    const op = parseRoleOp(raw)
    return op ? applyRoleOp(op) : { ok: false, error: 'Неизвестное действие с ролью' }
  })
  routeInvoke('immersion:limits', (_ctx, raw: unknown) => setImmersionLimits(raw))
  routeInvoke('immersion:profileUsage', (_ctx, id: string) => sessionsWithProfile(String(id)))
  routeInvoke('immersion:chatProfile', (_ctx, sessionId?: string) => sessionProfileId(String(sessionId || activeSession() || ensureSession().id)))
  routeInvoke('immersion:setChatProfile', (_ctx, sessionId: string, profileId: string) =>
    setChatProfile(String(sessionId || activeSession() || ensureSession().id), String(profileId))
  )
  routeInvoke('immersion:toggle', async (_ctx, enabled: boolean) => {
    const plugin = pluginsView().installed.find(p => p.id === 'deepe.immersion' && p.enabled && !p.error)
    if (!plugin) return getImmersionConfig()
    if (plugin.settings.values.enabled !== Boolean(enabled)) setPluginSetting(plugin.id, 'enabled', Boolean(enabled))
    const cfg = await setImmersionEnabled(Boolean(enabled))
    onImmersionToggled(cfg.enabled)
    return cfg
  })
  routeInvoke('immersion:models', (_ctx, force: boolean) => listModels(Boolean(force)))
  routeInvoke('immersion:status', () => immersionStatus())
  routeInvoke('immersion:plain', () => {
    const sessionId = takePlainAnswer()
    if (!sessionId) return { ok: false, error: 'Нет задачи, которой нужен обычный ответ' }
    try {
      answerLastPlainly(sessionId)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  routeSend('chat:stop', () => stopGeneration())
  routeSend('chat:confirm', (_ctx, id: string, approved: boolean, choice?: ConfirmChoice) => {
    const durations = ['permanent', 'task', 'minutes', 'restart']
    const clean =
      choice && durations.includes(String(choice.duration))
        ? { duration: choice.duration, minutes: choice.minutes ? Math.min(480, Math.max(1, Math.round(Number(choice.minutes)))) : undefined }
        : undefined
    resolveConfirmation(String(id), Boolean(approved), clean)
  })
  routeInvoke('selfsettings:list', () => activeChanges())
  routeInvoke('selfsettings:revert', (_ctx, target?: string) => revertChanges(typeof target === 'string' && target ? target : undefined))
  routeSend('chat:clearAttachment', () => setAttachment(null))
  routeSend('chat:pickFiles', (ctx) => void pickFiles(ctx.win))
  routeSend('chat:attachPaths', (_ctx, paths: unknown) => void attachPaths(stringList(paths)))
  routeSend('chat:pasteImage', () => void pasteImage())
  routeSend('chat:removeAttachment', (_ctx, index: unknown) => removeAttachment(Number(index)))
  routeSend('chibi:dropFiles', (_ctx, paths: unknown) => {
    touchActivity()
    if (presence !== 'awake') wake()
    void attachPaths(stringList(paths)).then(() => {
      welcomeEvent('drop')
      // файлы на модельке: открывается окно чата, которое уже открыто, иначе маленький диалог
      if (panel && !panel.isDestroyed() && panel.isVisible()) openPanel('chat')
      else openPopup()
    })
  })
  routeSend('chat:typing', (_ctx, active: boolean) => {
    touchActivity()
    if (active && presence === 'asleep') wake()
    if (working || isPilotActive() || presence !== 'awake') return
    chibiMode(active ? 'listening' : 'awake')
  })
  routeSend('chat:captureScreen', () => void attachScreenshot('chat'))
  routeInvoke('balance:get', (_ctx, force: boolean) => fetchBalance(Boolean(force)))
  routeInvoke('limits:state', () => computeState())
  routeInvoke('limits:setPassword', (_ctx, password: string, current?: string) => {
    const result = setPassword(String(password ?? ''), current === undefined ? undefined : String(current))
    broadcastLimits(computeState())
    return result
  })
  routeInvoke('limits:reset', (_ctx, password: string, what: unknown) => {
    const target: LimitId | 'all' = what === 'chat' || what === 'week' || what === 'immersion' ? what : 'all'
    const result = resetCounters(String(password ?? ''), target)
    if (result.ok) broadcastLimits(result.state)
    return result
  })
  routeInvoke('limits:unlock', (_ctx, password: unknown) => {
    const result = unlockLimits(typeof password === 'string' ? password : null)
    broadcastLimits(result.state)
    return result
  })
  routeInvoke('stats:summary', () => ({
    ...summary(),
    byModel: byModel(monthStart()),
    recent: recent(5),
    limits: computeState(),
    modes: modeBreakdown()
  }))
  routeInvoke('stats:daily', (_ctx, days: number) => dailyTotals(Math.min(60, Math.max(7, Number(days) || 14))))
  routeInvoke('stats:heatmap', (_ctx, days: number) => ({
    requests: hourlyHeatmap(Math.min(90, Math.max(7, Number(days) || 28))),
    awake: activityHourly(Math.min(90, Math.max(7, Number(days) || 28)))
  }))
  routeInvoke('update:state', () => getUpdateState())
  routeInvoke('update:check', () => checkUpdate(true))
  routeInvoke('update:download', () => downloadUpdate())
  routeSend('update:install', () => installUpdate())

  routeInvoke('stats:activity', () => activityStats())
  routeInvoke('economy:stats', () => readEconomyStats())
  routeInvoke('economy:reset', () => resetEconomyStats())
  routeInvoke('settings:export', () => exportSettingsFile())
  routeInvoke('settings:import', async () => {
    try {
      const parent = panel && !panel.isDestroyed() ? panel : undefined
      const options: Electron.OpenDialogOptions = {
        title: 'Импорт настроек Deepe',
        defaultPath: exportsDir(),
        filters: [{ name: 'Настройки Deepe', extensions: ['json'] }],
        properties: ['openFile']
      }
      const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
      return importSettingsFile(picked.filePaths[0])
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  routeInvoke('settings:exportAll', () => exportAllSettingsFile())
  routeInvoke('settings:importAll', async () => {
    try {
      const parent = panel && !panel.isDestroyed() ? panel : undefined
      const options: Electron.OpenDialogOptions = {
        title: 'Импорт всех настроек Deepe',
        defaultPath: exportsDir(),
        filters: [{ name: 'Полный файл настроек Deepe', extensions: ['json'] }],
        properties: ['openFile']
      }
      const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
      return await importAllSettingsFile(picked.filePaths[0])
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  routeInvoke('stats:export', () => exportStatsFile())

  /* ---------- раздел «Опыт» (этап 5) ---------- */
  // Административные операции опыта доступны только доверенным окнам самого Deepe (не плагинам и не телефону).
  const isTrustedExperienceWindow = (ctx: { origin: string; sender: unknown }): boolean =>
    isTrustedExperienceWindowIn(ctx, [panel, popup, mini])
  const requireExperienceWindow = (ctx: { origin: string; sender: unknown }): void => {
    if (!isTrustedExperienceWindow(ctx)) throw new Error('Доступ к управлению опытом разрешён только из окна Deepe.')
  }

  onExperienceChanged(() => {
    for (const win of [panel, popup, mini]) {
      if (win && !win.isDestroyed()) win.webContents.send('experience:changed')
    }
  })
  onExperienceReviewProgress((progress) => {
    for (const win of [panel, popup, mini]) {
      if (win && !win.isDestroyed()) win.webContents.send('experience:reviewProgress', progress)
    }
  })

  routeInvoke('experience:overview', (ctx) => {
    requireExperienceWindow(ctx)
    return getExperienceOverview()
  })
  routeInvoke('experience:list', (ctx, query: unknown) => {
    requireExperienceWindow(ctx)
    return listExperiencePage((query && typeof query === 'object' ? query : {}) as Parameters<typeof listExperiencePage>[0])
  })
  routeInvoke('experience:get', (ctx, id: unknown) => {
    requireExperienceWindow(ctx)
    return getExperienceDetail(String(id ?? ''))
  })
  routeInvoke('experience:summaries', (ctx, ids: unknown) => {
    // Краткие заголовки для индикатора в чате разрешены и телефону (PHONE_RULES),
    // но окна плагинов и прочие чужие отправители на ПК доступа не получают.
    if (ctx.origin === 'pc' && !isTrustedExperienceWindow(ctx)) {
      throw new Error('Доступ к опыту разрешён только из окна Deepe.')
    }
    return getExperienceSummariesByIds(Array.isArray(ids) ? ids.map(String) : [])
  })
  routeInvoke('experience:edit', (ctx, id: unknown, revision: unknown, draft: unknown) => {
    requireExperienceWindow(ctx)
    return editExperienceCard(
      String(id ?? ''),
      Number(revision),
      (draft && typeof draft === 'object' ? draft : {}) as Parameters<typeof editExperienceCard>[2]
    )
  })
  routeInvoke('experience:pin', (ctx, id: unknown, revision: unknown, pinned: unknown) => {
    requireExperienceWindow(ctx)
    return pinExperienceCard(String(id ?? ''), Number(revision), Boolean(pinned))
  })
  routeInvoke('experience:archive', (ctx, id: unknown, revision: unknown, archived: unknown, reason: unknown) => {
    requireExperienceWindow(ctx)
    return archiveExperienceCard(
      String(id ?? ''),
      Number(revision),
      Boolean(archived),
      reason === undefined ? undefined : String(reason)
    )
  })
  routeInvoke('experience:delete', (ctx, id: unknown, revision: unknown) => {
    requireExperienceWindow(ctx)
    return deleteExperienceCard(String(id ?? ''), Number(revision))
  })
  routeInvoke('experience:restoreVersion', (ctx, id: unknown, revision: unknown, versionId: unknown) => {
    requireExperienceWindow(ctx)
    return restoreExperienceVersion(String(id ?? ''), Number(revision), String(versionId ?? ''))
  })
  routeInvoke('experience:feedback', async (ctx, input: unknown) => {
    requireExperienceWindow(ctx)
    const data = (input && typeof input === 'object' ? input : {}) as Parameters<typeof submitExperienceFeedback>[0]
    const res = await submitExperienceFeedback(data)
    if (res.ok && data.sessionId && data.turnId && data.cardId) {
      updateMessageExperienceRating(data.sessionId, data.turnId, data.cardId, data.rating)
    }
    return res
  })
  routeInvoke('experience:proposals', (ctx, status: unknown) => {
    requireExperienceWindow(ctx)
    const valid = status === 'pending' || status === 'accepted' || status === 'rejected' ? status : undefined
    return getExperienceProposalsView(valid)
  })
  routeInvoke('experience:acceptProposal', (ctx, proposalId: unknown) => {
    requireExperienceWindow(ctx)
    return acceptExperienceProposal(String(proposalId ?? ''))
  })
  routeInvoke('experience:resolveProposal', (ctx, proposalId: unknown) => {
    requireExperienceWindow(ctx)
    return resolveExperienceProposal(String(proposalId ?? ''))
  })
  routeInvoke('experience:rejectProposal', (ctx, proposalId: unknown) => {
    requireExperienceWindow(ctx)
    return rejectExperienceProposal(String(proposalId ?? ''))
  })
  routeInvoke('experience:reports', (ctx) => {
    requireExperienceWindow(ctx)
    return getExperienceReportsView()
  })
  routeInvoke('experience:runReview', async (ctx) => {
    requireExperienceWindow(ctx)
    const res = await runExperienceReview(true)
    return { status: res.status, reason: res.reason }
  })
  routeSend('experience:cancelReview', (ctx) => {
    if (!isTrustedExperienceWindow(ctx)) return
    cancelExperienceReview()
  })
  routeInvoke('experience:clear', (ctx) => {
    requireExperienceWindow(ctx)
    return clearExperienceOnly()
  })
  routeInvoke('experience:export', async (ctx, password: unknown, includeArchived: unknown) => {
    requireExperienceWindow(ctx)
    try {
      const { buffer, count } = await buildEncryptedExperienceExport(String(password ?? ''), Boolean(includeArchived))
      const parent = panel && !panel.isDestroyed() ? panel : undefined
      const stamp = new Date().toISOString().slice(0, 10)
      const options: Electron.SaveDialogOptions = {
        title: 'Экспорт базы опыта Deepe',
        defaultPath: join(exportsDir(), `deepe-experience-${stamp}.deepe-exp`),
        filters: [{ name: 'Зашифрованный опыт Deepe', extensions: ['deepe-exp', 'json'] }]
      }
      const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
      writeFileSync(picked.filePath, buffer)
      return { ok: true, count }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  routeInvoke('experience:importPreview', async (ctx, password: unknown) => {
    requireExperienceWindow(ctx)
    try {
      const parent = panel && !panel.isDestroyed() ? panel : undefined
      const options: Electron.OpenDialogOptions = {
        title: 'Импорт базы опыта Deepe',
        defaultPath: exportsDir(),
        filters: [{ name: 'Зашифрованный опыт Deepe', extensions: ['deepe-exp', 'json'] }],
        properties: ['openFile']
      }
      const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
      const filePath = picked.filePaths[0]
      const size = statSync(filePath).size
      if (size > 10 * 1024 * 1024) {
        return { ok: false, error: 'Файл превышает допустимый размер (10 МБ).' }
      }
      const raw = readFileSync(filePath)
      return await previewEncryptedExperienceImport(raw, String(password ?? ''))
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  routeInvoke('experience:importConfirm', (ctx, token: unknown, strategy: unknown) => {
    requireExperienceWindow(ctx)
    const safeStrategy =
      strategy === 'keep_both' || strategy === 'replace_unpinned' ? strategy : 'skip'
    return confirmEncryptedExperienceImport(String(token ?? ''), safeStrategy)
  })
  // было ipcMain.handle, а preload шлёт send: кнопки «показать в папке» молчали
  routeSend('shell:showItem', (_ctx, filePath: string) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath)
  })
  routeSend('shell:openExternal', (_ctx, url: string) => openExternalSafe(String(url ?? '')))
  // окна чата пишут в буфер обмена только текст, до 1 млн символов
  routeSend('clipboard:write', (_ctx, text: unknown) => {
    clipboard.writeText(String(text ?? '').slice(0, 1_000_000)).catch((err: unknown) => console.error('[clipboard] cannot write', err))
  })
  routeInvoke('pilot:state', () => ({ active: isPilotActive(), paused: isPilotPaused() }))
  routeSend('pilot:toggle', () => togglePilot())

  /* ---------- плагины ---------- */
  const pluginResult = (r: { ok: boolean; error?: string }) => ({ ok: r.ok, error: r.error, view: pluginsView() })
  routeInvoke('plugins:list', () => pluginsView())
  routeInvoke('plugins:install', (_ctx, id: string) => installFromCatalog(String(id ?? '')).then(pluginResult))
  routeInvoke('plugins:installFile', async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Установить плагин',
      properties: ['openFile', 'openDirectory'],
      filters: [
        { name: 'Плагин Deepe', extensions: ['zip'] },
        { name: 'Все файлы', extensions: ['*'] }
      ]
    }
    const picked = panel && !panel.isDestroyed() ? await dialog.showOpenDialog(panel, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: true, canceled: true, view: pluginsView() }
    return stagePluginResult(picked.filePaths[0])
  })
  routeInvoke('plugins:installStaged', (_ctx, token: string, grants: unknown) =>
    installStaged(String(token ?? ''), Array.isArray(grants) ? grants : []).then(pluginResult))
  routeInvoke('plugins:discardStaged', async (_ctx, token: string) => {
    await discardStaged(String(token ?? ''))
    return pluginsView()
  })
  routeInvoke('plugins:setPermission', (_ctx, id: string, permission: string, granted: boolean) =>
    setPluginPermission(String(id ?? ''), String(permission ?? ''), Boolean(granted)).then(pluginResult))
  routeInvoke('plugins:view-call', (_ctx, pluginId: string, viewId: string, method: string, data: unknown) =>
    pluginViewCall(String(pluginId ?? ''), String(viewId ?? ''), String(method ?? ''), toJsonValue(data)))
  routeInvoke('plugins:update', (_ctx, id: string) => updatePlugin(String(id ?? '')).then(pluginResult))
  routeInvoke('plugins:uninstall', (_ctx, id: string, keepData: boolean) => uninstallPlugin(String(id ?? ''), Boolean(keepData)).then(pluginResult))
  routeInvoke('plugins:setEnabled', (_ctx, id: string, enabled: boolean) => setPluginEnabled(String(id ?? ''), Boolean(enabled)).then(pluginResult))
  routeInvoke('plugins:setSetting', (_ctx, id: string, key: string, value: string | number | boolean) => {
    const r = setPluginSetting(String(id ?? ''), String(key ?? ''), value)
    return { ok: r.ok, error: r.error, view: pluginsView() }
  })
  routeInvoke('plugins:resetSettings', (_ctx, id: string) => {
    const r = resetPluginSettings(String(id ?? ''))
    return { ok: r.ok, error: r.error, view: pluginsView() }
  })
  routeSend('plugins:openFolder', (_ctx, id: string) => openPluginFolder(String(id ?? '')))
  routeInvoke('plugins:refresh', () => refreshPluginCatalog())

  /* ---------- задачи по расписанию ---------- */
  routeInvoke('schedule:list', () => scheduleList())
  routeInvoke('schedule:save', (_ctx, raw: unknown) => saveSchedule(raw))
  routeInvoke('schedule:remove', (_ctx, id: string) => removeSchedule(String(id)))
  routeInvoke('schedule:set', (_ctx, id: string, raw: unknown) => setSchedule(String(id), raw))
  routeInvoke('schedule:run', (_ctx, id: string) => runSchedule(String(id)))

  /* ---------- серверы MCP ---------- */
  routeInvoke('mcp:list', () => mcpView())
  routeInvoke('mcp:save', (_ctx, raw: unknown) => {
    const draft = draftFromUnknown(raw)
    return draft ? mcpSave(draft) : { ok: false, error: 'Пустой сервер', view: mcpView() }
  })
  routeInvoke('mcp:remove', (_ctx, id: string) => mcpRemove(String(id ?? '')))
  routeInvoke('mcp:set', (_ctx, id: string, raw: unknown) => mcpSet(String(id ?? ''), patchFromUnknown(raw)))
  routeInvoke('mcp:restart', (_ctx, id: string) => mcpRestart(String(id ?? '')))
  routeInvoke('mcp:sources', () => mcpSources())
  routeInvoke('mcp:parse', (_ctx, raw: unknown) => mcpParse(importFromUnknown(raw)))
  routeInvoke('mcp:import', (_ctx, raw: unknown) => mcpImport(importFromUnknown(raw)))
  // декларативный интерфейс плагинов: виджеты, секции настроек, пункты меню
  routeInvoke('plugins:ui', () => pluginsUiView())
  routeInvoke('plugins:ui-call', (_ctx, pluginId: string, controlId: string, op: 'set' | 'run', value?: string | number | boolean) =>
    pluginUiCall(String(pluginId ?? ''), String(controlId ?? ''), op === 'run' ? 'run' : 'set', value)
  )
  routeInvoke('plugins:menu-run', (_ctx, pluginId: string, id: string) => pluginMenuRun(String(pluginId ?? ''), String(id ?? '')))

  routeSend('presence:activity', () => touchActivity())
  routeSend('presence:wake', () => wake())
  routeSend('presence:sleep', () => goSleep())
  routeSend('app:quit', () => app.quit())
  routeSend('panel:open', (_ctx, view: PanelView) => openPanel(view))
  routeSend('panel:settings', (_ctx, section: string) => openSettingsSection(String(section)))
  routeSend('panel:close', () => panel?.hide())
  routeSend('panel:shell', (_ctx, shell: unknown, view: unknown, section: unknown) => {
    const views: PanelView[] = ['chat', 'plugins', 'settings', 'stats']
    const target = views.includes(view as PanelView) ? (view as PanelView) : 'chat'
    switchPanelShell(shell === 'app' ? 'app' : 'float', target, typeof section === 'string' && section ? section : null)
  })
  routeInvoke('ui:wallpaperPick', () => pickWallpaper())
  routeSend('chibi:walk-speed', (ctx, velocity: unknown, supported: unknown, stopped: unknown) => {
    if (!chibi || chibi.isDestroyed() || ctx.sender !== chibi.webContents) return
    if (process.env['DEEPE_DEBUG_WALK']) console.log('[walk] speed', velocity, supported, stopped === true ? 'stopped' : '', chibi.getBounds().width)
    setWalkSpeed(chibi, Number(velocity) || 0, supported === true, stopped === true)
  })

  // «Знакомство»: мастер первого запуска и обучение (src/main/welcome.ts)
  routeInvoke('welcome:get', () => welcomeView())
  routeInvoke('welcome:key', (_ctx, raw: string) => acceptKeyFromWelcome(String(raw ?? '')))
  routeInvoke('welcome:name', (_ctx, name: string) => replaceFact(USER_NAME_FACT, String(name ?? '').slice(0, USER_NAME_MAX)))
  routeSend('welcome:finish', (_ctx, tour: unknown) => finishSetup(tour === 'simple' || tour === 'full' ? tour : 'none'))
  routeSend('welcome:size', (_ctx, height: unknown) => setCardHeight(Number(height)))
  routeSend('welcome:tour', (_ctx, op: unknown) => {
    if (op === 'next' || op === 'back' || op === 'end' || op === 'action') tourOp(op satisfies TourOp)
  })
  routeSend('welcome:open', (_ctx, mode: unknown) => {
    if (mode === 'setup' || mode === 'simple' || mode === 'full') openWelcome(mode)
  })
  routeSend('welcome:event', (_ctx, event: unknown) => {
    if (isTourEvent(event)) welcomeEvent(event)
  })

  routeSend('chibi:click', (_ctx, rawMods: unknown) => {
    touchActivity()
    emitPluginEvent('contact', { text: '' })
    if (presence !== 'awake') wake()
    handleChibiClick(readClickMods(rawMods))
  })
  routeSend('chibi:menu', () => showChibiMenu())
  routeSend('menu:ready', (_ctx, width: number, height: number) => placeChibiMenu(Number(width), Number(height)))
  routeSend('menu:pick', (_ctx, id: string) => pickChibiMenu(String(id)))
  routeSend('menu:close', () => hideChibiMenu())
  routeSend('popup:close', () => hidePopup())
  routeSend('mini:close', () => hideMini())
  // «Открыть в чате»: тот же чат в маленьком окне, строка уходит
  routeSend('mini:expand', () => {
    hideMini()
    openPopup()
  })
  routeSend('mini:size', (_ctx, height: unknown) => {
    const h = Math.round(Number(height))
    if (!Number.isFinite(h)) return
    miniHeight = Math.min(Math.max(h, 48), 560)
    if (mini && !mini.isDestroyed() && mini.isVisible()) placeMini()
  })
  routeSend('chat:window', (_ctx, to: unknown) => switchChatWindow(to === 'popup' ? 'popup' : 'panel'))
  routeSend('window:dragStart', (_ctx, offsetX: number, offsetY: number) => {
    touchActivity()
    // взяли мышкой посреди прогулки: останавливаемся
    stopWalk('drag')
    movedDuringDrag = false
    dragOffset = { x: Math.round(offsetX), y: Math.round(offsetY) }
  })
  routeSend('window:dragMove', () => moveDrag())
  routeSend('window:dragEnd', () => stopDrag(true))

  /* ---------- телефон: без окон Windows «Открыть» и «Сохранить» (правила в apiRoutes.ts) ---------- */
  const outDownload = async (id: string) =>
    (await outFilePath(String(id ?? '')))
      ? { ok: true, download: { kind: 'out' as const, id: String(id) } }
      : { ok: false, error: 'Файл не найден: возможно, его уже удалили из папки чата.' }
  phoneRoute('chat:saveFile', (_ctx, id: string) => outDownload(id))
  phoneRoute('chat:showFile', (_ctx, id: string) => outDownload(id))
  phoneRoute('chat:export', async (_ctx, id: string) => withDownload(await exportChatToDir(exportsDir(), String(id ?? ''))))
  phoneRoute('settings:export', () => withDownload(exportSettingsFile()))
  phoneRoute('settings:exportAll', () => withDownload(exportAllSettingsFile()))
  phoneRoute('stats:export', () => withDownload(exportStatsFile()))
  phoneRoute('settings:import', async (_ctx, path: string) => {
    const file = await inboxFile(path)
    return file ? importSettingsFile(file) : { ok: false, error: 'Файл с телефона не найден' }
  })
  phoneRoute('settings:importAll', async (_ctx, path: string) => {
    const file = await inboxFile(path)
    return file ? importAllSettingsFile(file) : { ok: false, error: 'Файл с телефона не найден' }
  })
  phoneRoute('plugins:installFile', async (_ctx, path: string) => {
    const file = await inboxFile(path)
    return file ? stagePluginResult(file) : { ok: false, error: 'Файл с телефона не найден', view: pluginsView() }
  })
  phoneRoute('plugins:installStaged', (ctx, token: string, grants: unknown) => {
    // плагин удалённого подключения с телефона не переустанавливается: связь оборвалась бы
    if (ctx.via && stagedPluginId(String(token ?? '')) === ctx.via) return { ok: false, error: PHONE_DENIED, view: pluginsView() }
    return installStaged(String(token ?? ''), Array.isArray(grants) ? grants : []).then(pluginResult)
  })

  bindIpc(ipcMain, (sender) => BrowserWindow.fromWebContents(sender))
}

/** Ссылки из чата открываются в браузере; окна Deepe никогда не уходят на чужие страницы. */
function guardNavigation(): void {
  app.on('web-contents-created', (_e, contents) => {
    // песочницы плагинов живут в своих сессиях: им не открываем ни окон, ни ссылок в браузере
    if (contents.session !== session.defaultSession) {
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-navigate', (event) => event.preventDefault())
      return
    }
    contents.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      if (isAppUrl(url)) return
      event.preventDefault()
      openExternalSafe(url)
    })
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => wake())
  guardNavigation()

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID)
    registerMascotProtocol()
    servePluginFiles()
    guardViewNetwork()
    loadSettings()
    void migrateLegacyLessons()
    initLimits()
    loadState()
    // переносы этапа 6, прерванные падением, откатываются до загрузки чатов; завершённые журналы старше 7 дней удаляются
    startSandboxTransfers({
      send: (id, channel, payload) => {
        const w = BrowserWindow.fromId(id)
        if (!w || w.isDestroyed()) return false
        w.webContents.send(channel, payload)
        return true
      },
      onWindowClosed: (id, fn) => {
        const w = BrowserWindow.fromId(id)
        if (!w || w.isDestroyed()) { queueMicrotask(fn); return () => {} }
        w.once('closed', fn)
        return () => { if (!w.isDestroyed()) w.removeListener('closed', fn) }
      }
    })
    initChat(sendChatEvent, busy => {
      setWorking(busy)
      if (!busy) scheduleAfterTurn()
    })
    // «Расширенные возможности»: движок подключён всегда, работает только пока включён плагин
    setChatExtension(extendedEngine)
    setExtendedListeners(
      (sessionId) => broadcast('extended:changed', { sessionId }),
      (pinned) => broadcast('extended:popupPin', pinned)
    )
    // старые копии исходящих файлов (send_file) — в фон, чтобы не задерживать запуск
    void cleanupOutFiles()
    // неотправленные вложения прошлого запуска (приёмная рабочих папок)
    void clearPending()
    // run_code: есть ли песочница Node в этой сборке Electron (одна короткая проверка в фоне)
    setTimeout(() => void probeSandbox(), 4000)
    // «Погружение»: движок живёт здесь, но активирует его только плагин deepe.immersion
    // (host.immersion.arm/recover — в адаптерах startPlugins); конфиг грузится лениво при первом обращении
    initImmerseMascot((op) => broadcast('chibi:immerse', op))
    let immersionOn = getImmersionConfig().enabled
    onImmersionConfig((cfg) => {
      broadcast('immersion:changed', cfg)
      // индикатор лимита у Дипи показывает лимиты режима, который сейчас включён
      if (cfg.enabled !== immersionOn) {
        immersionOn = cfg.enabled
        broadcastLimits(computeState())
      }
    })
    // удалённый профиль: его чаты переходят на «Стандартный»
    onProfileDeleted((id) => reassignSessionProfile(id, STANDARD_PROFILE_ID))
    // журнал изменений настроек: откатить временные, что истекли, пока приложение было закрыто
    // старый GitHub-токен для приватного репозитория больше не нужен
    dropUpdateToken()
    initSelfSettings(
      () => applySettings(),
      () => {
        broadcast('selfsettings:changed', activeChanges())
        rebuildTray()
      }
    )
    setLimitsListener((state) => broadcastLimits(state))
    // индикатор у Дипи: после каждой траты (и «Погружения», и обычного чата) и раз в минуту,
    // чтобы окно лимита обнулялось вовремя. Слушатель initLimits уже обновил начало сессии
    onSpend(() => broadcastLimits(computeState()))
    setInterval(() => broadcastLimits(computeState()), 60_000)
    registerIpc()

    createChibi()
    // большая панель и рамка управления ПК создаются, когда понадобятся (около 100 МБ каждое окно)
    createPopup()
    setShieldFactory(() => createShield())
    startTopmostGuard()
    registerAbilityHandlers()
    setAnimationHandler((names, seconds) => showAnimations(names, seconds))
    // память поменялась из чата: панель настроек сразу показывает новый текст
    onMemoryChange(() => broadcastSettings())
    onPanic(() => panic())

    startForegroundWatcher()
    setCaptureWrapper(withCaptureWindows)
    setSelfWindows(selfWindowsForShot)
    setClickThrough(withChibiPassThrough)

    initUpdater()
    onUpdateChange((state) => {
      if (process.env['DEEPE_UPDATE_DEBUG']) console.log('[update]', JSON.stringify(state))
      for (const win of [panel, popup]) {
        if (win && !win.isDestroyed()) win.webContents.send('update:state', state)
      }
      emitRemoteEvent('update:state', [state])
      rebuildTray()
    })

    if (process.env['DEEPE_DEBUG_WINDOWS']) {
      setTimeout(() => {
        console.log('[window] chibi topmost:', chibi?.isAlwaysOnTop(), 'visible:', chibi?.isVisible())
        console.log('[window] popup topmost:', popup?.isAlwaysOnTop(), 'visible:', popup?.isVisible())
      }, 2500)
    }
    if (process.env['DEEPE_DEBUG_BOUNDS']) {
      setInterval(() => {
        if (chibi && !chibi.isDestroyed()) {
          const cursor = screen.getCursorScreenPoint()
          console.log('[bounds]', JSON.stringify(chibi.getBounds()), 'cursor', JSON.stringify(cursor))
        }
      }, 1000)
    }

    onPilotChange((state) => {
      broadcast('pilot:state', state)
      if (state.active) hideChatForPilot()
      else restoreChatAfterPilot(state.reason)
      if (state.active) {
        stopWalk('pilot')
        if (presence !== 'awake') wake()
        clearSleepTimer()
        chibiMode('pilot')
      }
      else if (state.reason === 'tab' || state.reason === 'pause') chibiMode('tab-pressed')
      else if (state.reason === 'panic' || state.reason === 'timeout') chibiMode('relieved')
      else chibiMode(working ? 'working' : 'awake')
      if (!state.active && presence === 'awake') {
        touchActivity()
        resetSleepTimer()
      }
      rebuildTray()
    })

    rebuildTray()
    registerHotkeys()
    applyAutostart()
    startCursorLoop()
    startCover()
    startKeepAway()
    // серверы MCP: программы стартуют в фоне, их инструменты модель видит сразу из последнего списка
    setMcpChangeListener((view) => broadcast('mcp:changed', view))
    startMcp()
    void startPlugins()
      .then(() => {
        if (syncSkinOptions()) broadcastSettings()
      })
      .catch(err => console.error('[plugins] startup failed', err))

    // окна, которые меняют размеры экрана (второй монитор, масштаб), не должны терять персонажа
    screen.on('display-removed', () => applySettings())
    screen.on('display-metrics-changed', () => applySettings())

    wake()
    if (get('presence.startAsleep')) goSleep()

    setupWelcome()
    // настоящий первый запуск: окно быстрой настройки, иначе (старый профиль без ключа) просьба ключа в чате
    if (shouldShowWelcome(getState(), hasApiKey())) openWelcome('setup')
    else startKeyOnboarding()
    scheduleWander()
    resumeAfterRestart()
    startScheduler({
      busy: isBusy, run: runScheduledTurn, notify: notifyScheduled,
      changed: tasks => broadcast('schedule:changed', tasks)
    })
    startExperienceReviewer(isBusy)
    runDevHooks()
  })

  app.on('window-all-closed', () => {
    // tray app: keep running
  })

  let pluginsStopped = false
  let stoppingPlugins: Promise<void> | undefined
  app.on('before-quit', event => {
    quitting = true
    cancelVoice()
    voice?.cancel()
    preserveRunningTurn()
    stopScheduler()
    if (scheduledSession()) stopGeneration()
    if (pluginsStopped) return
    event.preventDefault()
    // браузер Дипи закрывается вместе с Deepe, если она его запустила
    stoppingPlugins ??= Promise.all([
      voiceRecognition?.catch(() => {}),
      voiceDownload?.catch(() => {}),
      Promise.all([
        shutdownExperienceLearning().catch(err => console.error('[experience] learner shutdown failed', err)),
        shutdownExperienceReviewer().catch(err => console.error('[experience] reviewer shutdown failed', err))
      ]).finally(() => experience.close().catch(err => console.error('[experience] shutdown failed', err))),
      stopPlugins().catch(err => console.error('[plugins] shutdown failed', err)),
      closeBrowser().catch(err => console.error('[browser] shutdown failed', err)),
      stopMcp().catch(err => console.error('[mcp] shutdown failed', err))
    ]).then(() => undefined).finally(() => {
      pluginsStopped = true
      app.quit()
    })
  })

  app.on('will-quit', () => {
    // отложенные индексы точек отката: последняя правка перед выходом тоже откатывается
    flushCheckpoints()
    if (cursorTimer) clearInterval(cursorTimer)
    if (topmostTimer) clearInterval(topmostTimer)
    stopCover()
    stopKeepAway()
    clearSleepTimer()
    clearHideTimer()
    if (wanderTimer) clearTimeout(wanderTimer)
    stopWalk('gone')
    stopDrag(false)
    shutdownUpdater()
    persistActivity()
    shutdownPilot()
    // фоновые команды Дипи (серверы, сборки) не остаются после выхода
    stopAllJobs()
    stopForegroundWatcher()
    globalShortcut.unregisterAll()
    tray?.destroy()
  })
}
