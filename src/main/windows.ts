import { app, BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { get } from './settings'
import { BASE_H, BASE_W, boxOf, px, roomFor, scaleKeyFor, windowForBox } from '../shared/layout'

export { BASE_H, BASE_W } from '../shared/layout'

/** AppUserModelID приложения: тот же, что appId в electron-builder.yml и у ярлыков установщика. */
export const APP_ID = 'com.whiskm.deepe'

type IconFile = 'icon.png' | 'icon.ico' | 'icon-orb.png' | 'icon-orb.ico' | 'tray.png' | 'tray-orb.png'

/** Значки из build/ (в собранном приложении resources/icons, см. extraResources в electron-builder.yml). */
export function iconPath(name: IconFile): string {
  const dir = app.isPackaged ? join(process.resourcesPath, 'icons') : join(app.getAppPath(), 'build')
  return join(dir, name)
}

/**
 * Значок окна на панели задач по облику: лицо Дипи или сфера. На Windows .ico от 16 до 256 px, мелкие
 * размеры в BMP (build/make_icons.py): из PNG 512 px и из .ico, где все размеры в PNG, на кнопке
 * панели задач выходил пустой значок.
 */
export function windowIconPath(): string {
  const orb = get('character.form') === 'orb'
  if (process.platform === 'win32') return iconPath(orb ? 'icon-orb.ico' : 'icon.ico')
  return iconPath(orb ? 'icon-orb.png' : 'icon.png')
}

/**
 * Свойства кнопки на панели задач (Windows). Значок кнопки и закреплённого ярлыка Windows берёт из
 * RelaunchIconResource: у лица это сам Deepe.exe с тем же значком, что у ярлыков установщика, у сферы
 * icon-orb.ico. Без команды перезапуска Windows эти свойства не читает, поэтому в исходниках (не
 * собранное приложение) остаётся только AppUserModelID, а значок кнопки берётся из окна.
 */
function appDetails(icon: string): Electron.AppDetailsOptions {
  if (!app.isPackaged) return { appId: APP_ID }
  const exe = process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath
  const orb = get('character.form') === 'orb'
  return {
    appId: APP_ID,
    appIconPath: orb ? icon : exe,
    appIconIndex: 0,
    relaunchCommand: `"${exe}"`,
    relaunchDisplayName: 'Deepe'
  }
}

const appliedIcons = new WeakMap<BrowserWindow, string>()

/**
 * Значок окна, у которого есть кнопка на панели задач (большой чат, окно приложения, мастер, окна
 * плагинов), и на Windows свойства этой кнопки. Повторный вызов с тем же значком ничего не делает:
 * зовётся при каждой смене настроек.
 */
export function applyWindowIcon(win: BrowserWindow | null | undefined): void {
  if (!win || win.isDestroyed()) return
  const path = windowIconPath()
  if (appliedIcons.get(win) === path) return
  appliedIcons.set(win, path)
  try {
    win.setIcon(path)
    if (process.platform === 'win32') win.setAppDetails(appDetails(path))
  } catch (err) {
    console.error('[windows] cannot set window icon', path, err)
  }
}

export function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

export function loadPage(win: BrowserWindow, page: string, query?: Record<string, string>): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const search = query ? `?${new URLSearchParams(query).toString()}` : ''
  if (devUrl) void win.loadURL(`${devUrl}/${page}/index.html${search}`)
  else void win.loadFile(join(__dirname, `../renderer/${page}/index.html`), { query })
}

/** Монитор, на котором стоит окно (по центру), или основной. */
export function displayFor(bounds?: { x: number; y: number; width: number; height: number } | null): Electron.Display {
  if (!bounds) return screen.getPrimaryDisplay()
  return screen.getDisplayNearestPoint({
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  })
}

/** 5% площади монитора, на котором живёт персонаж. */
export function maxArea(display: Electron.Display = screen.getPrimaryDisplay()): number {
  return display.bounds.width * display.bounds.height * 0.05
}

/** Размер окна персонажа: рамка персонажа (с ограничением 5% экрана) плюс прозрачные поля. */
export function chibiSize(display?: Electron.Display): { width: number; height: number } {
  const box = boxSize(display)
  return windowForBox(box.width, box.height)
}

/** Рамка персонажа: BASE_W × BASE_H × масштаб облика (моделька или сфера), не больше 5% площади монитора. */
function boxSize(display?: Electron.Display): { width: number; height: number } {
  const scale = Number(get(scaleKeyFor(get('character.form')))) || 1
  let width = Math.round(BASE_W * scale)
  let height = Math.round(BASE_H * scale)
  const limit = maxArea(display)
  if (width * height > limit) {
    const k = Math.sqrt(limit / (width * height))
    width = Math.floor(width * k)
    height = Math.floor(height * k)
  }
  while (width * height > limit) {
    width -= 1
    height = Math.floor((width * BASE_H) / BASE_W)
  }
  return { width, height }
}

/**
 * Окно персонажа (x, y — его угол, width × height — размер окна) так, чтобы сама Дипи
 * не уходила за край больше чем наполовину. Считается по рамке персонажа: прозрачные поля
 * могут заходить за край экрана и на панель задач.
 */
export function clampToDisplay(x: number, y: number, width: number, height: number): { x: number; y: number } {
  const box = boxOf({ x, y, width, height })
  const r = roomFor(width, height)
  const center = { x: px(box.x + box.width / 2), y: px(box.y + box.height / 2) }
  const d = screen.getDisplayNearestPoint(center).workArea
  const minX = d.x - Math.round(box.width * 0.35)
  const maxX = d.x + d.width - Math.round(box.width * 0.65)
  const minY = d.y - Math.round(box.height * 0.2)
  const maxY = d.y + d.height - Math.round(box.height * 0.6)
  return {
    x: px(Math.min(Math.max(box.x, minX), maxX) - r.left),
    y: px(Math.min(Math.max(box.y, minY), maxY) - r.top)
  }
}

/** Окна чата: маленькое у Дипи (popup) и большое с вкладками (panel). */
export type ChatWindowKind = 'popup' | 'panel'

/** Отступ окна чата от краёв рабочей области монитора, px. */
const CHAT_MARGIN = 8

/**
 * Размер окна чата из настроек «Маленькое окно чата» и «Большое окно чата», не больше рабочей области
 * монитора без отступов: высота 1200 px на экране 768 px даёт окно во всю высоту над панелью задач.
 */
export function chatWindowSize(kind: ChatWindowKind, display: Electron.Display): { width: number; height: number } {
  const area = display.workArea
  const width = Math.round(Number(get(`ui.${kind}Width`)))
  const height = Math.round(Number(get(`ui.${kind}Height`)))
  return {
    width: Math.max(200, Math.min(width, area.width - CHAT_MARGIN * 2)),
    height: Math.max(200, Math.min(height, area.height - CHAT_MARGIN * 2))
  }
}

/** Угол окна так, чтобы оно целиком стояло на рабочей области монитора: выросшее окно отходит от края. */
export function keepOnDisplay(bounds: { x: number; y: number; width: number; height: number }, display: Electron.Display): { x: number; y: number } {
  const a = display.workArea
  const x = Math.min(Math.max(bounds.x, a.x + CHAT_MARGIN), a.x + a.width - bounds.width - CHAT_MARGIN)
  const y = Math.min(Math.max(bounds.y, a.y + CHAT_MARGIN), a.y + a.height - bounds.height - CHAT_MARGIN)
  return { x: px(Math.max(x, a.x)), y: px(Math.max(y, a.y)) }
}

/** Позиция окна рядом с персонажем (слева, иначе справа), в пределах того же монитора. chibiBounds — границы окна персонажа. */
export function besideChibi(
  chibiBounds: { x: number; y: number; width: number; height: number } | null,
  width: number,
  height: number,
  gap = 12
): { x: number; y: number } {
  const d = displayFor(chibiBounds).workArea
  // рядом с самой Дипи, а не с прозрачными полями её окна
  const b = chibiBounds ? boxOf(chibiBounds) : null
  let x = b ? b.x - width - gap : d.x + d.width - width - 24
  if (x < d.x + 8) x = b ? b.x + b.width + gap : d.x + 24
  x = Math.min(Math.max(x, d.x + 8), d.x + d.width - width - 8)
  let y = b ? b.y + b.height - height : d.y + d.height - height - 24
  y = Math.min(Math.max(y, d.y + 8), d.y + d.height - height - 8)
  return { x: px(x), y: px(y) }
}

/** Обычное место: Дипи в правом нижнем углу над панелью задач. width × height — размер окна персонажа. */
export function defaultChibiPos(width: number, height: number): { x: number; y: number } {
  const d = screen.getPrimaryDisplay().workArea
  const r = roomFor(width, height)
  const boxW = width - r.left - r.right
  const boxH = height - r.top - r.bottom
  return { x: px(d.x + d.width - boxW - 24 - r.left), y: px(d.y + d.height - boxH - 8 - r.top) }
}

/** Где сохранять персонажа: угол рамки Дипи. Так старые сохранённые позиции (окно без полей) остаются верными. */
export function chibiSavePos(bounds: Electron.Rectangle): { x: number; y: number } {
  const box = boxOf(bounds)
  return { x: box.x, y: box.y }
}

/** Окно персонажа для сохранённого угла рамки Дипи. */
export function chibiFromSaved(saved: { x: number; y: number }, width: number, height: number): { x: number; y: number } {
  const r = roomFor(width, height)
  return { x: px(saved.x - r.left), y: px(saved.y - r.top) }
}
