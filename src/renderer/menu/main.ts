const statusEl = document.getElementById('status') as HTMLDivElement

document.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const action = btn.dataset.action
    if (action) window.deepe.menuAction(action)
  })
})

window.deepe.onMenuStatus((s) => {
  if (s.working) statusEl.textContent = 'Работаю…'
  else if (s.presence === 'awake') statusEl.textContent = 'На экране'
  else statusEl.textContent = 'Сплю в углу'
})

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.menuAction('close')
})
