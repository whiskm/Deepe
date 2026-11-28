import type { MenuStatus } from '../../shared/api'

const statusEl = document.getElementById('status') as HTMLDivElement
const balanceEl = document.getElementById('balance') as HTMLDivElement
const limitEl = document.getElementById('limit') as HTMLDivElement
const nameEl = document.getElementById('name') as HTMLDivElement
const avatarEl = document.getElementById('avatar') as HTMLDivElement
const dotBtn = document.getElementById('dotBtn') as HTMLButtonElement

/** Баланс обновляем при каждом открытии меню (окно меню живёт всё время работы приложения). */
function refreshBalance(): void {
  void window.deepe.getBalance().then((balance) => {
    if (balance.ok) {
      balanceEl.textContent = `Баланс: ${balance.total} ${balance.currency}${balance.available === false ? ' · мало средств' : ''}`
      balanceEl.classList.toggle('warn', balance.available === false)
    } else if (balance.error === 'no-key') {
      balanceEl.textContent = 'Баланс: ключ не задан'
    } else {
      balanceEl.textContent = 'Баланс: не удалось получить'
    }
    fitHeight()
  })
}

document.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const action = btn.dataset.action
    if (action) window.deepe.menuAction(action)
  })
})

window.deepe.onMenuStatus((s: MenuStatus) => {
  if (s.working) statusEl.textContent = 'Работаю…'
  else if (s.presence === 'awake') statusEl.textContent = 'На экране'
  else statusEl.textContent = 'Сплю в углу'
  nameEl.textContent = s.name
  avatarEl.textContent = s.name.slice(0, 1).toUpperCase()
  dotBtn.textContent = s.hiddenDot ? 'Показать точку' : 'Скрыть точку'
  dotBtn.dataset.action = s.hiddenDot ? 'show-dot' : 'hide-dot'
  if (s.limitPercent === null) {
    limitEl.hidden = true
  } else {
    limitEl.hidden = false
    const percent = Math.round(s.limitPercent)
    limitEl.textContent = `Лимит (${s.limitWindow === 'week' ? 'неделя' : 'день'}): осталось ${percent}%`
    limitEl.classList.toggle('warn', percent < 30)
  }
  refreshBalance()
  fitHeight()
})

/** Высота окна меню = высота содержимого (строка лимита то есть, то нет). */
function fitHeight(): void {
  window.requestAnimationFrame(() => {
    const menuEl = document.querySelector('.menu') as HTMLElement | null
    const last = menuEl?.lastElementChild as HTMLElement | null
    if (!menuEl || !last) return
    const padding = parseFloat(getComputedStyle(menuEl).paddingBottom) || 10
    window.deepe.menuResize(Math.ceil(last.getBoundingClientRect().bottom + padding + 2))
  })
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.deepe.menuAction('close')
})
