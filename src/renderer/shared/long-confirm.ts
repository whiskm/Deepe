/**
 * Окно проверки длинного сообщения перед отправкой: показать текст целиком, дать поправить
 * и спросить — «Отправить» или «Вернуть в поле». Общее для большого и маленького окна чата.
 * Стили: long-confirm.css (свои классы .lc-, не зависят от стилей окна).
 */
import './long-confirm.css'
import { plural } from '../../shared/plural'

export interface LongConfirmResult {
  /** true — отправить текст из окна, false — вернуть в поле ввода */
  send: boolean
  /** текст с правками из окна (даже при отмене: правки не теряются) */
  text: string
}

let open = false

/** Окно проверки сейчас открыто: повторный Enter или клик по отправке не должен слать второй раз. */
export function longConfirmOpen(): boolean {
  return open
}

export function askLongConfirm(text: string, limit: number): Promise<LongConfirmResult> {
  return new Promise((resolve) => {
    open = true
    const back = document.createElement('div')
    back.className = 'lc-backdrop'
    const card = document.createElement('div')
    card.className = 'lc-dlg'
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.setAttribute('aria-label', 'Отправить длинное сообщение?')

    const head = document.createElement('div')
    head.className = 'lc-head'
    const title = document.createElement('div')
    title.className = 'lc-title'
    title.textContent = 'Отправить длинное сообщение?'
    const count = document.createElement('div')
    count.className = 'lc-count'
    head.append(title, count)

    const area = document.createElement('textarea')
    area.className = 'lc-text'
    area.value = text
    area.rows = 10
    area.spellcheck = false
    area.setAttribute('aria-label', 'Текст сообщения')

    const hint = document.createElement('div')
    hint.className = 'lc-hint'
    hint.textContent = `Порог — ${plural(limit, 'символ', 'символа', 'символов')}. Enter — отправить, Shift+Enter — перенос строки, Esc — вернуть в поле.`

    const actions = document.createElement('div')
    actions.className = 'lc-actions'
    const keep = document.createElement('button')
    keep.type = 'button'
    keep.className = 'lc-btn'
    keep.textContent = 'Вернуть в поле'
    const go = document.createElement('button')
    go.type = 'button'
    go.className = 'lc-btn lc-primary'
    go.textContent = 'Отправить'
    actions.append(keep, go)

    card.append(head, area, hint, actions)
    back.append(card)

    let done = false
    const finish = (send: boolean): void => {
      if (done) return
      done = true
      open = false
      window.removeEventListener('keydown', onKey, true)
      back.remove()
      resolve({ send, text: area.value })
    }

    const paint = (): void => {
      const n = area.value.length
      count.textContent = plural(n, 'символ', 'символа', 'символов')
      count.classList.toggle('lc-over', n >= limit)
    }

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        finish(false)
      }
    }

    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        finish(true)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        finish(false)
      }
    })
    area.addEventListener('input', paint)
    keep.addEventListener('click', () => finish(false))
    go.addEventListener('click', () => finish(true))
    // клик мимо окна — как «Вернуть в поле»: ничего не отправлено, правки сохраняются
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) finish(false)
    })

    paint()
    document.body.append(back)
    window.addEventListener('keydown', onKey, true)
    area.focus()
    area.setSelectionRange(area.value.length, area.value.length)
  })
}
