import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app, screen } from 'electron'

export interface HelperEvent {
  event: 'ready' | 'tab' | 'panic' | 'pos' | 'result' | 'error' | string
  id?: number
  version?: number
  keyboard?: boolean
  mouse?: boolean
  x?: number
  y?: number
  message?: string
  [key: string]: unknown
}

export interface WindowDiag {
  cls?: string
  rootCls?: string
  title?: string
  pid?: number
  exe?: string
  il?: string
}

/** Ответ helper v4 на команду ввода: что реально произошло и в каком окружении. */
export interface HelperResult extends HelperEvent {
  cmd?: string
  ok?: boolean
  reason?: string
  sent?: number
  expected?: number
  err?: number
  method?: string
  desktop?: string
  selfIl?: string
  dpi?: number
  dpiMode?: string
  target?: [number, number]
  before?: [number, number]
  after?: [number, number]
  reached?: boolean
  under?: WindowDiag
  fg?: WindowDiag
  fgAfter?: WindowDiag
  /** v4: хэш области 96×96 вокруг точки до и после действия */
  hashBefore?: string
  hashAfter?: string
  /** v4: изменился ли экран в точке (false — видимой реакции нет; отсутствует при noisy) */
  changed?: boolean
  /** v8: сцена в точке сама меняется (анимация, курсор, видео) — «реакция есть/нет» не определяется */
  noisy?: boolean
  /** v8: доля изменившихся пикселей в точке после действия и её же шум до действия, в сотых долях процента */
  diffPm?: number
  noisePm?: number
  /** v5: изменился ли экран в целом (грубый отпечаток 32×32) — крупные изменения в другой части экрана */
  changedScreen?: boolean
  /** v5: focus — удалось ли реально вывести окно на передний план (по факту, а не по намерению) */
  focused?: boolean
  /** v5: uia — поправка координат UIA-дерева к реальному окну (DPI/рамки) */
  calibDx?: number
  calibDy?: number
  /** v5: uia_click — клик выполнен «изнутри» через UIA-паттерн (invoke/toggle/select/expand), без мыши */
  invoked?: boolean
  /** v5: окно как якорь (focus/rect) */
  query?: string
  window?: WindowDiag
  /** v5: прямоугольник окна и его клиентской области, физические пиксели экрана [x, y, w, h] */
  rect?: [number, number, number, number]
  client?: [number, number, number, number]
  /** v5: UI Automation */
  count?: number
  /** v5: элементы окна (uia); p — кликается UIA-паттерном (прямоугольника нет) */
  elements?: Array<{ type: string; name: string; x: number; y: number; w: number; h: number; p?: string }>
  kind?: string
  needle?: string
  element?: string
  elementType?: string
  elementRect?: [number, number, number, number]
  /** v7: drag. from: точка нажатия, target: точка отпускания, drop: окно под точкой отпускания */
  from?: [number, number]
  drop?: WindowDiag
  /** v7: drag. Где курсор после отпускания и на сколько пикселей мимо target */
  end?: [number, number]
  endMiss?: number
  /** v7: drag. Изменилась ли область вокруг точки нажатия (changed: вокруг точки отпускания) */
  changedFrom?: boolean
  steps?: number
}

/** Итог команды ввода для инструмента: доставлено ли и почему нет. */
export interface InputOutcome {
  ok: boolean
  result: HelperResult | null
  /** helper не запущен (не Windows, нет exe, не стартовал) */
  missing?: boolean
}

const LOG_LIMIT = 1_000_000

/** Журнал каждой команды ввода и ответа helper: logs/input.log (старый — input.old.log). */
function logInput(entry: Record<string, unknown>): void {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'input.log')
    if (existsSync(file) && statSync(file).size > LOG_LIMIT) renameSync(file, join(dir, 'input.old.log'))
    appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, 'utf8')
  } catch {
    /* ignore */
  }
}

export function inputLogPath(): string {
  return join(app.getPath('userData'), 'logs', 'input.log')
}

/**
 * Логические координаты Electron (DIP) → физические пиксели экрана.
 * Helper v3 работает в физических пикселях (Per-Monitor V2), иначе на 125–150% клики уходят мимо.
 */
export function toPhysical(x: number, y: number): { x: number; y: number } {
  if (process.platform === 'win32' && typeof screen.dipToScreenPoint === 'function') {
    const p = screen.dipToScreenPoint({ x: Math.round(x), y: Math.round(y) })
    return { x: Math.round(p.x), y: Math.round(p.y) }
  }
  return { x: Math.round(x), y: Math.round(y) }
}

function toDip(x: number, y: number): { x: number; y: number } {
  if (process.platform === 'win32' && typeof screen.screenToDipPoint === 'function') {
    const p = screen.screenToDipPoint({ x, y })
    return { x: Math.round(p.x), y: Math.round(p.y) }
  }
  return { x, y }
}

export function helperPath(): string {
  const packed = join(process.resourcesPath, 'helper', 'deepe-input.exe')
  if (app.isPackaged && existsSync(packed)) return packed
  return join(app.getAppPath(), 'build', 'helper', 'deepe-input.exe')
}

/** Helper — Windows-программа; на других системах её не запускаем (иначе spawn падает). */
/** Для проверок на Linux: скрипт, который говорит протоколом helper (scripts/fake-input-helper.js). */
function fakeHelper(): string | null {
  const path = process.env['DEEPE_FAKE_HELPER']
  return path && existsSync(path) ? path : null
}

export function helperAvailable(): boolean {
  if (fakeHelper()) return true
  return process.platform === 'win32' && existsSync(helperPath())
}

interface Waiter {
  match: (event: HelperEvent) => boolean
  resolve: (event: HelperEvent | null) => void
  timer: NodeJS.Timeout
}

// Virtual-key коды для аварийной комбинации (Electron accelerator → VK).
const NAMED_VK: Record<string, number> = {
  tab: 0x09, enter: 0x0d, return: 0x0d, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08,
  delete: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, pause: 0x13
}

/** «Control+Alt+Q» → `panic 81 1 1 0` (vk ctrl alt shift). Пустая строка — выключить. */
export function panicCommand(accelerator: string): string {
  const parts = accelerator.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
  if (parts.length === 0) return 'panic 0 0 0 0'
  let ctrl = 0
  let alt = 0
  let shift = 0
  let vk = 0
  for (const part of parts) {
    if (['control', 'ctrl', 'commandorcontrol', 'cmdorctrl'].includes(part)) ctrl = 1
    else if (['alt', 'option', 'altgr'].includes(part)) alt = 1
    else if (part === 'shift') shift = 1
    else if (/^[a-z0-9]$/.test(part)) vk = part.toUpperCase().charCodeAt(0)
    else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(part)) vk = 0x6f + Number(part.slice(1))
    else if (NAMED_VK[part]) vk = NAMED_VK[part]
  }
  return `panic ${vk} ${ctrl} ${alt} ${shift}`
}

class InputHelper {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private listeners: Array<(event: HelperEvent) => void> = []
  private exitListeners: Array<() => void> = []
  private waiters: Waiter[] = []
  private ready = false
  private starting: Promise<boolean> | null = null
  private panic = ''
  private nextId = 1
  private version = 0

  onEvent(cb: (event: HelperEvent) => void): void {
    this.listeners.push(cb)
  }

  onExit(cb: () => void): void {
    this.exitListeners.push(cb)
  }

  isReady(): boolean {
    return this.ready && Boolean(this.proc)
  }

  /** Ждать событие, подходящее под условие. Чужие события не «съедают» ожидание. */
  private waitFor(match: (event: HelperEvent) => boolean, timeoutMs: number): Promise<HelperEvent | null> {
    return new Promise((resolve) => {
      const waiter: Waiter = {
        match,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter)
          resolve(null)
        }, timeoutMs)
      }
      this.waiters.push(waiter)
    })
  }

  private handleExit(): void {
    this.proc = null
    this.ready = false
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(null)
    }
    this.waiters = []
    for (const cb of this.exitListeners) cb()
  }

  async start(): Promise<boolean> {
    if (this.isReady()) return true
    if (this.starting) return this.starting
    this.starting = (async () => {
      if (!helperAvailable()) {
        console.error('[input] helper unavailable:', helperPath())
        return false
      }
      let proc: ChildProcessWithoutNullStreams
      try {
        // --owner: helper узнаёт окна Deepe (щит, виджет) под курсором и не кликает в них
        const fake = fakeHelper()
        proc = fake
          ? spawn(process.execPath, [fake, '--owner', String(process.pid)], {
              stdio: ['pipe', 'pipe', 'pipe'],
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
            })
          : spawn(helperPath(), ['--owner', String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (err) {
        console.error('[input] cannot spawn helper', err)
        return false
      }
      this.proc = proc
      this.buffer = ''
      proc.on('error', (err) => {
        console.error('[input] helper error', err)
        if (this.proc === proc) this.handleExit()
      })
      proc.stdin.on('error', (err) => console.error('[input] stdin error', err.message))
      proc.stdout.on('data', (chunk: Buffer) => {
        this.buffer += chunk.toString('utf8')
        let index = this.buffer.indexOf('\n')
        while (index >= 0) {
          const line = this.buffer.slice(0, index).trim()
          this.buffer = this.buffer.slice(index + 1)
          if (line) this.handleLine(line)
          index = this.buffer.indexOf('\n')
        }
      })
      proc.stderr.on('data', (chunk: Buffer) => console.error('[input]', chunk.toString('utf8').trim()))
      proc.on('exit', () => {
        if (this.proc === proc) this.handleExit()
      })
      const ready = await this.waitFor((e) => e.event === 'ready', 4000)
      if (!ready) {
        console.error('[input] helper did not become ready')
        try {
          proc.kill()
        } catch {
          /* ignore */
        }
        if (this.proc === proc) this.proc = null
        return false
      }
      this.ready = true
      this.version = Number(ready.version ?? 1)
      logInput({ ready })
      if (this.version < 3) console.warn('[input] old helper protocol', this.version, '— rebuild build/helper/deepe-input.exe')
      if (this.panic) this.send(this.panic)
      return true
    })().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private handleLine(line: string): void {
    let event: HelperEvent
    try {
      event = JSON.parse(line) as HelperEvent
    } catch {
      return
    }
    for (const cb of this.listeners) cb(event)
    const matched = this.waiters.filter((w) => w.match(event))
    if (matched.length > 0) {
      this.waiters = this.waiters.filter((w) => !matched.includes(w))
      for (const waiter of matched) {
        clearTimeout(waiter.timer)
        waiter.resolve(event)
      }
    }
  }

  send(command: string): void {
    if (!this.proc) return
    try {
      this.proc.stdin.write(`${command}\n`)
    } catch (err) {
      console.error('[input] write failed', err)
    }
  }

  /** Аварийная комбинация, которую helper ловит сам (во время блокировки глобальные хоткеи не доходят). */
  setPanic(accelerator: string): void {
    this.panic = panicCommand(accelerator)
    if (this.isReady()) this.send(this.panic)
  }

  /** Блокировка ввода пользователя. Ответ helper говорит, стоят ли хуки (без них ввод не блокируется). */
  async block(enabled: boolean): Promise<InputOutcome> {
    if (!enabled && !this.isReady()) return { ok: true, result: null }
    return this.request(`block ${enabled ? 1 : 0}`, 3000)
  }

  /** Команда с номером: ждём ответ helper с тем же id и пишем всё в журнал. */
  private async request(command: string, timeoutMs = 8000): Promise<InputOutcome> {
    if (!(await this.start())) return { ok: false, result: null, missing: true }
    const id = this.nextId++
    const pending = this.waitFor((e) => (e.event === 'result' || e.event === 'pos') && e.id === id, timeoutMs)
    this.send(`@${id} ${command}`)
    const event = (await pending) as HelperResult | null
    const result: HelperResult = event ?? {
      event: 'result',
      id,
      ok: false,
      reason: this.version > 0 && this.version < 3 ? 'old-helper' : 'timeout'
    }
    logInput({ command, result })
    return { ok: result.ok === true, result }
  }

  async move(x: number, y: number): Promise<InputOutcome> {
    const p = toPhysical(x, y)
    return this.request(`move ${p.x} ${p.y}`)
  }

  async click(x: number, y: number, button: 'left' | 'right' = 'left', count = 1, force = false): Promise<InputOutcome> {
    const p = toPhysical(x, y)
    return this.request(`click ${p.x} ${p.y} ${button} ${count}${force ? ' force' : ''}`)
  }

  /** Клик в физических пикселях экрана (без пересчёта DIP→physical): для «Пилот+» — координаты от клиентской области окна. */
  async clickPhysical(x: number, y: number, button: 'left' | 'right' = 'left', count = 1, force = false): Promise<InputOutcome> {
    return this.request(`click ${Math.round(x)} ${Math.round(y)} ${button} ${count}${force ? ' force' : ''}`)
  }

  /** v7: нажать в (x1, y1), плавно довести до (x2, y2) и отпустить. Координаты в DIP, как у click. */
  async drag(x1: number, y1: number, x2: number, y2: number, button: 'left' | 'right' = 'left', force = false): Promise<InputOutcome> {
    const a = toPhysical(x1, y1)
    const b = toPhysical(x2, y2)
    return this.dragPhysical(a.x, a.y, b.x, b.y, button, force)
  }

  /** Перетаскивание в физических пикселях экрана: для «Пилот+», как clickPhysical. */
  async dragPhysical(x1: number, y1: number, x2: number, y2: number, button: 'left' | 'right' = 'left', force = false): Promise<InputOutcome> {
    const points = [x1, y1, x2, y2].map((v) => Math.round(v)).join(' ')
    return this.request(`drag ${points} ${button}${force ? ' force' : ''}`, 15000)
  }

  /** v5: найти видимое окно по заголовку/классу и вывести на передний план. */
  async focusWindow(query: string): Promise<InputOutcome> {
    return this.request(`focus ${Buffer.from(String(query).slice(0, 200), 'utf8').toString('base64')}`, 8000)
  }

  /** v5: прямоугольники окна без вывода на передний план. */
  async windowRect(query: string): Promise<InputOutcome> {
    return this.request(`rect ${Buffer.from(String(query).slice(0, 200), 'utf8').toString('base64')}`, 8000)
  }

  /** v5: дерево элементов окна (UI Automation). wake=false — не будить accessibility-дерево Chromium. */
  async uiaElements(query: string, maxDepth = 8, wake = true): Promise<InputOutcome> {
    const depth = Math.max(1, Math.min(10, Math.round(Number(maxDepth) || 8)))
    return this.request(`uia ${Buffer.from(String(query).slice(0, 200), 'utf8').toString('base64')} ${depth}${wake ? '' : ' nowake'}`, 15000)
  }

  /** v5: найти элемент окна (kind=name|type, needle — подстрока) и кликнуть в его центр. */
  async uiaClick(query: string, kind: 'name' | 'type', needle: string, button: 'left' | 'right' = 'left', force = false, wake = true): Promise<InputOutcome> {
    const q = Buffer.from(String(query).slice(0, 200), 'utf8').toString('base64')
    const k = Buffer.from(String(kind).slice(0, 20), 'utf8').toString('base64')
    const n = Buffer.from(String(needle).slice(0, 200), 'utf8').toString('base64')
    return this.request(`uia_click ${q} ${k} ${n} ${button}${force ? ' force' : ''}${wake ? '' : ' nowake'}`, 15000)
  }

  /** window: заголовок/класс окна — helper найдёт его, выведет на передний план и будет печатать в него. */
  async type(text: string, window?: string): Promise<InputOutcome> {
    const win = window && String(window).trim() ? ` ${Buffer.from(String(window).trim().slice(0, 200), 'utf8').toString('base64')}` : ''
    return this.request(`type ${Buffer.from(text, 'utf8').toString('base64')}${win}`, 15000 + text.length * 40)
  }

  /** vk: виртуальный код; modifiers: ctrl, alt, shift, win. */
  async key(vk: number, modifiers: string[] = [], target?: string): Promise<InputOutcome> {
    const mods = modifiers.map((m) => m.toLowerCase().trim()).filter((m) => ['ctrl', 'alt', 'shift', 'win'].includes(m))
    const query = target ? ' ' + Buffer.from(target.slice(0, 200), 'utf8').toString('base64') : ''
    return this.request(`key ${Math.round(vk)} ${mods.join('+') || '-'}${query}`)
  }

  async scroll(delta: number): Promise<InputOutcome> {
    return this.request(`scroll ${Math.round(delta)}`)
  }

  /** Проверка окружения без кликов: рабочий стол, права, DPI, тест SendInput и SetCursorPos. */
  async diagnose(): Promise<InputOutcome> {
    return this.request('diag')
  }

  async cursor(): Promise<{ x: number; y: number } | null> {
    const outcome = await this.request('where', 1500)
    const r = outcome.result
    if (!r || r.event !== 'pos') return null
    return toDip(Number(r.x ?? 0), Number(r.y ?? 0))
  }

  stop(): void {
    const proc = this.proc
    if (!proc) return
    try {
      proc.stdin.write('block 0\nquit\n')
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
    }, 500)
    this.proc = null
    this.ready = false
  }
}

export const input = new InputHelper()
