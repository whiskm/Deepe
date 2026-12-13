import type { ChatAttachmentInfo } from '../../shared/api'

/**
 * Вложения следующего сообщения в окне чата (маленький диалог и большое окно): миниатюры с крестиком,
 * кнопка 📎, перетаскивание файлов в окно и Ctrl+V картинки. Файлы читает main (src/main/attachments.ts).
 */

const CSS = `
.att-tray { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 10px 0; }
.att-tray[hidden] { display: none; }
.att-chip { display: inline-flex; align-items: center; gap: 6px; max-width: 220px; padding: 3px 4px 3px 3px; border-radius: 8px;
  border: 1px solid rgba(139, 92, 246, 0.35); background: rgba(139, 92, 246, 0.12); color: #ddd6fe; font-size: calc(11px * var(--font-scale, 1)); }
.att-chip img, .att-chip .att-icon { width: 28px; height: 28px; border-radius: 5px; object-fit: cover; flex: 0 0 auto; }
.att-chip .att-icon { display: grid; place-items: center; background: rgba(255, 255, 255, 0.06); font-size: calc(14px * var(--font-scale, 1)); }
.att-chip .att-text { display: flex; flex-direction: column; min-width: 0; }
.att-chip .att-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.att-chip .att-note { color: #9c96bb; font-size: calc(10px * var(--font-scale, 1)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.att-chip button { border: none; background: transparent; color: #b9b3d6; cursor: pointer; font-size: calc(12px * var(--font-scale, 1)); padding: 0 3px; flex: 0 0 auto; }
.att-chip button:hover { color: #fda4af; }
.file-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
.file-tag { display: inline-flex; align-items: center; gap: 4px; max-width: 200px; padding: 2px 6px 2px 2px; border-radius: 6px;
  background: rgba(0, 0, 0, 0.18); font-size: calc(10.5px * var(--font-scale, 1)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.file-tag img { width: 22px; height: 22px; border-radius: 4px; object-fit: cover; }
.out-files { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; max-width: 100%; }
/* файлы от Дипи — снизу сообщения, на всю ширину (как вложения в DeepSeek Harness) */
.msg.msg-with-files { flex-direction: column; align-items: flex-start; }
.msg.msg-with-files .out-files { width: 100%; }
.msg.msg-with-files .out-file { max-width: 100%; }
.msg.msg-with-usage { flex-direction: column; align-items: flex-start; }
.msg-usage { margin: 3px 0 0 6px; font-size: calc(10.5px * var(--font-scale, 1)); line-height: 1.3; color: rgba(205, 195, 245, 0.5); font-variant-numeric: tabular-nums; cursor: default; }
.msg-usage:hover { color: rgba(205, 195, 245, 0.85); }
:root[data-theme='light'] .msg-usage { color: rgba(60, 50, 110, 0.5); }
:root[data-theme='light'] .msg-usage:hover { color: rgba(60, 50, 110, 0.85); }
:root[data-usage='off'] .msg-usage, :root[data-usage='off'] .session-spent { display: none; }
/* сообщение с телефона: подпись внизу пузыря */
.msg-origin { display: block; margin-top: 3px; font-size: calc(10px * var(--font-scale, 1)); line-height: 1.2; opacity: 0.78; text-align: right; user-select: none; }
/* «Копировать» у ответа и у блока кода: видны при наведении */
.bubble-assistant { position: relative; }
.bubble-assistant pre { position: relative; }
.msg-copy, .code-copy { position: absolute; top: 4px; right: 4px; width: 22px; height: 22px; padding: 0; border-radius: 6px; cursor: pointer;
  font: inherit; font-size: calc(12px * var(--font-scale, 1)); line-height: 20px; text-align: center; user-select: none; opacity: 0; transition: opacity 0.15s, background 0.15s, color 0.15s;
  border: 1px solid rgba(139, 92, 246, 0.3); background: rgba(30, 22, 60, 0.92); color: rgba(221, 214, 254, 0.8); }
.msg-assistant:hover .msg-copy, .bubble-assistant pre:hover .code-copy, .msg-copy:focus-visible, .code-copy:focus-visible { opacity: 1; }
.bubble-assistant pre:hover ~ .msg-copy { opacity: 0; }
.msg-copy:hover, .code-copy:hover { background: rgba(76, 50, 150, 0.95); color: #fff; }
.msg-copy.copied, .code-copy.copied { opacity: 1; color: #86efac; border-color: rgba(74, 222, 128, 0.5); }
.bubble-assistant.streaming .msg-copy { display: none; }
:root[data-theme='light'] .msg-copy, :root[data-theme='light'] .code-copy { background: rgba(255, 255, 255, 0.95); color: #5b21b6; }
:root[data-theme='light'] .msg-copy:hover, :root[data-theme='light'] .code-copy:hover { background: #ede9fe; }
:root[data-theme='light'] .msg-copy.copied, :root[data-theme='light'] .code-copy.copied { color: #15803d; }
@keyframes chatEnter { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: none; } }
.chat-enter { animation: chatEnter 0.18s cubic-bezier(0.2, 0.8, 0.2, 1) both; }
@media (prefers-reduced-motion: reduce) { .chat-enter, .chat-jump { animation: none; } .msg-copy, .code-copy { transition: none; } }
.chat-earlier { align-self: center; margin: 2px auto 10px; padding: 5px 12px; border-radius: 999px; cursor: pointer; font: inherit; font-size: calc(11.5px * var(--font-scale, 1));
  border: 1px solid rgba(139, 92, 246, 0.35); background: rgba(139, 92, 246, 0.1); color: rgba(221, 214, 254, 0.85); transition: background 0.15s, color 0.15s; }
.chat-earlier:hover { background: rgba(139, 92, 246, 0.2); color: #ede9fe; }
:root[data-theme='light'] .chat-earlier { color: #5b21b6; background: rgba(139, 92, 246, 0.08); }
/* лента в обёртке: кнопка «вниз» стоит над ней и не прокручивается вместе с сообщениями */
.messages-wrap { position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.messages-wrap > .messages { flex: 1 1 auto; min-height: 0; }
.chat-jump { position: absolute; right: 14px; bottom: 10px; z-index: 2; min-width: 30px; height: 30px; padding: 0 10px; border-radius: 15px; cursor: pointer;
  font: inherit; font-size: calc(12px * var(--font-scale, 1)); font-weight: 600; color: #e9e3ff; background: rgba(40, 30, 72, 0.94); border: 1px solid rgba(167, 139, 250, 0.45);
  box-shadow: 0 4px 14px rgba(8, 3, 24, 0.35); animation: chatEnter 0.18s cubic-bezier(0.2, 0.8, 0.2, 1) both; }
.chat-jump[hidden] { display: none; }
.chat-jump:hover { background: rgba(76, 52, 140, 0.96); }
.chat-jump.fresh { color: #fff; background: #7c3aed; border-color: #a78bfa; }
:root[data-theme='light'] .chat-jump { color: #5b21b6; background: rgba(255, 255, 255, 0.97); border-color: rgba(124, 58, 237, 0.35); box-shadow: 0 4px 14px rgba(60, 40, 120, 0.18); }
:root[data-theme='light'] .chat-jump:hover { background: #f3eeff; }
:root[data-theme='light'] .chat-jump.fresh { color: #fff; background: #7c3aed; border-color: #7c3aed; }
.out-file { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 8px; border-radius: 8px;
  border: 1px solid rgba(139, 92, 246, 0.35); background: rgba(139, 92, 246, 0.12); color: #ddd6fe; font-size: calc(11.5px * var(--font-scale, 1)); }
.out-file-icon { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 6px;
  background: rgba(255, 255, 255, 0.06); font-size: calc(15px * var(--font-scale, 1)); flex: 0 0 auto; }
.out-file-text { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.out-file-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }
.out-file-size { color: #9c96bb; font-size: calc(10.5px * var(--font-scale, 1)); }
.out-file-actions { display: flex; gap: 4px; flex: 0 0 auto; }
.out-file-actions button { border: 1px solid rgba(139, 92, 246, 0.4); background: rgba(139, 92, 246, 0.16);
  color: #ddd6fe; cursor: pointer; font-size: calc(10.5px * var(--font-scale, 1)); padding: 3px 7px; border-radius: 6px; font-family: inherit; }
.out-file-actions button:hover { background: rgba(139, 92, 246, 0.3); }
.drop-hint { outline: 2px dashed rgba(167, 139, 250, 0.8); outline-offset: -6px; }
:root[data-theme='light'] .att-chip { color: #3b2f86; background: rgba(139, 92, 246, 0.08); }
:root[data-theme='light'] .att-chip .att-note { color: #6b6591; }
:root[data-theme='light'] .file-tag { background: rgba(255, 255, 255, 0.35); }
:root[data-theme='light'] .out-file { color: #3b2f86; background: rgba(255, 255, 255, 0.35); border-color: rgba(139, 92, 246, 0.3); }
:root[data-theme='light'] .out-file-size { color: #6b6591; }
:root[data-theme='light'] .out-file-actions button { color: #3b2f86; background: rgba(139, 92, 246, 0.1); border-color: rgba(139, 92, 246, 0.35); }
`

let styled = false
export function ensureAttachmentStyles(): void {
  if (styled) return
  styled = true
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
}

function icon(kind: 'image' | 'text', thumb?: string): HTMLElement {
  if (kind === 'image' && thumb) {
    const img = document.createElement('img')
    img.src = thumb
    img.alt = ''
    return img
  }
  const span = document.createElement('span')
  span.className = 'att-icon'
  span.textContent = kind === 'image' ? '🖼' : '📄'
  return span
}

/** Подписи вложений внутри пузыря сообщения пользователя в ленте. */
export function fileTags(files: ChatAttachmentInfo[]): HTMLElement {
  ensureAttachmentStyles()
  const box = document.createElement('div')
  box.className = 'file-tags'
  for (const f of files) {
    const tag = document.createElement('span')
    tag.className = 'file-tag'
    tag.title = `${f.name} · ${f.note}`
    tag.append(icon(f.kind, f.thumb), f.name)
    box.append(tag)
  }
  return box
}

/** Лоток вложений над полем ввода. */
export class AttachmentTray {
  readonly root: HTMLDivElement
  items: ChatAttachmentInfo[] = []

  constructor() {
    ensureAttachmentStyles()
    this.root = document.createElement('div')
    this.root.className = 'att-tray'
    this.root.hidden = true
  }

  update(items: ChatAttachmentInfo[]): void {
    this.items = items
    this.root.replaceChildren()
    this.root.hidden = items.length === 0
    items.forEach((item, index) => {
      const chip = document.createElement('div')
      chip.className = 'att-chip'
      chip.title = `${item.name} · ${item.note}`
      const text = document.createElement('div')
      text.className = 'att-text'
      const name = document.createElement('span')
      name.className = 'att-name'
      name.textContent = item.name
      const note = document.createElement('span')
      note.className = 'att-note'
      note.textContent = item.note
      text.append(name, note)
      const remove = document.createElement('button')
      remove.textContent = '✕'
      remove.title = 'Убрать'
      remove.addEventListener('click', () => window.deepe.chatRemoveAttachment(index))
      chip.append(icon(item.kind, item.thumb), text, remove)
      this.root.append(chip)
    })
  }
}

/** Пути файлов, которые перетащили (Electron: webUtils в preload). */
export function droppedPaths(e: DragEvent): string[] {
  const files = [...(e.dataTransfer?.files ?? [])]
  return files.map((f) => window.deepe.pathForFile(f)).filter(Boolean)
}

let guarded = false
/** Файл, отпущенный мимо поля чата, не открывается в окне вместо страницы (поведение Chromium по умолчанию). */
export function guardWindowDrop(): void {
  if (guarded) return
  guarded = true
  window.addEventListener('dragover', (e) => e.preventDefault())
  window.addEventListener('drop', (e) => e.preventDefault())
}

/** Рамка «отпусти файл сюда» гаснет, если от файла над полем нет событий столько мс (Esc, файл ушёл мимо событий). */
const HINT_IDLE_MS = 3000

/**
 * Перетаскивание файлов в окно чата и Ctrl+V картинки в поле ввода.
 *
 * Пунктирная рамка видна, пока файл над полем. dragenter и dragleave приходят от каждого вложенного элемента,
 * поэтому считается глубина входа: рамка гаснет, когда файл вышел из поля (глубина 0), отпущен (drop),
 * перетаскивание закончилось (dragend), окно потеряло фокус, файл над окном вне поля или событий нет HINT_IDLE_MS.
 */
export function wireFileInput(dropTarget: HTMLElement, input: HTMLElement): void {
  guardWindowDrop()
  const hasFiles = (e: DragEvent): boolean => Boolean(e.dataTransfer?.types.includes('Files'))
  let depth = 0
  let idle = 0
  const hide = (): void => {
    depth = 0
    window.clearTimeout(idle)
    dropTarget.classList.remove('drop-hint')
  }
  const show = (): void => {
    dropTarget.classList.add('drop-hint')
    window.clearTimeout(idle)
    idle = window.setTimeout(hide, HINT_IDLE_MS)
  }
  dropTarget.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth += 1
    show()
  })
  dropTarget.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    show()
  })
  dropTarget.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return
    depth = Math.max(0, depth - 1)
    // relatedTarget, если Chromium его дал: элемент вне поля — файл ушёл из поля
    const to = e.relatedTarget
    if (depth === 0 || (to instanceof Node && !dropTarget.contains(to))) hide()
  })
  // файл над окном, но вне поля (шапка большого окна)
  window.addEventListener('dragover', (e) => {
    if (e.target instanceof Node && !dropTarget.contains(e.target)) hide()
  })
  window.addEventListener('dragend', hide)
  window.addEventListener('drop', hide)
  window.addEventListener('blur', hide)
  dropTarget.addEventListener('drop', (e) => {
    hide()
    if (!hasFiles(e)) return
    e.preventDefault()
    const paths = droppedPaths(e)
    if (paths.length) window.deepe.chatAttachPaths(paths)
  })
  input.addEventListener('paste', (e) => {
    const items = [...(e.clipboardData?.items ?? [])]
    if (!items.some((i) => i.kind === 'file' && i.type.startsWith('image/'))) return
    // картинку из буфера читает main (clipboard.read): так она не проходит через DOM
    e.preventDefault()
    window.deepe.chatPasteImage()
  })
}

/** Кнопка 📎: выбрать файлы в окне Windows. */
export function attachButton(className: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.className = className
  // обучение подсвечивает кнопку по этой метке (src/shared/welcome.ts)
  btn.dataset.tour = 'attach'
  btn.textContent = '📎'
  btn.title = 'Прикрепить файлы или фото (можно перетащить в окно или вставить картинку Ctrl+V)'
  btn.addEventListener('click', () => window.deepe.chatPickFiles())
  return btn
}
