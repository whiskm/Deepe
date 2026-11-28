import { app, Notification } from 'electron'
import { autoUpdater } from 'electron-updater'
import { get } from './settings'
import { getUpdateToken } from './secrets'

export type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'none' | 'error' | 'disabled'

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  version?: string
  percent?: number
  message?: string
  checkedAt?: number
}

type Listener = (state: UpdateState) => void

let state: UpdateState = { status: 'idle', currentVersion: app.getVersion() }
let initialized = false
let listeners: Listener[] = []
let timer: NodeJS.Timeout | null = null

export function onUpdateChange(cb: Listener): void {
  listeners.push(cb)
}

export function getUpdateState(): UpdateState {
  return state
}

function emit(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch }
  for (const cb of listeners) cb(state)
}

function notifyDownloaded(version: string): void {
  if (!Boolean(get('ui.toasts'))) return
  try {
    new Notification({
      title: 'Deepe',
      body: `Обновление ${version} готово. Перезапусти приложение, чтобы применить.`
    }).show()
  } catch (err) {
    console.error('[update] notification failed', err)
  }
}

function configureFeed(): void {
  const token = getUpdateToken()
  autoUpdater.requestHeaders = token ? { authorization: `token ${token}` } : {}
  try {
    autoUpdater.setFeedURL({
      provider: 'github',
      owner: 'whiskm',
      repo: 'deepe',
      releaseType: 'release',
      ...(token ? { private: true, token } : {})
    } as never)
  } catch (err) {
    console.error('[update] cannot set feed url', err)
  }
}

/** Portable-сборка запускается из временной папки: electron-updater её не обновляет. */
export function isPortable(): boolean {
  return Boolean(process.env['PORTABLE_EXECUTABLE_DIR'])
}

const PORTABLE_MESSAGE = 'Portable-версия не обновляется сама: скачай новый Deepe-Portable с GitHub Releases.'

export function initUpdater(): void {
  if (!app.isPackaged) {
    emit({ status: 'disabled', message: 'Обновления доступны в установленной версии' })
    return
  }
  if (isPortable()) {
    emit({ status: 'disabled', message: PORTABLE_MESSAGE })
    return
  }
  if (initialized) return
  initialized = true

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = false

  lastFeedToken = getUpdateToken()
  configureFeed()

  autoUpdater.on('checking-for-update', () => emit({ status: 'checking' }))
  autoUpdater.on('update-available', (info) => {
    emit({ status: 'available', version: info.version, checkedAt: Date.now() })
    if (Boolean(get('system.autoUpdate'))) void download()
  })
  autoUpdater.on('update-not-available', () => emit({ status: 'none', checkedAt: Date.now() }))
  autoUpdater.on('error', (err) => emit({ status: 'error', message: friendlyError(err) }))
  autoUpdater.on('download-progress', (progress) =>
    emit({ status: 'downloading', percent: Math.round(progress.percent) })
  )
  autoUpdater.on('update-downloaded', (info) => {
    emit({ status: 'downloaded', version: info.version, percent: 100 })
    notifyDownloaded(info.version)
  })

  schedule()
  setTimeout(() => {
    if (Boolean(get('system.autoUpdate'))) void check()
  }, 20000)
}

export async function check(manual = false): Promise<UpdateState> {
  if (!app.isPackaged) {
    emit({ status: 'disabled', message: 'Обновления доступны в установленной версии' })
    return state
  }
  if (isPortable()) {
    emit({ status: 'disabled', message: PORTABLE_MESSAGE })
    return state
  }
  initUpdater()
  if (!manual && !Boolean(get('system.autoUpdate'))) {
    emit({ status: 'disabled', message: 'Автообновление выключено' })
    return state
  }
  emit({ status: 'checking', message: undefined })
  try {
    const result = await autoUpdater.checkForUpdates()
    if (!result) emit({ status: 'none', checkedAt: Date.now() })
  } catch (err) {
    emit({ status: 'error', message: friendlyError(err) })
  }
  return state
}

function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const hasToken = Boolean(getUpdateToken())
  if (!hasToken && /releases\.atom|404|Not Found|Unauthorized|401/i.test(raw)) {
    return 'Репозиторий приватный — добавь GitHub-токен: Настройки → Система → «GitHub-токен для обновлений».'
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(raw)) {
    return 'Нет связи с GitHub. Проверь интернет.'
  }
  const firstLine = raw.split('\n')[0]
  return firstLine.length > 160 ? `${firstLine.slice(0, 160)}…` : firstLine
}

let downloading = false

export async function download(): Promise<void> {
  if (!initialized || downloading || state.status === 'downloaded') return
  downloading = true
  try {
    emit({ status: 'downloading', percent: 0 })
    await autoUpdater.downloadUpdate()
  } catch (err) {
    emit({ status: 'error', message: friendlyError(err) })
  } finally {
    downloading = false
  }
}

export function install(): void {
  if (state.status !== 'downloaded') return
  try {
    autoUpdater.quitAndInstall(false, true)
  } catch (err) {
    emit({ status: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}

export function schedule(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (!app.isPackaged || isPortable()) return
  if (!Boolean(get('system.autoUpdate'))) return
  const hours = Math.max(1, Number(get('system.updateIntervalHours') ?? 6))
  timer = setTimeout(() => {
    void check()
    schedule()
  }, hours * 3600_000)
  timer.unref?.()
}

export function shutdownUpdater(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

let lastFeedToken: string | null = null
let lastScheduleKey = ''

/** Вызывается при каждом изменении настроек: трогаем фид и таймер, только если что-то поменялось. */
export function applyUpdateSettings(): void {
  if (!initialized) return
  const token = getUpdateToken()
  if (token !== lastFeedToken) {
    lastFeedToken = token
    configureFeed()
  }
  const key = `${Boolean(get('system.autoUpdate'))}:${Number(get('system.updateIntervalHours') ?? 6)}`
  if (key !== lastScheduleKey) {
    lastScheduleKey = key
    schedule()
  }
}
