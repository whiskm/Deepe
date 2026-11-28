import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

export interface HelperEvent {
  event: 'ready' | 'tab' | 'panic' | 'pos' | 'moved' | 'error' | string
  keyboard?: boolean
  mouse?: boolean
  x?: number
  y?: number
  message?: string
}

export function helperPath(): string {
  const packed = join(process.resourcesPath, 'helper', 'deepe-input.exe')
  if (app.isPackaged && existsSync(packed)) return packed
  return join(app.getAppPath(), 'build', 'helper', 'deepe-input.exe')
}

/** Helper — Windows-программа; на других системах её не запускаем (иначе spawn падает). */
export function helperAvailable(): boolean {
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
        proc = spawn(helperPath(), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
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

  async block(enabled: boolean): Promise<void> {
    if (!enabled && !this.isReady()) return
    if (!(await this.start())) return
    this.send(`block ${enabled ? 1 : 0}`)
  }

  async move(x: number, y: number): Promise<boolean> {
    if (!(await this.start())) return false
    this.send(`move ${Math.round(x)} ${Math.round(y)}`)
    return true
  }

  async click(x: number, y: number, button: 'left' | 'right' = 'left'): Promise<boolean> {
    if (!(await this.start())) return false
    this.send(`click ${Math.round(x)} ${Math.round(y)} ${button}`)
    return true
  }

  async doubleClick(x: number, y: number): Promise<boolean> {
    if (!(await this.start())) return false
    this.send(`dblclick ${Math.round(x)} ${Math.round(y)}`)
    return true
  }

  async type(text: string): Promise<boolean> {
    if (!(await this.start())) return false
    this.send(`type ${Buffer.from(text, 'utf8').toString('base64')}`)
    return true
  }

  async key(vk: number): Promise<boolean> {
    if (!(await this.start())) return false
    this.send(`key ${Math.round(vk)}`)
    return true
  }

  async scroll(delta: number): Promise<boolean> {
    if (!(await this.start())) return false
    this.send(`scroll ${Math.round(delta)}`)
    return true
  }

  async cursor(): Promise<{ x: number; y: number } | null> {
    if (!(await this.start())) return null
    const pending = this.waitFor((e) => e.event === 'pos', 1500)
    this.send('where')
    const event = await pending
    return event ? { x: Number(event.x ?? 0), y: Number(event.y ?? 0) } : null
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
