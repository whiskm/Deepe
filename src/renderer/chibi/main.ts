import type { LimitState, SettingsBundle, ShowcaseItem, WalkState } from '../../shared/api'
import { hasClickRules, parseClickRules, type ClickCounterState, type ClickMods } from '../../shared/clicks'
import { droppedPaths, guardWindowDrop } from '../shared/attachments'
import type { ImmerseOp } from '../../shared/immersion'
import { BASE_H, BASE_W, mascotPadding, roomFractions, scaleKeyFor } from '../../shared/layout'
import fallbackSvg from './deepe.svg?raw'
import type { SkinOption } from '../../shared/plugins'
import { resolveRig, wantedSkin } from './skin'
import { OrbMascot } from './orb'
import { bindTourMark } from '../shared/tour-mark'
import type { MascotPlayer, MascotPlayerClass, MascotStateDef } from './player'

declare global {
  interface Window {
    DeepeMascot?: MascotPlayerClass
  }
}

type DeepeMascotInstance = MascotPlayer

const root = document.getElementById('deepe') as HTMLDivElement
const mascotEl = document.getElementById('mascot') as HTMLDivElement
const fallbackEl = document.getElementById('fallback') as HTMLDivElement
const clickCounterEl = document.getElementById('clickCounter') as HTMLDivElement
const clickCountEl = document.getElementById('clickCount') as HTMLSpanElement
const clickTargetEl = document.getElementById('clickTarget') as HTMLSpanElement
const clickModsEl = document.getElementById('clickMods') as HTMLSpanElement
const assetBase = window.location.protocol === 'file:' ? 'deepe://mascot/' : '../mascot/'
/** Насколько Дипи увеличивается под курсором. Плеер рисует её крупнее сам, поэтому картинка остаётся чёткой. */
const HOVER_ZOOM = 1.06

/** Рамка Дипи внутри окна: вокруг прозрачные поля (src/shared/layout.ts). CSS кладёт шкалу и запасную картинку в рамку. */
const ROOM = roomFractions()
document.documentElement.style.setProperty('--room-side', `${(ROOM.side * 100).toFixed(3)}%`)
document.documentElement.style.setProperty('--room-top', `${(ROOM.top * 100).toFixed(3)}%`)
document.documentElement.style.setProperty('--room-bottom', `${(ROOM.bottom * 100).toFixed(3)}%`)
let fallbackPose: HTMLImageElement | null = null
let fallbackTimer: number | undefined

let values: Record<string, string | number | boolean> = {}
let mascot: DeepeMascotInstance | null = null
/** Плеер сразу после создания, до ready: вызовы «Погружения» он сам отложит до загрузки ассетов. */
let playerRef: DeepeMascotInstance | null = null
/** Размер облика из настроек (character.scale или character.orbScale): во сколько раз просили увеличить персонажа. */
let requestedScale = 1
/** фоновое состояние (имя позы плеера): idle, sleep, thinking, read, … */
let hidden = false
let receivedPresence = false
let receivedMode = false
let base = 'idle'
let hovered = false
let lowLimit = false
let lastPoke = 0
let lastInput = Date.now()
/** Последний клик по Дипи: клики чаще, чем раз в POKE_MS, — «тычки», от них она злится. */
let lastClick = 0
/** Последний клик, пока Дипи занята (busyNow): частые клики тогда только не мигают диалогом. */
let lastBusyClick = 0
const POKE_MS = 900
/** Ушки дёргаются, когда курсор приходит к Дипи, но не чаще раза в 15 с. */
let lastTwitch = 0
/**
 * Позы инструментов (чтение, печать, поиск, взгляд на экран) держатся не меньше HOLD_MS:
 * list_dir или read_file выполняются за миллисекунды, и поза иначе не успевала появиться.
 */
const HOLD_MS = 1800
const HELD = new Set(['read', 'type', 'search', 'look-screen', 'low-limit'])
let heldUntil = 0
let holdTimer: number | undefined
/** После ответа хвост бодро поднят (tail-up), после ошибки опущен (tail-low), потом обычный покой. */
let afterglow: { pose: string; until: number } | null = null
let afterglowTimer: number | undefined
const AFTERGLOW_MS = 12000
/** Идёт задача «Погружения»: позы этапов задаёт main (src/main/immerseMascot.ts), «думает» из чата их не перебивает. */
let immersed = false

function flag(key: string, fallback: boolean): boolean {
  const v = values[key]
  return typeof v === 'boolean' ? v : fallback
}

function num(key: string, fallback: number): number {
  const v = Number(values[key])
  return Number.isFinite(v) ? v : fallback
}

/** В настройках есть включённые правила кликов: каждый клик (даже частый) уходит в main и считается. */
function clickRulesOn(): boolean {
  return hasClickRules(parseClickRules(values['clicks.rules']))
}

let clickCounterTimer: number | undefined
/** Счётчик кликов над Дипи: новое значение или null — спрятать; сам гаснет по таймауту clicks.counterHideMs. */
function applyClickCounter(state: ClickCounterState | null): void {
  window.clearTimeout(clickCounterTimer)
  if (!state || !Number.isFinite(state.count)) {
    clickCounterEl.hidden = true
    return
  }
  clickCountEl.textContent = String(state.count)
  clickTargetEl.textContent = state.target && state.target > 0 ? ` / ${state.target}` : ''
  const modsText = state.mods.map((m) => (m === 'ctrl' ? 'Ctrl' : m === 'alt' ? 'Alt' : 'Shift')).join('+')
  clickModsEl.textContent = modsText
  clickModsEl.hidden = !modsText
  clickCounterEl.hidden = false
  clickCounterEl.classList.remove('pop')
  void clickCounterEl.offsetWidth
  clickCounterEl.classList.add('pop')
  const hideMs = Math.max(300, num('clicks.counterHideMs', 1500))
  clickCounterTimer = window.setTimeout(() => {
    clickCounterEl.hidden = true
  }, hideMs)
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
  mascotEl.replaceChildren()
  mascotEl.append(fallbackEl)
  fallbackPose = document.createElement('img')
  fallbackPose.alt = ''
  fallbackPose.draggable = false
  fallbackPose.onload = () => { if (svg) svg.style.display = 'none' }
  fallbackPose.onerror = () => { if (svg) svg.style.display = '' }
  fallbackEl.append(fallbackPose)
  showBase()
}

function showFallbackPose(state: string): void {
  if (!fallbackPose || fallbackEl.dataset.state === state) return
  const pose = state === 'cry' ? 'sad' : state === 'laugh' ? 'happy' : state
  fallbackEl.dataset.state = state
  fallbackPose.src = assetBase + 'poses/' + pose + '.webp'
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
  // позы attentive больше нет: под курсором Дипи просто чуть крупнее (HOVER_ZOOM)
  attentive: 'idle',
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
/** Окно идёт по экрану: играем walk/run, фон и реакции ждут до остановки. */
let walking: WalkState | null = null
let showcaseQueue: ShowcaseItem[] = []
let showcaseTimer = 0

function stopShowcase(): void {
  window.clearTimeout(showcaseTimer)
  showcaseQueue = []
  showcasing = false
}

/* ------------------------------ анимации плагинов ------------------------------ */

/** CSS-оверлеи анимаций плагинов (host.chibi.addAnimation): имя → css, класс `.pafx-<name>`. */
const pluginAnims = new Map<string, string>()
const pluginAnimStyles = new Map<string, HTMLStyleElement>()
let fxLayer: HTMLDivElement | null = null


function fx(): HTMLDivElement {
  if (!fxLayer) {
    fxLayer = document.createElement('div')
    fxLayer.id = 'pluginfx'
    fxLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:40;overflow:hidden;'
    document.body.append(fxLayer)
  }
  return fxLayer
}

/** Проиграть анимацию плагина: оверлей с классом `pafx-<name>` на ms миллисекунд. */
function playPluginAnim(name: string, ms: number): void {
  const css = pluginAnims.get(name)
  if (!css) return
  const overlay = document.createElement('div')
  overlay.className = `pafx-${name}`
  overlay.style.cssText = 'position:absolute;inset:0;'
  fx().append(overlay)
  window.setTimeout(() => overlay.remove(), Math.max(300, ms))
}

window.deepe.onPluginAnim((msg) => {
  for (const item of msg.remove ?? []) {
    for (const layer of Array.from(fxLayer?.children ?? [])) {
      if (layer.className === 'pafx-' + item) layer.remove()
    }
    pluginAnims.delete(item)
    pluginAnimStyles.get(item)?.remove()
    pluginAnimStyles.delete(item)
  }
  for (const item of msg.add ?? []) {
    if (!item.name) continue
    pluginAnimStyles.get(item.name)?.remove()
    pluginAnims.set(item.name, String(item.css ?? ''))
    if (item.css) {
      const style = document.createElement('style')
      style.textContent = item.css
      document.head.append(style)
      pluginAnimStyles.set(item.name, style)
    }
  }
})

/** Проиграть одну анимацию из очереди. Возвращает время до следующей, мс. */
function playShowcaseItem(item: ShowcaseItem): number {
  if (item.css !== undefined && pluginAnims.has(item.name)) {
    playPluginAnim(item.name, item.ms)
    return item.ms
  }
  if (!mascot) return 0
  // по прямой просьбе показываем всё, даже при низкой интенсивности эмоций
  const calm = mascot.o.calm
  mascot.o.calm = false
  try {
    if (item.kind === 'effect') {
      mascot.effect(item.name)
    } else {
      const def = playerStates()?.[item.name]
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

/** Состояния работающего плеера: у сферы и модельки одни имена, длительности реакций свои. */
function playerStates(): Record<string, MascotStateDef> | undefined {
  return loadedForm === 'orb' ? OrbMascot.STATES : window.DeepeMascot?.STATES
}

// От микрофона сюда приходит только уровень сигнала, без звука и расшифровки.
const voiceBubble = document.createElement('div')
voiceBubble.className = 'voice-bubble'
voiceBubble.setAttribute('aria-hidden', 'true')
const voiceBars = Array.from({ length: 5 }, () => document.createElement('i'))
voiceBubble.append(...voiceBars)
root.append(voiceBubble)
let voiceTimeout = 0

window.deepe.onVoicePhase((phase, level) => {
  if (phase !== root.dataset.voice) {
    clearTimeout(voiceTimeout)
    root.dataset.voice = phase
    if (!immersed) showBase()
    if (phase === 'ready') {
      if (!immersed && base === 'idle' && !matchMedia('(prefers-reduced-motion: reduce)').matches) react('happy')
      voiceTimeout = window.setTimeout(() => { root.dataset.voice = 'idle' }, 1300)
    }
  }
  root.style.setProperty('--sound', String(level))
  if (phase === 'listening') {
    const t = performance.now() / 150
    voiceBars.forEach((bar, i) => {
      const envelope = 1 - 0.14 * Math.abs(i - 2)
      bar.style.transform = 'scaleY(' + (0.15 + level * envelope * (0.68 + 0.3 * Math.sin(t + i * 2))) + ')'
    })
  }
})

/** Поза, которую надо показывать в покое с учётом низкого лимита. */
function effectiveBase(): string {
  if (!immersed && (base === 'idle' || base === 'listening')) {
    if (root.dataset.voice === 'listening') return 'listening'
    if (root.dataset.voice === 'recognizing') return 'thinking'
  }
  if (base === 'idle') {
    if (lowLimit) return 'low-limit'
    if (afterglow && Date.now() < afterglow.until) return afterglow.pose
  }
  return base
}

/** Поза после прогулки: в «Погружении» поза этапа (блокнот, киты, облачко), иначе фоновая. */
function restPose(): string {
  return (immersed && mascot?.stagePose) || effectiveBase()
}

/** Хвост вверх после ответа, вниз после ошибки: через AFTERGLOW_MS снова обычный покой. */
function setAfterglow(pose: 'tail-up' | 'tail-low' | null): void {
  window.clearTimeout(afterglowTimer)
  afterglow = pose ? { pose, until: Date.now() + AFTERGLOW_MS } : null
  if (pose) {
    afterglowTimer = window.setTimeout(() => {
      afterglow = null
      showBase()
    }, AFTERGLOW_MS + 50)
  }
}

function showBase(): void {
  const target = effectiveBase()
  // на ходу фон не меняем: main сам останавливает прогулку перед сном, управлением ПК и перетаскиванием
  if (walking) return
  if (!mascot) {
    if (fallbackTimer === undefined || URGENT.has(target)) {
      window.clearTimeout(fallbackTimer)
      fallbackTimer = undefined
      showFallbackPose(target)
    }
    return
  }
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
  window.clearTimeout(holdTimer)
  holdTimer = undefined
  const now = Date.now()
  // быстрый инструмент: «думает» и «покой» подождут, пока поза инструмента покажется
  if (HELD.has(base) && now < heldUntil && (state === 'thinking' || state === 'idle')) {
    holdTimer = window.setTimeout(() => {
      holdTimer = undefined
      base = state
      showBase()
    }, heldUntil - now)
    return
  }
  if (HELD.has(state) && state !== base) heldUntil = now + HOLD_MS
  // остановка по лимиту расходов: грустный взгляд в кошелёк держится, даже если сразу пришёл «покой»
  if (state === 'low-limit' && state !== base) heldUntil = now + 6000
  base = state
  showBase()
}

function react(name: string): boolean {
  // во время показа анимаций и прогулки реакции не перебивают их
  if (showcasing || walking) return false
  const intensity = num('character.emotionIntensity', 80)
  // без эмоций: только фоновые позы
  if (intensity <= 0 && name !== 'waking') return false
  if (!mascot) {
    if (!fallbackPose) return false
    showFallbackPose(name)
    window.clearTimeout(fallbackTimer)
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = undefined
      showBase()
    }, 2200)
    return true
  }
  try {
    // в «Погружении» после реакции плеер вернётся в позу этапа (её запомнил immerseStage)
    if (!immersed) mascot.persist = effectiveBase()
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

/**
 * --ui-scale — во сколько раз увеличены элементы поверх персонажа (шкала лимита).
 * Окно растёт по формуле BASE_W * scale, но main урезает его до 5% площади экрана,
 * поэтому берём фактическое увеличение окна: иначе на маленьком экране шкала
 * перерастёт персонажа. При старте и при каждом ресайзе значение пересчитывается.
 */
function syncUiScale(): void {
  // рамка Дипи без прозрачных полей
  const boxW = window.innerWidth * (1 - 2 * ROOM.side)
  const boxH = window.innerHeight * (1 - ROOM.top - ROOM.bottom)
  const fit = Math.min(boxW / BASE_W, boxH / BASE_H)
  const scale = Number.isFinite(fit) && fit > 0 ? Math.min(requestedScale, fit) : requestedScale
  document.documentElement.style.setProperty('--ui-scale', String(scale))
}

window.addEventListener('resize', syncUiScale)

function applyMascotOptions(): void {
  if (!mascot) return
  mascot.speed = Math.min(2, Math.max(0.5, num('character.breathSpeed', 1)))
  mascot.o.shadow = flag('character.shadow', false)
  mascot.o.blinkMin = num('character.blinkMin', 2.4)
  mascot.o.blinkMax = num('character.blinkMax', 7)
  mascot.o.calm = num('character.emotionIntensity', 80) < 30
  const fps = Number(values['character.fps'] ?? 60)
  mascot.maxFps = Number.isFinite(fps) && fps > 0 ? fps : 0
  mascot.sleepFps = 30
  // сфера берёт цвета из акцентного цвета; моделька это поле не читает
  mascot.o.accent = String(values['character.accentColor'] ?? '#C4B5FD')
}

/** Скин, с которым создан плеер; null: плеер ещё не создавался. Смена скина перезагружает окно. */
let loadedSkin: string | null = null
let skinList: SkinOption[] = []
/**
 * Облик, с которым создан плеер (character.form): 'chibi' моделька Дипи, 'orb' сфера; null: ещё не создавался.
 * Смена облика перезагружает окно: плеер создаётся один раз, состояние окно берёт из main.
 */
let loadedForm: 'chibi' | 'orb' | null = null

function formOf(v: Record<string, string | number | boolean>): 'chibi' | 'orb' {
  return v['character.form'] === 'orb' ? 'orb' : 'chibi'
}

function checkSkin(): void {
  if (loadedForm !== null && formOf(values) !== loadedForm) {
    window.location.reload()
    return
  }
  // у сферы скина нет: смена скина её не трогает
  if (loadedSkin === null || loadedForm === 'orb') return
  const want = wantedSkin(String(values['character.skin'] ?? ''), skinList)
  // плеер грузит позы один раз при создании: новый скин: новое окно, состояние берётся из main
  if (want !== loadedSkin) window.location.reload()
}

window.deepe.onPluginsChanged((view) => {
  skinList = view.skins
  checkSkin()
})

function apply(bundle: SettingsBundle): void {
  values = bundle.values
  checkSkin()
  requestedScale = num(scaleKeyFor(values['character.form']), 1)
  syncUiScale()
  root.style.setProperty('--accent', String(values['character.accentColor'] ?? '#8FB8FF'))
  root.style.opacity = String(typeof values['character.opacity'] === 'number' ? values['character.opacity'] : 1)
  applyMascotOptions()
}

void window.deepe.getSettings().then(apply)
window.deepe.onSettings(apply)

/* ------------------------------ инициализация ------------------------------ */

async function init(): Promise<void> {
  const status = await window.deepe.getStatus()
  if (!receivedPresence) hidden = status.presence === 'hidden'
  if (!receivedMode) {
    if (status.presence !== 'awake') base = 'sleep'
    else if (status.pilot) base = 'pilot'
    else if (status.busy) base = 'thinking'
  }
  const [settings, plugins] = await Promise.all([window.deepe.getSettings(), window.deepe.pluginsList()])
  if (formOf(settings.values) === 'orb') {
    initOrb()
    return
  }
  loadedForm = 'chibi'
  if (!hasWebGL2() || !window.DeepeMascot) {
    initFallback()
    return
  }
  skinList = plugins.skins
  const skinValue = String(settings.values['character.skin'] ?? '')
  loadedSkin = wantedSkin(skinValue, skinList)
  const skin = await resolveRig(skinValue, skinList, assetBase)
  try {
    const player = new window.DeepeMascot(mascotEl, {
      base: skin.base,
      rig: skin.rig,
      initialState: effectiveBase(),
      // поля вокруг рамки: при качании и прыжках Дипи не обрезается краем окна
      padding: mascotPadding(),
      lookAtPointer: false,
      autoIdle: true,
      shadow: false,
      // злится с четвёртого частого клика (первый клик — приветствие, дальше «тычки»)
      angerAfter: 2.5,
      maxTextures: 14
    })
    // До ready входящие режимы обновляют base, не меняя незагруженные слои плеера.
    playerRef = player
    await player.ready
    mascot = player
    mascot.zoom = hovered ? HOVER_ZOOM : 1
    ;(window as unknown as { __deepeMascot?: DeepeMascotInstance }).__deepeMascot = mascot
    applyMascotOptions()
    showBase()
    if (hidden) mascot.pause()
  } catch (err) {
    console.error('[chibi] mascot init failed', err)
    mascot = null
    initFallback()
  }
}

/** Облик «Сфера»: Canvas 2D, WebGL не нужен. Команды те же, что у модельки, поэтому всё ниже работает без изменений. */
function initOrb(): void {
  loadedForm = 'orb'
  root.classList.add('orb')
  try {
    const player = new OrbMascot(mascotEl, { initialState: effectiveBase(), angerAfter: 2.5, autoIdle: true })
    playerRef = player
    mascot = player
    mascot.zoom = hovered ? HOVER_ZOOM : 1
    ;(window as unknown as { __deepeMascot?: DeepeMascotInstance }).__deepeMascot = mascot
    applyMascotOptions()
    showBase()
    if (hidden) mascot.pause()
  } catch (err) {
    // запасная картинка нарисует модельку, а она выключена: вместо неё неподвижный круг из CSS
    console.error('[chibi] orb init failed', err)
    mascot = null
    playerRef = null
    root.classList.add('orb-still')
  }
}

/* ------------------------------ режимы ------------------------------ */

window.deepe.onPresence((presence) => {
  receivedPresence = true
  hidden = presence === 'hidden'
  if (hidden) {
    finishPointer(null)
    mascot?.pause()
  } else {
    mascot?.resume()
  }
})

// подпись над Дипи от main: «📱 Задача с телефона»
const badge = document.getElementById('badge')
window.deepe.onChibiBadge((text) => {
  if (!badge) return
  badge.textContent = text
  badge.hidden = !text
})

window.deepe.onMode((mode) => {
  receivedMode = true
  // анимация плагина как режим (своя эмоция/реакция): играем оверлеем
  if (pluginAnims.has(mode)) {
    playPluginAnim(mode, 2200)
    return
  }
  // «Погружение»: позы этапов задаёт main; «думает», покой и грусть после ошибки покажет слой китов (immerseEnd)
  if (immersed && ['working', 'thinking', 'awake', 'idle', 'done', 'error'].includes(mode)) return
  if (mode === 'done') {
    // задача закончена: звук (если включён), хвост бодро поднят, потом покой; эмоцию уже показал тег ответа
    if (flag('ui.sound', false)) chime()
    setAfterglow('tail-up')
    setBase('idle')
    return
  }
  if (mode === 'working') setAfterglow(null)
  if (mode === 'error') setAfterglow('tail-low')
  if (mode === 'sleep' && yawnIntoSleep()) return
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

/** Засыпает из покоя: сначала зевает, потом сон (раньше сон включался сразу и yawn сам не играл). */
function yawnIntoSleep(): boolean {
  if (!mascot || walking || showcasing || immersed || base === 'sleep') return false
  if (num('character.emotionIntensity', 80) <= 0) return false
  const st = mascot.state
  if (!['idle', 'tail-up', 'tail-low', 'listening', 'low-limit'].includes(st)) return false
  base = 'sleep'
  setAfterglow(null)
  try {
    mascot.persist = 'sleep'
    mascot.play('yawn')
  } catch {
    showBase()
  }
  return true
}

/* ------------------------------ «Погружение» ------------------------------ */

function applyImmerse(op: ImmerseOp): void {
  const player = mascot ?? playerRef
  if (op.op === 'start') {
    immersed = true
    setAfterglow(null)
    if (showcasing) stopShowcase()
  }
  if (op.op === 'end') immersed = false
  if (!player) return
  try {
    switch (op.op) {
      case 'start':
        player.immerse({ helpers: op.helpers, stage: op.stage })
        break
      case 'stage':
        player.immerseStage(op.stage, op.helpers ? { helpers: op.helpers } : {})
        break
      case 'talk':
        player.helperTalk(op.slot, op.check ? { check: true } : {})
        break
      case 'fail':
        player.helperFail(op.slot)
        break
      case 'end':
        player.immerseEnd(op.kind)
        // после выхода плеер сам ставит покой; фон приложения тоже покой
        base = 'idle'
        break
    }
  } catch (err) {
    console.warn('[chibi] immerse failed', op, err)
  }
}

window.deepe.onImmerse(applyImmerse)

/** Последняя скорость, которую отправили в main: шлём только изменения. */
let sentVelocity = 0
/** Сколько px прогулки уже пройдено (по скорости шага плеера): по остатку пути решаем, когда тормозить. */
let walked = 0
/** Дипи уже тормозит перед остановкой; stopSent — main знает, что она встала. */
let braking = false
let stopSent = false

/** Начать торможение: плеер сбрасывает темп и доигрывает шаг до «ноги рядом», окно едет вместе с ней. */
function startBraking(): void {
  if (!mascot || braking) return
  braking = true
  try {
    // поза после остановки: в «Погружении» поза этапа, иначе фоновая
    mascot.play(restPose())
  } catch {
    mascot.stopWalk()
    showBase()
  }
}

/**
 * Каждый кадр плеера (dt — время плеера, с учётом скорости анимаций). Считаем пройденный путь и заранее
 * начинаем тормозить, чтобы ноги остановились там же, где окно. Скорость шлём в main, только когда она изменилась.
 */
function reportWalkVelocity(dt: number): void {
  if (!walking || !mascot) return
  const v = mascot.walkVelocity()
  const dir = walking.dir ?? 1
  const along = Math.sign(v) === dir ? Math.abs(v) : 0
  walked += along * (dt / (mascot.speed > 0 ? mascot.speed : 1))
  const left = (walking.distance ?? 0) - walked
  // встать можно только в конце шага. Тормозим, как только точка остановки оказалась не дальше конца пути
  // и меньше чем в шаге от него: ноги встают чуть раньше точки, а не шагают на месте после неё.
  // Торможение короче 2 с, поэтому расчёт — только у конца пути
  if (!braking && walking.distance && along > 0 && left < along * 3 && left - mascot.brakeDistance() < mascot.stepLength()) startBraking()
  if (braking && v === 0) {
    // встала: прогулка закончена здесь
    if (!stopSent) {
      stopSent = true
      sentVelocity = 0
      window.deepe.walkSpeed(0, true, true)
    }
    return
  }
  if (Math.abs(v - sentVelocity) < 0.5) return
  sentVelocity = v
  window.deepe.walkSpeed(v, true)
}

window.deepe.onWalk((state) => {
  if (state.active && state.brake) {
    // «стой»: тормозит на ходу, остаток пути не нужен
    if (walking) startBraking()
    return
  }
  if (state.active) {
    walking = state
    sentVelocity = 0
    walked = 0
    braking = false
    stopSent = false
    if (showcasing) stopShowcase()
    const dir = state.dir ?? 1
    if (!mascot || !mascot.rig?.walk) {
      // запасная картинка: окно едет с расчётной скоростью
      window.deepe.walkSpeed(0, false)
      if (!mascot) showFallbackPose(dir < 0 ? 'look-left' : 'look-right')
      return
    }
    try {
      mascot.walkRate = state.rate && state.rate > 0 ? state.rate : 1
      const name = `${state.pace === 'run' ? 'run' : 'walk'}-${dir < 0 ? 'left' : 'right'}`
      // и при той же позе: новая прогулка отменяет торможение прошлой
      mascot.play(name)
      mascot.o.onTick = reportWalkVelocity
    } catch (err) {
      console.warn('[chibi] cannot walk', err)
      window.deepe.walkSpeed(0, false)
    }
    return
  }
  if (!walking) return
  walking = null
  braking = false
  // сон, перетаскивание, прыжок: окно уже стоит, шагать на месте незачем
  if (state.halt && mascot && mascot.stateDef?.walk2) {
    try {
      mascot.stopWalk()
      mascot.play(restPose())
    } catch {
      showBase()
    }
    return
  }
  // дошла: обратно в текущую фоновую позу (если тормозила заранее, шаг уже почти доигран)
  if (mascot && mascot.stateDef?.walk2) {
    try {
      mascot.play(restPose())
    } catch {
      showBase()
    }
    return
  }
  showBase()
})

void init()

/* ------------------------------ взгляд ------------------------------ */

window.deepe.onCursor(({ dx, dy }) => {
  if (!mascot) return
  if (!flag('character.followCursor', true) || base === 'sleep') {
    mascot.lookAt(null)
    return
  }
  // dx, dy — от точки на 42% высоты рамки Дипи (main считает так же)
  const w = window.innerWidth
  const top = window.innerHeight * ROOM.top
  const boxH = window.innerHeight * (1 - ROOM.top - ROOM.bottom)
  mascot.lookAt(w / 2 + dx, top + boxH * 0.42 + dy)
})

/* ------------------------------ жесты мыши ------------------------------ */

window.deepe.onHover((over) => {
  root.classList.toggle('hover', over)
  if (hovered === over) return
  hovered = over
  if (mascot) mascot.zoom = over ? HOVER_ZOOM : 1
  // заметила курсор: дёрнула ушками (раньше ear-twitch не вызывался ничем, кроме показа по просьбе)
  if (over && mascot && !down && !immersed && Date.now() - lastTwitch > 15000 && ['idle', 'tail-up', 'tail-low'].includes(mascot.state)) {
    lastTwitch = Date.now()
    react('ear-twitch')
  }
})

let down: { sx: number; sy: number; dragging: boolean; id: number } | null = null

/** Фоновые позы работы: ответ, инструменты, управление ПК, запрос разрешения. */
const WORK_POSES = new Set(['thinking', 'read', 'type', 'search', 'look-screen', 'pilot', 'permission'])

/**
 * Дипи чем-то занята: отвечает, работает с инструментами, ведёт «Погружение» или идёт.
 * Тогда клик открывает диалог без приветствия, «ой» и злости; перетаскивание работает как всегда.
 */
function busyNow(): boolean {
  return immersed || walking !== null || WORK_POSES.has(base)
}

function finishPointer(e: PointerEvent | null): void {
  if (!down) return
  if (e && e.pointerId !== down.id) return
  const { sx, sy, dragging, id } = down
  const dist = e ? Math.hypot(e.screenX - sx, e.screenY - sy) : 99
  down = null
  if (mascotEl.hasPointerCapture(id)) mascotEl.releasePointerCapture(id)
  root.classList.remove('dragging')
  window.deepe.dragEnd()
  try {
    mascot?.dragEnd()
    // после приземления — обратно в текущее фоновое состояние, а не всегда в покой.
    // В «Погружении» позу этапа уже выбрал плеер (dragEnd): фон чата там «думает» и перебил бы её
    if (mascot && !immersed) mascot.persist = effectiveBase()
  } catch {
    /* ignore */
  }
  if (e && !dragging && dist <= 6) {
    const mods: ClickMods = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }
    if (busyNow()) {
      // клики во время работы не копятся в «тычки»: после неё первый клик снова просто приветствие
      lastClick = 0
      // частые клики не открывают и не закрывают диалог через раз
      const now = Date.now()
      const rapid = now - lastBusyClick < POKE_MS
      lastBusyClick = now
      if (clickRulesOn()) window.deepe.chibiClick(mods)
      else if (!rapid) window.deepe.chibiClick()
      return
    }
    const now = Date.now()
    const rapid = now - lastClick < POKE_MS
    lastClick = now
    const rulesOn = clickRulesOn()
    // с правилами кликов серия — это команды, а не тычки: «ой» и злости нет, клик всё равно считается
    if (rapid && !rulesOn && mascot && !walking && flag('character.reactToClicks', true) && num('character.emotionIntensity', 80) > 0) {
      // часто тыкают: «ой!», а с четвёртого клика злится (angry). Диалог на тычки не мигает
      if (showcasing) stopShowcase()
      try {
        if (!immersed && !mascot.stateDef?.walk2) mascot.persist = effectiveBase()
        mascot.poke()
      } catch (err) {
        console.warn('[chibi] poke failed', err)
      }
      lastPoke = now
      return
    }
    if (now - lastPoke > 400 && flag('character.reactToClicks', true)) {
      lastPoke = now
      react('greet')
    }
    window.deepe.chibiClick(rulesOn ? mods : undefined)
  }
}

// файл или фото, отпущенные на модельку: вкладываются в текущий чат, main открывает окно чата
guardWindowDrop()
mascotEl.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
})
mascotEl.addEventListener('drop', (e) => {
  e.preventDefault()
  const paths = droppedPaths(e)
  if (paths.length === 0) return
  if (flag('character.reactToClicks', true)) react('greet')
  window.deepe.chibiDropFiles(paths)
})

// правый клик: меню main (окна чата, настройки, статистика, сон, «Спрятать»); без анимаций клика
mascotEl.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  if (down?.dragging) return
  window.deepe.chibiMenu()
})

mascotEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary) return
  if (down) finishPointer(null)
  e.preventDefault()
  // взяли мышкой: показ анимаций заканчивается, дальше обычное поведение
  if (showcasing) stopShowcase()
  down = { sx: e.screenX, sy: e.screenY, dragging: false, id: e.pointerId }
  try {
    // отпускание кнопки придёт сюда, даже если курсор соскочил с окна
    mascotEl.setPointerCapture(e.pointerId)
  } catch {
    /* ignore */
  }
  window.deepe.dragStart(e.clientX, e.clientY)
})

mascotEl.addEventListener('pointermove', (e) => {
  if (!down || e.pointerId !== down.id) return
  if (!(e.buttons & 1)) {
    finishPointer(null)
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
  if (down.dragging) window.deepe.dragMove()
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
mascotEl.addEventListener('pointercancel', (e) => {
  if (down?.id === e.pointerId) finishPointer(null)
})
mascotEl.addEventListener('lostpointercapture', (e) => {
  if (down?.id === e.pointerId && !mascotEl.hasPointerCapture(e.pointerId)) finishPointer(null)
})

document.addEventListener('visibilitychange', () => {
  if (document.hidden) finishPointer(null)
})

document.addEventListener('pointermove', (event) => {
  if (!event.movementX && !event.movementY) return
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
  // индикатор показывает лимит с наименьшим остатком среди лимитов текущего режима (чат или «Погружение»)
  const shown = state.limits.find((l) => l.id === state.gauge)
  gauge.title = shown
    ? `Осталось ${percent}% лимита «${shown.title}» ($${shown.spent.toFixed(4)} из $${shown.usd.toFixed(2)} за ${shown.windowText})`
    : `Осталось ${percent}% лимита`

  const low = percent < 10
  if (low !== lowLimit) {
    lowLimit = low
    showBase()
  }
}

void window.deepe.limitsState().then(applyLimits)
window.deepe.onLimits(applyLimits)
window.deepe.onClickCounter(applyClickCounter)

// подсветка элемента на шаге обучения (src/main/welcome.ts)
bindTourMark()
