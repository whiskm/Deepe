import { app, BrowserWindow, Menu, Notification, Tray, dialog, globalShortcut, ipcMain, nativeImage, protocol, screen, shell } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'

protocol.registerSchemesAsPrivileged([
  { scheme: 'deepe', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])
import { get, getValues, importValues, loadSettings, resetAll, setValue, bundle } from './settings'
import { getState, loadState, saveState } from './state'
import {
  createSession,
  currentView,
  deleteSession,
  hasAttachment,
  initChat,
  isBusy,
  listSessions,
  readSession,
  resolveConfirmation,
  sendLocalAssistant,
  sendLocalExchange,
  sendMessage,
  setAttachment,
  setLimitsListener,
  stopGeneration,
  switchSession
} from './chat'
import { parseAppCommand } from './commands'
import { checkApiKey, fetchBalance } from './balance'
import { hasApiKey, saveApiKey } from './secrets'
import { computeState, resetCounters, setPassword, type LimitState } from './limits'
import { byModel, dailyTotals, exportCsv, hourlyHeatmap, monthStart, recent, summary } from './ledger'
import { attachShield, enterPilot, exitPilot, isPilotActive, onPanic, onPilotChange, shutdownPilot, togglePilot } from './pilot'
import { onForeground, startForegroundWatcher, stopForegroundWatcher } from './watcher'
import { fallAsleep, hourly as activityHourly, persist as persistActivity, stats as activityStats, wakeUp } from './activity'
import { captureScreenNow, inputDiagnosticsReport, setAnimationHandler, setAppControlHandler } from './tools'
import { buildShowcase } from '../shared/animations'
import { API_KEYS_URL, findApiKey, maskApiKeyInText } from '../shared/keys'
import { applyUpdateSettings, check as checkUpdate, download as downloadUpdate, getUpdateState, initUpdater, install as installUpdate, onUpdateChange, shutdownUpdater } from './updater'
import type { AppStatus, PanelView, Presence } from '../shared/api'
import {
  DOT_WINDOW,
  besideChibi,
  chibiSize,
  clampToDisplay,
  defaultChibiPos,
  displayFor,
  loadPage,
  menuPos,
  pointPos,
  preloadPath
} from './windows'

const TRAY_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABI0lEQVR4nM1WSw6CMBAdJm7QBWsTb8BZ3LuQW8COG8AtcOGFvIGJC1cslKWmREiD/UxbaHlJk7Y83psPCQNggPL4/MzJY0AIDKQSh6x02VF5AzZgger8loq37Wv+CpSTbGQm03tKFRACI9KVWlXSJNmNex2vuGwjowAqRZ9tIQoCfZnLdBECA31lL9NHn+YiH4TAQBNy3sT9cuUIA6g05edFZQYUztQPKVEOYunh1C+RAYXj1IL0Jzrdm3KsA1gKSCHVWQe3+3U8sz27M+U4zQM1ZyATpnCsA6CKUo3/WlBIfpdLYfBDCAxcVQCFpzbwPqh6qELexA/VmWLOYDWWM9RZt+dN2dlGJ1rlTLjE92A8Fc9VDV0iOIeIy3tWwqqKmAb7Bd5amwjSVt+7AAAAAElFTkSuQmCC'

const MENU_W = 252
const MENU_H = 340
const POPUP_W = 380
const POPUP_H = 440

let chibi: BrowserWindow | null = null
let point: BrowserWindow | null = null
let panel: BrowserWindow | null = null
let popup: BrowserWindow | null = null
let menu: BrowserWindow | null = null
let shield: BrowserWindow | null = null
let tray: Tray | null = null
let topmostTimer: NodeJS.Timeout | null = null

let presence: Presence = 'asleep'
let dotHidden = false
let working = false
let sleepTimer: NodeJS.Timeout | null = null
let cursorTimer: NodeJS.Timeout | null = null
let lastActivity = Date.now()
let autoHidden = false
let pendingPanelView: PanelView = 'chat'
let dragTimer: NodeJS.Timeout | null = null
let dragOrigin = { x: 0, y: 0, t: 0 }
/** null — состояние окна неизвестно, следующая проверка курсора обязательно применит его */
let chibiInteractive: boolean | null = true
let pointInteractive: boolean | null = null
let popupOpenedAt = 0
let quitting = false

const webPrefs = {
  preload: preloadPath(),
  contextIsolation: true,
  sandbox: true,
  backgroundThrottling: false
}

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
}

function broadcastSettings(): void {
  broadcast('settings:changed', bundle())
}

let pendingConfirm: { type: string; payload: unknown } | null = null

function toolToState(name: string): string {
  if (name.startsWith('ui_')) return 'pilot'
  switch (name) {
    case 'read_file':
    case 'list_dir':
      return 'read'
    case 'write_file':
    case 'shell_run':
      return 'type'
    case 'web_fetch':
    case 'web_search':
      return 'search'
    case 'screen_capture':
      return 'look-screen'
    default:
      return 'thinking'
  }
}

function chibiMode(mode: string): void {
  if (chibi && !chibi.isDestroyed()) chibi.webContents.send('mode', mode)
}

function anyChatWindowVisible(): boolean {
  return Boolean((panel && !panel.isDestroyed() && panel.isVisible() && panel.isFocused()) || (popup && !popup.isDestroyed() && popup.isVisible()))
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
  const event = { type, payload }
  const data = (payload ?? {}) as Record<string, unknown>
  if (type === 'confirm') pendingConfirm = event
  if (type === 'confirmResolved') {
    const current = pendingConfirm?.payload as Record<string, unknown> | undefined
    if (!current || current.id === data.id) pendingConfirm = null
  }
  if (type === 'done' || type === 'error') pendingConfirm = null
  for (const win of [panel, popup]) {
    if (win && !win.isDestroyed()) win.webContents.send('chat:event', event)
  }
  if (type === 'tool') {
    if (String(data.status) === 'start') chibiMode(toolToState(String(data.name ?? '')))
    else chibiMode('working')
  } else if (type === 'start' || type === 'confirmResolved') {
    chibiMode('working')
  } else if (type === 'confirm') {
    chibiMode('permission')
  } else if (type === 'mood') {
    // эмоция, которую модель выбрала для ответа; none — без реакции
    const mood = String(data.mood ?? '')
    if (mood && mood !== 'none' && get('character.reactToMessages') !== false) chibiMode(mood)
  } else if (type === 'done') {
    if (data.local) return
    if (data.aborted) {
      chibiMode('awake')
      return
    }
    // без радостного прыжка: реакцию на ответ уже выбрала модель (событие mood)
    chibiMode('done')
    notifyDone()
  } else if (type === 'error') {
    chibiMode('error')
  }
}

function broadcastLimits(state: LimitState): void {
  broadcast('limits:changed', state)
}

function broadcastPresence(): void {
  broadcast('presence:changed', presence)
}

function createChibi(): BrowserWindow {
  const savedPos = getState().chibiPos
  const display = savedPos ? screen.getDisplayNearestPoint(savedPos) : screen.getPrimaryDisplay()
  const size = chibiSize(display)
  const pos = savedPos ? clampToDisplay(savedPos.x, savedPos.y, size.width, size.height) : defaultChibiPos(size.width, size.height)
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
    focusable: false,
    show: false,
    alwaysOnTop: Boolean(get('character.alwaysOnTop')),
    webPreferences: webPrefs
  })
  chibi.setAlwaysOnTop(Boolean(get('character.alwaysOnTop')), 'screen-saver')
  chibi.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  chibi.setIgnoreMouseEvents(false)
  chibiInteractive = null
  chibi.on('show', () => {
    if (chibi && !chibi.isDestroyed()) {
      chibi.setAlwaysOnTop(Boolean(get('character.alwaysOnTop')), 'screen-saver')
      chibiInteractive = null
    }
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
  loadPage(shield, 'shield')
  attachShield(shield)
  shield.on('closed', () => {
    shield = null
  })
  return shield
}

function createPoint(): BrowserWindow {
  const p = pointPos()
  point = new BrowserWindow({
    width: DOT_WINDOW,
    height: DOT_WINDOW,
    x: p.x,
    y: p.y,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    alwaysOnTop: true,
    webPreferences: webPrefs
  })
  point.setAlwaysOnTop(true, 'screen-saver')
  point.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // по умолчанию сквозное окно: клики ловит только сама точка (см. startCursorLoop)
  point.setIgnoreMouseEvents(true)
  pointInteractive = false
  loadPage(point, 'point')
  point.on('closed', () => {
    point = null
  })
  return point
}

function createPanel(): BrowserWindow {
  panel = new BrowserWindow({
    width: 430,
    height: 660,
    frame: false,
    transparent: true,
    resizable: true,
    minWidth: 380,
    minHeight: 520,
    show: false,
    skipTaskbar: false,
    backgroundColor: '#00000000',
    alwaysOnTop: Boolean(get('system.alwaysOnTopPanel')),
    webPreferences: webPrefs
  })
  loadPage(panel, 'panel')
  panel.webContents.on('did-finish-load', () => {
    panel?.webContents.send('panel:view', pendingPanelView)
  })
  // крестик и Alt+F4 прячут панель, а не уничтожают её
  panel.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    panel?.hide()
  })
  panel.on('closed', () => {
    panel = null
  })
  return panel
}

function createPopup(): BrowserWindow {
  popup = new BrowserWindow({
    width: POPUP_W,
    height: POPUP_H,
    frame: false,
    transparent: true,
    resizable: false,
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
  popup.setAlwaysOnTop(true, 'screen-saver')
  popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  loadPage(popup, 'popup')
  popup.on('blur', () => {
    if (pendingConfirm) return
    if (Date.now() - popupOpenedAt < 800) return
    setTimeout(() => {
      if (popup && !popup.isDestroyed() && !popup.isFocused() && !pendingConfirm) popup.hide()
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

function openPopup(): void {
  if (!popup || popup.isDestroyed()) createPopup()
  popupOpenedAt = Date.now()
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[popup] open')
  const pos = besideChibi(presence === 'awake' ? chibiBounds() : null, POPUP_W, POPUP_H)
  popup!.setBounds({ x: pos.x, y: pos.y, width: POPUP_W, height: POPUP_H })
  popup!.setAlwaysOnTop(true, 'screen-saver')
  popup!.show()
  popup!.moveTop()
  popup!.focus()
  popup!.webContents.send('popup:focus')
  if (pendingConfirm) popup!.webContents.send('chat:event', pendingConfirm)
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

function startTopmostGuard(): void {
  if (topmostTimer) clearInterval(topmostTimer)
  topmostTimer = setInterval(() => {
    if (!Boolean(get('character.alwaysOnTop'))) return
    for (const win of [chibi, point, popup]) {
      if (win && !win.isDestroyed() && win.isVisible()) {
        win.setAlwaysOnTop(true, 'screen-saver')
      }
    }
    if (isPilotActive() && shield && !shield.isDestroyed() && shield.isVisible()) shield.setAlwaysOnTop(true, 'screen-saver')
  }, 5000)
}

function createMenu(): BrowserWindow {
  menu = new BrowserWindow({
    width: MENU_W,
    height: MENU_H,
    frame: false,
    transparent: true,
    resizable: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: webPrefs
  })
  menu.setAlwaysOnTop(true, 'screen-saver')
  loadPage(menu, 'menu')
  menu.on('blur', () => menu?.hide())
  menu.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    menu?.hide()
  })
  menu.on('closed', () => {
    menu = null
  })
  return menu
}

function handleForeground(info: { fullscreen: boolean; title: string }): void {
  if (!Boolean(get('presence.autoHideFullscreen'))) {
    if (autoHidden) {
      autoHidden = false
      wake()
    }
    return
  }
  if (isPilotActive()) return

  if (info.fullscreen && presence === 'awake' && !autoHidden && !working) {
    autoHidden = true
    chibi?.hide()
    point?.hide()
    hidePopup()
    presence = 'hidden'
    fallAsleep()
    broadcastPresence()
    rebuildTray()
    console.log('[foreground] auto-hide for fullscreen:', info.title)
  } else if (!info.fullscreen && autoHidden) {
    autoHidden = false
    wake()
    console.log('[foreground] fullscreen ended, waking up')
  }
}

function touchActivity(): void {
  lastActivity = Date.now()
}

function resetSleepTimer(): void {
  if (sleepTimer) clearTimeout(sleepTimer)
  sleepTimer = null
  const minutes = Number(get('presence.sleepTimeoutMin')) || 7
  sleepTimer = setTimeout(() => {
    if (presence === 'awake' && !working && !isPilotActive() && Date.now() - lastActivity >= minutes * 60000 - 1000) {
      goSleep()
    } else if (presence === 'awake') {
      resetSleepTimer()
    }
  }, minutes * 60000)
}

function sendPointState(): void {
  if (point && !point.isDestroyed()) {
    point.webContents.send('hidden', dotHidden)
    point.webContents.send('mode', working ? 'working' : 'awake')
  }
}

function wake(): void {
  if (!chibi || chibi.isDestroyed()) createChibi()
  const wasAsleep = presence !== 'awake'
  presence = 'awake'
  autoHidden = false
  point?.hide()
  wakeUp()
  hideMenu()
  if (chibi && !chibi.isVisible()) chibi.showInactive()
  if (chibi) {
    if (Boolean(get('character.alwaysOnTop'))) {
      chibi.setAlwaysOnTop(true, 'screen-saver')
      chibi.moveTop()
    }
    if (wasAsleep) chibiMode('wake')
    if (working) setTimeout(() => chibiMode('working'), 50)
  }
  touchActivity()
  resetSleepTimer()
  broadcastPresence()
  rebuildTray()
}

function goSleep(): void {
  if (presence !== 'awake') return
  presence = 'asleep'
  hidePopup()
  fallAsleep()
  chibiMode('sleep')
  const target = chibi
  setTimeout(() => {
    if (presence === 'asleep' && target && !target.isDestroyed()) target.hide()
    if (presence === 'asleep' && point && !point.isDestroyed()) {
      point.showInactive()
      sendPointState()
    }
  }, 750)
  broadcastPresence()
  rebuildTray()
}

function hideMenu(): void {
  if (menu && !menu.isDestroyed()) menu.hide()
}

async function sendMenuStatus(): Promise<void> {
  if (!menu || menu.isDestroyed()) return
  const limits = computeState()
  menu.webContents.send('menu:status', {
    presence,
    hiddenDot: dotHidden,
    working,
    name: String(get('character.name') || 'Deepe'),
    limitPercent: limits.enabled ? limits.percent : null,
    limitWindow: limits.window
  })
}

function openMenu(): void {
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[menu] open')
  if (!menu || menu.isDestroyed()) createMenu()
  const pos = menuPos(MENU_W, MENU_H)
  menu!.setBounds({ x: pos.x, y: pos.y, width: MENU_W, height: MENU_H })
  menu!.show()
  menu!.focus()
  // первое открытие: страница меню ещё грузится, статус отправим, когда она будет готова
  if (menu!.webContents.isLoading()) menu!.webContents.once('did-finish-load', () => void sendMenuStatus())
  else void sendMenuStatus()
}

function openPanel(view: PanelView = 'chat'): void {
  pendingPanelView = view
  if (!panel || panel.isDestroyed()) createPanel()
  const wasVisible = panel!.isVisible()
  if (!wasVisible) {
    const { width: pw, height: ph } = panel!.getBounds()
    const pos = besideChibi(presence === 'awake' ? chibiBounds() : null, pw, ph, 14)
    panel!.setBounds({ x: pos.x, y: pos.y, width: pw, height: ph })
  }
  panel!.show()
  panel!.focus()
  panel!.webContents.send('panel:view', view)
}

function hideDot(): void {
  dotHidden = true
  pointInteractive = null
  sendPointState()
  rebuildTray()
}

function showDot(): void {
  dotHidden = false
  pointInteractive = null
  sendPointState()
  rebuildTray()
}

/** Аварийный возврат: остановить задачу и снять блокировку ввода. */
function panic(): void {
  const wasPilot = isPilotActive()
  stopGeneration()
  exitPilot('panic')
  if (shield && !shield.isDestroyed()) shield.hide()
  if (wasPilot || working) chibiMode('relieved')
  console.log('[panic] stopped task and released input')
}

/** Хоткей «Снимок экрана для Deepe»: снимаем экран и прикладываем к следующему сообщению. */
async function screenshotHotkey(): Promise<void> {
  if (isBusy()) {
    openPopup()
    return
  }
  const popupWasVisible = Boolean(popup && !popup.isDestroyed() && popup.isVisible())
  hidePopup()
  hideMenu()
  // окна Deepe не должны попасть в кадр
  await new Promise((resolve) => setTimeout(resolve, popupWasVisible ? 220 : 60))
  const shot = await captureScreenNow()
  if (!shot) {
    if (presence !== 'awake') wake()
    openPopup()
    sendChatEvent('chat:error', { message: 'Не удалось сделать снимок экрана.' })
    return
  }
  setAttachment(shot)
  if (presence !== 'awake') wake()
  openPopup()
}

/**
 * Быстрые команды приложению. Используются и локальным парсером (мгновенно, без модели),
 * и инструментом app_control из агентного цикла.
 */
function runAppAction(action: string, source: 'user' | 'agent' = 'user'): string {
  switch (action) {
    case 'open_settings':
      hidePopup()
      openPanel('settings')
      return 'Открыла настройки.'
    case 'open_stats':
      hidePopup()
      openPanel('stats')
      return 'Открыла статистику.'
    case 'open_chat':
      hidePopup()
      openPanel('chat')
      return 'Открыла панель чата.'
    case 'open_dialog':
      if (presence !== 'awake') wake()
      openPopup()
      return 'Открыла диалог.'
    case 'sleep':
      goSleep()
      return 'Ухожу в режим ожидания.'
    case 'wake':
      wake()
      return 'Просыпаюсь.'
    case 'hide_dot':
      hideDot()
      return 'Скрыла точку в углу.'
    case 'show_dot':
      showDot()
      return 'Точка снова в углу.'
    case 'pilot_start':
      void enterPilot(source === 'agent' ? 'agent' : 'user-command')
      return 'Включаю управление компьютером. TAB вернёт управление.'
    case 'pilot_stop':
      exitPilot(source === 'agent' ? 'agent-stop' : 'user')
      return 'Возвращаю управление.'
    case 'version':
      return `Версия ${app.getVersion()}.`
    case 'animations_all':
      return showAnimations(['all'], 0)
    default:
      return 'Не знаю такую команду.'
  }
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

function startDrag(offsetX: number, offsetY: number): void {
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[drag] start', offsetX, offsetY)
  stopDrag(false)
  if (!chibi || chibi.isDestroyed()) return
  chibiInteractive = true
  chibi.setIgnoreMouseEvents(false)
  const started = Date.now()
  const cursor = screen.getCursorScreenPoint()
  dragOrigin = { x: cursor.x, y: cursor.y, t: started }
  dragTimer = setInterval(() => {
    if (!chibi || chibi.isDestroyed()) {
      stopDrag(false)
      return
    }
    const p = screen.getCursorScreenPoint()
    const b = chibi.getBounds()
    const target = clampToDisplay(p.x - Math.round(offsetX), p.y - Math.round(offsetY), b.width, b.height)
    if (target.x !== b.x || target.y !== b.y) {
      chibi.setPosition(target.x, target.y)
      chibi.webContents.send('drag:delta', target.x - b.x)
    }
    const moved = Math.hypot(p.x - dragOrigin.x, p.y - dragOrigin.y)
    if (moved > 1) dragOrigin = { x: p.x, y: p.y, t: Date.now() }
    // страховка, если отпускание кнопки не дошло до окна
    const still = Date.now() - dragOrigin.t > 1500
    const tooLong = Date.now() - started > 25000
    if (still || tooLong) stopDrag(true)
  }, 16)
}

function stopDrag(save: boolean): void {
  const wasDragging = dragTimer !== null
  if (dragTimer) {
    clearInterval(dragTimer)
    dragTimer = null
  }
  if (save && wasDragging && chibi && !chibi.isDestroyed()) {
    const b = chibi.getBounds()
    saveState({ chibiPos: { x: b.x, y: b.y } })
    // персонажа перенесли на другой монитор: пересчитываем размер под его 5%
    const size = chibiSize(displayFor(b))
    if (size.width !== b.width || size.height !== b.height) chibi.setBounds({ x: b.x, y: b.y, width: size.width, height: size.height })
  }
  // следующая проверка курсора заново решит, ловит ли окно мышь
  chibiInteractive = null
}

function setWorking(value: boolean): void {
  working = value
  if (value) {
    chibiMode('working')
    if (sleepTimer) clearTimeout(sleepTimer)
    sleepTimer = null
  } else {
    // реакции (радость/грусть) доигрывают сами, рендерер вернёт персонажа в покой
    chibiMode('awake')
    resetSleepTimer()
  }
  sendPointState()
  rebuildTray()
}

function trayImage(): Electron.NativeImage {
  return nativeImage.createFromDataURL(`data:image/png;base64,${TRAY_B64}`)
}

function rebuildTray(): void {
  if (!tray) {
    try {
      tray = new Tray(trayImage())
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
  const statusText = isPilotActive() ? 'Управляю ПК' : working ? 'Работаю…' : presence === 'awake' ? 'На экране' : presence === 'hidden' ? 'Спряталась' : 'Сплю в углу'
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: `${name} — ${statusText}`, enabled: false },
    { type: 'separator' },
    { label: presence === 'awake' ? 'Открыть диалог' : 'Разбудить', click: () => (presence === 'awake' ? openPopup() : wake()) },
    { label: 'Показать панель', click: () => openPanel('chat') },
    { label: 'Настройки', click: () => openPanel('settings') },
    { label: 'Статистика', click: () => openPanel('stats') }
  ]
  if (working) items.push({ label: 'Остановить задачу', click: () => stopGeneration() })
  if (isPilotActive()) items.push({ label: 'Вернуть управление', click: () => exitPilot('user') })
  items.push(
    { type: 'separator' },
    {
      label: 'Поверх всех окон',
      type: 'checkbox',
      checked: Boolean(get('character.alwaysOnTop')),
      click: (item) => {
        setValue('character.alwaysOnTop', item.checked)
        applySettings()
      }
    },
    ...(getUpdateState().status === 'downloaded'
      ? [{ label: `Установить обновление ${getUpdateState().version ?? ''}`, click: () => installUpdate() }]
      : []),
    { label: dotHidden ? 'Показать точку' : 'Скрыть точку', click: () => (dotHidden ? showDot() : hideDot()) },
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

let registeredHotkeys = ''
const hotkeyErrors: string[] = []

function registerHotkeys(): void {
  const wanted: Array<[string, string, () => void]> = [
    ['hotkeys.toggle', 'Показать / спрятать', () => (presence === 'awake' ? goSleep() : wake())],
    ['hotkeys.pilot', 'Управление ПК', () => togglePilot()],
    ['hotkeys.screenshot', 'Снимок экрана', () => void screenshotHotkey()],
    ['hotkeys.panic', 'Аварийный возврат', () => panic()]
  ]
  const signature = wanted.map(([key]) => String(get(key) || '')).join('|')
  if (signature === registeredHotkeys) return
  registeredHotkeys = signature
  globalShortcut.unregisterAll()
  hotkeyErrors.length = 0
  const used = new Set<string>()
  for (const [key, label, handler] of wanted) {
    const accelerator = String(get(key) || '').trim()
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

function applySettings(): void {
  if (chibi && !chibi.isDestroyed()) {
    chibi.setAlwaysOnTop(Boolean(get('character.alwaysOnTop')), 'screen-saver')
    const b = chibi.getBounds()
    const size = chibiSize(displayFor(b))
    if (size.width !== b.width || size.height !== b.height) {
      const pos = clampToDisplay(b.x, b.y, size.width, size.height)
      chibi.setBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height })
    }
  }
  if (point && !point.isDestroyed()) {
    const p = pointPos()
    point.setBounds({ x: p.x, y: p.y, width: DOT_WINDOW, height: DOT_WINDOW })
  }
  if (panel && !panel.isDestroyed()) panel.setAlwaysOnTop(Boolean(get('system.alwaysOnTopPanel')))
  if (popup && !popup.isDestroyed()) popup.setAlwaysOnTop(true, 'screen-saver')
  if (presence === 'awake' && !working) resetSleepTimer()
  registerHotkeys()
  applyAutostart()
  applyUpdateSettings()
  broadcastSettings()
  rebuildTray()
}

/** Попадание курсора в силуэт персонажа: эллипс по центру окна. */
function overChibi(p: Electron.Point, b: Electron.Rectangle): boolean {
  const cx = b.x + b.width / 2
  const cy = b.y + b.height * 0.52
  const rx = b.width * 0.45
  const ry = b.height * 0.47
  const nx = (p.x - cx) / rx
  const ny = (p.y - cy) / ry
  return nx * nx + ny * ny <= 1
}

function updatePointHitTest(p: Electron.Point): void {
  if (!point || point.isDestroyed() || !point.isVisible()) return
  const b = point.getBounds()
  const size = Number(get('presence.dotSize')) || 8
  // видимая точка ловит мышь в радиусе чуть больше себя; скрытая — маленькая зона под ПКМ
  const radius = dotHidden ? 7 : size / 2 + 6
  const dist = Math.hypot(p.x - (b.x + b.width / 2), p.y - (b.y + b.height / 2))
  const over = dist <= radius
  if (over !== pointInteractive) {
    pointInteractive = over
    point.setIgnoreMouseEvents(!over)
  }
}

function startCursorLoop(): void {
  if (cursorTimer) clearInterval(cursorTimer)
  cursorTimer = setInterval(() => {
    const p = screen.getCursorScreenPoint()
    updatePointHitTest(p)
    if (!chibi || chibi.isDestroyed() || !chibi.isVisible()) return
    const b = chibi.getBounds()
    const dx = p.x - (b.x + b.width / 2)
    const dy = p.y - (b.y + b.height * 0.42)
    const dist = Math.hypot(dx, dy)

    const over = overChibi(p, b)
    if (!dragTimer && over !== chibiInteractive) {
      const changed = chibiInteractive !== null
      chibiInteractive = over
      chibi.setIgnoreMouseEvents(!over)
      if (changed || over) chibi.webContents.send('hover', over)
    }

    if (!get('character.followCursor')) return
    chibi.webContents.send('cursor', { dx, dy, dist })
  }, 55)
}

function runDevHooks(): void {
  if (process.env['DEEPE_WAKE']) wake()
  if (process.env['DEEPE_MENU']) openMenu()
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
  if (process.env['DEEPE_FAKE_FULLSCREEN']) {
    setTimeout(() => handleForeground({ fullscreen: true, title: 'fake fullscreen' }), 1500)
    setTimeout(() => handleForeground({ fullscreen: false, title: 'fake window' }), 4000)
  }
  if (process.env['DEEPE_SLEEP_AFTER']) {
    setTimeout(() => goSleep(), Number(process.env['DEEPE_SLEEP_AFTER']))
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
            : process.env['DEEPE_EVAL_TARGET'] === 'menu'
              ? menu
              : panel
      if (evalCode && evalTarget && !evalTarget.isDestroyed()) {
        try {
          const result = await evalTarget.webContents.executeJavaScript(evalCode)
          console.log('[dev] eval result:', String(result).slice(0, 500))
          await new Promise((resolve) => setTimeout(resolve, 500))
        } catch (err) {
          console.error('[dev] eval failed', err)
        }
      }
      const which =
        process.env['DEEPE_CAPTURE_TARGET'] === 'panel'
          ? panel
          : process.env['DEEPE_CAPTURE_TARGET'] === 'menu'
            ? menu
            : process.env['DEEPE_CAPTURE_TARGET'] === 'shield'
              ? shield
              : process.env['DEEPE_CAPTURE_TARGET'] === 'point'
                ? point
                : process.env['DEEPE_CAPTURE_TARGET'] === 'popup'
                  ? popup
                  : chibi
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
    'limits.dailyUsd': 0.1,
    'limits.weeklyUsd': 1,
    'limits.mode': 'hard',
    'agent.autoReturnSec': 30
  },
  balanced: {
    'agent.confirmations': 'dangerous',
    'agent.shellMode': 'readonly',
    'limits.enabled': true,
    'limits.dailyUsd': 1,
    'limits.weeklyUsd': 1,
    'limits.mode': 'soft',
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

function registerIpc(): void {
  ipcMain.handle('settings:get', () => bundle())
  ipcMain.handle('settings:set', (_e, key: string, value: string | number | boolean) => {
    setValue(key, value)
    applySettings()
    return bundle()
  })
  ipcMain.handle('settings:reset', () => {
    resetAll()
    applySettings()
    return bundle()
  })
  ipcMain.handle('settings:applyPreset', (_e, name: string) => {
    const preset = PRESETS[String(name)]
    if (preset) {
      for (const [key, value] of Object.entries(preset)) setValue(key, value)
      applySettings()
    }
    return bundle()
  })
  ipcMain.handle('settings:hotkeyErrors', () => [...hotkeyErrors])
  ipcMain.handle('app:status', (): AppStatus => {
    const d = screen.getPrimaryDisplay()
    return {
      presence,
      hiddenDot: dotHidden,
      version: app.getVersion(),
      display: { width: d.bounds.width, height: d.bounds.height },
      busy: isBusy(),
      pilot: isPilotActive()
    }
  })

  ipcMain.handle('chat:list', () => listSessions())
  ipcMain.handle('chat:new', () => createSession())
  ipcMain.handle('chat:load', (_e, id: string) => ({ meta: switchSession(String(id)), messages: readSession(String(id)), busy: isBusy() }))
  ipcMain.handle('chat:delete', (_e, id: string) => deleteSession(String(id)))
  ipcMain.handle('chat:send', async (_e, text: string) => {
    const value = String(text ?? '')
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
        const result = sendLocalExchange(value.trim(), report)
        return { ok: true, sessionId: result.sessionId, local: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (command && !isBusy()) {
      try {
        const reply = runAppAction(command.action, 'user') || command.reply
        const result = sendLocalExchange(value.trim(), reply)
        return { ok: true, sessionId: result.sessionId, local: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (!hasApiKey()) {
      // без ключа модель недоступна: Дипи сама объясняет, что делать (быстрые команды выше работают и без ключа)
      const result = sendLocalExchange(value.trim() || 'Снимок экрана', NEED_KEY_REPLY)
      return { ok: true, sessionId: result.sessionId, local: true }
    }
    try {
      const result = sendMessage(value)
      // запрос из панели будит спящую Deepe: она должна показать, что работает
      if (presence === 'asleep') wake()
      return { ok: true, sessionId: result.sessionId }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('chat:current', () => currentView())
  ipcMain.on('chat:stop', () => stopGeneration())
  ipcMain.on('chat:confirm', (_e, id: string, approved: boolean) => {
    resolveConfirmation(String(id), Boolean(approved))
  })
  ipcMain.on('chat:clearAttachment', () => setAttachment(null))
  ipcMain.on('chat:typing', (_e, active: boolean) => {
    touchActivity()
    if (working || isPilotActive() || presence !== 'awake') return
    chibiMode(active ? 'listening' : 'awake')
  })
  ipcMain.on('chat:captureScreen', () => void screenshotHotkey())
  ipcMain.handle('balance:get', (_e, force: boolean) => fetchBalance(Boolean(force)))
  ipcMain.handle('limits:state', () => computeState())
  ipcMain.handle('limits:setPassword', (_e, password: string, current?: string) => {
    const result = setPassword(String(password ?? ''), current === undefined ? undefined : String(current))
    broadcastLimits(computeState())
    return result
  })
  ipcMain.handle('limits:reset', (_e, password: string) => {
    const result = resetCounters(String(password ?? ''))
    if (result.ok) broadcastLimits(result.state)
    return result
  })
  ipcMain.handle('stats:summary', () => ({
    ...summary(),
    byModel: byModel(monthStart()),
    recent: recent(5),
    limits: computeState()
  }))
  ipcMain.handle('stats:daily', (_e, days: number) => dailyTotals(Math.min(60, Math.max(7, Number(days) || 14))))
  ipcMain.handle('stats:heatmap', (_e, days: number) => ({
    requests: hourlyHeatmap(Math.min(90, Math.max(7, Number(days) || 28))),
    awake: activityHourly(Math.min(90, Math.max(7, Number(days) || 28)))
  }))
  ipcMain.handle('update:state', () => getUpdateState())
  ipcMain.handle('update:check', () => checkUpdate(true))
  ipcMain.handle('update:download', () => downloadUpdate())
  ipcMain.on('update:install', () => installUpdate())

  ipcMain.handle('stats:activity', () => activityStats())
  ipcMain.handle('settings:export', () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10)
      const file = join(exportsDir(), `deepe-settings-${stamp}.json`)
      const values = getValues()
      delete values['model.apiKey']
      delete values['system.updateToken']
      writeFileSync(file, JSON.stringify({ app: 'deepe', version: 2, exportedAt: Date.now(), values }, null, 2), 'utf8')
      return { ok: true, path: file }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('settings:import', async () => {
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
      const parsed = JSON.parse(readFileSync(picked.filePaths[0], 'utf8').replace(/^﻿/, '')) as unknown
      const count = importValues(parsed)
      applySettings()
      return { ok: true, count, bundle: bundle() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('stats:export', () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10)
      const file = join(exportsDir(), `deepe-stats-${stamp}.csv`)
      const rows = exportCsv(file)
      return { ok: true, path: file, rows }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  // было ipcMain.handle, а preload шлёт send: кнопки «показать в папке» молчали
  ipcMain.on('shell:showItem', (_e, filePath: string) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath)
  })
  ipcMain.on('shell:openExternal', (_e, url: string) => openExternalSafe(String(url ?? '')))
  ipcMain.handle('pilot:state', () => ({ active: isPilotActive() }))
  ipcMain.on('pilot:toggle', () => togglePilot())

  ipcMain.on('presence:activity', () => touchActivity())
  ipcMain.on('presence:wake', () => wake())
  ipcMain.on('presence:sleep', () => goSleep())
  ipcMain.on('presence:hideDot', () => hideDot())
  ipcMain.on('presence:showDot', () => showDot())
  ipcMain.on('app:quit', () => app.quit())
  ipcMain.on('panel:open', (_e, view: PanelView) => openPanel(view))
  ipcMain.on('panel:close', () => panel?.hide())
  ipcMain.on('chibi:click', () => {
    touchActivity()
    togglePopup()
  })
  ipcMain.on('popup:close', () => hidePopup())
  ipcMain.on('window:dragStart', (_e, offsetX: number, offsetY: number) => {
    touchActivity()
    startDrag(Number(offsetX) || 0, Number(offsetY) || 0)
  })
  ipcMain.on('window:dragEnd', () => stopDrag(true))
  ipcMain.on('point:left', () => {
    // скрытая точка реагирует только на ПКМ
    if (!dotHidden) openMenu()
  })
  ipcMain.on('point:right', () => wake())
  ipcMain.on('menu:resize', (_e, height: number) => {
    if (!menu || menu.isDestroyed()) return
    const h = Math.min(560, Math.max(200, Math.round(Number(height) || MENU_H)))
    const b = menu.getBounds()
    if (h === b.height) return
    const pos = menuPos(MENU_W, h)
    menu.setBounds({ x: pos.x, y: pos.y, width: MENU_W, height: h })
  })
  ipcMain.on('menu:action', (_e, action: string) => {
    hideMenu()
    switch (action) {
      case 'wake':
        wake()
        break
      case 'sleep':
        goSleep()
        break
      case 'dialog':
        wake()
        openPopup()
        break
      case 'settings':
        openPanel('settings')
        break
      case 'stats':
        openPanel('stats')
        break
      case 'chat':
        openPanel('chat')
        break
      case 'hide-dot':
        hideDot()
        break
      case 'show-dot':
        showDot()
        break
      case 'quit':
        app.quit()
        break
    }
  })
}

/** Ссылки из чата открываются в браузере; окна Deepe никогда не уходят на чужие страницы. */
function guardNavigation(): void {
  app.on('web-contents-created', (_e, contents) => {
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
    app.setAppUserModelId('com.whiskm.deepe')
    registerMascotProtocol()
    loadSettings()
    loadState()
    initChat(sendChatEvent, (busy) => setWorking(busy))
    setLimitsListener((state) => broadcastLimits(state))
    registerIpc()

    createPoint()
    point?.showInactive()
    createChibi()
    createPanel()
    createPopup()
    createShield()
    startTopmostGuard()
    setAppControlHandler((action) => runAppAction(action, 'agent'))
    setAnimationHandler((names, seconds) => showAnimations(names, seconds))
    onPanic(() => panic())

    startForegroundWatcher()
    onForeground(handleForeground)

    initUpdater()
    onUpdateChange((state) => {
      if (process.env['DEEPE_UPDATE_DEBUG']) console.log('[update]', JSON.stringify(state))
      for (const win of [panel, popup]) {
        if (win && !win.isDestroyed()) win.webContents.send('update:state', state)
      }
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
      if (state.active) chibiMode('pilot')
      else if (state.reason === 'tab') chibiMode('tab-pressed')
      else if (state.reason === 'panic' || state.reason === 'timeout') chibiMode('relieved')
      else chibiMode(working ? 'working' : 'awake')
      rebuildTray()
    })

    rebuildTray()
    registerHotkeys()
    applyAutostart()
    startCursorLoop()

    // окна, которые меняют размеры экрана (второй монитор, масштаб), не должны терять персонажа
    screen.on('display-removed', () => applySettings())
    screen.on('display-metrics-changed', () => applySettings())

    if (!Boolean(get('presence.startAsleep'))) {
      wake()
    } else {
      presence = 'asleep'
      broadcastPresence()
      sendPointState()
    }

    startKeyOnboarding()
    runDevHooks()
  })

  app.on('window-all-closed', () => {
    // tray app: keep running
  })

  app.on('before-quit', () => {
    quitting = true
  })

  app.on('will-quit', () => {
    if (cursorTimer) clearInterval(cursorTimer)
    if (topmostTimer) clearInterval(topmostTimer)
    stopDrag(false)
    shutdownUpdater()
    persistActivity()
    shutdownPilot()
    stopForegroundWatcher()
    globalShortcut.unregisterAll()
    tray?.destroy()
  })
}
