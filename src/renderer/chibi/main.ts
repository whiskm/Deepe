import type { LimitState, SettingsBundle } from '../../shared/api'
import svgRaw from './deepe.svg?raw'

const root = document.getElementById('deepe') as HTMLDivElement
const art = document.getElementById('art') as HTMLDivElement

let values: Record<string, string | number | boolean> = {}
let lastPoke = 0
let lastInput = Date.now()

art.innerHTML = svgRaw
const svg = art.querySelector('svg') as SVGSVGElement
svg.removeAttribute('width')
svg.removeAttribute('height')
svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')

// прозрачная зона захвата на всю область персонажа:
// клики работают даже по «пустым» местам внутри силуэта
const hitRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
hitRect.setAttribute('x', '20')
hitRect.setAttribute('y', '8')
hitRect.setAttribute('width', '560')
hitRect.setAttribute('height', '640')
hitRect.setAttribute('fill', 'rgba(0,0,0,0.001)')
hitRect.setAttribute('id', 'hit-area')
svg.insertBefore(hitRect, svg.firstChild)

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

function readStops(id: string): string[] {
  return Array.from(svg.querySelectorAll<SVGStopElement>(`#${id} stop`)).map(
    (stop) => stop.getAttribute('stop-color') ?? '#000000'
  )
}

const originalStops: Record<string, string[]> = {
  hair: readStops('hair'),
  crown: readStops('crown'),
  skin: readStops('skin')
}

function restoreArtColors(): void {
  for (const [id, colors] of Object.entries(originalStops)) setStops(id, colors)
}

function apply(bundle: SettingsBundle): void {
  values = bundle.values
  const hair = String(values['character.hairColor'] ?? '#4B5BBF')
  const skin = String(values['character.skinColor'] ?? '#FFE3D3')
  const accent = String(values['character.accentColor'] ?? '#8FB8FF')

  root.style.setProperty('--hair', hair)
  root.style.setProperty('--skin', skin)
  root.style.setProperty('--accent', accent)
  root.style.setProperty('--float-speed', String(num('character.breathSpeed', 1)))
  root.style.opacity = String(num('character.opacity', 1))

  if (flag('character.themeColors', false)) {
    setStops('hair', [mix(hair, 'black', 0.35), hair, mix(hair, 'white', 0.5)])
    setStops('crown', [mix(hair, 'white', 0.25), hair, mix(hair, 'black', 0.15), mix(hair, 'white', 0.35)])
    setStops('skin', [
      mix(skin, 'black', 0.1),
      mix(skin, 'white', 0.35),
      mix(skin, 'white', 0.45),
      mix(skin, 'black', 0.05)
    ])
  } else {
    restoreArtColors()
  }
  svg.style.filter = flag('character.shadow', true) ? '' : 'none'
}

void window.deepe.getSettings().then(apply)
window.deepe.onSettings(apply)

void window.deepe.getStatus().then((status) => {
  if (status.presence !== 'awake') root.classList.add('sleeping')
})

window.deepe.onMode((mode) => {
  if (mode === 'sleep') {
    root.classList.add('sleeping')
    root.classList.remove('working', 'pilot')
  } else if (mode === 'wake') {
    root.classList.remove('sleeping')
    root.classList.add('waking')
    window.setTimeout(() => root.classList.remove('waking'), 800)
  } else if (mode === 'awake') {
    root.classList.remove('sleeping', 'working', 'pilot')
  } else if (mode === 'working') {
    root.classList.add('working')
  } else if (mode === 'pilot') {
    root.classList.remove('sleeping')
    root.classList.add('pilot', 'working')
  } else if (mode === 'success') {
    root.classList.add('success')
    window.setTimeout(() => root.classList.remove('success'), 1500)
  } else if (mode === 'error') {
    root.classList.add('error')
    window.setTimeout(() => root.classList.remove('error'), 1500)
  }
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
  const quick = Date.now() - t < 600
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
  if (!dragging && dist < 10 && quick) {
    const now = Date.now()
    if (now - lastPoke > 350) {
      lastPoke = now
      root.classList.add('poke')
      window.setTimeout(() => root.classList.remove('poke'), 460)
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
    state.window === 'day' ? `Остаток дневного лимита: ${percent}%` : `Остаток недельного лимита: ${percent}%`
}

void window.deepe.limitsState().then(applyLimits)
window.deepe.onLimits(applyLimits)
