import type { LimitState, SettingsBundle } from '../../shared/api'
import fallbackSvg from './deepe.svg?raw'

declare global {
  interface Window {
    DeepeMascot?: new (el: HTMLElement, options: Record<string, unknown>) => DeepeMascotInstance
  }
}

interface DeepeMascotInstance {
  ready: Promise<void>
  play(name: string): void
  effect(name: string): void
  blink(): void
  lookAt(x: number | null, y?: number): void
  dragStart(): void
  dragMove(dx: number): void
  dragEnd(): void
  pause(): void
  resume(): void
  destroy(): void
}

const root = document.getElementById('deepe') as HTMLDivElement
const mascotEl = document.getElementById('mascot') as HTMLDivElement
const fallbackEl = document.getElementById('fallback') as HTMLDivElement

let values: Record<string, string | number | boolean> = {}
let mascot: DeepeMascotInstance | null = null
let currentMode = 'idle'
let lastPoke = 0
let lastInput = Date.now()

function flag(key: string, fallback: boolean): boolean {
  const v = values[key]
  return typeof v === 'boolean' ? v : fallback
}

function hasWebGL2(): boolean {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl2'))
  } catch {
    return false
  }
}

/* ------------------------------ запасной вариант ------------------------------ */

function initFallback(): void {
  fallbackEl.innerHTML = fallbackSvg
  const svg = fallbackEl.querySelector('svg')
  if (svg) {
    svg.removeAttribute('width')
    svg.removeAttribute('height')
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  }
  fallbackEl.hidden = false
  mascotEl.hidden = true
  console.warn('[chibi] WebGL2 недоступен — показываю статичный арт')
}

/* ------------------------------ состояния ------------------------------ */

const STATE_MAP: Record<string, string> = {
  awake: 'idle',
  sleep: 'sleep',
  wake: 'waking',
  working: 'thinking',
  thinking: 'thinking',
  reading: 'read',
  read: 'read',
  typing: 'type',
  type: 'type',
  searching: 'search',
  search: 'search',
  screen: 'look-screen',
  'look-screen': 'look-screen',
  pilot: 'pilot',
  permission: 'permission',
  success: 'happy',
  happy: 'happy',
  error: 'sad',
  sad: 'sad',
  listening: 'listening',
  attentive: 'attentive',
  'low-limit': 'low-limit',
  'tab-pressed': 'tab-pressed',
  relieved: 'relieved',
  dragged: 'dragged',
  greet: 'greet',
  wave: 'wave',
  celebrate: 'celebrate',
  surprised: 'surprised'
}

function play(name: string): void {
  const state = STATE_MAP[name] ?? name
  currentMode = state
  if (!mascot) return
  try {
    mascot.play(state)
  } catch (err) {
    console.warn('[chibi] cannot play', state, err)
  }
}

function applyEffectFor(state: string): void {
  if (!mascot) return
  if (state === 'success' || state === 'happy' || state === 'celebrate') mascot.effect('sparkles')
  else if (state === 'error' || state === 'sad') mascot.effect('sweat')
  else if (state === 'permission') mascot.effect('exclamation')
  else if (state === 'tab-pressed') mascot.effect('exclamation')
}

/* ------------------------------ настройки ------------------------------ */

function apply(bundle: SettingsBundle): void {
  values = bundle.values
  root.style.setProperty('--accent', String(values['character.accentColor'] ?? '#8FB8FF'))
  root.style.opacity = String(typeof values['character.opacity'] === 'number' ? values['character.opacity'] : 1)
}

void window.deepe.getSettings().then(apply)
window.deepe.onSettings(apply)

/* ------------------------------ инициализация ------------------------------ */

async function init(): Promise<void> {
  if (!hasWebGL2() || !window.DeepeMascot) {
    initFallback()
    return
  }
  try {
    mascot = new window.DeepeMascot(mascotEl, {
      base: window.location.protocol === 'file:' ? 'deepe://mascot/' : '../mascot/',
      padding: [10, 16, 4, 16],
      lookAtPointer: false,
      autoIdle: true,
      shadow: false,
      maxTextures: 12
    })
    await mascot.ready
    ;(window as unknown as { __deepeMascot?: DeepeMascotInstance }).__deepeMascot = mascot
    play(currentMode === 'idle' ? 'idle' : currentMode)
  } catch (err) {
    console.error('[chibi] mascot init failed', err)
    initFallback()
  }
}

void init()

/* ------------------------------ режимы ------------------------------ */

void window.deepe.getStatus().then((status) => {
  if (status.presence !== 'awake') {
    currentMode = 'sleep'
    play('sleep')
  }
})

window.deepe.onMode((mode) => {
  if (mode === 'awake') {
    play('idle')
    return
  }
  applyEffectFor(mode)
  play(mode)
})

/* ------------------------------ взгляд ------------------------------ */

window.deepe.onCursor(({ dx, dy }) => {
  if (!mascot) return
  if (!flag('character.followCursor', true) || currentMode === 'sleep') {
    mascot.lookAt(null)
    return
  }
  const w = window.innerWidth
  const h = window.innerHeight
  mascot.lookAt(w / 2 + dx, h * 0.42 + dy)
})

/* ------------------------------ жесты мыши ------------------------------ */

window.deepe.onHover((over) => {
  root.classList.toggle('hover', over)
})

let down: { sx: number; sy: number; t: number; dragging: boolean } | null = null

mascotEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  down = { sx: e.screenX, sy: e.screenY, t: Date.now(), dragging: false }
  window.deepe.dragStart(e.clientX, e.clientY)
  try {
    mascot?.dragStart()
  } catch {
    /* ignore */
  }
})

mascotEl.addEventListener('pointermove', (e) => {
  if (!down) return
  const dist = Math.hypot(e.screenX - down.sx, e.screenY - down.sy)
  if (!down.dragging && dist > 6) {
    down.dragging = true
    root.classList.add('dragging')
  }
})

window.deepe.onDragDelta((dx) => {
  if (!mascot) return
  // инерция: рука уходит влево — тело отстаёт вправо (и наоборот)
  const strength = Math.max(-16, Math.min(16, dx))
  try {
    mascot.dragMove(-strength)
  } catch {
    /* ignore */
  }
})

mascotEl.addEventListener('pointerup', (e) => {
  if (!down) return
  const { sx, sy, t, dragging } = down
  const dist = Math.hypot(e.screenX - sx, e.screenY - sy)
  const quick = Date.now() - t < 600
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
  try {
    mascot?.dragEnd()
  } catch {
    /* ignore */
  }
  if (!dragging && dist < 10 && quick) {
    const now = Date.now()
    if (now - lastPoke > 400) {
      lastPoke = now
      play('greet')
      mascot?.effect('sparkles')
      window.setTimeout(() => play('idle'), 1400)
    }
    window.deepe.chibiClick()
  }
})

mascotEl.addEventListener('pointercancel', () => {
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
  try {
    mascot?.dragEnd()
  } catch {
    /* ignore */
  }
})

document.addEventListener('mousemove', () => {
  if (Date.now() - lastInput > 2500) {
    lastInput = Date.now()
    window.deepe.activity()
  }
})

/* ------------------------------ лимиты ------------------------------ */

const gauge = document.getElementById('gauge') as HTMLDivElement
const gaugeFill = document.getElementById('gauge-fill') as HTMLDivElement
const gaugeLabel = document.getElementById('gauge-label') as HTMLDivElement

function applyLimits(state: LimitState): void {
  if (!state.enabled || state.percent === null) {
    gauge.hidden = true
    return
  }
  gauge.hidden = false
  const percent = Math.round(state.percent)
  const color = percent < 10 ? '#f87171' : percent < 30 ? '#fbbf24' : '#8fb8ff'
  root.style.setProperty('--gauge-color', color)
  gaugeFill.style.width = `${Math.max(0, Math.min(100, percent))}%`
  gaugeLabel.textContent = `${percent}%`
  gauge.title =
    state.window === 'day' ? `Остаток дневного лимита: ${percent}%` : `Остаток недельного лимита: ${percent}%`

  if (percent < 10 && currentMode !== 'sleep' && currentMode !== 'low-limit') {
    play('low-limit')
    mascot?.effect('sweat')
  }
}

void window.deepe.limitsState().then(applyLimits)
window.deepe.onLimits(applyLimits)
