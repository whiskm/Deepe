const shield = document.getElementById('shield') as HTMLDivElement

window.deepe.onShield((state) => {
  shield.style.display = state.active ? 'block' : 'none'
})
