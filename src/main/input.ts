import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

export interface HelperEvent {
  event: 'ready' | 'tab' | 'pos' | 'error'
  keyboard?: boolean
  mouse?: boolean
  x?: number
  y?: number
  message?: string
}

function helperPath(): string {
  const packed = join(process.resourcesPath, 'helper', 'deepe-input.exe')
  if (app.isPackaged && existsSync(packed)) return packed
  return join(app.getAppPath(), 'build', 'helper', 'deepe-input.exe')
}

class InputHelper {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private listeners: Array<(event: HelperEvent) => void> = []
  private ready = false
  private starting: Promise<boolean> | null = null

  onEvent(cb: (event: HelperEvent) => void): void {
    this.listeners.push(cb)
  }

  isReady(): boolean {
    return this.ready && Boolean(this.proc)
  }

  async start(): Promise<boolean> {
    if (this.isReady()) return true
    if (this.starting) return this.starting
    this.starting = new Promise<boolean>((resolvePromise) => {
      const path = helperPath()
      if (!existsSync(path)) {
        console.error('[input] helper not found:', path)
        resolvePromise(false)
        return
      }
      try {
        const proc = spawn(path, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        this.proc = proc
        const onData = (chunk: Buffer): void => {
          this.buffer += chunk.toString('utf8')
          let index = this.buffer.indexOf('\n')
          while (index >= 0) {
            const line = this.buffer.slice(0, index).trim()
            this.buffer = this.buffer.slice(index + 1)
            if (line) this.handleLine(line)
            index = this.buffer.indexOf('\n')
          }
        }
        proc.stdout.on('data', onData)
        proc.stderr.on('data', (chunk: Buffer) => console.error('[input]', chunk.toString('utf8').trim()))
        proc.on('exit', () => {
          this.proc = null
          this.ready = false
        })
        const timer = setTimeout(() => {
          if (!this.ready) {
            console.error('[input] helper did not become ready')
            resolvePromise(false)
          }
        }, 4000)
        this.onEventOnce((event) => {
          if (event.event === 'ready') {
            clearTimeout(timer)
            this.ready = true
            resolvePromise(true)
          }
        })
      } catch (err) {
        console.error('[input] cannot spawn helper', err)
        resolvePromise(false)
      }
    }).finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private onceQueue: Array<(event: HelperEvent) => void> = []

  private onEventOnce(cb: (event: HelperEvent) => void): void {
    this.onceQueue.push(cb)
  }

  private handleLine(line: string): void {
    let event: HelperEvent
    try {
      event = JSON.parse(line) as HelperEvent
    } catch {
      return
    }
    for (const cb of this.listeners) cb(event)
    const once = this.onceQueue
    this.onceQueue = []
    for (const cb of once) cb(event)
    if (event.event === 'ready') this.ready = true
  }

  send(command: string): void {
    if (!this.proc) return
    try {
      this.proc.stdin.write(`${command}\n`)
    } catch (err) {
      console.error('[input] write failed', err)
    }
  }

  async block(enabled: boolean): Promise<void> {
    if (!(await this.start())) return
    this.send(`block ${enabled ? 1 : 0}`)
  }

  async move(x: number, y: number): Promise<void> {
    if (!(await this.start())) return
    this.send(`move ${Math.round(x)} ${Math.round(y)}`)
  }

  async click(x: number, y: number, button: 'left' | 'right' = 'left'): Promise<void> {
    if (!(await this.start())) return
    this.send(`click ${Math.round(x)} ${Math.round(y)} ${button}`)
  }

  async doubleClick(x: number, y: number): Promise<void> {
    if (!(await this.start())) return
    this.send(`dblclick ${Math.round(x)} ${Math.round(y)}`)
  }

  async type(text: string): Promise<void> {
    if (!(await this.start())) return
    this.send(`type ${Buffer.from(text, 'utf8').toString('base64')}`)
  }

  async key(vk: number): Promise<void> {
    if (!(await this.start())) return
    this.send(`key ${Math.round(vk)}`)
  }

  async scroll(delta: number): Promise<void> {
    if (!(await this.start())) return
    this.send(`scroll ${Math.round(delta)}`)
  }

  async cursor(): Promise<{ x: number; y: number } | null> {
    if (!(await this.start())) return null
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => resolvePromise(null), 1500)
      this.onEventOnce((event) => {
        if (event.event === 'pos') {
          clearTimeout(timer)
          resolvePromise({ x: Number(event.x ?? 0), y: Number(event.y ?? 0) })
        }
      })
      this.send('where')
    })
  }

  stop(): void {
    if (!this.proc) return
    try {
      this.proc.stdin.write('block 0\nquit\n')
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      if (this.proc) this.proc.kill()
    }, 500)
    this.proc = null
    this.ready = false
  }
}

export const input = new InputHelper()
