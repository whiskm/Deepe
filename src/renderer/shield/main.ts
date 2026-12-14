import { textScale } from '../../shared/text-size'

const shield = document.getElementById('shield') as HTMLDivElement

window.deepe.onShield((state) => {
  shield.style.display = state.active ? 'block' : 'none'
})

// плашка всегда в тёмной теме (читается на любом фоне), от настроек берёт только размер букв
const applyScale = (values: Record<string, string | number | boolean>): void => {
  document.documentElement.style.setProperty('--font-scale', String(textScale(values, 'windows')))
}
void window.deepe.getSettings().then((bundle) => applyScale(bundle.values))
window.deepe.onSettings((bundle) => applyScale(bundle.values))
