import type { LimitState, SettingsBundle, ShowcaseItem } from '../../shared/api'
import fallbackSvg from './deepe.svg?raw'

interface DeepeMascotClass {
  new (el: HTMLElement, options: Record<string, unknown>): DeepeMascotInstance
  STATES?: Record<string, { loop?: boolean; dur?: number }>
}

declare global {
  interface Window {
    DeepeMascot?: DeepeMascotClass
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
  // внутреннее состояние плеера: нужно, чтобы фоновые режимы не обрывали реакции
  state: string
  persist: string
  stateDef?: { loop?: boolean }
  speed: number
  o: Record<string, unknown>
}

const root = document.getElementById('deepe') as HTMLDivElement
const mascotEl = document.getElementById('mascot') as HTMLDivElement
const fallbackEl = document.getElementById('fallback') as HTMLDivElement

let values: Record<string, string | number | boolean> = {}
let mascot: DeepeMascotInstance | null = null
/** фоновое состояние (имя позы плеера): idle, sleep, thinking, read, … */
let base = 'idle'
let hovered = false
let lowLimit = false
let lastPoke = 0
let lastInput = Date.now()

function flag(key: string, fallback: boolean): boolean {
  const v = values[key]
  return typeof v === 'boolean' ? v : fallback
}

function num(key: string, fallback: number): number {
  const v = Number(values[key])
  return Number.isFinite(v) ? v : fallback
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

/** Режимы из main → фоновые позы плеера (зацикленные). */
const BASE_MAP: Record<string, string> = {
  awake: 'idle',
  idle: 'idle',
  sleep: 'sleep',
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
  listening: 'listening',
  attentive: 'attentive',
  'low-limit': 'low-limit'
}

/**
 * Режимы из main → короткие реакции; после них плеер сам возвращается в фоновую позу.
 * Эмоции ответа (happy, cry, scared…) приходят сюда же: их выбирает модель тегом [[mood:X]].
 */
const REACTION_MAP: Record<string, string> = {
  success: 'happy',
  happy: 'happy',
  laugh: 'laugh',
  love: 'love',
  error: 'sad',
  sad: 'sad',
  cry: 'cry',
  scared: 'scared',
  angry: 'angry',
  confused: 'confused',
  yawn: 'yawn',
  wake: 'waking',
  greet: 'greet',
  wave: 'wave',
  celebrate: 'celebrate',
  surprised: 'surprised',
  'tab-pressed': 'tab-pressed',
  relieved: 'relieved'
}

/** Эти фоновые состояния важнее любой реакции и включаются сразу. */
const URGENT = new Set(['permission', 'sleep', 'pilot', 'dragged'])

/* ------------------------------ показ анимаций из чата ------------------------------ */

let showcasing = false
let showcaseQueue: ShowcaseItem[] = []
let showcaseTimer = 0

function stopShowcase(): void {
  window.clearTimeout(showcaseTimer)
  showcaseQueue = []
  showcasing = false
}

/** Проиграть одну анимацию из очереди. Возвращает время до следующей, мс. */
function playShowcaseItem(item: ShowcaseItem): number {
  if (!mascot) return 0
  // по прямой просьбе показываем всё, даже при низкой интенсивности эмоций
  const calm = mascot.o.calm
  mascot.o.calm = false
  try {
    if (item.kind === 'effect') {
      mascot.effect(item.name)
    } else {
      const def = window.DeepeMascot?.STATES?.[item.name]
      if (def && !def.loop) mascot.persist = effectiveBase()
      mascot.play(item.name)
      if (def && !def.loop && def.dur) return def.dur + 250
    }
  } catch (err) {
    console.warn('[chibi] showcase failed', item.name, err)
  } finally {
    mascot.o.calm = calm
  }
  return item.ms
}

function nextShowcase(): void {
  const item = showcaseQueue.shift()
  if (!item || !mascot) {
    showcasing = false
    showBase()
    return
  }
  const ms = playShowcaseItem(item)
  // скорость анимаций в настройках растягивает и реакции плеера
  const speed = mascot.speed > 0 ? mascot.speed : 1
  showcaseTimer = window.setTimeout(nextShowcase, Math.max(200, ms / speed))
}

function startShowcase(items: ShowcaseItem[]): void {
  if (!mascot || items.length === 0) return
  stopShowcase()
  showcaseQueue = items.slice()
  showcasing = true
  nextShowcase()
}

function reactionPlaying(): boolean {
  return Boolean(mascot && mascot.stateDef && !mascot.stateDef.loop)
}

/** Поза, которую надо показывать в покое с учётом наведения и низкого лимита. */
function effectiveBase(): string {
  if (base === 'idle') {
    if (lowLimit) return 'low-limit'
    if (hovered) return 'attentive'
  }
  return base
}

function showBase(): void {
  if (!mascot) return
  const target = effectiveBase()
  if (showcasing) {
    // идёт показ анимаций по просьбе: фон меняем только для срочных состояний
    if (!URGENT.has(target)) return
    stopShowcase()
  }
  try {
    if (reactionPlaying() && !URGENT.has(target)) {
      // реакция (радость, грусть, приветствие) доиграет и вернётся сюда сама
      mascot.persist = target
      return
    }
    if (mascot.state !== target) mascot.play(target)
  } catch (err) {
    console.warn('[chibi] cannot play', target, err)
  }
}

function setBase(state: string): void {
  base = state
  showBase()
}

function react(name: string): boolean {
  // во время показа анимаций реакции не перебивают очередь
  if (showcasing) return false
  const intensity = num('character.emotionIntensity', 80)
  // без эмоций: только фоновые позы
  if (intensity <= 0 && name !== 'waking') return false
  if (!mascot) return false
  try {
    mascot.persist = effectiveBase()
    mascot.play(name)
  } catch (err) {
    console.warn('[chibi] cannot play', name, err)
    return false
  }
  return true
}

/* ------------------------------ звук ------------------------------ */

function chime(): void {
  try {
    const ctx = new AudioContext()
    const now = ctx.currentTime
    ;[659.25, 987.77].forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      const start = now + i * 0.11
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.38)
      osc.connect(gain).connect(ctx.destination)
      osc.start(start)
      osc.stop(start + 0.42)
    })
    window.setTimeout(() => void ctx.close(), 1000)
  } catch (err) {
    console.warn('[chibi] sound failed', err)
  }
}

/* ------------------------------ настройки ------------------------------ */

function applyMascotOptions(): void {
  if (!mascot) return
  mascot.speed = Math.min(2, Math.max(0.5, num('character.breathSpeed', 1)))
  mascot.o.shadow = flag('character.shadow', false)
  mascot.o.blinkMin = num('character.blinkMin', 2.4)
  mascot.o.blinkMax = num('character.blinkMax', 7)
  mascot.o.calm = num('character.emotionIntensity', 80) < 30
}

function apply(bundle: SettingsBundle): void {
  values = bundle.values
  root.style.setProperty('--accent', String(values['character.accentColor'] ?? '#8FB8FF'))
  root.style.opacity = String(typeof values['character.opacity'] === 'number' ? values['character.opacity'] : 1)
  applyMascotOptions()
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
    const player = new window.DeepeMascot(mascotEl, {
      base: window.location.protocol === 'file:' ? 'deepe://mascot/' : '../mascot/',
      padding: [10, 16, 4, 16],
      lookAtPointer: false,
      autoIdle: true,
      shadow: false,
      maxTextures: 12
    })
    await player.ready
    // до загрузки рига реакции не запускаем: иначе загрузка перетирает позу, а эффекты уже летят
    mascot = player
    ;(window as unknown as { __deepeMascot?: DeepeMascotInstance }).__deepeMascot = mascot
    applyMascotOptions()
    showBase()
  } catch (err) {
    console.error('[chibi] mascot init failed', err)
    mascot = null
    initFallback()
  }
}

void init()

/* ------------------------------ режимы ------------------------------ */

void window.deepe.getStatus().then((status) => {
  if (status.presence !== 'awake') setBase('sleep')
  else if (status.pilot) setBase('pilot')
  else if (status.busy) setBase('thinking')
})

window.deepe.onMode((mode) => {
  if (mode === 'done') {
    // задача закончена: звук (если включён) и спокойная поза; эмоцию уже показал тег ответа
    if (flag('ui.sound', false)) chime()
    setBase('idle')
    return
  }
  if (mode === 'wake') {
    base = 'idle'
    if (showcasing) return
    if (mascot) mascot.persist = 'idle'
    if (!react('waking')) showBase()
    return
  }
  const reaction = REACTION_MAP[mode]
  if (reaction) {
    react(reaction)
    return
  }
  setBase(BASE_MAP[mode] ?? mode)
})

window.deepe.onShowcase((items) => startShowcase(items))

/* ------------------------------ взгляд ------------------------------ */

window.deepe.onCursor(({ dx, dy }) => {
  if (!mascot) return
  if (!flag('character.followCursor', true) || base === 'sleep') {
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
  if (hovered === over) return
  hovered = over
  if (base === 'idle' && !down) showBase()
})

let down: { sx: number; sy: number; t: number; dragging: boolean; id: number } | null = null

function finishPointer(e: PointerEvent | null): void {
  if (!down) return
  const { sx, sy, t, dragging } = down
  const dist = e ? Math.hypot(e.screenX - sx, e.screenY - sy) : 99
  const quick = Date.now() - t < 600
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
  try {
    mascot?.dragEnd()
    // после приземления — обратно в текущее фоновое состояние, а не всегда в покой
    if (mascot) mascot.persist = effectiveBase()
  } catch {
    /* ignore */
  }
  if (e && !dragging && dist < 10 && quick) {
    const now = Date.now()
    if (now - lastPoke > 400 && flag('character.reactToClicks', true)) {
      lastPoke = now
      react('greet')
    }
    window.deepe.chibiClick()
  }
}

mascotEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  // взяли мышкой: показ анимаций заканчивается, дальше обычное поведение
  if (showcasing) stopShowcase()
  down = { sx: e.screenX, sy: e.screenY, t: Date.now(), dragging: false, id: e.pointerId }
  try {
    // отпускание кнопки придёт сюда, даже если курсор соскочил с окна
    mascotEl.setPointerCapture(e.pointerId)
  } catch {
    /* ignore */
  }
  window.deepe.dragStart(e.clientX, e.clientY)
})

mascotEl.addEventListener('pointermove', (e) => {
  if (!down) return
  if (e.buttons === 0) {
    finishPointer(e)
    return
  }
  const dist = Math.hypot(e.screenX - down.sx, e.screenY - down.sy)
  if (!down.dragging && dist > 6) {
    down.dragging = true
    root.classList.add('dragging')
    try {
      mascot?.dragStart()
    } catch {
      /* ignore */
    }
  }
})

window.deepe.onDragDelta((dx) => {
  if (!mascot || !down?.dragging) return
  // инерция: рука уходит влево — тело отстаёт вправо (и наоборот)
  const strength = Math.max(-16, Math.min(16, dx))
  try {
    mascot.dragMove(-strength)
  } catch {
    /* ignore */
  }
})

mascotEl.addEventListener('pointerup', (e) => finishPointer(e))
mascotEl.addEventListener('pointercancel', () => finishPointer(null))
mascotEl.addEventListener('lostpointercapture', () => {
  if (down) finishPointer(null)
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
    if (lowLimit) {
      lowLimit = false
      showBase()
    }
    return
  }
  gauge.hidden = false
  const percent = Math.round(state.percent)
  const color = percent < 10 ? '#f87171' : percent < 30 ? '#fbbf24' : 'var(--accent, #8fb8ff)'
  root.style.setProperty('--gauge-color', color)
  gaugeFill.style.width = `${Math.max(0, Math.min(100, percent))}%`
  gaugeLabel.textContent = `${percent}%`
  const spent = state.window === 'day' ? state.spentToday : state.spentWeek
  const limit = state.window === 'day' ? state.dayLimit : state.weekLimit
  const label = state.window === 'day' ? 'дневного' : 'недельного'
  gauge.title = `Осталось ${percent}% ${label} лимита ($${spent.toFixed(4)} из $${(limit ?? 0).toFixed(2)})`

  const low = percent < 10
  if (low !== lowLimit) {
    lowLimit = low
    showBase()
  }
}

void window.deepe.limitsState().then(applyLimits)
window.deepe.onLimits(applyLimits)
