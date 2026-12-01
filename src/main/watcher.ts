import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { helperAvailable, helperPath } from './input'

export interface ForegroundInfo {
  fullscreen: boolean
  title: string
  /** рамка окна в физических пикселях экрана; нет у старого helper */
  rect?: { x: number; y: number; width: number; height: number }
  /** окно развёрнуто на весь экран (IsZoomed) */
  maximized?: boolean
  /** активно окно самой Дипи */
  own?: boolean
}

type Listener = (info: ForegroundInfo) => void

let proc: ChildProcessWithoutNullStreams | null = null
let buffer = ''
let last: ForegroundInfo | null = null
let stopping = false
let restarts = 0
const listeners: Listener[] = []

export function onForeground(cb: Listener): void {
  listeners.push(cb)
}

/** Последнее известное активное окно (заголовок нужен для снимка «активное окно»). */
export function lastForeground(): ForegroundInfo | null {
  return last
}

export function startForegroundWatcher(): void {
  if (proc) return
  stopping = false
  if (!helperAvailable()) {
    console.error('[watcher] helper unavailable:', helperPath())
    return
  }
  let child: ChildProcessWithoutNullStreams
  try {
    // --owner: helper помечает окна самой Дипи (own), их «Не мешать работе» не обходит
    child = spawn(helperPath(), ['--watch', '--owner', String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (err) {
    console.error('[watcher] cannot spawn', err)
    return
  }
  proc = child
  buffer = ''
  child.on('error', (err) => {
    console.error('[watcher] helper error', err)
    if (proc === child) proc = null
  })
  child.stdin.on('error', () => undefined)
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) handleLine(line)
      index = buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (chunk: Buffer) => console.error('[watcher]', chunk.toString('utf8').trim()))
  child.on('exit', () => {
    if (proc === child) proc = null
    // упал сам — перезапускаем пару раз, чтобы автопрятание не пропадало молча
    if (!stopping && restarts < 3) {
      restarts += 1
      setTimeout(startForegroundWatcher, 3000)
    }
  })
}

function handleLine(line: string): void {
  try {
    const event = JSON.parse(line) as { event?: string; fullscreen?: boolean; title?: string; x?: number; y?: number; w?: number; h?: number; max?: boolean; own?: boolean }
    if (event.event !== 'fg') return
    const info: ForegroundInfo = { fullscreen: Boolean(event.fullscreen), title: String(event.title ?? '') }
    if ([event.x, event.y, event.w, event.h].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      info.rect = { x: event.x!, y: event.y!, width: event.w!, height: event.h! }
      info.maximized = Boolean(event.max)
      info.own = Boolean(event.own)
    }
    last = info
    for (const cb of listeners) cb(info)
  } catch {
    /* ignore */
  }
}

export function stopForegroundWatcher(): void {
  stopping = true
  const child = proc
  if (!child) return
  try {
    child.stdin.write('quit\n')
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
  }, 400)
  proc = null
}
