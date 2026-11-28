import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

export interface ForegroundInfo {
  fullscreen: boolean
  title: string
}

type Listener = (info: ForegroundInfo) => void

let proc: ChildProcessWithoutNullStreams | null = null
let buffer = ''
const listeners: Listener[] = []

function helperPath(): string {
  const packed = join(process.resourcesPath, 'helper', 'deepe-input.exe')
  if (app.isPackaged && existsSync(packed)) return packed
  return join(app.getAppPath(), 'build', 'helper', 'deepe-input.exe')
}

export function onForeground(cb: Listener): void {
  listeners.push(cb)
}

export function startForegroundWatcher(): void {
  if (proc) return
  const path = helperPath()
  if (!existsSync(path)) {
    console.error('[watcher] helper not found:', path)
    return
  }
  try {
    proc = spawn(path, ['--watch'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (err) {
    console.error('[watcher] cannot spawn', err)
    return
  }
  proc.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) handleLine(line)
      index = buffer.indexOf('\n')
    }
  })
  proc.stderr.on('data', (chunk: Buffer) => console.error('[watcher]', chunk.toString('utf8').trim()))
  proc.on('exit', () => {
    proc = null
  })
}

function handleLine(line: string): void {
  try {
    const event = JSON.parse(line) as { event?: string; fullscreen?: boolean; title?: string }
    if (event.event !== 'fg') return
    const info: ForegroundInfo = { fullscreen: Boolean(event.fullscreen), title: String(event.title ?? '') }
    for (const cb of listeners) cb(info)
  } catch {
    /* ignore */
  }
}

export function stopForegroundWatcher(): void {
  if (!proc) return
  try {
    proc.stdin.write('quit\n')
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    if (proc) proc.kill()
  }, 400)
  proc = null
}
