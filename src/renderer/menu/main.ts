const statusEl = document.getElementById('status') as HTMLDivElement
const balanceEl = document.getElementById('balance') as HTMLDivElement

void window.deepe.getBalance().then((balance) => {
  if (balance.ok) {
    balanceEl.textContent = `Баланс: ${balance.total} ${balance.currency}`
  } else if (balance.error === 'no-key') {
    balanceEl.textContent = 'Баланс: ключ не задан'
  } else {
    balanceEl.textContent = 'Баланс: не удалось получить'
  }
})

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
