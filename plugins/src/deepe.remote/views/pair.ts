// Окно «Новое устройство» (раздел 7.4, шаг 7 docs/REMOTE_PLAN.md): имя, страна, время, код с телефона.
// Код совпал: ПК подписывает сертификат телефона. Окно закрывает сам плагин, когда запросов не осталось.
import type { PendingView, Reply, ViewMessage } from '../pc/view.ts'

interface ViewBridge {
  call(method: string, data?: unknown): Promise<unknown>
  on(handler: (message: unknown) => void): () => void
}

const bridge = (window as unknown as { deepe: ViewBridge }).deepe
let shown = ''

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

function country(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return 'страна неизвестна'
  try {
    return new Intl.DisplayNames(['ru'], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

function render(pending: PendingView | null): void {
  const box = document.getElementById('box')
  if (!box) return
  if (!pending) {
    shown = ''
    box.replaceChildren(el('p', 'muted', 'Запросов нет.'))
    return
  }
  // тот же запрос: поле кода и ошибка остаются
  if (shown === pending.pairingId) return
  shown = pending.pairingId
  const time = new Date(pending.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const code = el('input')
  code.id = 'code'
  code.inputMode = 'numeric'
  code.maxLength = 6
  code.placeholder = '000000'
  code.autocomplete = 'off'
  const error = el('p', 'error')
  const allow = el('button', 'primary', 'Разрешить')
  const deny = el('button', '', 'Отклонить')
  allow.type = deny.type = 'button'
  const decide = async (accept: boolean): Promise<void> => {
    allow.disabled = deny.disabled = true
    try {
      const reply = (await bridge.call('pairDecide', { pairingId: pending.pairingId, accept, code: code.value.replace(/\D/g, '') })) as Reply
      error.textContent = reply.ok ? '' : (reply.error ?? 'Не получилось')
      if (!reply.ok) code.select()
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : String(err)
    } finally {
      allow.disabled = deny.disabled = false
    }
  }
  allow.addEventListener('click', () => void decide(true))
  deny.addEventListener('click', () => void decide(false))
  code.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void decide(true)
  })
  const row = el('div', 'row')
  row.append(deny, allow)
  box.replaceChildren(
    el('div', 'who', pending.name),
    el('p', 'muted', `${country(pending.country)}, запрос в ${time}`),
    el('p', '', 'Пароль верный. Введите 6 цифр с экрана телефона. Не ждёте телефона: нажмите «Отклонить».'),
    code,
    error,
    row
  )
  code.focus()
}

function onMessage(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null || !('type' in raw)) return
  const msg = raw as ViewMessage
  if (msg.type === 'pair') render(msg.pending)
}

window.addEventListener('DOMContentLoaded', () => {
  bridge.on(onMessage)
  void bridge.call('pairCurrent').then((value) => render(value as PendingView | null))
})
