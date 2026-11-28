import { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, protocol, screen, shell } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'

protocol.registerSchemesAsPrivileged([
  { scheme: 'deepe', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])
import { get, getValues, loadSettings, resetAll, setValue, bundle } from './settings'
import { getState, loadState, saveState } from './state'
import { createSession, currentView, deleteSession, initChat, isBusy, listSessions, readSession, resolveConfirmation, sendLocalExchange, sendMessage, setLimitsListener, stopGeneration, switchSession } from './chat'
import { parseAppCommand } from './commands'
import { fetchBalance } from './balance'
import { computeState, resetCounters, setPassword, type LimitState } from './limits'
import { byModel, dailyTotals, exportCsv, monthStart, recent, summary } from './ledger'
import { attachShield, enterPilot, exitPilot, isPilotActive, onPilotChange, shutdownPilot, togglePilot } from './pilot'
import { onForeground, startForegroundWatcher, stopForegroundWatcher } from './watcher'
import { fallAsleep, persist as persistActivity, stats as activityStats, wakeUp } from './activity'
import { setAppControlHandler } from './tools'
import { applyUpdateSettings, check as checkUpdate, download as downloadUpdate, getUpdateState, initUpdater, install as installUpdate, onUpdateChange, schedule as scheduleUpdate, shutdownUpdater } from './updater'
import type { AppStatus, PanelView, Presence } from '../shared/api'
import {
  DOT_WINDOW,
  chibiSize,
  clampToDisplay,
  defaultChibiPos,
  loadPage,
  menuPos,
  pointPos,
  preloadPath
} from './windows'

const TRAY_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABI0lEQVR4nM1WSw6CMBAdJm7QBWsTb8BZ3LuQW8COG8AtcOGFvIGJC1cslKWmREiD/UxbaHlJk7Y83psPCQNggPL4/MzJY0AIDKQSh6x02VF5AzZgger8loq37Wv+CpSTbGQm03tKFRACI9KVWlXSJNmNex2vuGwjowAqRZ9tIQoCfZnLdBECA31lL9NHn+YiH4TAQBNy3sT9cuUIA6g05edFZQYUztQPKVEOYunh1C+RAYXj1IL0Jzrdm3KsA1gKSCHVWQe3+3U8sz27M+U4zQM1ZyATpnCsA6CKUo3/WlBIfpdLYfBDCAxcVQCFpzbwPqh6qELexA/VmWLOYDWWM9RZt+dN2dlGJ1rlTLjE92A8Fc9VDV0iOIeIy3tWwqqKmAb7Bd5amwjSVt+7AAAAAElFTkSuQmCC'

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
let chibiInteractive = true
let popupOpenedAt = 0

const webPrefs = {
  preload: preloadPath(),
  contextIsolation: true,
  sandbox: true,
  backgroundThrottling: false
}

function broadcastSettings(): void {
  const b = bundle()
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('settings:changed', b)
  }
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
      return 'search'
    case 'screen_capture':
      return 'look-screen'
    default:
      return 'thinking'
  }
}

function sendChatEvent(channel: string, payload: unknown): void {
  const type = channel.startsWith('chat:') ? channel.slice(5) : channel
  const event = { type, payload }
  if (type === 'confirm') pendingConfirm = event
  if (type === 'done' || type === 'error') pendingConfirm = null
  for (const win of [panel, popup]) {
    if (win && !win.isDestroyed()) win.webContents.send('chat:event', event)
  }
  if (chibi && !chibi.isDestroyed()) {
    const data = payload as Record<string, unknown>
    if (type === 'tool') {
      if (String(data.status) === 'start') chibi.webContents.send('mode', toolToState(String(data.name ?? '')))
      else chibi.webContents.send('mode', 'working')
    } else if (type === 'confirm') {
      chibi.webContents.send('mode', 'permission')
    } else if (type === 'done' && !data.aborted) {
      chibi.webContents.send('mode', 'success')
      setTimeout(() => {
        if (chibi && !chibi.isDestroyed() && presence === 'awake') chibi.webContents.send('mode', 'awake')
      }, 1600)
      if (Boolean(get('ui.toasts')) && (!panel || !panel.isVisible() || !panel.isFocused()) && (!popup || !popup.isVisible())) {
        try {
          new Notification({ title: 'Deepe', body: 'Задача выполнена' }).show()
        } catch (err) {
          console.error('[toast] failed', err)
        }
      }
    } else if (type === 'error') {
      chibi.webContents.send('mode', 'error')
      setTimeout(() => {
        if (chibi && !chibi.isDestroyed() && presence === 'awake') chibi.webContents.send('mode', 'awake')
      }, 1600)
    }
  }
}

function broadcastLimits(state: LimitState): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('limits:changed', state)
  }
}

function broadcastPresence(): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('presence:changed', presence)
  }
}

function createChibi(): BrowserWindow {
  const size = chibiSize()
  const saved = getState().chibiPos
  const pos = saved ? clampToDisplay(saved.x, saved.y, size.width, size.height) : defaultChibiPos(size.width, size.height)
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
  chibiInteractive = true
  chibi.on('show', () => {
    if (chibi && !chibi.isDestroyed()) {
      chibi.setAlwaysOnTop(Boolean(get('character.alwaysOnTop')), 'screen-saver')
      chibi.setIgnoreMouseEvents(!chibiInteractive)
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
  shield.setIgnoreMouseEvents(true, { forward: true })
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
  panel.on('closed', () => {
    panel = null
  })
  return panel
}

function createPopup(): BrowserWindow {
  popup = new BrowserWindow({
    width: 380,
    height: 440,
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
  popup.on('closed', () => {
    popup = null
  })
  return popup
}

function popupBounds(): { x: number; y: number; width: number; height: number } {
  const d = screen.getPrimaryDisplay().workArea
  const width = 380
  const height = 440
  const b = chibi && !chibi.isDestroyed() ? chibi.getBounds() : null
  let x = b ? b.x - width - 12 : d.x + d.width - width - 24
  if (x < d.x + 8) x = b ? b.x + b.width + 12 : d.x + 24
  x = Math.min(Math.max(x, d.x + 8), d.x + d.width - width - 8)
  let y = b ? b.y + b.height - height : d.y + d.height - height - 24
  y = Math.min(Math.max(y, d.y + 8), d.y + d.height - height - 8)
  return { x, y, width, height }
}

function openPopup(): void {
  if (!popup || popup.isDestroyed()) createPopup()
  popupOpenedAt = Date.now()
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[popup] open')
  const bounds = popupBounds()
  popup!.setBounds(bounds)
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
  }, 5000)
}

function createMenu(): BrowserWindow {
  menu = new BrowserWindow({
    width: 252,
    height: 286,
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
  menu.on('closed', () => {
    menu = null
  })
  return menu
}

function lastActivityAt(): number {
  return lastActivity
}

function handleForeground(info: { fullscreen: boolean; title: string }): void {
  if (!Boolean(get('presence.autoHideFullscreen'))) return
  if (isPilotActive()) return

  if (info.fullscreen && presence === 'awake' && !autoHidden) {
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
  const minutes = Number(get('presence.sleepTimeoutMin')) || 7
  sleepTimer = setTimeout(() => {
    if (presence === 'awake' && !working && Date.now() - lastActivityAt() >= minutes * 60000 - 1000) {
      goSleep()
    } else if (presence === 'awake') {
      resetSleepTimer()
    }
  }, minutes * 60000)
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
    if (wasAsleep) chibi.webContents.send('mode', 'wake')
  }
  touchActivity()
  resetSleepTimer()
  broadcastPresence()
  rebuildTray()
}

function goSleep(): void {
  if (presence !== 'awake') return
  presence = 'asleep'
  working = false
  hidePopup()
  fallAsleep()
  chibi?.webContents.send('mode', 'sleep')
  const target = chibi
  setTimeout(() => {
    if (presence === 'asleep' && target && !target.isDestroyed()) target.hide()
    if (point && !point.isDestroyed()) {
      point.showInactive()
      point.webContents.send('hidden', dotHidden)
    }
  }, 750)
  broadcastPresence()
  rebuildTray()
}

function hideMenu(): void {
  if (menu && !menu.isDestroyed()) menu.hide()
}

function openMenu(): void {
  if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[menu] open')
  if (!menu || menu.isDestroyed()) createMenu()
  const pos = menuPos(252, 286)
  menu!.setBounds({ x: pos.x, y: pos.y, width: 252, height: 286 })
  menu!.show()
  menu!.focus()
  menu!.webContents.send('menu:status', {
    presence,
    hiddenDot: dotHidden,
    working
  })
}

function openPanel(view: PanelView = 'chat'): void {
  pendingPanelView = view
  if (!panel || panel.isDestroyed()) createPanel()
  const b = chibi?.getBounds()
  const d = screen.getPrimaryDisplay().workArea
  const pw = panel!.getBounds().width
  const ph = panel!.getBounds().height
  let x = b ? b.x - pw - 14 : d.x + d.width - pw - 24
  if (x < d.x + 8) x = b ? b.x + b.width + 14 : d.x + 24
  x = Math.min(Math.max(x, d.x + 8), d.x + d.width - pw - 8)
  let y = b ? b.y + b.height - ph : d.y + d.height - ph - 24
  y = Math.min(Math.max(y, d.y + 8), d.y + d.height - ph - 8)
  panel!.setBounds({ x, y, width: pw, height: ph })
  panel!.show()
  panel!.focus()
  panel!.webContents.send('panel:view', view)
}

function hideDot(): void {
  dotHidden = true
  point?.webContents.send('hidden', true)
  rebuildTray()
}

function showDot(): void {
  dotHidden = false
  point?.webContents.send('hidden', false)
  rebuildTray()
}

function pulseMode(mode: string): void {
  if (chibi && !chibi.isDestroyed()) chibi.webContents.send('mode', mode)
}

/**
 * Быстрые команды приложению. Используются и локальным парсером (мгновенно, без модели),
 * и инструментом app_control из агентного цикла.
 */
function runAppAction(action: string): string {
  switch (action) {
    case 'open_settings':
      hidePopup()
      openPanel('settings')
      pulseMode('happy')
      return 'Открыла настройки.'
    case 'open_stats':
      hidePopup()
      openPanel('stats')
      pulseMode('happy')
      return 'Открыла статистику.'
    case 'open_chat':
      hidePopup()
      openPanel('chat')
      pulseMode('happy')
      return 'Открыла панель чата.'
    case 'open_dialog':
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
      void enterPilot('user')
      pulseMode('pilot')
      return 'Включаю управление компьютером. TAB вернёт управление.'
    case 'pilot_stop':
      exitPilot('user')
      return 'Возвращаю управление.'
    case 'version':
      return `Версия ${app.getVersion()}.`
    default:
      return 'Не знаю такую команду.'
  }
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
    const still = Date.now() - dragOrigin.t > 800
    const tooLong = Date.now() - started > 25000
    if (still || tooLong) stopDrag(true)
  }, 16)
}

function stopDrag(save: boolean): void {
  if (dragTimer) {
    clearInterval(dragTimer)
    dragTimer = null
  }
  if (save && chibi && !chibi.isDestroyed()) {
    const b = chibi.getBounds()
    saveState({ chibiPos: { x: b.x, y: b.y } })
  }
  chibiInteractive = false
}

function setWorking(value: boolean): void {  working = value
  chibi?.webContents.send('mode', value ? 'working' : 'awake')
  if (value) {
    if (sleepTimer) clearTimeout(sleepTimer)
  } else {
    resetSleepTimer()
  }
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
  const statusText = working ? 'Работаю…' : presence === 'awake' ? 'На экране' : 'Сплю в углу'
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Deepe — ${statusText}`, enabled: false },
      { type: 'separator' },
      { label: presence === 'awake' ? 'Открыть диалог' : 'Разбудить', click: () => (presence === 'awake' ? openPopup() : wake()) },
      { label: 'Показать панель', click: () => openPanel('chat') },
      { label: 'Настройки', click: () => openPanel('settings') },
      { label: 'Статистика', click: () => openPanel('stats') },
      { type: 'separator' },
      {
        label: 'Поверх всех окон',
        type: 'checkbox',
        checked: Boolean(get('character.alwaysOnTop')),
        click: (item) => {
          setValue('character.alwaysOnTop', item.checked)
          applySettings()
          rebuildTray()
        }
      },
      ...(getUpdateState().status === 'downloaded'
        ? [
            {
              label: `Установить обновление ${getUpdateState().version ?? ''}`,
              click: () => installUpdate()
            } as Electron.MenuItemConstructorOptions
          ]
        : []),
      { label: dotHidden ? 'Показать точку' : 'Скрыть точку', click: () => (dotHidden ? showDot() : hideDot()) },
      { type: 'separator' },
      { label: 'Выход', click: () => app.quit() }
    ])
  )
  tray.setToolTip(`Deepe — ${statusText}`)
}

function applyAutostart(): void {
  if (!app.isPackaged) return
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(get('system.autostart')),
      path: process.execPath,
      args: ['--autostart']
    })
  } catch (err) {
    console.error('[autostart] failed', err)
  }
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  const toggle = String(get('hotkeys.toggle') || '')
  if (toggle) {
    try {
      globalShortcut.register(toggle, () => {
        if (presence === 'awake') goSleep()
        else wake()
      })
    } catch (err) {
      console.error('[hotkey] cannot register toggle', err)
    }
  }
  const pilotHotkey = String(get('hotkeys.pilot') || '')
  if (pilotHotkey) {
    try {
      globalShortcut.register(pilotHotkey, () => togglePilot())
    } catch (err) {
      console.error('[hotkey] cannot register pilot', err)
    }
  }
}

function applySettings(): void {
  if (chibi && !chibi.isDestroyed()) {
    chibi.setAlwaysOnTop(Boolean(get('character.alwaysOnTop')), 'screen-saver')
    const size = chibiSize()
    const b = chibi.getBounds()
    chibi.setBounds({ x: b.x, y: b.y, width: size.width, height: size.height })
  }
  if (point && !point.isDestroyed()) {
    const p = pointPos()
    point.setBounds({ x: p.x, y: p.y, width: DOT_WINDOW, height: DOT_WINDOW })
  }
  if (panel && !panel.isDestroyed()) panel.setAlwaysOnTop(Boolean(get('system.alwaysOnTopPanel')))
  if (popup && !popup.isDestroyed()) popup.setAlwaysOnTop(true, 'screen-saver')
  if (sleepTimer) {
    clearTimeout(sleepTimer)
    sleepTimer = null
    resetSleepTimer()
  }
  registerHotkeys()
  applyAutostart()
  applyUpdateSettings()
  broadcastSettings()
}

function startCursorLoop(): void {
  if (cursorTimer) clearInterval(cursorTimer)
  cursorTimer = setInterval(() => {
    if (!chibi || chibi.isDestroyed() || !chibi.isVisible()) return
    const p = screen.getCursorScreenPoint()
    const b = chibi.getBounds()
    const dx = p.x - (b.x + b.width / 2)
    const dy = p.y - (b.y + b.height * 0.42)
    const dist = Math.hypot(dx, dy)

    // попадание в персонажа: центральная область окна (без прозрачных углов)
    const insideX = Math.abs(p.x - (b.x + b.width / 2)) < b.width * 0.45
    const insideY = Math.abs(p.y - (b.y + b.height * 0.52)) < b.height * 0.46
    const over = insideX && insideY
    if (!dragTimer && over !== chibiInteractive) {
      chibiInteractive = over
      chibi.setIgnoreMouseEvents(!over)
      chibi.webContents.send('hover', over)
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
    setTimeout(() => {
      if (chibi && !chibi.isDestroyed()) chibi.webContents.send('mode', devMode)
    }, 900)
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
      const dumpPath = process.env['DEEPE_DUMP_COMPOSER']
      if (dumpPath && panel && !panel.isDestroyed()) {
        try {
          const html = await panel.webContents.executeJavaScript(`
            (() => {
              const out = []
              const composer = document.querySelector('.composer')
              if (!composer) return 'no composer'
              for (const el of composer.querySelectorAll('*')) {
                const r = el.getBoundingClientRect()
                const cs = getComputedStyle(el)
                out.push({
                  tag: el.tagName,
                  cls: el.className,
                  x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
                  display: cs.display, overflowY: cs.overflowY, background: cs.backgroundColor, border: cs.borderColor
                })
              }
              const stack = document.elementsFromPoint(208, 600).map(e => e.tagName + '.' + e.className)
              return JSON.stringify({ out, stack }, null, 2)
            })()
          `)
          writeFileSync(dumpPath, String(html))
        } catch (err) {
          console.error('[dev] dump failed', err)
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
    'agent.autoReturnSec': 30
  },
  balanced: {
    'agent.confirmations': 'dangerous',
    'agent.shellMode': 'readonly',
    'limits.enabled': false,
    'agent.autoReturnSec': 60
  },
  max: {
    'agent.confirmations': 'never',
    'agent.shellMode': 'full',
    'limits.enabled': false,
    'agent.autoReturnSec': 120
  }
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
  ipcMain.handle('app:status', (): AppStatus => {
    const d = screen.getPrimaryDisplay()
    return {
      presence,
      hiddenDot: dotHidden,
      version: app.getVersion(),
      display: { width: d.bounds.width, height: d.bounds.height }
    }
  })

  ipcMain.handle('chat:list', () => listSessions())
  ipcMain.handle('chat:new', () => createSession())
  ipcMain.handle('chat:load', (_e, id: string) => ({ meta: switchSession(id), messages: readSession(id) }))
  ipcMain.handle('chat:delete', (_e, id: string) => deleteSession(id))
  ipcMain.handle('chat:send', (_e, text: string) => {
    const value = String(text ?? '')
    const command = parseAppCommand(value)
    if (command && !isBusy()) {
      try {
        const reply = runAppAction(command.action) || command.reply
        const result = sendLocalExchange(value, reply)
        return { ok: true, sessionId: result.sessionId, local: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    try {
      const result = sendMessage(value)
      return { ok: true, sessionId: result.sessionId }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('chat:current', () => currentView())
  ipcMain.on('chat:stop', () => stopGeneration())
  ipcMain.on('chat:confirm', (_e, id: string, approved: boolean) => {
    pendingConfirm = null
    resolveConfirmation(id, Boolean(approved))
  })
  ipcMain.handle('balance:get', (_e, force: boolean) => fetchBalance(Boolean(force)))
  ipcMain.handle('limits:state', () => computeState())
  ipcMain.handle('limits:setPassword', (_e, password: string) => {
    const result = setPassword(String(password ?? ''))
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
  ipcMain.handle('update:state', () => getUpdateState())
  ipcMain.handle('update:check', () => checkUpdate(true))
  ipcMain.handle('update:download', () => downloadUpdate())
  ipcMain.on('update:install', () => installUpdate())

  ipcMain.handle('stats:activity', () => activityStats())
  ipcMain.handle('settings:export', () => {
    try {
      const dir = join(app.getPath('userData'), 'exports')
      mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().slice(0, 10)
      const file = join(dir, `deepe-settings-${stamp}.json`)
      writeFileSync(file, JSON.stringify({ version: 1, exportedAt: Date.now(), values: getValues() }, null, 2), 'utf8')
      return { ok: true, path: file }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('stats:export', () => {
    try {
      const dir = join(app.getPath('userData'), 'exports')
      mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().slice(0, 10)
      const file = join(dir, `deepe-stats-${stamp}.csv`)
      const rows = exportCsv(file)
      return { ok: true, path: file, rows }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('shell:showItem', (_e, filePath: string) => {
    shell.showItemInFolder(filePath)
  }) 
  ipcMain.handle('pilot:state', () => ({ active: isPilotActive() }))
  ipcMain.on('pilot:toggle', () => togglePilot())

  ipcMain.on('app:working', (_e, value: boolean) => setWorking(Boolean(value)))
  ipcMain.on('presence:activity', () => touchActivity())
  ipcMain.on('presence:wake', () => wake())
  ipcMain.on('presence:sleep', () => goSleep())
  ipcMain.on('presence:hideDot', () => hideDot())
  ipcMain.on('presence:showDot', () => showDot())
  ipcMain.on('app:quit', () => app.quit())
  ipcMain.on('panel:open', (_e, view: PanelView) => openPanel(view))
  ipcMain.on('panel:close', () => panel?.hide())
  ipcMain.on('chibi:click', () => togglePopup())
  ipcMain.on('popup:close', () => hidePopup())
  ipcMain.on('chibi:interactive', (_e, interactive: boolean) => {
    if (process.env['DEEPE_DEBUG_WINDOWS']) console.log('[interactive]', interactive)
    if (chibi && !chibi.isDestroyed()) chibi.setIgnoreMouseEvents(!interactive, { forward: true })
  })
  ipcMain.on('window:dragStart', (_e, offsetX: number, offsetY: number) => {
    startDrag(offsetX, offsetY)
  })
  ipcMain.on('window:dragEnd', () => stopDrag(true))
  ipcMain.on('point:left', () => openMenu())
  ipcMain.on('point:right', () => wake())
  ipcMain.on('menu:action', (_e, action: string) => {
    hideMenu()
    switch (action) {
      case 'wake':
        wake()
        break
      case 'sleep':
        goSleep()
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

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => wake())

  app.whenReady().then(() => {
    app.setAppUserModelId('com.whiskm.deepe')
    registerMascotProtocol()
    loadSettings()
    loadState()
    initChat(sendChatEvent, (working) => setWorking(working))
    setLimitsListener((state) => broadcastLimits(state))
    registerIpc()

    createPoint()
    point?.showInactive()
    createChibi()
    createPanel()
    createPopup()
    createShield()
    startTopmostGuard()
    setAppControlHandler((action) => runAppAction(action))

    startForegroundWatcher()
    onForeground(handleForeground)

    initUpdater()
    onUpdateChange((state) => {      if (process.env['DEEPE_UPDATE_DEBUG']) console.log('[update]', JSON.stringify(state))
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
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('pilot:state', state)
      }
      if (chibi && !chibi.isDestroyed()) chibi.webContents.send('mode', state.active ? 'pilot' : 'awake')
    })

    rebuildTray()
    registerHotkeys()
    applyAutostart()
    startCursorLoop()

    if (!Boolean(get('presence.startAsleep'))) {
      wake()
    } else {
      presence = 'asleep'
      broadcastPresence()
      point?.webContents.send('hidden', dotHidden)
    }

    runDevHooks()
  })

  app.on('window-all-closed', () => {
    // tray app: keep running
  })

  app.on('will-quit', () => {
    if (cursorTimer) clearInterval(cursorTimer)
    if (topmostTimer) clearInterval(topmostTimer)
    shutdownUpdater()
    persistActivity()
    shutdownPilot()
    stopForegroundWatcher()
    globalShortcut.unregisterAll()
  })
}
