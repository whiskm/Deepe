import type { LimitState, SettingsBundle } from '../../shared/api'

const root = document.getElementById('deepe') as HTMLDivElement
const art = document.getElementById('art') as unknown as SVGSVGElement

let values: Record<string, string | number | boolean> = {}
let sleeping = false
let lastPoke = 0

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
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ]
}

function mix(hex: string, target: 'white' | 'black', amount: number): string {
  const [r, g, b] = hexToRgb(hex)
  const t = target === 'white' ? 255 : 0
  const to = (c: number): number => Math.round(c + (t - c) * amount)
  return `#${[to(r), to(g), to(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function setStops(id: string, colors: string[]): void {
  const stops = document.querySelectorAll<SVGStopElement>(`#${id} stop`)
  stops.forEach((stop, index) => {
    const color = colors[index]
    if (color) stop.setAttribute('stop-color', color)
  })
}

function apply(bundle: SettingsBundle): void {
  values = bundle.values
  const st = root.style
  const skin = String(values['character.skinColor'] ?? '#FFE3D3')
  const hair = String(values['character.hairColor'] ?? '#8B5CF6')
  const outfit = String(values['character.outfitColor'] ?? '#6D4AFF')
  const accent = String(values['character.accentColor'] ?? '#C4B5FD')

  st.setProperty('--skin', skin)
  st.setProperty('--hair', hair)
  st.setProperty('--hair-light', mix(hair, 'white', 0.45))
  st.setProperty('--outfit', outfit)
  st.setProperty('--accent', accent)
  setStops('skinGrad', [mix(skin, 'white', 0.55), skin])
  setStops('hairGrad', [mix(hair, 'white', 0.42), mix(hair, 'black', 0.06)])
  setStops('hairBackGrad', [mix(hair, 'black', 0.06), mix(hair, 'black', 0.26)])
  setStops('outfitGrad', [mix(outfit, 'white', 0.32), mix(outfit, 'black', 0.1)])
  setStops('auraGrad', [accent, accent])
  st.setProperty('--head-scale', String(num('character.headScale', 1)))
  st.setProperty('--eye-scale', String(num('character.eyeScale', 1)))
  st.setProperty('--body-scale', String(num('character.bodyScale', 1)))
  st.setProperty('--breath-speed', String(num('character.breathSpeed', 1)))
  st.setProperty('--emotion', String(num('character.emotionIntensity', 80) / 100))
  st.setProperty('--shadow-opacity', flag('character.shadow', true) ? '0.18' : '0')
  root.style.opacity = String(num('character.opacity', 1))
}

function scheduleBlink(): void {
  const base = 1 / Math.max(0.4, num('character.breathSpeed', 1) * 0.5 + 0.5)
  let min = num('character.blinkMin', 2.4) * 1000 * base
  let max = num('character.blinkMax', 7) * 1000 * base
  if (max < min) max = min + 1000
  const delay = min + Math.random() * (max - min)
  window.setTimeout(() => {
    blink()
    scheduleBlink()
  }, delay)
}

function blink(): void {
  if (sleeping) return
  root.classList.add('blinking')
  window.setTimeout(() => root.classList.remove('blinking'), 115)
  if (Math.random() < 0.16) {
    window.setTimeout(() => {
      root.classList.add('blinking')
      window.setTimeout(() => root.classList.remove('blinking'), 100)
    }, 170)
  }
}

function idleGesture(): void {
  const delay = 16000 + Math.random() * 22000
  window.setTimeout(() => {
    if (!sleeping) {
      const dir = Math.random() > 0.5 ? 1 : -1
      const intensity = num('character.emotionIntensity', 80) / 100
      root.style.setProperty('--head-tilt', `${(dir * 6 * intensity).toFixed(2)}deg`)
      root.style.setProperty('--gaze-x', `${(dir * 4 * intensity).toFixed(2)}px`)
      window.setTimeout(() => {
        root.style.setProperty('--head-tilt', '0deg')
        root.style.setProperty('--gaze-x', '0px')
      }, 1300)
    }
    idleGesture()
  }, delay)
}

function yawnTick(): void {
  window.setTimeout(() => {
    if (!sleeping) {
      root.classList.add('yawning')
      window.setTimeout(() => root.classList.remove('yawning'), 1500)
    }
    yawnTick()
  }, 150000 + Math.random() * 180000)
}

function pokeAnimation(): void {
  const now = Date.now()
  if (now - lastPoke < 350) return
  lastPoke = now
  root.classList.add('poke')
  window.setTimeout(() => root.classList.remove('poke'), 460)
  root.classList.add('happy')
  window.setTimeout(() => root.classList.remove('happy'), 780)
}

// ---------- настройки ----------

void window.deepe.getSettings().then(apply)
window.deepe.onSettings(apply)

// ---------- остаток лимита ----------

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
  const color = percent < 10 ? '#f87171' : percent < 30 ? '#fbbf24' : '#a78bfa'
  root.style.setProperty('--gauge-color', color)
  gaugeFill.style.width = `${Math.max(0, Math.min(100, percent))}%`
  gaugeLabel.textContent = `${percent}%`
  if (state.window === 'day') {
    gauge.title = `Остаток дневного лимита: ${percent}% (потрачено $${state.spentToday.toFixed(4)} из $${state.dayLimit?.toFixed(2)})`
  } else {
    gauge.title = `Остаток недельного лимита: ${percent}% (потрачено $${state.spentWeek.toFixed(4)} из $${state.weekLimit?.toFixed(2)})`
  }
}

void window.deepe.limitsState().then(applyLimits)
window.deepe.onLimits(applyLimits)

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
    root.classList.remove('working')
  } else if (mode === 'wake') {
    sleeping = false
    root.classList.remove('sleeping')
    root.classList.add('waking')
    window.setTimeout(() => root.classList.remove('waking'), 800)
  } else if (mode === 'awake') {
    sleeping = false
    root.classList.remove('sleeping')
    root.classList.remove('working')
    root.classList.remove('pilot')
  } else if (mode === 'working') {
    root.classList.add('working')
  } else if (mode === 'pilot') {
    sleeping = false
    root.classList.remove('sleeping')
    root.classList.add('pilot')
    root.classList.add('working')
  } else if (mode === 'success') {
    root.classList.add('happy', 'success')
    window.setTimeout(() => root.classList.remove('success'), 1500)
    window.setTimeout(() => root.classList.remove('happy'), 1500)
  } else if (mode === 'error') {
    root.classList.add('error')
    window.setTimeout(() => root.classList.remove('error'), 1500)
  }
})

// ---------- взгляд ----------

window.deepe.onCursor(({ dx, dy }) => {
  if (!flag('character.followCursor', true) || sleeping) return
  const k = 0.35 + 0.65 * (num('character.emotionIntensity', 80) / 100)
  const ex = Math.max(-1, Math.min(1, dx / 380))
  const ey = Math.max(-1, Math.min(1, dy / 380))
  root.style.setProperty('--gaze-x', `${(ex * 3.8 * k).toFixed(2)}px`)
  root.style.setProperty('--gaze-y', `${(ey * 3.2 * k).toFixed(2)}px`)
  root.style.setProperty('--head-tilt', `${(ex * 4.5 * k).toFixed(2)}deg`)
})

// ---------- мышь ----------

let hover = false
let lastActivityPing = 0

document.addEventListener('mousemove', (e) => {
  const el = document.elementFromPoint(e.clientX, e.clientY)
  const over = Boolean(el && (el as Element).closest('#art'))
  if (over !== hover) {
    hover = over
    window.deepe.setInteractive(over)
    root.classList.toggle('hover', over)
  }
  const now = Date.now()
  if (now - lastActivityPing > 2500) {
    lastActivityPing = now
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
    pokeAnimation()
    window.deepe.chibiClick()
  }
})

art.addEventListener('pointercancel', () => {
  down = null
  root.classList.remove('dragging')
  window.deepe.dragEnd()
})

scheduleBlink()
idleGesture()
yawnTick()
