/**
 * Облик «Сфера» (Настройки → Персонаж → Облик): Дипи без модельки, светящийся шар с кольцами.
 *
 * OrbMascot выполняет те же команды, что плеер модельки (player.ts): позы, реакции, эффекты,
 * ходьба, перетаскивание, «тычки» и «Погружение». Окно персонажа (main.ts) работает с ним тем же
 * кодом, поэтому клик открывает диалог, файл на сфере вкладывается в чат, прогулки и меню те же.
 *
 * Рисует Canvas 2D без картинок: стеклянный шар, плазма внутри, четыре кольца и ядро-«глаз».
 * Поза задаёт яркость, цвет, скорость колец и рисунок поверх (сканер, радар, звуковая волна).
 * Эмоция меняет форму ядра (дуга «^» от радости, веко от злости и грусти) и добавляет эффекты.
 * Свечение собрано из широких полупрозрачных штрихов: shadowBlur на каждом кадре нагружает ЦП.
 */
import { orbCircle, roomFractions } from '../../shared/layout'
import type { MascotPlayer, MascotStateDef } from './player'

type RGB = readonly [number, number, number]

type Mode = 'idle' | 'think' | 'read' | 'type' | 'search' | 'screen' | 'pilot' | 'ask' | 'listen' | 'sleep' | 'low' | 'notes' | 'consult' | 'drag' | 'walk'
const MODES: Mode[] = ['idle', 'think', 'read', 'type', 'search', 'screen', 'pilot', 'ask', 'listen', 'sleep', 'low', 'notes', 'consult', 'drag', 'walk']

const TAU = Math.PI * 2
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const rnd = (a: number, b: number): number => a + Math.random() * (b - a)
function sstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
function easeOutBack(t: number): number {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2
}
/** Плавное приближение к цели: за 1/rate секунды проходит ~63% пути, не зависит от частоты кадров. */
function approach(x: number, target: number, rate: number, dt: number): number {
  return x + (target - x) * (1 - Math.exp(-rate * dt))
}
function noise(x: number, seed: number): number {
  return Math.sin(x * 1.7 + seed) * 0.5 + Math.sin(x * 2.9 + seed * 1.3) * 0.3 + Math.sin(x * 4.3 + seed * 2.1) * 0.2
}
/** Кратчайший поворот от угла a к углу b, радианы. */
function turn(a: number, b: number): number {
  return ((((b - a) % TAU) + TAU * 1.5) % TAU) - Math.PI
}

/* ------------------------------ цвет ------------------------------ */

const WHITE: RGB = [255, 255, 255]
const BLACK: RGB = [0, 0, 0]
const RED: RGB = [255, 84, 112]
const BLUE: RGB = [110, 150, 255]
const PINK: RGB = [255, 128, 204]
const CYAN: RGB = [150, 225, 255]
const AMBER: RGB = [255, 186, 90]
const GOLD: RGB = [255, 214, 150]
const ASH: RGB = [128, 118, 168]
const MINT: RGB = [126, 240, 196]
const TEAR: RGB = [158, 220, 255]
const BLUSH: RGB = [240, 196, 255]

function mix(a: RGB, b: RGB, k: number): RGB {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

function rgba(c: RGB, a: number): string {
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${clamp(a, 0, 1).toFixed(3)})`
}

function hexToRgb(hex: string): RGB | null {
  const s = hex.trim().replace(/^#/, '')
  const full = /^[0-9a-f]{3}$/i.test(s) ? s.replace(/./g, (ch) => ch + ch) : s
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgbToHsl(c: RGB): [number, number, number] {
  const r = c[0] / 255
  const g = c[1] / 255
  const b = c[2] / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const k = (n: number): number => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number): number => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))
  return [f(0), f(8), f(4)]
}

/** Цвета сферы: светлый (ядро, блики), основной, средний (кольца), глубокий (стекло) и соседний оттенок. */
interface Palette {
  light: RGB
  main: RGB
  mid: RGB
  deep: RGB
  alt: RGB
}

/** Палитра от акцентного цвета (character.accentColor): при стандартном #C4B5FD фиолетовая, как приложение. */
function paletteFor(accent: string): Palette {
  const base = hexToRgb(accent) ?? [196, 181, 253]
  const [h, s, l] = rgbToHsl(base)
  // серый акцент так и остаётся серым, цветной не бывает блёклым
  const sat = s < 0.08 ? s : Math.max(0.6, s)
  return {
    light: hslToRgb(h, sat, Math.max(0.91, l)),
    main: hslToRgb(h, sat, clamp(l, 0.7, 0.86)),
    mid: hslToRgb(h, Math.min(1, sat + 0.05), clamp(l * 0.72, 0.52, 0.64)),
    deep: hslToRgb(h, sat * 0.8, 0.1),
    alt: hslToRgb((h + 34) % 360, sat, 0.7)
  }
}

/** Палитра с оттенком эмоции: красный от злости, синий от грусти, розовый от любви. */
function tinted(p: Palette, c: RGB, k: number): Palette {
  if (k <= 0.001) return p
  return {
    light: mix(p.light, mix(c, WHITE, 0.6), k),
    main: mix(p.main, c, k),
    mid: mix(p.mid, mix(c, BLACK, 0.22), k),
    deep: mix(p.deep, mix(c, BLACK, 0.86), k),
    alt: mix(p.alt, c, k * 0.8)
  }
}

/* ------------------------------ состояния ------------------------------ */

/** Те же имена, что у плеера модельки: окно персонажа и показ анимаций из чата не различают плееры. */
const STATES: Record<string, MascotStateDef> = {
  idle: { loop: true },
  attentive: { loop: true },
  blink: { dur: 260 },
  'look-left': { dur: 1500 },
  'look-right': { dur: 1500 },
  'ear-twitch': { dur: 700 },
  'tail-up': { loop: true },
  'tail-low': { loop: true },
  happy: { dur: 1600 },
  laugh: { dur: 1900 },
  celebrate: { dur: 2300 },
  surprised: { dur: 1500 },
  thinking: { loop: true },
  sad: { dur: 2600 },
  error: { dur: 2200 },
  permission: { loop: true },
  sleep: { loop: true },
  waking: { dur: 2000, next: 'idle' },
  yawn: { dur: 1900 },
  dragged: { loop: true },
  listening: { loop: true },
  wave: { dur: 2400 },
  greet: { dur: 2200 },
  read: { loop: true },
  type: { loop: true },
  search: { loop: true },
  'look-screen': { loop: true },
  pilot: { loop: true },
  'tab-pressed': { dur: 1700 },
  relieved: { dur: 2400 },
  'low-limit': { loop: true },
  angry: { dur: 3600 },
  cry: { dur: 3800 },
  scared: { dur: 2400 },
  confused: { dur: 2600 },
  love: { dur: 2600 },
  'consult-left': { loop: true },
  'consult-right': { loop: true },
  notes: { loop: true },
  'walk-right': { loop: true, walk2: 'right' },
  'walk-left': { loop: true, walk2: 'left' },
  'run-right': { loop: true, walk2: 'right', run: true },
  'run-left': { loop: true, walk2: 'left', run: true }
}

/** Как выглядит сфера в состоянии. Все величины сфера подводит плавно, переходы без скачков. */
interface Look {
  /** яркость ядра, колец и свечения (1: обычная) */
  energy: number
  /** скорость колец (1: обычная) */
  spin: number
  /** рисунок поверх: сканер, радар, волна */
  mode?: Mode
  tint?: RGB
  tintK?: number
  /** размер ядра */
  core?: number
  /** насколько сфера опускается, px при радиусе 110 */
  sink?: number
  /** ядро дугой «^»: радость */
  joy?: number
  /** веко сверху (0: открыто, 1: закрыто) и его наклон, радианы */
  lid?: number
  tilt?: number
  /** период дыхания, с */
  br?: number
}

const IDLE: Look = { energy: 1, spin: 1 }
const SAD: Look = { energy: 0.62, spin: 0.45, tint: BLUE, tintK: 0.45, sink: 8, core: 0.9, lid: 0.4, tilt: -0.36, br: 4.6 }

const LOOKS: Record<string, Look> = {
  idle: IDLE,
  attentive: IDLE,
  'tail-up': { energy: 1.12, spin: 1.2, sink: -4 },
  'tail-low': { energy: 0.8, spin: 0.7, tint: BLUE, tintK: 0.18, sink: 4, lid: 0.28, tilt: -0.22 },
  thinking: { energy: 1.08, spin: 2.1, mode: 'think', lid: 0.2, tilt: 0.12 },
  read: { energy: 1.04, spin: 0.75, mode: 'read', core: 0.8 },
  type: { energy: 1.1, spin: 1.15, mode: 'type' },
  search: { energy: 1.1, spin: 1, mode: 'search' },
  'look-screen': { energy: 1.05, spin: 0.8, mode: 'screen', core: 0.85 },
  pilot: { energy: 1.25, spin: 1.5, mode: 'pilot', lid: 0.28 },
  permission: { energy: 1.12, spin: 0.85, mode: 'ask', tint: AMBER, tintK: 0.42 },
  listening: { energy: 1.06, spin: 0.9, mode: 'listen' },
  sleep: { energy: 0.34, spin: 0.16, mode: 'sleep', tint: ASH, tintK: 0.35, core: 0.8, sink: 6, br: 5.6 },
  'low-limit': { energy: 0.66, spin: 0.5, mode: 'low', tint: AMBER, tintK: 0.5, sink: 5, lid: 0.4, tilt: -0.24 },
  dragged: { energy: 1.1, spin: 1.7, mode: 'drag', core: 1.08 },
  'walk-right': { energy: 1.06, spin: 1.5, mode: 'walk' },
  'walk-left': { energy: 1.06, spin: 1.5, mode: 'walk' },
  'run-right': { energy: 1.12, spin: 2.3, mode: 'walk' },
  'run-left': { energy: 1.12, spin: 2.3, mode: 'walk' },
  'consult-left': { energy: 1.05, spin: 0.9, mode: 'consult' },
  'consult-right': { energy: 1.05, spin: 0.9, mode: 'consult' },
  notes: { energy: 1.05, spin: 1, mode: 'notes', core: 0.88, lid: 0.2 },
  happy: { energy: 1.35, spin: 2.2, tint: BLUSH, tintK: 0.25, joy: 1 },
  laugh: { energy: 1.35, spin: 2.6, tint: BLUSH, tintK: 0.25, joy: 1 },
  celebrate: { energy: 1.5, spin: 3, tint: GOLD, tintK: 0.3, joy: 1 },
  surprised: { energy: 1.3, spin: 1.8, core: 1.28 },
  'tab-pressed': { energy: 1.2, spin: 1.4, core: 0.78 },
  sad: SAD,
  error: SAD,
  cry: { energy: 0.58, spin: 0.4, tint: BLUE, tintK: 0.55, sink: 9, core: 0.9, lid: 0.44, tilt: -0.4, br: 1.4 },
  scared: { energy: 0.92, spin: 2.4, tint: CYAN, tintK: 0.4, core: 0.68 },
  angry: { energy: 1.3, spin: 2.8, tint: RED, tintK: 0.8, lid: 0.5, tilt: 0.42, br: 1.25 },
  confused: { energy: 0.95, spin: 0.7, lid: 0.26, tilt: 0.32 },
  love: { energy: 1.3, spin: 1.4, tint: PINK, tintK: 0.6, joy: 1 },
  relieved: { energy: 1.05, spin: 0.8, lid: 0.46, br: 4.4 },
  yawn: { energy: 0.75, spin: 0.5 },
  waking: { energy: 0.95, spin: 1.2 },
  greet: { energy: 1.25, spin: 1.6, joy: 0.85 },
  wave: { energy: 1.25, spin: 1.6, joy: 0.85 }
}

/** В спокойном режиме (низкая интенсивность эмоций) эмоциональных эффектов нет, как у модельки. */
const CALM_SKIP = new Set(['sparkles', 'sweat', 'hearts', 'tears'])
/** Позы, в которых ядро не моргает. */
const NO_BLINK = new Set(['sleep', 'surprised', 'scared', 'yawn', 'waking', 'tab-pressed'])

/** Скорость полёта в ширинах рамки персонажа в секунду: та же, что у ходьбы модельки (src/main/motion.ts). */
const GLIDE = { walk: 0.47, run: 0.83 }
/** Разгон и торможение полёта, с. */
const RAMP_S = 0.5
const BRAKE_S = 0.42
/** Сегменты пунктирного кольца. */
const DASHES = 40

/* ------------------------------ пружина ------------------------------ */

class Spring {
  v = 0
  target: number
  constructor(
    public x: number,
    private readonly k: number,
    private readonly d: number
  ) {
    this.target = x
  }

  step(dt: number): number {
    // шагами не длиннее 1/120 с: пружина устойчива и при низкой частоте кадров
    for (let left = dt; left > 0; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120)
      this.v += (this.k * (this.target - this.x) - this.d * this.v) * h
      this.x += this.v * h
    }
    return this.x
  }

  kick(v: number): void {
    this.v += v
  }
}

/* ------------------------------ эффекты ------------------------------ */

type FxKind = 'sparkle' | 'heart' | 'tear' | 'sweat' | 'bang' | 'quest' | 'z' | 'thought' | 'anger' | 'steam' | 'bubble' | 'check' | 'motion' | 'ripple' | 'mote' | 'blip'

interface Fx {
  kind: FxKind
  t0: number
  delay: number
  life: number
  /** положение и скорость в радиусах сферы от её центра */
  x: number
  y: number
  vx: number
  vy: number
  /** размер в радиусах сферы */
  s: number
  seed: number
  /** следует за сферой (подскок, покачивание); иначе стоит на месте в окне */
  follow: boolean
  tag?: string
  dying?: number
  dir?: number
  color?: RGB
}

/* ------------------------------ «Погружение» ------------------------------ */

/** Места спутников-помощников вокруг сферы, в радиусах сферы: до четырёх, остальные значком «+N». */
const SLOTS: ReadonlyArray<{ x: number; y: number; side: -1 | 1 }> = [
  { x: -1.24, y: -0.3, side: -1 },
  { x: 1.24, y: -0.3, side: 1 },
  { x: -1.14, y: 0.58, side: -1 },
  { x: 1.14, y: 0.58, side: 1 }
]

type HelperMode = 'in' | 'idle' | 'cheer' | 'out' | 'sink' | 'gone'

interface Helper {
  slot: number
  side: -1 | 1
  bx: number
  by: number
  ph: number
  mode: HelperMode
  mt: number
  outDur: number
  near: number
  invited: boolean
  talkT0: number | null
  talkDur: number
  failT0: number | null
  x: number
  y: number
  a: number
}

interface Immersion {
  helpers: Helper[]
  stage: string | null
  sideT: number
  sideHold: number
  lastSide: -1 | 1
  turnT: number
  lastTalk: { side: number; t: number } | null
  nextMote: number
  ending: { kind: string; t: number } | null
  extra: number
  vis: number
  qT: number
}

interface Tween {
  t: number
  dur: number
  fn: (u: number) => void
  done?: () => void
}

type TickFn = (dt: number, player: MascotPlayer) => void

/* ------------------------------ плеер ------------------------------ */

export class OrbMascot implements MascotPlayer {
  static readonly STATES = STATES

  readonly ready: Promise<void>
  walkRate = 1
  /** У модельки здесь кадры шага. Сфера летит сама: по rig.walk окно персонажа берёт её скорость (walkVelocity). */
  readonly rig = { walk: { glide: true } }
  zoom = 1
  state: string
  persist: string
  stateDef: MascotStateDef
  speed = 1
  maxFps = 0
  sleepFps = 0
  readonly o: Record<string, unknown>

  private readonly el: HTMLElement
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly ro: ResizeObserver | null
  private raf = 0
  private last = 0
  private time = 0
  private stateT = 0
  private stateDur = 0
  private events: Record<string, number> = {}

  // геометрия, CSS px
  private dpr = 1
  private W = 1
  private H = 1
  private cx = 0
  private cy = 0
  private R = 1
  private boxW = 1
  private ground = 0
  private accent = ''
  private pal: Palette = paletteFor('#C4B5FD')

  // плавные величины внешнего вида
  private energy = 0
  private spin = 1
  private tintC: RGB = WHITE
  private tintK = 0
  private core = 1
  private sink = 0
  private joy = 0
  private lid = 0
  private lidTilt = 0
  private brT = 3.8
  private brPh = 0
  private readonly mix = {} as Record<Mode, number>
  private readonly sp = {
    sx: new Spring(1, 260, 15),
    sy: new Spring(1, 260, 15),
    rot: new Spring(0, 40, 4.2),
    lx: new Spring(0, 60, 13),
    ly: new Spring(0, 60, 13),
    zoom: new Spring(1, 170, 26),
    spread: new Spring(1, 140, 9),
    yaw: new Spring(0, 50, 8),
    pitch: new Spring(0, 50, 8)
  }

  // кольца
  private aMain = 0.3
  private aDash = 0
  private aInner = 1.2
  private aTicks = 0
  private aComet = 0
  private aSweep = 0
  private aBracket = 0
  private wave = 0
  private readonly keys = new Float32Array(DASHES)
  private nextKey = 0
  private notesK = 0
  private readonly rows = new Float32Array(7)
  private scanPrev = 0

  // движение
  private hop = 0
  /** мелкое подпрыгивание от смеха, поверх подскоков */
  private jig = 0
  private trem = 0
  private boot = 0
  private beat = 0
  private stretch = 0
  private blinkAt = 1.2
  private blinkT = -1
  private dbl = false
  private nextIdle = 3.5
  private idleLook: [number, number] | null = null
  private idleLookUntil = 0
  private shimmer = -10
  private lookTarget: { x: number; y: number } | null = null
  private facing: -1 | 1 = 1
  private wk: { dir: -1 | 1; v: number; next: string | null } | null = null
  private drag: { vx: number } | null = null
  private annoy = 0
  private pokeT = 0
  private fx: Fx[] = []
  private tw: Tween[] = []
  private imm: Immersion | null = null

  constructor(el: HTMLElement, options: Record<string, unknown> = {}) {
    this.el = el
    this.o = { ...options }
    this.canvas = document.createElement('canvas')
    Object.assign(this.canvas.style, { width: '100%', height: '100%', display: 'block' })
    el.append(this.canvas)
    const ctx = this.canvas.getContext('2d')
    if (!ctx) throw new Error('OrbMascot: нет Canvas 2D')
    this.ctx = ctx
    const initial = String(options['initialState'] ?? 'idle')
    const def = STATES[initial]
    this.state = def && def.loop && !def.walk2 ? initial : 'idle'
    this.persist = this.state
    this.stateDef = STATES[this.state]
    const look = this.lookOf(this.state)
    for (const m of MODES) this.mix[m] = m === (look.mode ?? 'idle') ? 1 : 0
    // внешний вид сразу как у позы: при старте окна сфера только «включается» (boot)
    this.core = look.core ?? 1
    this.sink = look.sink ?? 0
    this.lid = look.lid ?? 0
    this.lidTilt = look.tilt ?? 0
    this.brT = look.br ?? 3.8
    if (look.tint) {
      this.tintC = look.tint
      this.tintK = look.tintK ?? 0
    }
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize()) : null
    this.ro?.observe(el)
    this.resize()
    this.onEnter(this.state)
    this.resume()
    this.render()
    this.ready = Promise.resolve()
  }

  /* ------------------------------ команды ------------------------------ */

  play(name: string, internal = false): void {
    if (name === 'walk' || name === 'run') name = `${name}-${this.facing < 0 ? 'left' : 'right'}`
    const def = STATES[name]
    if (!def) {
      console.warn('[orb] нет состояния', name)
      return
    }
    if (name === 'blink') {
      this.blink()
      return
    }
    const wk = this.wk
    if (wk && !internal) {
      if (def.walk2) {
        // полёт в ту же сторону: меняется только темп; в другую: разгон заново
        const dir: -1 | 1 = def.walk2 === 'left' ? -1 : 1
        if (dir !== wk.dir) wk.v = 0
        wk.dir = dir
        wk.next = null
        this.facing = dir
        this.state = name
        this.stateDef = def
        this.persist = name
        return
      }
      // остановка: сфера плавно тормозит, потом включает позу
      wk.next = name
      return
    }
    if (def.loop) this.persist = name
    this.state = name
    this.stateDef = def
    this.stateT = 0
    this.stateDur = def.dur ?? 0
    this.events = {}
    if (def.walk2) {
      this.facing = def.walk2 === 'left' ? -1 : 1
      this.wk = { dir: this.facing, v: 0, next: null }
    }
    this.onEnter(name)
  }

  /** «Тык»: первые вздрагивает, частые злят (angry); злость остывает за несколько секунд. */
  poke(): string {
    const t = this.time
    const th = Number(this.o['angerAfter']) || 4
    this.annoy = this.annoy * Math.exp(-(t - this.pokeT) / 3.5) + 1
    this.pokeT = t
    if (this.state === 'angry') {
      this.stateDur = Math.max(this.stateDur, (this.stateT + 2.2) * 1000)
      this.hopBy(0.1, 0.18, 0, true)
      this.spawn('steam', { count: 1 })
      for (const f of this.fx) if (f.tag === 'anger' && !f.dying) f.life = Math.max(f.life, t - f.t0 + this.stateDur / 1000 - this.stateT)
      return 'angry'
    }
    if (this.annoy >= th) {
      this.annoy = th * 0.5
      this.play('angry')
      return 'angry'
    }
    this.play('tab-pressed')
    return 'tab-pressed'
  }

  blink(): void {
    this.blinkT = 0
  }

  effect(name: string): void {
    if (this.o['calm'] === true && CALM_SKIP.has(name)) return
    this.spawn(name)
  }

  lookAt(x: number | null, y?: number): void {
    this.lookTarget = x === null ? null : { x, y: y ?? this.cy }
  }

  face(dir: number): void {
    this.facing = dir < 0 ? -1 : 1
    const d = this.stateDef
    if (d.walk2 && d.walk2 !== (this.facing < 0 ? 'left' : 'right')) this.play(d.run ? 'run' : 'walk')
  }

  dragStart(): void {
    this.wk = null
    this.drag = { vx: 0 }
    this.play('dragged')
  }

  dragMove(dx: number): void {
    if (!this.drag) return
    this.drag.vx = lerp(this.drag.vx, dx, 0.5)
    this.sp.rot.kick(-dx * 0.016)
    this.sp.yaw.kick(-dx * 0.05)
  }

  dragEnd(): void {
    if (!this.drag) return
    this.drag = null
    this.persist = this.stagePoseOf() ?? 'idle'
    this.play('surprised')
    this.land(1)
  }

  walkVelocity(): number {
    return this.wk ? this.wk.dir * this.wk.v : 0
  }

  brakeDistance(): number {
    if (!this.wk) return 0
    return (this.wk.v * this.wk.v) / (2 * (this.glideMax() / BRAKE_S))
  }

  /** Сфера встаёт в любой точке: «шаг» в 1 px. */
  stepLength(): number {
    return this.wk ? 1 : 0
  }

  stopWalk(): void {
    this.wk = null
  }

  pause(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  resume(): void {
    if (this.raf) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  destroy(): void {
    this.pause()
    this.ro?.disconnect()
    this.canvas.remove()
  }

  /* ------------------------------ «Погружение» ------------------------------ */

  get immersed(): boolean {
    return Boolean(this.imm && !this.imm.ending)
  }

  get stagePose(): string | null {
    return this.stagePoseOf()
  }

  immerse(o: { helpers: number; stage?: string }): void {
    const n = Math.max(1, Math.floor(o.helpers) || 2)
    if (!this.imm || this.imm.ending) {
      this.imm = { helpers: [], stage: null, sideT: 0, sideHold: 4, lastSide: -1, turnT: -9, lastTalk: null, nextMote: 0.2, ending: null, extra: 0, vis: 0, qT: -99 }
      this.spawn('burst', { count: 14 })
      this.spawn('ripple')
      this.sp.spread.kick(0.8)
    }
    this.setHelpers(n)
    if (o.stage) this.immerseStage(o.stage)
  }

  /**
   * Этап работы: prepare и consult (сфера слушает спутников то слева, то справа), review и answer
   * (кольцо отмечает пункты), think (думает), wait (ждёт ответа пользователя, иногда «?»).
   */
  immerseStage(stage: string, o: { helpers?: number[] } = {}): void {
    const I = this.imm
    if (!I || I.ending) return
    I.stage = stage
    I.sideT = 0
    const invited = new Set(stage === 'consult' ? (o.helpers ?? []).map((i) => this.slotOf(i)) : [])
    for (const h of I.helpers) h.invited = invited.has(h.slot)
    if (stage === 'prepare' || stage === 'consult') {
      const first = I.helpers.find((h) => h.invited)
      this.turnTo(first ? first.side : I.lastSide || this.pickSide(), true)
    } else if (stage === 'review' || stage === 'answer') this.immShow('notes')
    else if (stage === 'think') this.immShow('thinking')
    else if (stage === 'wait') {
      I.qT = this.time - 99
      this.immShow('attentive')
    }
  }

  helperTalk(slot: number, o: { ms?: number; check?: boolean } = {}): void {
    const I = this.imm
    if (!I || I.ending) return
    const h = I.helpers.find((x) => x.slot === this.slotOf(slot))
    if (!h || h.mode === 'out') return
    h.talkT0 = this.time
    h.talkDur = (o.ms ?? 1600) / 1000
    I.lastTalk = { side: h.side, t: this.time }
    const listening = this.state === 'consult-left' || this.state === 'consult-right' || I.stage === 'prepare' || I.stage === 'consult'
    if (listening && this.time - I.turnT > 0.7) this.turnTo(h.side, false)
    if (o.check) this.later(0.38, () => this.imm === I && this.spawn('check'))
  }

  helperFail(slot: number): void {
    const I = this.imm
    if (!I || I.ending) return
    const h = I.helpers.find((x) => x.slot === this.slotOf(slot))
    if (!h) return
    h.failT0 = this.time
    h.talkT0 = null
    this.push({ kind: 'sweat', x: h.x - h.side * 0.12, y: h.y - 0.22, s: 0.08, life: 1.5, follow: false })
  }

  /** Выход из «Погружения»: done (ответ готов, спутники ликуют), fail (тонут), stop (улетают). */
  immerseEnd(kind: string): void {
    const I = this.imm
    if (!I || I.ending) return
    I.ending = { kind, t: this.time }
    this.persist = 'idle'
    I.helpers.forEach((h, i) => {
      h.mt = -i * 0.1
      h.mode = kind === 'done' ? 'cheer' : kind === 'fail' ? 'sink' : 'out'
      h.outDur = 0.55
    })
    const held = Boolean(this.drag) || Boolean(this.stateDef.walk2)
    if (kind === 'done') {
      if (!held) this.play('happy')
      this.spawn('burst', { count: 18 })
    } else if (kind === 'fail') {
      if (!held) this.play('sad')
    } else if (!held && this.stateDef.loop) this.play('idle')
  }

  /* ------------------------------ внутреннее ------------------------------ */

  private lookOf(state: string): Look {
    return LOOKS[state] ?? IDLE
  }

  private glideMax(): number {
    const run = Boolean(this.stateDef.run)
    return (run ? GLIDE.run : GLIDE.walk) * this.boxW * Math.max(0.25, this.walkRate || 1)
  }

  private resize(): void {
    const rect = this.el.getBoundingClientRect()
    const w = Math.max(1, rect.width || this.el.clientWidth || 1)
    const h = Math.max(1, rect.height || this.el.clientHeight || 1)
    this.dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
    this.canvas.width = Math.round(w * this.dpr)
    this.canvas.height = Math.round(h * this.dpr)
    this.W = w
    this.H = h
    const room = roomFractions()
    const box = { x: w * room.side, y: h * room.top, width: w * (1 - 2 * room.side), height: h * (1 - room.top - room.bottom) }
    const c = orbCircle(box)
    this.cx = c.x
    this.cy = c.y
    this.R = Math.max(8, c.r)
    this.boxW = box.width
    this.ground = box.y + box.height
    if (!this.raf) this.render()
  }

  private frame = (now: number): void => {
    // следующий кадр заказывается первым: pause() из onTick его отменяет
    this.raf = requestAnimationFrame(this.frame)
    const fps = this.state === 'sleep' && this.sleepFps > 0 ? this.sleepFps : this.maxFps
    if (fps > 0 && now - this.last < 750 / fps) return
    const real = Math.min(0.05, Math.max(0, (now - this.last) / 1000))
    this.last = now
    const dt = real * (this.speed > 0 ? this.speed : 1)
    this.step(dt, real)
    this.render()
    const tick = this.o['onTick']
    if (typeof tick === 'function') {
      try {
        ;(tick as TickFn)(dt, this)
      } catch (err) {
        console.error(err)
      }
    }
  }

  private later(sec: number, fn: () => void): void {
    this.tw.push({ t: 0, dur: sec, fn: () => undefined, done: fn })
  }

  /** Подскок на h радиусов за dur секунд; sharp: резче, как топот. */
  private hopBy(h: number, dur: number, delay = 0, sharp = false): void {
    let launched = false
    let landed = false
    this.tw.push({
      t: 0,
      dur: delay + dur,
      fn: (u) => {
        const t = u * (delay + dur) - delay
        if (t < 0) return
        const k = t / dur
        if (!launched) {
          launched = true
          this.sp.sy.kick(sharp ? 1.6 : 1.2)
          this.sp.sx.kick(sharp ? -1 : -0.8)
        }
        this.hop = -h * this.R * 4 * k * (1 - k)
        if (k > 0.97 && !landed) {
          landed = true
          this.land(h * 3.5)
        }
      },
      done: () => {
        this.hop = 0
      }
    })
  }

  private land(power: number): void {
    this.sp.sy.kick(-1.4 * power)
    this.sp.sx.kick(1.0 * power)
  }

  /** Одноразовые события при входе в состояние: подскоки, эффекты, толчки колец. */
  private onEnter(name: string): void {
    this.fadeFx('anger')
    this.fadeFx('thought')
    if (name !== 'sleep') this.fadeFx('zzz')
    const sp = this.sp
    switch (name) {
      case 'happy':
        this.hopBy(0.2, 0.42, 0.05)
        this.hopBy(0.11, 0.34, 0.55)
        this.effect('sparkles')
        this.spawn('ripple')
        break
      case 'laugh':
        this.hopBy(0.13, 0.36, 0.05)
        this.effect('sparkles')
        break
      case 'celebrate':
        this.hopBy(0.28, 0.5, 0.06)
        this.hopBy(0.2, 0.46, 0.72)
        this.hopBy(0.1, 0.36, 1.35)
        this.spawn('sparkles', { count: 9 })
        this.spawn('ripple')
        this.later(0.72, () => this.state === 'celebrate' && this.spawn('ripple'))
        sp.spread.kick(1.2)
        break
      case 'surprised':
        this.hopBy(0.22, 0.36, 0, true)
        this.spawn('exclamation')
        sp.spread.kick(2.2)
        break
      case 'tab-pressed':
        this.spawn('exclamation', { life: 1.1 })
        this.later(0.45, () => this.state === 'tab-pressed' && this.effect('sweat'))
        sp.sx.kick(1.4)
        sp.sy.kick(-1.4)
        break
      case 'sad':
      case 'error':
        this.effect('sweat')
        break
      case 'permission':
        this.spawn('exclamation', { life: 1.2 })
        break
      case 'ear-twitch':
        this.aInner += 0.5
        sp.spread.kick(0.7)
        break
      case 'waking':
        // кольца раскрываются от ядра, яркость поднимается со сна
        sp.spread.x = 0.72
        sp.spread.v = 0
        this.effect('sparkles')
        break
      case 'low-limit':
        this.effect('sweat')
        break
      case 'cry':
        this.effect('tears')
        break
      case 'scared':
        this.hopBy(0.14, 0.26, 0, true)
        this.spawn('exclamation', { life: 1 })
        this.later(0.38, () => this.state === 'scared' && this.effect('sweat'))
        sp.spread.kick(-1.2)
        break
      case 'angry': {
        const life = Math.max(1.2, (this.stateDur || 3600) / 1000 - 0.25)
        this.hopBy(0.1, 0.2, 0.09, true)
        this.later(0.11, () => this.state === 'angry' && this.spawn('anger', { life }))
        break
      }
      case 'confused':
        this.spawn('question')
        sp.rot.kick(-0.6)
        break
      case 'love':
        this.hopBy(0.12, 0.38, 0.05)
        this.effect('hearts')
        break
      case 'greet':
      case 'wave':
        sp.spread.kick(0.6)
        break
      case 'relieved':
        sp.sx.kick(0.9)
        sp.sy.kick(0.9)
        break
      case 'idle':
      case 'attentive':
        this.nextIdle = this.stateT + rnd(2.5, 5)
        break
    }
  }

  private step(dt: number, real: number): void {
    this.time += dt
    this.stateT += dt
    const t = this.time
    // реакция доиграла: обратно в фоновую позу (waking → idle, если фоном покой или сон)
    if (!this.stateDef.loop && this.stateDur && this.stateT * 1000 >= this.stateDur) {
      const st = this.state
      const def = this.stateDef
      const nx = def.next && (this.persist === 'idle' || this.persist === 'sleep') ? def.next : this.persist
      this.play(nx === st ? 'idle' : nx, true)
    }
    for (const w of this.tw) {
      w.t += dt
      w.fn(clamp(w.t / w.dur, 0, 1))
    }
    const finished = this.tw.filter((w) => w.t >= w.dur)
    if (finished.length) {
      this.tw = this.tw.filter((w) => w.t < w.dur)
      for (const w of finished) w.done?.()
    }
    this.stepWalk(real)

    const st = this.state
    const s = this.stateT
    const look = this.lookOf(st)
    const bootK = sstep(this.boot, this.boot + 0.9, t)
    this.energy = approach(this.energy, look.energy * (0.25 + 0.75 * bootK), 5, dt)
    this.spin = approach(this.spin, look.spin, 3, dt)
    if (look.tint) {
      this.tintC = mix(this.tintC, look.tint, 1 - Math.exp(-8 * dt))
      this.tintK = approach(this.tintK, look.tintK ?? 0, 5, dt)
    } else this.tintK = approach(this.tintK, 0, 4, dt)
    this.core = approach(this.core, look.core ?? 1, 8, dt)
    this.sink = approach(this.sink, look.sink ?? 0, 4, dt)
    this.joy = approach(this.joy, look.joy ?? 0, 10, dt)
    this.lid = approach(this.lid, look.lid ?? 0, 9, dt)
    this.lidTilt = approach(this.lidTilt, look.tilt ?? 0, 9, dt)
    this.brT = approach(this.brT, look.br ?? 3.8, 2, dt)
    this.brPh += (dt / this.brT) * TAU
    const mode = look.mode ?? 'idle'
    for (const m of MODES) this.mix[m] = approach(this.mix[m], m === mode ? 1 : 0, 7, dt)

    // кольца: в консультации дуги поворачиваются к спутнику, в остальном крутятся
    const spin = this.spin
    if (st === 'consult-left' || st === 'consult-right') {
      const side = st === 'consult-left' ? Math.PI : 0
      this.aMain += turn(this.aMain, side - Math.PI * 0.41) * (1 - Math.exp(-4 * dt))
    } else this.aMain += 0.34 * spin * dt
    this.aDash -= 0.17 * spin * dt
    this.aInner += 0.85 * spin * dt
    this.aTicks += 0.035 * spin * dt
    this.aComet += 0.55 * spin * dt
    this.aSweep += 2.3 * dt
    this.aBracket += 1.6 * dt

    // поведение по состояниям
    this.wave = 0
    this.jig = 0
    this.trem = approach(this.trem, 0, 6, dt)
    this.beat = 0
    this.stretch = 0
    switch (st) {
      case 'idle':
      case 'attentive':
      case 'tail-up':
      case 'tail-low':
        this.idleBrain()
        break
      case 'sleep':
        if (!this.events['z'] || t - this.events['z'] > 2.4) {
          this.events['z'] = t
          this.spawn('zzz')
        }
        break
      case 'wave':
      case 'greet': {
        const f = st === 'wave' ? 2.1 : 1.9
        const end = st === 'wave' ? 2.0 : 1.8
        this.wave = Math.sin(s * TAU * f) * 0.42 * sstep(0, 0.25, s) * (1 - sstep(end, end + 0.35, s))
        const swing = Math.floor(s * f + 0.25)
        if (swing !== this.events['w'] && s < end) {
          this.events['w'] = swing
          this.push({ kind: 'motion', x: 0.98, y: -0.42, s: 0.3, life: 0.55, dir: swing % 2 ? 1 : -1 })
        }
        break
      }
      case 'laugh':
        this.jig = -Math.abs(Math.sin(s * TAU * 2.1)) * 0.05 * this.R * (1 - sstep(1.2, 1.8, s))
        break
      case 'angry': {
        this.trem = Math.max(this.trem, 1.4 * (1 - sstep(2.6, 3.4, s)))
        const beat = Math.floor(s / 0.9)
        if (beat !== this.events['steam'] && s < 2.8) {
          this.events['steam'] = beat
          this.spawn('steam')
          this.aMain += 0.35
          this.sp.spread.kick(0.5)
        }
        break
      }
      case 'scared':
        this.trem = Math.max(this.trem, 1.3 * (1 - sstep(0.8, 2.2, s)))
        break
      case 'cry': {
        const drop = Math.floor(s / 0.62)
        if (drop !== this.events['tear'] && s < 3.2) {
          this.events['tear'] = drop
          if (drop > 0) this.effect('tears')
        }
        break
      }
      case 'love': {
        const u = s % 0.9
        this.beat = Math.exp(-((u - 0.08) ** 2) / 0.0018) + 0.6 * Math.exp(-((u - 0.28) ** 2) / 0.0018)
        break
      }
      case 'yawn':
        this.stretch = Math.sin(Math.PI * clamp(s / 1.6, 0, 1))
        break
      case 'permission': {
        const ring = Math.floor(s / 1.6)
        if (ring !== this.events['ask']) {
          this.events['ask'] = ring
          this.spawn('ripple')
        }
        break
      }
      case 'type':
        if (t >= this.nextKey) {
          // печатает очередями с паузами, как у модельки
          const pause = Math.sin(s * 0.7) > 0.55
          this.nextKey = t + (pause ? rnd(0.25, 0.5) : rnd(0.06, 0.13))
          if (!pause) this.keys[Math.floor(Math.random() * DASHES)] = 1
        }
        break
      case 'search': {
        const prev = this.events['sweep'] ?? 0
        if (t - prev > rnd(0.35, 0.9)) {
          this.events['sweep'] = t
          const r = rnd(0.25, 0.78)
          this.push({ kind: 'blip', x: Math.cos(this.aSweep) * r, y: Math.sin(this.aSweep) * r, s: rnd(0.03, 0.05), life: 1.3, follow: true })
        }
        break
      }
      case 'notes':
        this.notesK += dt / 5.5
        if (this.notesK >= 1) {
          this.notesK = 0
          this.spawn('check')
        }
        break
    }
    for (let i = 0; i < DASHES; i++) this.keys[i] = Math.max(0, this.keys[i] - dt * 3.2)

    this.stepLook(st, s)
    this.stepBlink(dt, st)

    // пружины: сжатие и наклон, увеличение под курсором, раскрытие колец
    const sp = this.sp
    let lean = 0
    if (this.wk) lean = this.wk.dir * 0.16 * (this.wk.v / Math.max(1, this.glideMax()))
    if (st === 'confused') lean = Math.sin(s * 2.2) * 0.12
    sp.rot.target = lean
    sp.sx.target = 1 + this.beat * 0.05
    sp.sy.target = 1 + this.beat * 0.05
    sp.zoom.target = this.zoom
    sp.spread.target = 1
    sp.yaw.target = this.wk ? this.wk.dir * 0.5 * (this.wk.v / Math.max(1, this.glideMax())) : this.drag ? clamp(-this.drag.vx * 0.06, -0.8, 0.8) : 0
    sp.pitch.target = this.drag ? 0.25 : 0
    for (const spring of Object.values(sp)) spring.step(dt)

    this.stepFx(dt)
    this.stepTrail(real)
    this.stepImmersion(dt)
  }

  private stepWalk(real: number): void {
    const wk = this.wk
    if (!wk) return
    const vmax = this.glideMax()
    if (wk.next) {
      wk.v = Math.max(0, wk.v - (vmax / BRAKE_S) * real)
      if (wk.v <= 0) {
        const next = wk.next
        this.wk = null
        this.play(next, true)
      }
      return
    }
    wk.v = Math.min(vmax, wk.v + (vmax / RAMP_S) * real)
  }

  /** Куда смотрит ядро: на курсор, к спутнику, в «документ», по кругу радаром. */
  private stepLook(st: string, s: number): void {
    let tx = 0
    let ty = 0
    const lt = this.lookTarget
    if (lt) {
      tx = clamp((lt.x - this.cx) / (this.R * 3.2), -1, 1)
      ty = clamp((lt.y - this.cy) / (this.R * 3.2), -1, 1)
    } else if (this.idleLook && this.time < this.idleLookUntil) [tx, ty] = this.idleLook
    switch (st) {
      case 'look-left':
        tx = -0.9
        ty = 0.05
        break
      case 'look-right':
        tx = 0.9
        ty = 0.05
        break
      case 'consult-left':
        tx = -0.85
        ty = -0.05
        break
      case 'consult-right':
        tx = 0.85
        ty = -0.05
        break
      case 'thinking':
        tx = -0.35 + Math.sin(s * 0.8) * 0.15
        ty = -0.45
        break
      case 'read': {
        const u = (s % 2.4) / 2.4
        tx = u < 0.85 ? lerp(-0.55, 0.55, u / 0.85) : lerp(0.55, -0.55, (u - 0.85) / 0.15)
        ty = 0.1
        break
      }
      case 'search':
        tx = Math.cos(s * 1.3) * 0.7
        ty = Math.sin(s * 1.9) * 0.35
        break
      case 'type':
      case 'notes':
        tx *= 0.3
        ty = 0.4
        break
      case 'sleep':
        tx = 0
        ty = 0.15
        break
      case 'sad':
      case 'error':
      case 'cry':
      case 'low-limit':
      case 'tail-low':
        tx *= 0.3
        ty = 0.45
        break
      case 'dragged':
        tx = clamp(-(this.drag?.vx ?? 0) * 0.05, -0.8, 0.8)
        ty = 0.35
        break
      case 'scared':
        tx = Math.sin(s * 23) * 0.15
        ty = -0.1
        break
      case 'walk-right':
      case 'walk-left':
      case 'run-right':
      case 'run-left':
        tx = this.facing * 0.65
        ty = 0
        break
    }
    this.sp.lx.target = tx
    this.sp.ly.target = ty
  }

  private stepBlink(dt: number, st: string): void {
    if (this.blinkT < 0) {
      if (NO_BLINK.has(st)) return
      this.blinkAt -= dt
      if (this.blinkAt <= 0) {
        this.blinkT = 0
        this.dbl = Math.random() < 0.16
      }
      return
    }
    this.blinkT += dt
    if (this.blinkT >= 0.2) {
      this.blinkT = -1
      if (this.dbl) {
        this.dbl = false
        this.blinkAt = 0.09
        return
      }
      const lo = Number(this.o['blinkMin']) || 2.4
      const hi = Math.max(lo, Number(this.o['blinkMax']) || 7)
      this.blinkAt = rnd(lo, hi)
    }
  }

  /** Насколько закрыто ядро морганием: 0 открыто, 1 закрыто. */
  private blinkClose(): number {
    const b = this.blinkT
    if (b < 0) return 0
    if (b < 0.06) return b / 0.06
    if (b < 0.11) return 1
    return 1 - (b - 0.11) / 0.09
  }

  /** Сама по себе в покое: оглядывается, щурится, по стеклу пробегает блик, кольца вздрагивают. */
  private idleBrain(): void {
    if (this.o['autoIdle'] === false) return
    const s = this.stateT
    if (s <= this.nextIdle) return
    this.nextIdle = s + rnd(3.5, 7.5)
    const r = Math.random()
    if (r < 0.2) this.play(Math.random() < 0.5 ? 'look-left' : 'look-right')
    else if (r < 0.4) {
      this.idleLook = [rnd(-0.6, 0.6), rnd(-0.35, 0.25)]
      this.idleLookUntil = this.time + rnd(0.9, 1.8)
    } else if (r < 0.6) this.shimmer = this.time
    else if (r < 0.75) {
      this.aInner += 0.6
      this.sp.spread.kick(0.5)
    } else if (r < 0.85) {
      this.blinkT = 0
      this.dbl = true
    }
  }

  /* ------------------------------ эффекты ------------------------------ */

  private push(p: Partial<Fx> & { kind: FxKind }): void {
    this.fx.push({ t0: this.time, delay: 0, life: 1.5, x: 0, y: 0, vx: 0, vy: 0, s: 0.1, seed: Math.random() * 10, follow: true, ...p })
  }

  private fadeFx(tag: string): void {
    for (const f of this.fx) if (f.tag === tag && f.dying === undefined) f.dying = this.time
  }

  private spawn(name: string, o: { count?: number; life?: number } = {}): void {
    switch (name) {
      case 'sparkles': {
        const n = o.count ?? 6
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU + rnd(-0.3, 0.3)
          const r = rnd(1.08, 1.38)
          this.push({ kind: 'sparkle', x: Math.cos(a) * r, y: Math.sin(a) * r * 0.85, s: rnd(0.09, 0.15), life: rnd(0.9, 1.3), delay: rnd(0, 0.35) })
        }
        break
      }
      case 'hearts': {
        const n = o.count ?? 5
        for (let i = 0; i < n; i++) {
          const side = i % 2 ? 1 : -1
          this.push({ kind: 'heart', x: side * rnd(0.45, 0.95), y: rnd(-0.35, 0.15), vy: -0.5, s: rnd(0.13, 0.18), life: rnd(1.6, 2.2), delay: i * 0.18 + rnd(0, 0.1) })
        }
        break
      }
      case 'tears':
        for (const side of [-1, 1]) {
          this.push({ kind: 'tear', x: side * 0.2 + this.sp.lx.x * 0.14, y: 0.08 + this.sp.ly.x * 0.12, vx: side * rnd(0.04, 0.12), vy: 0.15, s: 0.07, life: 1.05, delay: rnd(0, 0.12) })
        }
        break
      case 'sweat':
        this.push({ kind: 'sweat', x: 0.66, y: -0.66, vy: 0.08, s: 0.09, life: 1.7 })
        break
      case 'exclamation':
        this.push({ kind: 'bang', x: 0.72, y: -0.9, s: 0.34, life: o.life ?? 1.3 })
        break
      case 'question':
        this.push({ kind: 'quest', x: 0.74, y: -0.86, s: 0.32, life: o.life ?? 2.2 })
        this.push({ kind: 'quest', x: 0.44, y: -1.02, s: 0.2, life: (o.life ?? 2.2) - 0.3, delay: 0.25 })
        break
      case 'anger':
        this.push({ kind: 'anger', x: 0.8, y: -0.82, s: 0.2, life: o.life ?? 2, tag: 'anger' })
        break
      case 'zzz':
        for (let i = 0; i < 3; i++) {
          this.push({ kind: 'z', x: 0.5, y: -0.72, vx: 0.16, vy: -0.22, s: [0.16, 0.22, 0.18][i], life: 3, delay: i * 0.55, tag: 'zzz' })
        }
        break
      case 'thought':
        this.push({ kind: 'thought', x: 0.82, y: -1.02, s: 0.3, life: o.life ?? 2.8, tag: 'thought' })
        break
      case 'steam': {
        const n = o.count ?? 2
        for (let i = 0; i < n; i++) {
          for (const side of [-1, 1]) {
            this.push({ kind: 'steam', x: side * 0.78, y: -0.56, vx: side * 0.38, vy: -0.48, s: rnd(0.08, 0.12), life: rnd(0.7, 0.9), delay: i * 0.13, dir: side, tag: 'steam' })
          }
        }
        break
      }
      case 'bubbles': {
        const n = o.count ?? 12
        for (let i = 0; i < n; i++) {
          this.push({ kind: 'bubble', x: rnd(-1.2, 1.2), y: rnd(0.4, 1.0), vy: -rnd(0.9, 1.6), s: rnd(0.04, 0.1), life: rnd(1.2, 2.1), delay: rnd(0, 0.5), follow: false })
        }
        break
      }
      case 'burst': {
        // огоньки разлетаются от края сферы
        const n = o.count ?? 14
        for (let i = 0; i < n; i++) {
          const a = rnd(0, TAU)
          const v = rnd(0.5, 0.95)
          this.push({ kind: 'mote', x: Math.cos(a) * 0.95, y: Math.sin(a) * 0.95, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: rnd(0.025, 0.045), life: rnd(0.7, 1.2), delay: rnd(0, 0.15) })
        }
        break
      }
      case 'check':
        this.push({ kind: 'check', x: 0.72, y: -0.8, s: 0.2, life: 1.3 })
        break
      case 'motion':
        this.push({ kind: 'motion', x: 0.98, y: -0.3, s: 0.3, life: 0.55, dir: 1 })
        break
      case 'ripple':
        this.push({ kind: 'ripple', s: 1, life: 1.1 })
        break
    }
  }

  private stepFx(dt: number): void {
    const t = this.time
    for (const f of this.fx) {
      const age = t - f.t0 - f.delay
      if (age < 0) continue
      f.x += f.vx * dt
      f.y += f.vy * dt
      if (f.kind === 'tear') f.vy += 1.6 * dt
      if (f.kind === 'heart') f.x += Math.sin(age * 3 + f.seed) * 0.12 * dt
      if (f.kind === 'bubble') f.x += Math.sin(age * 2.2 + f.seed) * 0.18 * dt
      if (f.kind === 'steam') {
        f.vx *= Math.exp(-2.5 * dt)
        f.vy *= Math.exp(-1.5 * dt)
      }
    }
    this.fx = this.fx.filter((f) => {
      const age = t - f.t0 - f.delay
      if (f.dying !== undefined && t - f.dying > 0.3) return false
      return age < f.life
    })
  }

  /** След за летящей сферой: огоньки остаются на месте экрана, поэтому в окне плывут назад. */
  private stepTrail(real: number): void {
    const wk = this.wk
    if (!wk || wk.v < 5) return
    const run = Boolean(this.stateDef.run)
    const rate = (run ? 34 : 18) * (wk.v / Math.max(1, this.glideMax()))
    if (Math.random() > rate * real) return
    const a = rnd(-1, 1)
    const vx = (-wk.dir * wk.v) / this.R
    this.push({ kind: 'mote', x: -wk.dir * 0.75 + rnd(-0.1, 0.1), y: a * 0.55, vx, vy: rnd(-0.05, 0.05), s: rnd(0.02, 0.045), life: rnd(0.35, 0.7), follow: false })
    if (run && Math.random() < 0.3) this.push({ kind: 'motion', x: -wk.dir * 1.05, y: rnd(-0.4, 0.4), vx: vx * 0.5, s: 0.32, life: 0.4, dir: wk.dir, follow: false })
  }

  /* ------------------------------ «Погружение»: спутники ------------------------------ */

  private stagePoseOf(): string | null {
    const I = this.imm
    if (!I || I.ending || !I.stage) return null
    if (I.stage === 'prepare' || I.stage === 'consult') return I.lastSide < 0 ? 'consult-left' : 'consult-right'
    if (I.stage === 'review' || I.stage === 'answer') return 'notes'
    if (I.stage === 'think') return 'thinking'
    if (I.stage === 'wait') return 'attentive'
    return null
  }

  /** Поза этапа. Пока сферу держат мышкой или она летит, только запоминается. */
  private immShow(name: string): void {
    if (this.drag || this.stateDef.walk2) {
      this.persist = name
      return
    }
    this.play(name)
  }

  private slotOf(i: number): number {
    return Math.max(0, Math.min(Math.floor(i), (this.imm?.vis ?? 1) - 1))
  }

  private pickSide(): -1 | 1 {
    const I = this.imm
    const left = I?.helpers.some((h) => h.side < 0) ?? true
    const right = I?.helpers.some((h) => h.side > 0) ?? false
    if (left && right) return Math.random() < 0.5 ? -1 : 1
    return right ? 1 : -1
  }

  private turnTo(side: -1 | 1, force: boolean): void {
    const I = this.imm
    if (!I) return
    const st = side < 0 ? 'consult-left' : 'consult-right'
    if (this.state !== st || force) {
      if (this.state !== st) this.immShow(st)
    }
    I.lastSide = side
    I.turnT = this.time
    I.sideT = 0
    I.sideHold = rnd(3.2, 4.8)
  }

  private setHelpers(n: number): void {
    const I = this.imm
    if (!I) return
    const vis = Math.min(n, SLOTS.length)
    I.vis = vis
    for (const h of I.helpers) {
      if (h.slot >= vis && h.mode !== 'out') {
        h.mode = 'out'
        h.mt = 0
        h.outDur = 0.8
      }
    }
    for (let k = 0; k < vis; k++) {
      if (I.helpers.some((h) => h.slot === k && h.mode !== 'out')) continue
      const sl = SLOTS[k]
      I.helpers.push({
        slot: k,
        side: sl.side,
        bx: sl.x,
        by: sl.y,
        ph: rnd(0, TAU),
        mode: 'in',
        mt: -k * 0.16 - 0.05,
        outDur: 0.8,
        near: 0,
        invited: false,
        talkT0: null,
        talkDur: 0,
        failT0: null,
        x: sl.x,
        y: sl.y,
        a: 0
      })
    }
    I.extra = Math.max(0, n - vis)
  }

  private stepImmersion(dt: number): void {
    const I = this.imm
    if (!I) return
    const t = this.time
    I.sideT += dt
    for (const h of I.helpers) {
      h.mt += dt
      if (h.mode === 'in' && h.mt >= 0.95) {
        h.mode = 'idle'
        h.mt = 0
      } else if (h.mode === 'cheer' && h.mt >= 1.25) {
        h.mode = 'out'
        h.mt = 0
        h.outDur = 0.8
      } else if (h.mode === 'out' && h.mt >= h.outDur) h.mode = 'gone'
      else if (h.mode === 'sink' && h.mt >= 1.6) h.mode = 'gone'
      h.near = approach(h.near, h.invited ? 1 : 0, 3, dt)
      if (h.talkT0 !== null && t - h.talkT0 > h.talkDur) h.talkT0 = null
      if (h.failT0 !== null && t - h.failT0 > 1.4) h.failT0 = null
      if (h.mode === 'cheer' && h.mt > 0 && h.mt - dt <= 0) this.push({ kind: 'sparkle', x: h.x, y: h.y - 0.2, s: 0.1, life: 0.9, follow: false })
    }
    I.helpers = I.helpers.filter((h) => h.mode !== 'gone')
    if (!I.ending) {
      // «Готовлю варианты»: слушает то одного спутника, то другого
      const listening = this.state === 'consult-left' || this.state === 'consult-right'
      if (I.stage === 'prepare' && listening && I.sideT > I.sideHold && (!I.lastTalk || t - I.lastTalk.t > 2.2)) {
        const other: -1 | 1 = I.lastSide < 0 ? 1 : -1
        if (I.helpers.some((h) => h.side === other && h.mode !== 'out')) this.turnTo(other, false)
        else I.sideT = 0
      }
      // «Жду ваш ответ»: время от времени вопросительный знак
      if (I.stage === 'wait' && this.state === 'attentive' && t - I.qT > 6.5) {
        I.qT = t
        this.spawn('question', { life: 1.9 })
      }
      // фоновые огоньки поднимаются снизу, как пузырьки у модельки
      I.nextMote -= dt
      if (I.nextMote <= 0) {
        I.nextMote = rnd(0.28, 0.6) * (this.o['calm'] === true ? 2 : 1)
        const left = Math.random() < 0.5
        this.push({ kind: 'mote', x: left ? rnd(-1.55, -0.6) : rnd(0.6, 1.55), y: rnd(0.9, 1.25), vy: -rnd(0.25, 0.45), s: rnd(0.02, 0.04), life: rnd(3, 5.5), follow: false, color: this.pal.light })
      }
    } else {
      const lim = I.ending.kind === 'done' ? 2.6 : I.ending.kind === 'fail' ? 2.3 : 1
      if (t - I.ending.t > lim && !I.helpers.length) this.imm = null
    }
  }

  /** Огибающая речи спутников с этой стороны: 0 молчат, 1 говорят. */
  private talkEnv(side: number): number {
    const I = this.imm
    if (!I) return 0
    let k = 0
    for (const h of I.helpers) {
      if (h.side !== side || h.talkT0 === null) continue
      const u = this.time - h.talkT0
      if (u >= 0 && u < h.talkDur) k = Math.max(k, sstep(0, 0.12, u) * (1 - sstep(h.talkDur - 0.25, h.talkDur, u)))
    }
    return k
  }

  /** Где спутник сейчас (в радиусах сферы от её центра) и насколько виден. */
  private helperPose(h: Helper): { x: number; y: number; a: number; s: number; env: number; fail: number } {
    const t = this.time
    let x = h.bx + Math.sin(t * 0.63 + h.ph * 1.3) * 0.04 + h.side * -0.2 * h.near
    let y = h.by + Math.sin(t * 1.7 + h.ph) * 0.06 * (1 + 0.4 * h.near)
    let a = 1
    let s = 1
    let env = 0
    let fail = 0
    const u = (d: number): number => clamp(h.mt / d, 0, 1)
    if (h.mode === 'in') {
      const k = u(0.95)
      x += h.side * 0.9 * (1 - easeOutBack(k))
      a = sstep(0, 0.35, k)
      s = 0.6 + 0.4 * easeOutBack(k)
    } else if (h.mode === 'out') {
      const k = u(h.outDur)
      x += h.side * 1.1 * k * k
      a = 1 - sstep(0.55, 1, k)
    } else if (h.mode === 'sink') {
      const k = u(1.6)
      y += 0.9 * k * k
      a = 1 - sstep(0.35, 1, k)
      fail = 1 - k
    } else if (h.mode === 'cheer' && h.mt > 0) {
      const k = Math.min(h.mt, 1.05)
      y -= 0.32 * Math.abs(Math.sin((k / 1.05) * TAU))
    }
    if (h.talkT0 !== null) {
      const tau = t - h.talkT0
      env = sstep(0, 0.08, tau) * (1 - sstep(h.talkDur - 0.15, h.talkDur, tau))
      y -= 0.1 * Math.max(0, Math.sin((Math.min(tau, 0.36) / 0.36) * Math.PI))
    }
    if (h.failT0 !== null) {
      const tf = t - h.failT0
      const k = clamp(tf / 1.3, 0, 1)
      x += Math.sin(tf * TAU * 6) * 0.04 * (1 - k)
      fail = Math.max(fail, 1 - k)
    }
    h.x = x
    h.y = y
    h.a = a
    return { x, y, a, s, env, fail }
  }

  /* ------------------------------ рисование ------------------------------ */

  private render(): void {
    const c = this.ctx
    const accent = String(this.o['accent'] ?? '#C4B5FD')
    if (accent !== this.accent) {
      this.accent = accent
      this.pal = paletteFor(accent)
    }
    const pal = tinted(this.pal, this.tintC, this.tintK)
    const R = this.R
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    c.clearRect(0, 0, this.W, this.H)
    const breath = Math.sin(this.brPh) * 0.5 + 0.5
    const e = this.energy
    const bob = Math.sin(this.brPh * 0.5 + 0.6) * R * 0.022 * (1 - this.mix.sleep * 0.6)
    const shake = this.trem
    const ox = this.cx + (shake ? Math.sin(this.time * 61) * shake : 0)
    const oy = this.cy + bob + this.hop + this.jig + this.sink * (R / 110) + (shake ? Math.cos(this.time * 53) * shake * 0.6 : 0)
    if (this.o['shadow'] === true) this.drawShadow(c, pal, oy)
    c.save()
    c.translate(ox, oy)
    c.rotate(this.sp.rot.x)
    const z = this.sp.zoom.x
    const yawn = this.stretch
    c.scale(this.sp.sx.x * z * (1 - yawn * 0.04), this.sp.sy.x * z * (1 + yawn * 0.05))
    this.drawHalo(c, pal, e, breath)
    this.drawBody(c, pal)
    this.drawNebula(c, pal, e)
    this.drawRings(c, pal, e)
    this.drawCore(c, pal, e, breath)
    this.drawModes(c, pal, e)
    this.drawGlass(c, pal)
    c.restore()
    this.drawHelpers(c, pal)
    this.drawFx(c, pal, ox, oy)
  }

  private drawShadow(c: CanvasRenderingContext2D, pal: Palette, oy: number): void {
    const R = this.R
    const gy = this.ground - R * 0.04
    const lift = clamp((gy - (oy + R)) / (R * 0.5), 0, 1)
    c.save()
    c.translate(this.cx, gy)
    c.scale(1, 0.16)
    const rr = R * 0.7 * (1 - lift * 0.25)
    const g = c.createRadialGradient(0, 0, 0, 0, 0, rr)
    g.addColorStop(0, rgba(mix(pal.deep, BLACK, 0.4), 0.42 * (1 - lift * 0.4)))
    g.addColorStop(1, rgba(pal.deep, 0))
    c.fillStyle = g
    c.beginPath()
    c.arc(0, 0, rr, 0, TAU)
    c.fill()
    c.restore()
  }

  private drawHalo(c: CanvasRenderingContext2D, pal: Palette, e: number, breath: number): void {
    const R = this.R
    const r = R * 1.24
    const g = c.createRadialGradient(0, 0, R * 0.6, 0, 0, r)
    g.addColorStop(0, rgba(pal.main, 0.4 * e * (0.8 + 0.2 * breath)))
    g.addColorStop(0.45, rgba(pal.mid, 0.2 * e))
    g.addColorStop(1, rgba(pal.mid, 0))
    c.fillStyle = g
    c.beginPath()
    c.arc(0, 0, r, 0, TAU)
    c.fill()
  }

  /** Стеклянный шар: тёмная середина, светлый край (как у стекла на просвет), блик сверху слева. */
  private drawBody(c: CanvasRenderingContext2D, pal: Palette): void {
    const R = this.R
    const lx = this.sp.lx.x
    const ly = this.sp.ly.x
    const g = c.createRadialGradient(-0.22 * R + lx * 0.05 * R, -0.28 * R + ly * 0.05 * R, 0, 0, 0, R)
    g.addColorStop(0, rgba(mix(pal.mid, pal.deep, 0.35), 0.5))
    g.addColorStop(0.42, rgba(pal.deep, 0.62))
    g.addColorStop(0.8, rgba(pal.deep, 0.74))
    g.addColorStop(0.93, rgba(mix(pal.deep, pal.mid, 0.6), 0.7))
    g.addColorStop(1, rgba(pal.main, 0.92))
    c.fillStyle = g
    c.beginPath()
    c.arc(0, 0, R, 0, TAU)
    c.fill()
    c.lineWidth = R * 0.014
    c.strokeStyle = rgba(pal.light, 0.5)
    c.beginPath()
    c.arc(0, 0, R * 0.993, 0, TAU)
    c.stroke()
  }

  /** Плазма внутри: три мягких облака медленно кружат вокруг ядра. */
  private drawNebula(c: CanvasRenderingContext2D, pal: Palette, e: number): void {
    const R = this.R
    const t = this.time
    c.save()
    c.beginPath()
    c.arc(0, 0, R * 0.965, 0, TAU)
    c.clip()
    c.globalCompositeOperation = 'lighter'
    const cols = [pal.mid, pal.alt, pal.main]
    for (let i = 0; i < 3; i++) {
      const ang = t * (0.23 + i * 0.11) * (i % 2 ? -1 : 1) + i * 2.1
      const rr = R * (0.2 + 0.07 * Math.sin(t * 0.5 + i))
      const x = Math.cos(ang) * rr + this.sp.lx.x * 0.07 * R
      const y = Math.sin(ang) * rr + this.sp.ly.x * 0.07 * R
      const rad = R * (0.56 + 0.08 * Math.sin(t * 0.7 + i * 1.3))
      const g = c.createRadialGradient(x, y, 0, x, y, rad)
      g.addColorStop(0, rgba(cols[i], 0.26 * e))
      g.addColorStop(1, rgba(cols[i], 0))
      c.fillStyle = g
      c.beginPath()
      c.arc(x, y, rad, 0, TAU)
      c.fill()
    }
    c.restore()
  }

  /** Кольцо с поправкой на поворот шара: внутренние кольца смещаются сильнее, видна глубина. */
  private ring(c: CanvasRenderingContext2D, depth: number, draw: () => void): void {
    const R = this.R
    const lx = this.sp.lx.x
    const ly = this.sp.ly.x
    const yaw = lx * 0.45 + this.sp.yaw.x
    const pitch = ly * 0.35 + this.sp.pitch.x
    c.save()
    c.translate(lx * R * depth * 0.1, ly * R * depth * 0.09)
    c.scale(Math.cos(yaw * depth), Math.cos(pitch * depth))
    draw()
    c.restore()
  }

  /** Штрих со свечением: широкий бледный, средний и тонкий яркий. */
  private glow(c: CanvasRenderingContext2D, path: () => void, color: RGB, width: number, alpha: number): void {
    if (alpha <= 0.004) return
    for (const [w, a] of [
      [width * 3.6, 0.1],
      [width * 1.9, 0.24],
      [width, 1]
    ]) {
      c.lineWidth = w
      c.strokeStyle = rgba(color, alpha * a)
      c.beginPath()
      path()
      c.stroke()
    }
  }

  /** Насколько видно кольцо i при включении (waking, старт окна): кольца загораются по очереди. */
  private bootK(i: number): number {
    const t0 = this.boot + 0.15 + i * 0.14
    return sstep(t0, t0 + 0.4, this.time)
  }

  private drawRings(c: CanvasRenderingContext2D, pal: Palette, e: number): void {
    const R = this.R
    const mx = this.mix
    const spread = this.sp.spread.x
    c.save()
    c.globalCompositeOperation = 'lighter'
    c.lineCap = 'round'

    // риски по краю, как шкала прибора; в режиме «слушает» вместо них звуковая волна
    this.ring(c, 0.2, () => {
      const a = (0.2 + mx.pilot * 0.25) * e * (1 - mx.listen * 0.85) * this.bootK(0)
      if (a <= 0.004) return
      c.lineCap = 'butt'
      c.lineWidth = R * 0.009
      c.strokeStyle = rgba(pal.light, a)
      c.beginPath()
      for (let k = 0; k < 72; k++) {
        const ang = this.aTicks + (k * TAU) / 72
        const r0 = k % 6 === 0 ? R * 0.875 : R * 0.915
        const r1 = R * 0.945
        c.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0)
        c.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1)
      }
      c.stroke()
      c.lineCap = 'round'
      // огонёк бежит по шкале и тянет за собой гаснущий хвост
      const ca = this.aComet
      const cr = R * 0.93
      c.lineWidth = R * 0.016
      for (let i = 0; i < 8; i++) {
        c.strokeStyle = rgba(pal.light, a * 2.4 * (1 - i / 8) ** 2)
        c.beginPath()
        c.arc(0, 0, cr, ca - (i + 1) * 0.05, ca - i * 0.05)
        c.stroke()
      }
      c.fillStyle = rgba(WHITE, Math.min(1, a * 3))
      c.beginPath()
      c.arc(Math.cos(ca) * cr, Math.sin(ca) * cr, R * 0.014, 0, TAU)
      c.fill()
    })

    // главные полукруги: градиент от прозрачного хвоста к белой «голове»
    this.ring(c, 0.45, () => {
      const vis = (1 - mx.low * 0.9) * this.bootK(1)
      if (vis <= 0.004) return
      const r = R * 0.79 * spread
      const len = Math.PI * 0.82
      const base = this.aMain + this.wave
      const ask = mx.ask * (0.75 + 0.25 * Math.sin(this.time * 5))
      for (let j = 0; j < 2; j++) {
        const start = base + j * Math.PI
        const g = c.createConicGradient(start, 0, 0)
        const f = len / TAU
        g.addColorStop(0, rgba(pal.mid, 0))
        g.addColorStop(f * 0.25, rgba(pal.mid, 0.4))
        g.addColorStop(f * 0.75, rgba(mix(pal.main, pal.alt, 0.35), 0.9))
        g.addColorStop(f * 0.96, rgba(pal.light, 1))
        g.addColorStop(f * 0.995, rgba(WHITE, 1))
        // белый чуть дальше конца дуги: круглый край «головы» тоже светится
        g.addColorStop(Math.min(1, f + 0.025), rgba(WHITE, 1))
        g.addColorStop(Math.min(1, f + 0.027), rgba(pal.mid, 0))
        g.addColorStop(1, rgba(pal.mid, 0))
        const alpha = clamp(e * vis * (1 + ask * 0.3), 0, 1.4)
        for (const [w, a] of [
          [R * 0.2, 0.12],
          [R * 0.11, 0.26],
          [R * 0.056, 1]
        ]) {
          c.globalAlpha = clamp(alpha * a, 0, 1)
          c.strokeStyle = g
          c.lineWidth = w
          c.beginPath()
          c.arc(0, 0, r, start + 0.02, start + len)
          c.stroke()
        }
      }
      c.globalAlpha = 1
      // тонкая дорожка под полукругами
      c.lineWidth = R * 0.008
      c.strokeStyle = rgba(pal.main, 0.18 * e * vis)
      c.beginPath()
      c.arc(0, 0, r, 0, TAU)
      c.stroke()
    })

    // пунктир: при печати вспыхивают «клавиши», при сверке заполняется по кругу
    this.ring(c, 0.7, () => {
      const vis = this.bootK(2)
      if (vis <= 0.004) return
      const r = R * 0.62 * spread
      const seg = (TAU / DASHES) * 0.55
      c.lineCap = 'butt'
      c.lineWidth = R * 0.03
      c.strokeStyle = rgba(pal.main, 0.38 * e * vis)
      c.beginPath()
      for (let k = 0; k < DASHES; k++) {
        const a = this.aDash + (k * TAU) / DASHES
        c.moveTo(Math.cos(a) * r, Math.sin(a) * r)
        c.arc(0, 0, r, a, a + seg)
      }
      c.stroke()
      const filled = Math.floor(this.notesK * DASHES)
      for (let k = 0; k < DASHES; k++) {
        const key = this.keys[k] * mx.type
        const note = k < filled ? mx.notes : 0
        const lit = Math.max(key, note * 0.85)
        if (lit < 0.03) continue
        const a = this.aDash + (k * TAU) / DASHES
        const col = note > key ? mix(pal.light, MINT, 0.45) : pal.light
        this.glow(
          c,
          () => {
            c.moveTo(Math.cos(a) * r, Math.sin(a) * r)
            c.arc(0, 0, r, a, a + seg)
          },
          col,
          R * 0.03,
          lit * e * vis
        )
      }
      c.lineCap = 'round'
    })

    // внутренние дуги: быстрые и тонкие
    this.ring(c, 1, () => {
      const vis = this.bootK(3)
      if (vis <= 0.004) return
      const r = R * 0.47 * (0.6 + 0.4 * spread)
      c.lineWidth = R * 0.007
      c.strokeStyle = rgba(pal.light, 0.14 * e * vis)
      c.beginPath()
      c.arc(0, 0, r, 0, TAU)
      c.stroke()
      for (let j = 0; j < 2; j++) {
        const a = this.aInner + j * Math.PI
        this.glow(c, () => c.arc(0, 0, r, a, a + 1.22), pal.light, R * 0.022, 0.72 * e * vis)
      }
    })
    c.restore()
  }

  /** Ядро-«глаз»: смотрит на курсор, моргает, щурится от радости дугой «^», хмурится веком. */
  private drawCore(c: CanvasRenderingContext2D, pal: Palette, e: number, breath: number): void {
    const R = this.R
    const x = this.sp.lx.x * R * 0.14
    const y = this.sp.ly.x * R * 0.12
    const pulse = 1 + 0.035 * (breath - 0.5) + this.beat * 0.14
    const cs = this.core * pulse * (0.7 + 0.3 * this.bootK(0))
    const sleep = this.mix.sleep
    const joy = this.joy * (1 - sleep)
    const r = R * 0.155 * cs
    c.save()
    c.globalCompositeOperation = 'lighter'
    // свечение ядра; при радости центр тише, иначе дуга «^» тонет в белом
    const gr = R * 0.6 * cs
    const g = c.createRadialGradient(x, y, 0, x, y, gr)
    g.addColorStop(0, rgba(WHITE, 0.8 * e * (1 - 0.6 * joy)))
    g.addColorStop(0.16, rgba(pal.light, 0.62 * e * (1 - 0.45 * joy)))
    g.addColorStop(0.42, rgba(pal.main, 0.24 * e))
    g.addColorStop(1, rgba(pal.main, 0))
    c.fillStyle = g
    c.beginPath()
    c.arc(x, y, gr, 0, TAU)
    c.fill()
    // радужка: риски вокруг ядра медленно вращаются, как диафрагма
    const iris = 0.34 * e * (1 - joy) * (1 - sleep) * this.bootK(1)
    if (iris > 0.01) {
      c.lineWidth = R * 0.008
      c.strokeStyle = rgba(pal.light, iris)
      c.beginPath()
      const a0 = this.aInner * 0.3
      for (let k = 0; k < 18; k++) {
        const a = a0 + (k * TAU) / 18
        c.moveTo(x + Math.cos(a) * r * 1.5, y + Math.sin(a) * r * 1.5)
        c.lineTo(x + Math.cos(a) * r * (k % 3 === 0 ? 1.95 : 1.75), y + Math.sin(a) * r * (k % 3 === 0 ? 1.95 : 1.75))
      }
      c.stroke()
      c.strokeStyle = rgba(pal.light, iris * 0.5)
      c.beginPath()
      c.arc(x, y, r * 2.15, 0, TAU)
      c.stroke()
    }
    c.restore()

    const close = Math.max(this.blinkClose(), sleep * 0.86)
    const open = 1 - close * 0.88
    const yawn = this.stretch
    c.save()
    c.translate(x, y)
    // радость: глаз-дуга «^» вместо круга
    if (joy < 0.98) {
      c.save()
      c.globalAlpha = 1 - joy
      c.scale(1 - yawn * 0.15, open * (1 + yawn * 0.5))
      if (this.lid > 0.01) {
        // веко: срезает верх глаза под наклоном (злость, грусть, усталость)
        c.rotate(this.lidTilt)
        c.beginPath()
        c.rect(-r * 2, -r + this.lid * r * 2, r * 4, r * 4)
        c.rotate(-this.lidTilt)
        c.clip()
      }
      const cg = c.createRadialGradient(-r * 0.32, -r * 0.36, 0, 0, 0, r)
      cg.addColorStop(0, rgba(WHITE, 1))
      cg.addColorStop(0.55, rgba(mix(pal.light, WHITE, 0.4), 1))
      cg.addColorStop(1, rgba(pal.main, 0.96))
      c.fillStyle = cg
      c.beginPath()
      c.arc(0, 0, r, 0, TAU)
      c.fill()
      c.lineWidth = R * 0.01
      c.strokeStyle = rgba(WHITE, 0.55)
      c.stroke()
      c.restore()
      if (this.lid > 0.03) {
        // бровь над срезом века: дуга с зазором, к концам гаснет. По её наклону читается злость или грусть.
        // Прямая черта во всю ширину ядра читалась как зачёркнутый глаз
        c.save()
        c.globalAlpha = 1 - joy
        c.scale(1 - yawn * 0.15, open * (1 + yawn * 0.5))
        c.rotate(this.lidTilt)
        const ly = -r + this.lid * r * 2 - R * 0.04
        const half = Math.sqrt(Math.max(0, r * r - ly * ly)) * 1.08 + r * 0.1
        const arch = R * 0.022
        const a = clamp(this.lid * 6, 0, 1)
        const brow = (width: number, color: RGB, alpha: number, dy: number): void => {
          const g = c.createLinearGradient(-half, 0, half, 0)
          g.addColorStop(0, rgba(color, 0))
          g.addColorStop(0.28, rgba(color, alpha))
          g.addColorStop(0.72, rgba(color, alpha))
          g.addColorStop(1, rgba(color, 0))
          c.strokeStyle = g
          c.lineWidth = width
          c.beginPath()
          c.moveTo(-half, ly + dy)
          c.quadraticCurveTo(0, ly + dy - arch * 2, half, ly + dy)
          c.stroke()
        }
        c.lineCap = 'round'
        brow(R * 0.042, pal.deep, 0.42 * a, -R * 0.008)
        brow(R * 0.022, mix(pal.light, WHITE, 0.45), 0.95 * a, 0)
        c.restore()
      }
    }
    if (joy > 0.02) {
      c.save()
      c.globalAlpha = joy
      c.lineCap = 'round'
      const path = (): void => {
        c.moveTo(-r * 1.25, r * 0.4)
        c.quadraticCurveTo(0, -r * 1.45, r * 1.25, r * 0.4)
      }
      // тёмная подложка: дуга видна и на ярком свечении
      c.lineWidth = R * 0.12
      c.strokeStyle = rgba(pal.deep, 0.5)
      c.beginPath()
      path()
      c.stroke()
      c.globalCompositeOperation = 'lighter'
      this.glow(c, path, pal.light, R * 0.06, 0.5)
      c.globalCompositeOperation = 'source-over'
      c.lineWidth = R * 0.062
      c.strokeStyle = rgba(WHITE, 0.97)
      c.beginPath()
      path()
      c.stroke()
      c.restore()
    }
    c.restore()
  }

  private drawModes(c: CanvasRenderingContext2D, pal: Palette, e: number): void {
    const R = this.R
    const mx = this.mix
    const t = this.time
    c.save()
    c.globalCompositeOperation = 'lighter'
    c.lineCap = 'round'

    // думает: три точки кружат вокруг ядра и по очереди вспыхивают
    if (mx.think > 0.01) {
      const r = R * 0.33
      for (let i = 0; i < 3; i++) {
        const a = t * 2.2 + (i * TAU) / 3
        const k = 0.45 + 0.55 * Math.max(0, Math.sin(t * 5 - i * 1.1))
        const x = Math.cos(a) * r + this.sp.lx.x * R * 0.1
        const y = Math.sin(a) * r * 0.9 + this.sp.ly.x * R * 0.09
        const g = c.createRadialGradient(x, y, 0, x, y, R * 0.09)
        g.addColorStop(0, rgba(WHITE, mx.think * k * e))
        g.addColorStop(0.3, rgba(pal.light, mx.think * k * 0.7 * e))
        g.addColorStop(1, rgba(pal.main, 0))
        c.fillStyle = g
        c.beginPath()
        c.arc(x, y, R * 0.09, 0, TAU)
        c.fill()
      }
    }

    // читает: луч сканера идёт сверху вниз, за ним остаются строки
    if (mx.read > 0.01) {
      c.save()
      c.beginPath()
      c.arc(0, 0, R * 0.86, 0, TAU)
      c.clip()
      const u = (t % 2.4) / 2.4
      const sy = lerp(-0.72, 0.72, u) * R
      for (let i = 0; i < this.rows.length; i++) {
        const ry = lerp(-0.6, 0.6, i / (this.rows.length - 1)) * R
        if (Math.abs(sy - ry) < R * 0.06) this.rows[i] = 1
      }
      if (u < this.scanPrev) this.rows.fill(0.3)
      this.scanPrev = u
      for (let i = 0; i < this.rows.length; i++) {
        const ry = lerp(-0.6, 0.6, i / (this.rows.length - 1)) * R
        const half = Math.sqrt(Math.max(0, 0.72 - (ry / R) ** 2)) * R * (0.55 + 0.25 * Math.sin(i * 2.3 + 1))
        c.lineWidth = R * 0.022
        c.strokeStyle = rgba(pal.light, this.rows[i] * 0.42 * mx.read * e)
        c.beginPath()
        c.moveTo(-half, ry)
        c.lineTo(half * (0.4 + 0.6 * ((i * 37) % 10) / 10), ry)
        c.stroke()
      }
      const g = c.createLinearGradient(0, sy - R * 0.1, 0, sy + R * 0.1)
      g.addColorStop(0, rgba(pal.light, 0))
      g.addColorStop(0.5, rgba(pal.light, 0.42 * mx.read * e))
      g.addColorStop(1, rgba(pal.light, 0))
      c.fillStyle = g
      c.fillRect(-R, sy - R * 0.1, R * 2, R * 0.2)
      c.restore()
    }

    // ищет: луч радара, за ним гаснущий сектор
    if (mx.search > 0.01) {
      const r = R * 0.86
      const a = this.aSweep
      const g = c.createConicGradient(a - 1.1, 0, 0)
      g.addColorStop(0, rgba(pal.light, 0))
      g.addColorStop(1.1 / TAU, rgba(pal.light, 0.34 * mx.search * e))
      g.addColorStop(1.1 / TAU + 0.001, rgba(pal.light, 0))
      g.addColorStop(1, rgba(pal.light, 0))
      c.fillStyle = g
      c.beginPath()
      c.arc(0, 0, r, 0, TAU)
      c.fill()
      this.glow(
        c,
        () => {
          c.moveTo(0, 0)
          c.lineTo(Math.cos(a) * r, Math.sin(a) * r)
        },
        pal.light,
        R * 0.012,
        0.7 * mx.search * e
      )
    }

    // смотрит на экран: рамка видоискателя и строка развёртки
    if (mx.screen > 0.01) {
      const hx = this.sp.lx.x * R * 0.06
      const hy = this.sp.ly.x * R * 0.05
      const h = R * 0.38
      const l = R * 0.13
      const a = mx.screen * e * (0.75 + 0.25 * Math.sin(t * 3))
      this.glow(
        c,
        () => {
          for (const [sx, sy] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1]
          ]) {
            c.moveTo(hx + sx * h, hy + sy * (h - l))
            c.lineTo(hx + sx * h, hy + sy * h)
            c.lineTo(hx + sx * (h - l), hy + sy * h)
          }
        },
        pal.light,
        R * 0.022,
        0.8 * a
      )
      const ly = hy + lerp(-h, h, (Math.sin(t * 1.6) + 1) / 2)
      c.lineWidth = R * 0.01
      c.strokeStyle = rgba(pal.light, 0.4 * a)
      c.beginPath()
      c.moveTo(hx - h * 0.9, ly)
      c.lineTo(hx + h * 0.9, ly)
      c.stroke()
    }

    // управляет ПК: прицел и скобки, бегущие по краю
    if (mx.pilot > 0.01) {
      const a = mx.pilot * e
      this.glow(
        c,
        () => {
          for (let k = 0; k < 4; k++) {
            const ang = (k * Math.PI) / 2
            c.moveTo(Math.cos(ang) * R * 0.86, Math.sin(ang) * R * 0.86)
            c.lineTo(Math.cos(ang) * R * 0.7, Math.sin(ang) * R * 0.7)
          }
        },
        pal.light,
        R * 0.02,
        0.85 * a
      )
      for (let j = 0; j < 2; j++) {
        const b = this.aBracket + j * Math.PI
        this.glow(c, () => c.arc(0, 0, R * 1.04, b, b + 0.42), pal.main, R * 0.022, 0.75 * a)
      }
      c.lineWidth = R * 0.008
      c.strokeStyle = rgba(pal.light, 0.45 * a)
      c.beginPath()
      c.arc(this.sp.lx.x * R * 0.14, this.sp.ly.x * R * 0.12, R * 0.25, 0, TAU)
      c.stroke()
    }

    // слушает: кольцо звуковой волны
    if (mx.listen > 0.01) {
      const n = 128
      const path = (): void => {
        for (let i = 0; i <= n; i++) {
          const th = (i / n) * TAU
          const env = 0.6 + 0.4 * Math.sin(t * 1.3)
          const d = (Math.sin(6 * th + t * 3) * 0.5 + Math.sin(11 * th - t * 4.3) * 0.3 + Math.sin(3 * th + t * 1.7) * 0.2) * R * 0.045 * env
          const r = R * 0.9 + d
          if (i === 0) c.moveTo(Math.cos(th) * r, Math.sin(th) * r)
          else c.lineTo(Math.cos(th) * r, Math.sin(th) * r)
        }
      }
      this.glow(c, path, pal.light, R * 0.014, 0.75 * mx.listen * e)
    }

    // кончается лимит: шкала почти пустая
    if (mx.low > 0.01) {
      const r = R * 0.79
      const a = mx.low * e
      c.lineWidth = R * 0.05
      c.strokeStyle = rgba(pal.main, 0.12 * a)
      c.beginPath()
      c.arc(0, 0, r, 0, TAU)
      c.stroke()
      const fill = 0.12 * TAU
      const blink = 0.7 + 0.3 * Math.sin(t * 3.2)
      this.glow(c, () => c.arc(0, 0, r, -Math.PI / 2, -Math.PI / 2 + fill), mix(pal.light, RED, 0.35), R * 0.05, blink * a)
    }

    // советуется: со стороны говорящего спутника к сфере идут звуковые дуги
    if (mx.consult > 0.01) {
      for (const side of [-1, 1]) {
        const env = this.talkEnv(side)
        const facing = (this.state === 'consult-left' ? -1 : 1) === side ? 1 : 0
        const k = Math.max(env, facing * 0.25) * mx.consult * e
        if (k < 0.02) continue
        for (let i = 0; i < 3; i++) {
          const ph = ((t * 1.4 + i / 3) % 1 + 1) % 1
          const rr = R * (0.12 + ph * 0.32)
          const ex = side * R * 1.02
          const a0 = side > 0 ? Math.PI - 0.7 : -0.7
          this.glow(c, () => c.arc(ex, 0, rr, a0, a0 + 1.4), pal.light, R * 0.014, k * (1 - ph))
        }
      }
    }
    c.restore()
  }

  private drawGlass(c: CanvasRenderingContext2D, pal: Palette): void {
    const R = this.R
    // блик стекла сверху слева
    c.save()
    c.translate(-0.34 * R, -0.5 * R)
    c.rotate(-0.55)
    c.scale(1, 0.46)
    const g = c.createRadialGradient(0, 0, 0, 0, 0, R * 0.44)
    g.addColorStop(0, rgba(WHITE, 0.3))
    g.addColorStop(0.55, rgba(WHITE, 0.08))
    g.addColorStop(1, rgba(WHITE, 0))
    c.fillStyle = g
    c.beginPath()
    c.arc(0, 0, R * 0.44, 0, TAU)
    c.fill()
    c.restore()
    c.save()
    c.lineCap = 'round'
    c.lineWidth = R * 0.016
    c.strokeStyle = rgba(WHITE, 0.3)
    c.beginPath()
    c.arc(0, 0, R * 0.955, Math.PI * 1.1, Math.PI * 1.4)
    c.stroke()
    c.lineWidth = R * 0.012
    c.strokeStyle = rgba(pal.light, 0.26)
    c.beginPath()
    c.arc(0, 0, R * 0.955, Math.PI * 0.1, Math.PI * 0.5)
    c.stroke()
    // пробегающий блик (в покое иногда)
    const u = (this.time - this.shimmer) / 0.9
    if (u >= 0 && u <= 1) {
      c.beginPath()
      c.arc(0, 0, R * 0.98, 0, TAU)
      c.clip()
      c.rotate(-0.6)
      const x = lerp(-1.3, 1.3, u) * R
      const sg = c.createLinearGradient(x - R * 0.18, 0, x + R * 0.18, 0)
      sg.addColorStop(0, rgba(WHITE, 0))
      sg.addColorStop(0.5, rgba(WHITE, 0.16 * Math.sin(u * Math.PI)))
      sg.addColorStop(1, rgba(WHITE, 0))
      c.fillStyle = sg
      c.fillRect(x - R * 0.2, -R * 1.2, R * 0.4, R * 2.4)
    }
    c.restore()
  }

  /** Спутники «Погружения» по бокам сферы и значок «+N». */
  private drawHelpers(c: CanvasRenderingContext2D, pal: Palette): void {
    const I = this.imm
    if (!I) return
    const R = this.R
    const t = this.time
    let last: { x: number; y: number; side: number; a: number } | null = null
    for (const h of I.helpers) {
      const q = this.helperPose(h)
      if (q.a <= 0.003) continue
      const x = this.cx + q.x * R
      const y = this.cy + q.y * R
      const col = q.fail > 0 ? mix(pal.main, RED, q.fail * (0.6 + 0.4 * Math.sin(t * 20))) : pal.main
      const r = R * 0.13 * q.s * (1 + q.env * 0.12)
      c.save()
      c.globalAlpha = q.a
      // связь со сферой, пока спутник говорит
      if (q.env > 0.02) {
        c.globalCompositeOperation = 'lighter'
        c.setLineDash([R * 0.04, R * 0.05])
        c.lineDashOffset = -t * R * 0.5
        const tx = this.cx + (q.x > 0 ? R * 0.98 : -R * 0.98)
        this.glow(
          c,
          () => {
            c.moveTo(x - h.side * r * 1.1, y)
            c.lineTo(tx, this.cy + q.y * R * 0.4)
          },
          pal.light,
          R * 0.012,
          0.6 * q.env
        )
        c.setLineDash([])
        c.globalCompositeOperation = 'source-over'
      }
      const g = c.createRadialGradient(x, y, 0, x, y, r * 2.6)
      g.addColorStop(0, rgba(col, 0.42 + q.env * 0.3))
      g.addColorStop(1, rgba(col, 0))
      c.fillStyle = g
      c.beginPath()
      c.arc(x, y, r * 2.6, 0, TAU)
      c.fill()
      const bg = c.createRadialGradient(x - r * 0.35, y - r * 0.4, 0, x, y, r)
      bg.addColorStop(0, rgba(WHITE, 0.95))
      bg.addColorStop(0.45, rgba(mix(col, WHITE, 0.45), 0.95))
      bg.addColorStop(1, rgba(mix(col, pal.deep, 0.35), 0.95))
      c.fillStyle = bg
      c.beginPath()
      c.arc(x, y, r, 0, TAU)
      c.fill()
      c.globalCompositeOperation = 'lighter'
      c.lineCap = 'round'
      const a0 = t * (1.4 + h.slot * 0.2) * (h.side < 0 ? 1 : -1) + h.ph
      this.glow(c, () => c.arc(x, y, r * 1.55, a0, a0 + 2.2), pal.light, R * 0.012, 0.7)
      c.restore()
      if (h.mode !== 'out' && h.mode !== 'sink') last = { x: q.x, y: q.y, side: h.side, a: q.a }
    }
    // «+N»: участников больше, чем мест
    if (I.extra > 0 && last) {
      const x = this.cx + (last.x + last.side * 0.2) * R
      const y = this.cy + (last.y - 0.26) * R + Math.sin(t * 2.1) * R * 0.02
      const text = `+${I.extra}`
      c.save()
      c.globalAlpha = last.a
      c.font = `700 ${Math.round(R * 0.15)}px "Segoe UI", system-ui, sans-serif`
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      const w = c.measureText(text).width + R * 0.12
      const h = R * 0.2
      c.fillStyle = rgba(pal.deep, 0.85)
      c.strokeStyle = rgba(pal.light, 0.7)
      c.lineWidth = R * 0.012
      c.beginPath()
      c.roundRect(x - w / 2, y - h / 2, w, h, h / 2)
      c.fill()
      c.stroke()
      c.fillStyle = rgba(WHITE, 0.95)
      c.fillText(text, x, y + R * 0.005)
      c.restore()
    }
  }

  private drawFx(c: CanvasRenderingContext2D, pal: Palette, ox: number, oy: number): void {
    const R = this.R
    const t = this.time
    for (const f of this.fx) {
      const age = t - f.t0 - f.delay
      if (age < 0) continue
      const u = clamp(age / f.life, 0, 1)
      const fade = f.dying !== undefined ? 1 - clamp((t - f.dying) / 0.3, 0, 1) : 1
      const x = (f.follow ? ox : this.cx) + f.x * R
      const y = (f.follow ? oy : this.cy) + f.y * R
      const s = f.s * R
      c.save()
      c.translate(x, y)
      switch (f.kind) {
        case 'sparkle': {
          const k = Math.sin(u * Math.PI)
          c.rotate(f.seed + age * 1.5)
          c.scale(k, k)
          c.globalCompositeOperation = 'lighter'
          const g = c.createRadialGradient(0, 0, 0, 0, 0, s)
          g.addColorStop(0, rgba(WHITE, fade))
          g.addColorStop(0.3, rgba(pal.light, 0.8 * fade))
          g.addColorStop(1, rgba(pal.main, 0))
          c.fillStyle = g
          c.beginPath()
          c.moveTo(0, -s)
          c.quadraticCurveTo(0, 0, s, 0)
          c.quadraticCurveTo(0, 0, 0, s)
          c.quadraticCurveTo(0, 0, -s, 0)
          c.quadraticCurveTo(0, 0, 0, -s)
          c.fill()
          c.fillStyle = rgba(WHITE, 0.9 * fade)
          c.beginPath()
          c.arc(0, 0, s * 0.12, 0, TAU)
          c.fill()
          break
        }
        case 'heart': {
          const k = Math.min(1, age / 0.25)
          const a = (1 - sstep(0.65, 1, u)) * fade
          c.scale(easeOutBack(k) * s, easeOutBack(k) * s)
          c.rotate(Math.sin(age * 3 + f.seed) * 0.2)
          const g = c.createLinearGradient(0, -0.8, 0, 0.9)
          g.addColorStop(0, rgba([255, 170, 220], a))
          g.addColorStop(1, rgba([255, 80, 160], a))
          c.fillStyle = g
          c.beginPath()
          c.moveTo(0, 0.85)
          c.bezierCurveTo(-1.1, 0.1, -0.95, -0.85, 0, -0.35)
          c.bezierCurveTo(0.95, -0.85, 1.1, 0.1, 0, 0.85)
          c.fill()
          c.fillStyle = rgba(WHITE, 0.55 * a)
          c.beginPath()
          c.ellipse(-0.38, -0.32, 0.18, 0.11, -0.6, 0, TAU)
          c.fill()
          break
        }
        case 'tear':
        case 'sweat': {
          const a = (1 - sstep(0.7, 1, u)) * Math.min(1, age / 0.12) * fade
          const col = f.kind === 'tear' ? TEAR : mix(TEAR, WHITE, 0.2)
          c.scale(s, s)
          const g = c.createLinearGradient(0, -1, 0, 1)
          g.addColorStop(0, rgba(mix(col, WHITE, 0.5), a))
          g.addColorStop(1, rgba(col, a))
          c.fillStyle = g
          c.beginPath()
          c.moveTo(0, -1.2)
          c.bezierCurveTo(0.35, -0.5, 0.75, 0, 0.75, 0.35)
          c.arc(0, 0.35, 0.75, 0, Math.PI)
          c.bezierCurveTo(-0.75, 0, -0.35, -0.5, 0, -1.2)
          c.fill()
          c.fillStyle = rgba(WHITE, 0.7 * a)
          c.beginPath()
          c.ellipse(-0.25, 0.3, 0.14, 0.24, 0.3, 0, TAU)
          c.fill()
          break
        }
        case 'bang':
        case 'quest': {
          const k = easeOutBack(Math.min(1, age / 0.22))
          const a = (1 - sstep(0.8, 1, u)) * fade
          c.rotate(Math.sin(age * 6 + f.seed) * 0.08)
          c.scale(k, k)
          c.font = `900 ${Math.round(s)}px "Segoe UI", system-ui, sans-serif`
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          const text = f.kind === 'bang' ? '!' : '?'
          c.lineJoin = 'round'
          c.lineWidth = s * 0.16
          c.strokeStyle = rgba(pal.deep, 0.85 * a)
          c.strokeText(text, 0, 0)
          c.fillStyle = rgba(f.kind === 'bang' ? mix(pal.light, AMBER, 0.25) : pal.light, a)
          c.fillText(text, 0, 0)
          break
        }
        case 'z': {
          const a = Math.sin(u * Math.PI) * fade
          c.font = `italic 800 ${Math.round(s)}px "Segoe UI", system-ui, sans-serif`
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.rotate(-0.2 + Math.sin(age * 2 + f.seed) * 0.15)
          c.lineWidth = s * 0.14
          c.lineJoin = 'round'
          c.strokeStyle = rgba(pal.deep, 0.7 * a)
          c.strokeText('z', 0, 0)
          c.fillStyle = rgba(pal.light, a)
          c.fillText('z', 0, 0)
          break
        }
        case 'thought': {
          const a = Math.min(1, age / 0.3) * (1 - sstep(0.85, 1, u)) * fade
          c.fillStyle = rgba(mix(pal.deep, pal.mid, 0.35), 0.78 * a)
          c.strokeStyle = rgba(pal.light, 0.7 * a)
          c.lineWidth = R * 0.012
          for (const [dx, dy, r] of [
            [-0.62, 0.62, 0.05],
            [-0.42, 0.4, 0.075]
          ]) {
            c.beginPath()
            c.arc(dx * s * 2, dy * s * 2, r * R, 0, TAU)
            c.fill()
            c.stroke()
          }
          c.beginPath()
          for (const [dx, dy, r] of [
            [-0.5, 0.1, 0.45],
            [0, -0.15, 0.6],
            [0.55, 0.05, 0.45],
            [0.05, 0.3, 0.42]
          ]) {
            c.moveTo(dx * s + r * s, dy * s)
            c.arc(dx * s, dy * s, r * s, 0, TAU)
          }
          c.fill()
          c.stroke()
          for (let i = 0; i < 3; i++) {
            const k = 0.5 + 0.5 * Math.sin(t * 5 - i)
            c.fillStyle = rgba(WHITE, (0.5 + 0.5 * k) * a)
            c.beginPath()
            c.arc((i - 1) * s * 0.42, 0.05 * s, s * 0.1, 0, TAU)
            c.fill()
          }
          break
        }
        case 'anger': {
          const a = Math.min(1, age / 0.15) * fade * (1 - sstep(0.9, 1, u))
          const k = 1 + 0.14 * Math.sin(age * 9)
          c.scale(k * s, k * s)
          c.lineCap = 'round'
          c.lineWidth = 0.22
          c.strokeStyle = rgba(RED, a)
          for (let i = 0; i < 4; i++) {
            c.save()
            c.rotate((i * Math.PI) / 2 + Math.PI / 4)
            c.beginPath()
            c.moveTo(0.28, -0.42)
            c.quadraticCurveTo(0.28, -0.28, 0.42, -0.28)
            c.moveTo(0.28, -0.42)
            c.lineTo(0.28, -0.8)
            c.moveTo(0.42, -0.28)
            c.lineTo(0.8, -0.28)
            c.stroke()
            c.restore()
          }
          break
        }
        case 'steam': {
          const a = Math.sin(u * Math.PI) * 0.5 * fade
          const r = s * (0.6 + u * 1.1)
          const col = mix(WHITE, pal.light, 0.35)
          const g = c.createRadialGradient(0, 0, 0, 0, 0, r)
          g.addColorStop(0, rgba(col, a))
          g.addColorStop(0.5, rgba(col, a * 0.45))
          g.addColorStop(1, rgba(col, 0))
          c.fillStyle = g
          c.beginPath()
          c.arc(0, 0, r, 0, TAU)
          c.fill()
          break
        }
        case 'bubble': {
          const a = Math.min(1, age / 0.2) * (1 - sstep(0.85, 1, u)) * fade
          c.lineWidth = Math.max(1, s * 0.14)
          c.strokeStyle = rgba(pal.light, 0.75 * a)
          c.fillStyle = rgba(pal.main, 0.12 * a)
          c.beginPath()
          c.arc(0, 0, s, 0, TAU)
          c.fill()
          c.stroke()
          c.fillStyle = rgba(WHITE, 0.8 * a)
          c.beginPath()
          c.arc(-s * 0.35, -s * 0.35, s * 0.22, 0, TAU)
          c.fill()
          break
        }
        case 'check': {
          const k = easeOutBack(Math.min(1, age / 0.2))
          const a = (1 - sstep(0.8, 1, u)) * fade
          c.scale(k * s, k * s)
          c.fillStyle = rgba(mix(pal.deep, MINT, 0.15), 0.85 * a)
          c.strokeStyle = rgba(MINT, 0.85 * a)
          c.lineWidth = 0.08
          c.beginPath()
          c.arc(0, 0, 0.9, 0, TAU)
          c.fill()
          c.stroke()
          const p = clamp((age - 0.08) / 0.3, 0, 1)
          c.lineCap = 'round'
          c.lineJoin = 'round'
          c.lineWidth = 0.2
          c.strokeStyle = rgba(WHITE, a)
          c.beginPath()
          c.moveTo(-0.42, 0.02)
          const p1 = Math.min(1, p / 0.4)
          c.lineTo(-0.42 + 0.3 * p1, 0.02 + 0.3 * p1)
          if (p > 0.4) {
            const p2 = (p - 0.4) / 0.6
            c.lineTo(-0.12 + 0.56 * p2, 0.32 - 0.62 * p2)
          }
          c.stroke()
          break
        }
        case 'motion': {
          const a = Math.sin(u * Math.PI) * fade
          c.globalCompositeOperation = 'lighter'
          c.lineCap = 'round'
          c.scale(f.dir ?? 1, 1)
          this.glow(c, () => c.arc(-s * 0.6, 0, s, -0.6, 0.6), pal.light, R * 0.016, 0.7 * a)
          break
        }
        case 'ripple': {
          c.globalCompositeOperation = 'lighter'
          const r = R * (0.95 + u * 0.42)
          this.glow(c, () => c.arc(0, 0, r, 0, TAU), pal.light, R * 0.02 * (1 - u * 0.6), (1 - u) * 0.65 * fade)
          break
        }
        case 'mote':
        case 'blip': {
          const a = Math.sin(u * Math.PI) * fade * (f.kind === 'blip' ? this.mix.search : 0.85)
          if (a <= 0.004) break
          c.globalCompositeOperation = 'lighter'
          const col = f.color ?? pal.light
          const g = c.createRadialGradient(0, 0, 0, 0, 0, s * 2)
          g.addColorStop(0, rgba(WHITE, a))
          g.addColorStop(0.35, rgba(col, a * 0.8))
          g.addColorStop(1, rgba(col, 0))
          c.fillStyle = g
          c.beginPath()
          c.arc(0, 0, s * 2, 0, TAU)
          c.fill()
          break
        }
      }
      c.restore()
    }
  }
}
