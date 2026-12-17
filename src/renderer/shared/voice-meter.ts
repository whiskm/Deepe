import { icon } from './icons'
import type { VoicePhase } from '../../shared/voice'

type Mode = VoicePhase | 'opening'

/** Недавние уровни сигнала. В историю попадает уровень, а не содержимое записи. */
export class VoiceMeter {
  readonly disc = document.createElement('div')
  readonly wave = document.createElement('canvas')
  readonly clock = document.createElement('time')
  private ctx = this.wave.getContext('2d')
  private levels = new Float32Array(48)
  private mode: Mode = 'idle'
  private level = 0
  private peak = 0
  private lastSample = 0
  private lastDraw = 0
  private frame = 0
  private reduced = matchMedia('(prefers-reduced-motion: reduce)')

  constructor() {
    this.disc.className = 'voice-disc'
    this.disc.setAttribute('aria-hidden', 'true')
    this.wave.width = 600
    this.wave.height = 96
    this.wave.setAttribute('aria-label', 'Уровень звука')
    this.wave.setAttribute('role', 'meter')
    this.wave.setAttribute('aria-valuemin', '0')
    this.wave.setAttribute('aria-valuemax', '100')
  }

  setMode(mode: Mode): void {
    cancelAnimationFrame(this.frame)
    this.mode = mode
    this.disc.hidden = mode === 'idle'
    this.wave.hidden = mode === 'idle' || mode === 'ready' || mode === 'opening'
    this.clock.hidden = mode !== 'listening'
    if (mode === 'idle') return
    this.disc.replaceChildren(icon(mode === 'listening' ? 'mic' : mode === 'ready' ? 'check' : 'loader', 18))
    this.disc.style.setProperty('--pause', '0turn')
    this.disc.style.setProperty('--volume', '0')
    this.wave.setAttribute('aria-hidden', String(mode !== 'listening'))
    if (mode === 'listening') {
      this.levels.fill(0)
      this.peak = this.level = 0
      this.lastSample = this.lastDraw = 0
      this.clock.textContent = '00:00'
    }
    if (mode === 'recognizing') {
      this.lastDraw = 0
      const animate = (time: number): void => {
        this.draw(time)
        if (!this.reduced.matches) this.frame = requestAnimationFrame(animate)
      }
      animate(performance.now())
    }
  }

  update(level: number, elapsed: number, pause: number): void {
    if (this.mode !== 'listening') return
    const now = performance.now()
    this.peak = Math.max(this.peak, level)
    if (now - this.lastSample < 34) return
    this.lastSample = now
    this.level = Math.max(this.peak, this.level * .76)
    this.levels.copyWithin(0, 1)
    this.levels[this.levels.length - 1] = this.peak
    this.peak = 0
    const seconds = Math.floor(elapsed)
    const stamp = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
    if (this.clock.textContent !== stamp) this.clock.textContent = stamp
    this.disc.style.setProperty('--pause', pause + 'turn')
    this.disc.style.setProperty('--volume', String(this.level))
    this.wave.setAttribute('aria-valuenow', String(Math.round(this.level * 100)))
    this.draw(now)
  }

  private draw(time: number): void {
    const ctx = this.ctx
    if (!ctx || (this.lastDraw > 0 && time - this.lastDraw < 30)) return
    this.lastDraw = time
    const { width: w, height: h } = this.wave
    const reduced = this.reduced.matches
    const thinking = this.mode === 'recognizing'
    const t = reduced ? 0 : time / 1000
    const light = document.documentElement.dataset.theme === 'light'
    ctx.clearRect(0, 0, w, h)
    const gradient = ctx.createLinearGradient(0, 0, w, 0)
    gradient.addColorStop(0, light ? '#3169d1' : '#6b94ff')
    gradient.addColorStop(.55, thinking ? (light ? '#7f51cb' : '#cfb1ff') : (light ? '#008590' : '#61f1ec'))
    gradient.addColorStop(1, light ? '#236fd4' : '#82baff')
    ctx.strokeStyle = gradient
    ctx.lineCap = 'round'
    if (thinking) {
      // Переплетающиеся линии не имитируют проценты готовности Whisper.
      for (let j = 0; j < 3; j++) {
        ctx.beginPath()
        ctx.lineWidth = 6 - j
        ctx.globalAlpha = 1 - .29 * j
        for (let x = 0; x <= w; x += 3) {
          const u = x / w
          const y = Math.sin(u * 14 - 4.8 * t + j * 1.6) * Math.sin(Math.PI * u) * (27 + 10 * Math.cos(3 * t + j))
          ctx.lineTo(x, h / 2 + y)
        }
        ctx.stroke()
      }
    } else {
      const count = this.levels.length
      ctx.lineWidth = 7
      for (let i = 0; i < count; i++) {
        const v = this.levels[i]
        const x = (i + .5) * w / count
        const amplitude = reduced ? 3 : v * (h / 2 - 5)
        ctx.globalAlpha = reduced ? (i / count < this.level ? 1 : .2) : .32 + .68 * Math.min(1, 2 * v)
        ctx.beginPath()
        ctx.moveTo(x, h / 2 - amplitude)
        ctx.lineTo(x, h / 2 + amplitude + .5)
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
  }
}
