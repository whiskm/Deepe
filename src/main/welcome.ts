import { app, BrowserWindow, shell } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PanelView } from '../shared/api'
import { boxOf } from '../shared/layout'
import { SAMPLE_QUESTION, tourSteps, type TourEvent, type TourMark, type TourMode, type TourOp, type TourStep, type WelcomeMode, type WelcomeView } from '../shared/welcome'
import { get } from './settings'
import { saveState } from './state'
import { applyWindowIcon, displayFor, loadPage, windowIconPath } from './windows'

/**
 * «Знакомство»: окно быстрой настройки при первом запуске и карточка обучения (src/shared/welcome.ts).
 *
 * Мастер: обычное окно по центру экрана, настройки пишет сам через settings:set, поэтому облик,
 * размер и тема меняются сразу. Обучение: маленькая карточка без фокуса рядом с окном шага. Окно шага
 * получает `tour:mark` и обводит элемент (src/renderer/shared/tour-mark.ts). Полное обучение ждёт
 * действий пользователя: main сообщает о них через welcomeEvent.
 */

export interface WelcomeHost {
  webPreferences: Electron.WebPreferences
  chibi(): BrowserWindow | null
  popup(): BrowserWindow | null
  panel(): BrowserWindow | null
  /** меню по правому клику на Дипи: карточка его не закрывает */
  menu(): BrowserWindow | null
  /** мини-чат на экране: открыть или поднять уже открытый */
  showPopup(): void
  hidePopup(): void
  openPanel(view: PanelView): void
  hidePanel(): void
  /** Дипи на экране и не спит */
  wake(): void
  /** режим или реакция окна персонажа: greet, happy */
  mode(name: string): void
  hasKey(): boolean
  limitsLocked(): boolean
  /** как обращаться к пользователю: факт из памяти или пусто */
  userName(): string
  /** вопрос в текущий чат, как будто его набрал пользователь */
  ask(text: string): void
  /** знакомство закончилось (мастер без обучения или конец обучения): просьба ключа в чате, если ключа нет */
  finished(): void
  quitting(): boolean
}

const SETUP_W = 580
const SETUP_H = 660
const CARD_W = 360
/** Зазор между карточкой и окном шага. */
const GAP = 14
/** Сколько показывать «Готово» у выполненного шага, мс. */
const DONE_MS = 1100
/** Подсветка и карточка обновляются так часто: окно шага могло только что открыться или сдвинуться. */
const REFRESH_MS = 900

let host: WelcomeHost | null = null
let win: BrowserWindow | null = null
let kind: 'setup' | 'tour' | null = null
let tour: { mode: TourMode; index: number; done: boolean } | null = null
let cardHeight = 230
let doneTimer: NodeJS.Timeout | null = null
let refreshTimer: NodeJS.Timeout | null = null
/** подсветка, отправленная окнам: шлём только изменения */
const sentMarks = new Map<number, string>()

/** DEEPE_DEBUG_WELCOME=1: шаги, команды карточки и закрытие окон в консоль. */
function debug(...args: unknown[]): void {
  if (process.env['DEEPE_DEBUG_WELCOME']) console.log('[welcome]', ...args)
}

export function initWelcome(h: WelcomeHost): void {
  host = h
}

function alive(w: BrowserWindow | null | undefined): w is BrowserWindow {
  return Boolean(w && !w.isDestroyed())
}

function currentStep(): TourStep | null {
  if (!tour) return null
  return tourSteps(tour.mode)[tour.index] ?? null
}

/** Что сейчас показывает окно знакомства. */
export function welcomeView(): WelcomeView | null {
  if (!host) return null
  if (kind === 'setup') return { kind: 'setup', hasKey: host.hasKey(), limitsLocked: host.limitsLocked(), userName: host.userName() }
  const step = currentStep()
  if (kind === 'tour' && tour && step) {
    return { kind: 'tour', mode: tour.mode, index: tour.index, total: tourSteps(tour.mode).length, step, done: tour.done, hasKey: host.hasKey() }
  }
  return null
}

function pushView(): void {
  if (alive(win)) win.webContents.send('welcome:view', welcomeView())
}

/** Мастер или обучение сейчас на экране. */
/** Окно мастера, пока оно открыто: у него кнопка на панели задач и значок по облику. */
export function welcomeSetupWindow(): BrowserWindow | null {
  return kind === 'setup' && alive(win) ? win : null
}

export function welcomeActive(): boolean {
  return kind !== null
}

/** Шаг обучения показывает мини-чат: он не прячется, когда фокус уходит к Дипи или карточке. */
export function tourHoldsPopup(): boolean {
  return currentStep()?.window === 'popup'
}

function closeWindow(): void {
  const w = win
  win = null
  if (alive(w)) w.destroy()
}

function createWindow(setup: boolean): BrowserWindow {
  if (!host) throw new Error('welcome: initWelcome не вызван')
  closeWindow()
  const w = new BrowserWindow({
    width: setup ? SETUP_W : CARD_W,
    height: setup ? SETUP_H : cardHeight,
    title: 'Знакомство с Дипи',
    frame: false,
    transparent: true,
    roundedCorners: false,
    resizable: false,
    minimizable: setup,
    maximizable: false,
    fullscreenable: false,
    // карточка не забирает фокус: мини-чат под ней не прячется, набранный текст остаётся в поле
    focusable: setup,
    skipTaskbar: !setup,
    hasShadow: false,
    show: false,
    // мастер обычное окно: браузер со страницей ключей открывается поверх него. Карточка поверх всех окон
    alwaysOnTop: !setup,
    backgroundColor: '#00000000',
    // у мастера есть кнопка на панели задач: значок Дипи или сферы
    ...(setup ? { icon: windowIconPath() } : {}),
    webPreferences: host.webPreferences
  })
  if (setup) applyWindowIcon(w)
  if (!setup) {
    w.setAlwaysOnTop(true, 'screen-saver')
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  w.on('closed', () => {
    debug('closed', setup ? 'setup' : 'card', kind)
    if (win === w) win = null
    // мастер закрыли не кнопкой (Alt+F4): как «Пропустить». При выходе из Deepe мастер покажется снова
    if (setup && kind === 'setup' && host && !host.quitting()) finishSetup('none')
  })
  loadPage(w, 'welcome')
  win = w
  return w
}

/* ------------------------------ мастер ------------------------------ */

export function openSetup(): void {
  if (!host) return
  endTour(false)
  kind = 'setup'
  host.wake()
  const w = createWindow(true)
  const area = displayFor(alive(host.chibi()) ? host.chibi()!.getBounds() : null).workArea
  w.setBounds({
    x: Math.round(area.x + (area.width - SETUP_W) / 2),
    y: Math.round(area.y + Math.max(0, (area.height - SETUP_H) / 2)),
    width: SETUP_W,
    height: Math.min(SETUP_H, area.height)
  })
  w.once('ready-to-show', () => {
    if (w.isDestroyed()) return
    w.show()
    w.focus()
    host?.mode('greet')
  })
}

/** Мастер закрыт: обучение или конец знакомства. Пропуск тоже считается: мастер больше не откроется сам. */
export function finishSetup(next: TourMode | 'none'): void {
  debug('finish', next, kind)
  if (!host || kind !== 'setup') return
  saveState({ onboarded: true })
  kind = null
  closeWindow()
  if (next === 'none') {
    host.mode('happy')
    host.finished()
    return
  }
  startTour(next)
}

/* ------------------------------ обучение ------------------------------ */

export function openWelcome(mode: WelcomeMode): void {
  if (mode === 'setup') openSetup()
  else startTour(mode)
}

export function startTour(mode: TourMode): void {
  if (!host) return
  if (kind === 'setup') {
    saveState({ onboarded: true })
    kind = null
  }
  endTour(false)
  kind = 'tour'
  tour = { mode, index: 0, done: false }
  host.wake()
  const w = createWindow(false)
  w.once('ready-to-show', () => {
    if (w.isDestroyed()) return
    showStep()
  })
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = setInterval(refresh, REFRESH_MS)
}

function go(index: number): void {
  if (!tour) return
  const steps = tourSteps(tour.mode)
  if (doneTimer) clearTimeout(doneTimer)
  doneTimer = null
  if (index >= steps.length) {
    endTour(true)
    return
  }
  tour.index = Math.max(0, index)
  tour.done = false
  showStep()
}

/**
 * Вкладка панели для шага: своя (prepare) или ближайшая выше среди идущих подряд шагов панели.
 * Так шаг «Назад» возвращает и окно, и вкладку, даже если у шага нет своего prepare.
 */
function panelView(steps: readonly TourStep[], index: number): PanelView {
  for (let i = index; i >= 0 && steps[i].window === 'panel'; i--) {
    const p = steps[i].prepare
    if (p === 'panel:chat') return 'chat'
    if (p === 'panel:plugins') return 'plugins'
    if (p === 'panel:settings') return 'settings'
  }
  return 'chat'
}

/** Окно шага на экране: Дипи проснулась, мини-чат или панель открыты с нужной вкладкой. */
function prepare(steps: readonly TourStep[], index: number): void {
  if (!host) return
  const step = steps[index]
  if (step.prepare === 'close-windows') {
    host.hidePopup()
    host.hidePanel()
  }
  if (step.window !== 'none') host.wake()
  // одно окно чата за раз, как у кнопки ⤢: шаг мини-чата закрывает панель, шаг панели закрывает мини-чат
  if (step.window === 'popup') {
    host.hidePanel()
    host.showPopup()
  }
  if (step.window === 'panel') {
    host.hidePopup()
    host.openPanel(panelView(steps, index))
  }
}

function showStep(): void {
  const step = currentStep()
  if (!step || !tour) return
  prepare(tourSteps(tour.mode), tour.index)
  pushView()
  sentMarks.clear()
  refresh()
  // окно шага открывается не сразу: подсветку и место карточки уточняем ещё раз
  setTimeout(refresh, 350)
}

/** Подсветка для окна шага: у Дипи её рамка, у окон чата элемент шага. */
function markFor(step: TourStep, which: 'chibi' | 'popup' | 'panel'): TourMark | null {
  if (step.window !== which) return null
  // рамка вокруг персонажа: у сферы круг, у чиби скруглённый прямоугольник
  if (which === 'chibi') return { target: '#deepe .box', round: get('character.form') === 'orb' }
  return step.target ? { target: step.target } : null
}

function sendMarks(step: TourStep | null): void {
  if (!host) return
  const windows: Array<['chibi' | 'popup' | 'panel', BrowserWindow | null]> = [
    ['chibi', host.chibi()],
    ['popup', host.popup()],
    ['panel', host.panel()]
  ]
  for (const [which, w] of windows) {
    if (!alive(w) || w.webContents.isLoading()) continue
    const mark = step ? markFor(step, which) : null
    const key = JSON.stringify(mark)
    const id = w.webContents.id
    if (sentMarks.get(id) === key) continue
    sentMarks.set(id, key)
    w.webContents.send('tour:mark', mark)
  }
}

function refresh(): void {
  if (kind !== 'tour') return
  sendMarks(currentStep())
  placeCard()
}

type Rect = { x: number; y: number; width: number; height: number }

function fits(r: Rect, area: Rect): boolean {
  return r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max))
}

/** Площадь пересечения двух прямоугольников, 0: не пересекаются. */
function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** Места для карточки w × h вплотную к r: слева и справа (по низу и по верху r), сверху и снизу (по правому и левому краю). */
function around(r: Rect, w: number, h: number, area: Rect): Rect[] {
  const out: Rect[] = []
  for (const y of [r.y + r.height - h, r.y]) {
    const top = clamp(y, area.y, area.y + area.height - h)
    out.push({ x: r.x - w - GAP, y: top, width: w, height: h }, { x: r.x + r.width + GAP, y: top, width: w, height: h })
  }
  for (const x of [r.x + r.width - w, r.x]) {
    const left = clamp(x, area.x, area.x + area.width - w)
    out.push({ x: left, y: r.y - h - GAP, width: w, height: h }, { x: left, y: r.y + r.height + GAP, width: w, height: h })
  }
  return out.filter((c) => fits(c, area))
}

/** Видимые окна Deepe, кроме окна шага: меню по правому клику, чаты и сама Дипи. Карточка их не закрывает. */
function obstacles(target: BrowserWindow | null): Rect[] {
  if (!host) return []
  const out: Rect[] = []
  const chibi = host.chibi()
  for (const w of [host.menu(), host.popup(), host.panel(), chibi]) {
    if (!alive(w) || w === target || !w.isVisible()) continue
    // у Дипи окно с прозрачными полями: мешает только сама рамка персонажа
    out.push(w === chibi ? boxOf(w.getBounds()) : w.getBounds())
  }
  return out
}

/**
 * Карточка рядом с окном шага, не поверх других окон Deepe: сначала места вокруг окна шага, потом вокруг
 * открытых окон (меню по правому клику, чаты). Если свободного места нет, берётся место с наименьшим
 * пересечением, а меню остаётся поверх карточки.
 */
function placeCard(): void {
  if (!host || !alive(win) || kind !== 'tour') return
  const step = currentStep()
  if (!step) return
  const chibi = host.chibi()
  const targetWin = step.window === 'popup' ? host.popup() : step.window === 'panel' ? host.panel() : chibi
  const visible = alive(targetWin) && targetWin.isVisible()
  // у Дипи окно с прозрачными полями: карточка встаёт у самой рамки персонажа
  const anchor: Rect | null = visible ? (targetWin === chibi ? boxOf(targetWin.getBounds()) : targetWin.getBounds()) : alive(chibi) ? boxOf(chibi.getBounds()) : null
  const area = displayFor(anchor).workArea
  const w = CARD_W
  const h = Math.min(cardHeight, area.height)
  let pos: { x: number; y: number }
  if (anchor) {
    const others = obstacles(visible ? targetWin : chibi)
    const blockers = [anchor, ...others]
    const candidates = [...around(anchor, w, h, area), ...others.flatMap((o) => around(o, w, h, area))]
    let best: Rect | null = null
    let bestScore = Infinity
    for (const c of candidates) {
      const score = blockers.reduce((sum, b) => sum + overlap(c, b), 0)
      if (score < bestScore) {
        best = c
        bestScore = score
        if (score === 0) break
      }
    }
    pos = best ?? {
      x: clamp(anchor.x + anchor.width - w - GAP, area.x, area.x + area.width - w),
      y: clamp(anchor.y + anchor.height - h - GAP, area.y, area.y + area.height - h)
    }
  } else {
    pos = { x: area.x + area.width - w - 24, y: area.y + area.height - h - 24 }
  }
  const next = { x: Math.round(pos.x), y: Math.round(pos.y), width: w, height: Math.round(h) }
  const now = win.getBounds()
  if (now.x !== next.x || now.y !== next.y || now.width !== next.width || now.height !== next.height) win.setBounds(next)
  if (!win.isVisible()) win.showInactive()
  // окна чата поднимаются при открытии: карточка остаётся над ними, но не над открытым меню
  win.setAlwaysOnTop(true, 'screen-saver')
  win.moveTop()
  const menu = host.menu()
  if (alive(menu) && menu.isVisible()) menu.moveTop()
}

/** Окно Deepe открылось или сдвинулось (меню по правому клику): карточка сразу уходит с дороги. */
export function refreshTourCard(): void {
  placeCard()
}

/** Высота содержимого карточки от окна. */
export function setCardHeight(height: number): void {
  if (!Number.isFinite(height) || height < 80) return
  const next = Math.min(Math.round(height), 640)
  if (next === cardHeight) return
  cardHeight = next
  placeCard()
}

/** Действие пользователя: шаг полного обучения, который его ждёт, засчитывается. */
export function welcomeEvent(event: TourEvent): void {
  if (!tour || tour.mode !== 'full' || tour.done) return
  const step = currentStep()
  if (!step || step.wait !== event) return
  tour.done = true
  pushView()
  const index = tour.index
  doneTimer = setTimeout(() => {
    if (tour && tour.index === index) go(index + 1)
  }, DONE_MS)
}

/** Файл-пример для шага «Перетащи файл на Дипи». */
function sampleFile(): string {
  const dir = join(app.getPath('userData'), 'tour')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'Пример для Дипи.txt')
  writeFileSync(
    path,
    'Это файл-пример из обучения Deepe.\n\nПеретащи его мышью на Дипи: он прикрепится к текущему чату, и можно спросить, например, «О чём этот файл?».\n',
    'utf8'
  )
  return path
}

export function tourOp(op: TourOp): void {
  debug('op', op, tour?.index)
  if (!host || !tour) return
  switch (op) {
    case 'next':
      go(tour.index + 1)
      break
    case 'back':
      go(tour.index - 1)
      break
    case 'end':
      endTour(true)
      break
    case 'action': {
      const action = currentStep()?.action
      if (action?.run === 'ask-sample' && host.hasKey()) {
        host.showPopup()
        host.ask(SAMPLE_QUESTION)
      }
      if (action?.run === 'show-sample-file') shell.showItemInFolder(sampleFile())
      break
    }
  }
}

/** Конец обучения: подсветка снимается, карточка закрывается. finished: обучение прошли до конца или закрыли. */
function endTour(finished: boolean): void {
  if (kind === 'tour') debug('end', finished)
  if (doneTimer) clearTimeout(doneTimer)
  doneTimer = null
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = null
  const was = kind === 'tour'
  if (was) {
    sendMarks(null)
    sentMarks.clear()
    tour = null
    kind = null
    closeWindow()
  }
  if (was && finished && host) {
    host.mode('happy')
    host.finished()
  }
}
