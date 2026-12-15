import type { ChatAttachmentInfo } from '../../shared/api'
import { icon as svgIcon, type IconName } from './icons'

/**
 * Вложения следующего сообщения в окне чата (маленький диалог и большое окно): миниатюры с крестиком,
 * кнопка 📎, перетаскивание файлов в окно и Ctrl+V картинки. Файлы читает main (src/main/attachments.ts).
 */

const CSS = `
.att-tray { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 10px 0; }
.att-chip { display: inline-flex; align-items: center; gap: 7px; max-width: 230px; padding: 3px 4px 3px 3px; border-radius: 10px;
  border: 1px solid var(--line-strong); background: var(--surface-2); color: var(--text); font-size: calc(11px * var(--font-scale, 1)); }
.att-chip img, .att-chip .att-icon { width: 30px; height: 30px; border-radius: 7px; object-fit: cover; flex: 0 0 auto; }
.att-chip .att-icon { display: grid; place-items: center; background: rgba(var(--tint), 0.12); color: var(--accent); }
.att-chip .att-text { display: flex; flex-direction: column; min-width: 0; }
.att-chip .att-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.att-chip .att-note { color: var(--muted); font-size: calc(10px * var(--font-scale, 1)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.att-chip button { display: grid; place-items: center; width: 22px; height: 22px; border: none; border-radius: 6px; background: transparent; color: var(--text-2); cursor: pointer; padding: 0; flex: 0 0 auto; }
.att-chip button:hover { color: var(--bad-text); background: rgba(var(--bad), 0.12); }
.file-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.file-tag { display: inline-flex; align-items: center; gap: 5px; max-width: 210px; padding: 2px 7px 2px 2px; border-radius: 7px;
  background: rgba(255, 255, 255, 0.16); font-size: calc(10.5px * var(--font-scale, 1)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.file-tag img, .file-tag .att-icon { width: 22px; height: 22px; border-radius: 5px; object-fit: cover; flex: 0 0 auto; }
.file-tag .att-icon { display: grid; place-items: center; background: rgba(255, 255, 255, 0.18); }
.out-files { display: flex; flex-direction: column; gap: 6px; margin-top: 7px; max-width: 100%; }
.msg.msg-with-files .out-files { width: 100%; }
.msg.msg-with-files .out-file { max-width: 100%; }
.out-file { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 8px 10px; border-radius: 12px;
  border: 1px solid var(--line-strong); background: var(--surface-2); color: var(--text); font-size: calc(11.5px * var(--font-scale, 1)); }
.out-file-icon { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 9px; background: rgba(var(--tint-strong), 0.16); color: var(--accent); flex: 0 0 auto; }
.out-file-text { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.out-file-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; font-weight: 500; }
.out-file-size { color: var(--muted); font-size: calc(10.5px * var(--font-scale, 1)); }
.out-file-actions { display: flex; gap: 5px; flex: 0 0 auto; }
.out-file-actions button { display: inline-flex; align-items: center; gap: 5px; min-height: 26px; border: 1px solid var(--line-strong); background: var(--surface-2);
  color: var(--text); cursor: pointer; font-size: calc(11px * var(--font-scale, 1)); padding: 0 9px; border-radius: 8px; }
.out-file-actions button:hover { background: var(--surface-hover); }
.out-file-actions .out-file-save { color: var(--on-accent); background: var(--accent-grad); border-color: transparent; font-weight: 600; }
:root[data-theme='light'] .out-file, :root[data-theme='light'] .att-chip { background: #ffffff; }
`

let styled = false
export function ensureAttachmentStyles(): void {
  if (styled) return
  styled = true
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
}

/** Значок вложения: миниатюра картинки, папка для папок и архивов, лист для остальных файлов. */
const KIND_ICON: Record<ChatAttachmentInfo['kind'], IconName> = { image: 'image', text: 'file', file: 'file', archive: 'folder', folder: 'folder' }

function icon(kind: ChatAttachmentInfo['kind'], thumb?: string): HTMLElement {
  if (kind === 'image' && thumb) {
    const img = document.createElement('img')
    img.src = thumb
    img.alt = ''
    return img
  }
  const span = document.createElement('span')
  span.className = 'att-icon'
  span.append(svgIcon(KIND_ICON[kind] ?? 'file', 15))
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
      remove.type = 'button'
      remove.append(svgIcon('x', 13))
      remove.title = 'Убрать'
      remove.setAttribute('aria-label', 'Убрать')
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
  btn.type = 'button'
  btn.append(svgIcon('paperclip', 17))
  btn.title = 'Прикрепить файлы, фото, архивы (папку можно перетащить в окно, картинку вставить Ctrl+V)'
  btn.addEventListener('click', () => window.deepe.chatPickFiles())
  return btn
}
