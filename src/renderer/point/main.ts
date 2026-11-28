import type { SettingsBundle } from '../../shared/api'

const wrap = document.getElementById('wrap') as HTMLDivElement

function apply(bundle: SettingsBundle): void {
  const size = Number(bundle.values['presence.dotSize'] ?? 8)
  const opacity = Number(bundle.values['presence.dotOpacity'] ?? 1)
  wrap.style.setProperty('--dot-size', `${size}px`)
  wrap.style.setProperty('--dot-opacity', String(opacity))
}

void window.deepe.getSettings().then(apply)
window.deepe.onSettings(apply)

window.deepe.onHiddenDot((hidden) => {
  wrap.classList.toggle('hidden', hidden)
})

window.deepe.onMode((mode) => {
  wrap.classList.toggle('working', mode === 'working')
})

window.addEventListener('contextmenu', (e) => e.preventDefault())

window.addEventListener('mousedown', (e) => {
  e.preventDefault()
  if (e.button === 0) window.deepe.pointLeft()
  else if (e.button === 2) window.deepe.pointRight()
})
