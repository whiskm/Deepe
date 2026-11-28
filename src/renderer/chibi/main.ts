import type { LimitState, SettingsBundle } from '../../shared/api'
import svgRaw from './deepe.svg?raw'

const NS = 'http://www.w3.org/2000/svg'
const root = document.getElementById('deepe') as HTMLDivElement
const art = document.getElementById('art') as HTMLDivElement

let values: Record<string, string | number | boolean> = {}
let sleeping = false
let lastPoke = 0
let lastInput = Date.now()

/* ------------------------------ сборка рига ------------------------------ */

art.innerHTML = svgRaw
const svg = art.querySelector('svg') as SVGSVGElement
svg.removeAttribute('width')
svg.removeAttribute('height')
svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')

function q(id: string): Element | null {
  return svg.querySelector(`#${id}`)
}

function makeGroup(id: string): SVGGElement {
  const group = document.createElementNS(NS, 'g') as SVGGElement
  group.id = id
  return group
}

function wrapMove(ids: string[], wrapper: SVGGElement, inner?: SVGGElement): void {
  const first = ids.map((id) => q(id)).find(Boolean)
  if (!first || !first.parentNode) return
  first.parentNode.insertBefore(wrapper, first)
  if (inner) wrapper.appendChild(inner)
  const target = inner ?? wrapper
  for (const id of ids) {
    const element = q(id)
    if (element) target.appendChild(element)
  }
}

// тело: ноги, юбка, опущенная рука, матроска
const bodyScale = makeGroup('body-scale')
wrapMove(['legs', 'skirt', 'far-hand', 'sailor-smock'], bodyScale)

// голова: плавники-уши, лицо, глаза, рот, чёлка, заколка
const head = makeGroup('head')
const headMotion = makeGroup('head-motion')
wrapMove(['fins', 'face', 'eyes', 'mouth', 'hair-front', 'star-clip'], head, headMotion)

// глаза: обёртки для моргания и группа зрачков для взгляда
for (const side of ['left', 'right']) {
  const eye = q(`eye-${side}`)
  if (!eye || !eye.parentNode) continue
  const wrap = makeGroup(`eye-${side}-wrap`)
  eye.parentNode.insertBefore(wrap, eye)
  wrap.appendChild(eye)
  const children = Array.from(eye.children)
  if (children.length > 2) {
    const pupil = makeGroup(`eye-${side}-pupil`)
    pupil.setAttribute('class', 'eye-pupil')
    eye.insertBefore(pupil, children[1])
    for (const child of children.slice(1, -1)) pupil.appendChild(child)
  }
}

/* ------------------------------ утилиты ------------------------------ */

function num(key: string, fallback: number): number {
  const v = values[key]
  return typeof v === 'number' ? v : fallback
}

function flag(key: string, fallback: boolean): boolean {
  const v = values[key]
  return typeof v === 'boolean' ? v : fallback
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
}

function mix(hex: string, target: 'white' | 'black', amount: number): string {
  const [r, g, b] = hexToRgb(hex)
  const t = target === 'white' ? 255 : 0
  const to = (c: number): number => Math.round(c + (t - c) * amount)
  return `#${[to(r), to(g), to(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function setStops(id: string, colors: string[]): void {
  const stops = svg.querySelectorAll<SVGStopElement>(`#${id} stop`)
  stops.forEach((stop, index) => {
    const color = colors[index]
    if (color) stop.setAttribute('stop-color', color)
  })
}

/* ------------------------------ настройки ------------------------------ */

function apply(bundle: SettingsBundle): void {
  values = bundle.values
  const hair = String(values['character.hairColor'] ?? '#4B5BBF')
  const skin = String(values['character.skinColor'] ?? '#FFE3D3')
  const accent = String(values['character.accentColor'] ?? '#8FB8FF')

  root.style.setProperty('--hair', hair)
  root.style.setProperty('--skin', skin)
  root.style.setProperty('--accent', accent)
  root.style.setProperty('--breath-speed', String(num('character.breathSpeed', 1)))
  root.style.opacity = String(num('character.opacity', 1))

  const headScale = num('character.headScale', 1)
  const bodyScaleValue = num('character.bodyScale', 1)
  const eyeScale = num('character.eyeScale', 1)

  const headGroup = q('head') as SVGGElement | null
  if (headGroup) {
    headGroup.style.transformBox = 'view-box'
    headGroup.style.transformOrigin = '300px 360px'
    headGroup.style.transform = `rotate(var(--head-tilt)) scale(${headScale})`
  }
  const bodyGroup = q('body-scale') as SVGGElement | null
  if (bodyGroup) {
    bodyGroup.style.transformBox = 'view-box'
    bodyGroup.style.transformOrigin = '300px 600px'
    bodyGroup.style.transform = `scale(${bodyScaleValue})`
  }
  for (const side of ['left', 'right']) {
    const eye = q(`eye-${side}`) as SVGGElement | null
    if (!eye) continue
    const angle = -12
    const origin = side === 'left' ? '244px 231px' : '336px 204px'
    eye.style.transformBox = 'view-box'
    eye.style.transformOrigin = origin
    eye.style.transform = `rotate(${angle}deg) scale(${eyeScale})`
  }

  setStops('hair', [mix(hair, 'black', 0.35), hair, mix(hair, 'white', 0.5)])
  setStops('skin', [
    mix(skin, 'black', 0.1),
    mix(skin, 'white', 0.35),
    mix(skin, 'white', 0.45),
    mix(skin, 'black', 0.05)
  ])
  svg.style.filter = flag('character.shadow', true) ? '' : 'none'
}

void window.deepe.getSettings().then(apply)
window.deepe.onSettings(apply)

/* ------------------------------ моргание ------------------------------ */

function scheduleBlink(): void {
  const min = num('character.blinkMin', 2.4) * 1000
  const max = Math.max(min + 500, num('character.blinkMax', 7) * 1000)
  const delay = min + Math.random() * (max - min)
  window.setTimeout(() => {
    blink()
    scheduleBlink()
  }, delay)
}

function blink(): void {
  if (sleeping) return
  root.classList.add('blinking')
  window.setTimeout(() => root.classList.remove('blinking'), 110)
  if (Math.random() < 0.15) {
    window.setTimeout(() => {
      root.classList.add('blinking')
      window.setTimeout(() => root.classList.remove('blinking'), 95)
    }, 170)
  }
}

/* ------------------------------ простые жесты ------------------------------ */

function waveHello(): void {
  const delay = 18000 + Math.random() * 22000
  window.setTimeout(() => {
    if (!sleeping) {
      root.classList.add('waving')
      window.setTimeout(() => root.classList.remove('waving'), 1750)
      window.setTimeout(() => root.classList.add('happy'), 200)
      window.setTimeout(() => root.classList.remove('happy'), 1000)
    }
    waveHello()
  }, delay)
}

function idleLook(): void {
  const delay = 9000 + Math.random() * 14000
  window.setTimeout(() => {
    if (!sleeping) {
      const intensity = num('character.emotionIntensity', 80) / 100
      const dir = Math.random() > 0.5 ? 1 : -1
      root.style.setProperty('--head-tilt', `${(dir * 5 * intensity).toFixed(2)}deg`)
      root.style.setProperty('--gaze-x', `${(dir * 5 * intensity).toFixed(2)}px`)
      window.setTimeout(() => {
        root.style.setProperty('--head-tilt', '0deg')
        root.style.setProperty('--gaze-x', '0px')
      }, 1400)
    }
    idleLook()
  }, delay)
}

/* ------------------------------ режимы ------------------------------ */

void window.deepe.getStatus().then((status) => {
  if (status.presence !== 'awake') {
    sleeping = true
    root.classList.add('sleeping')
  }
})

window.deepe.onMode((mode) => {
  if (mode === 'sleep') {
    sleeping = true
    root.classList.add('sleeping')
    root.classList.remove('working', 'pilot')
  } else if (mode === 'wake') {
    sleeping = false
    root.classList.remove('sleeping')
    root.classList.add('waking')
    window.setTimeout(() => root.classList.remove('waking'), 800)
  } else if (mode === 'awake') {
    sleeping = false
    root.classList.remove('sleeping', 'working', 'pilot')
  } else if (mode === 'working') {
    root.classList.add('working')
  } else if (mode === 'pilot') {
    sleeping = false
    root.classList.remove('sleeping')
    root.classList.add('pilot', 'working')
  } else if (mode === 'success') {
    root.classList.add('happy', 'success')
    window.setTimeout(() => root.classList.remove('success'), 1500)
    window.setTimeout(() => root.classList.remove('happy'), 1500)
  } else if (mode === 'error') {
    root.classList.add('error')
    window.setTimeout(() => root.classList.remove('error'), 1500)
  }
})

/* ------------------------------ взгляд ------------------------------ */

window.deepe.onCursor(({ dx, dy }) => {
  if (!flag('character.followCursor', true) || sleeping) return
  const k = 0.35 + 0.65 * (num('character.emotionIntensity', 80) / 100)
  const ex = Math.max(-1, Math.min(1, dx / 380))
  const ey = Math.max(-1, Math.min(1, dy / 380))
  root.style.setProperty('--gaze-x', `${(ex * 9 * k).toFixed(2)}px`)
  root.style.setProperty('--gaze-y', `${(ey * 7 * k).toFixed(2)}px`)
  root.style.setProperty('--head-tilt', `${(ex * 4.5 * k).toFixed(2)}deg`)
})

/* ------------------------------ мышь ------------------------------ */

let hover = false

document.addEventListener('mousemove', (e) => {
  const el = document.elementFromPoint(e.clientX, e.clientY)
  const over = Boolean(el && (el as Element).closest('#art'))
  if (over !== hover) {
    hover = over
    window.deepe.setInteractive(over)
    root.classList.toggle('hover', over)
  }
  if (Date.now() - lastInput > 2500) {
    lastInput = Date.now()
    window.deepe.activity()
  }
})

document.addEventListener('mouseleave', () => {
  if (hover) {
    hover = false
    window.deepe.setInteractive(false)
    root.classList.remove('hover')
  }
})

let down: { sx: number; sy: number; t: number; dragging: boolean } | null = null

art.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  down = { sx: e.screenX, sy: e.screenY, t: Date.now(), dragging: false }
  window.deepe.dragStart(e.clientX, e.clientY)
})

art.addEventListener('pointermove', (e) => {
  if (!down) return
  const dist = Math.hypot(e.screenX - down.sx, e.screenY - down.sy)
  if (!down.dragging && dist > 6) {
    down.dragging = true
    root.classList.add('dragging')
  }
})

art.addEventListener('pointerup', (e) => {
  if (!down) return
  const { sx, sy, t, dragging } = down
  const dist = Math.hypot(e.screenX - sx, e.screenY - sy)
  const quick = Date.now() - t < 420
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
  if (!dragging && dist < 7 && quick) {
    const now = Date.now()
    if (now - lastPoke > 350) {
      lastPoke = now
      root.classList.add('poke', 'happy')
      window.setTimeout(() => root.classList.remove('poke'), 460)
      window.setTimeout(() => root.classList.remove('happy'), 900)
    }
    window.deepe.chibiClick()
  }
})

art.addEventListener('pointercancel', () => {
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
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
    state.window === 'day'
      ? `Остаток дневного лимита: ${percent}%`
      : `Остаток недельного лимита: ${percent}%`
}

void window.deepe.limitsState().then(applyLimits)
window.deepe.onLimits(applyLimits)

scheduleBlink()
waveHello()
idleLook()
