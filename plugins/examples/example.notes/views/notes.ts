// Скрипт окна «Заметки». window.deepe даёт /__deepe__/view.js: call — вызов плагина, on — его сообщения.
interface Note {
  text: string
  at: number
}

interface ViewBridge {
  call(method: string, data?: unknown): Promise<unknown>
  on(handler: (message: unknown) => void): () => void
}

const bridge = (window as unknown as { deepe: ViewBridge }).deepe

function notesOf(value: unknown): Note[] {
  return Array.isArray(value) ? value.filter((n): n is Note => typeof n?.text === 'string' && typeof n?.at === 'number') : []
}

function render(notes: Note[]): void {
  const list = document.getElementById('list')
  if (!list) return
  list.replaceChildren(
    ...notes
      .slice()
      .reverse()
      .map(note => {
        const li = document.createElement('li')
        const text = document.createElement('span')
        text.textContent = note.text
        const time = document.createElement('time')
        time.textContent = new Date(note.at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
        const remove = document.createElement('button')
        remove.textContent = '✕'
        remove.title = 'Удалить'
        remove.addEventListener('click', () => void bridge.call('remove', note.at).then(r => render(notesOf(r))))
        li.append(text, time, remove)
        return li
      })
  )
}

function showError(err: unknown): void {
  const box = document.getElementById('error')
  if (box) box.textContent = err instanceof Error ? err.message : String(err)
}

window.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('form') as HTMLFormElement
  const input = document.getElementById('text') as HTMLInputElement
  form.addEventListener('submit', event => {
    event.preventDefault()
    showError('')
    void bridge
      .call('add', input.value)
      .then(r => {
        input.value = ''
        render(notesOf(r))
      })
      .catch(showError)
  })
  // список изменился в другом окне (или Дипи добавила заметку): плагин присылает его сам
  bridge.on(message => {
    if (message && typeof message === 'object' && 'notes' in message) render(notesOf((message as { notes: unknown }).notes))
  })
  void bridge.call('list').then(r => render(notesOf(r)), showError)
})
