/**
 * Тумблер «Погружение» и строка статуса задачи под полем ввода — один компонент для мини-чата и панели.
 * Состояние тумблера общее для двух окон (main хранит его в настройках режима и рассылает изменения).
 */
import type { ImmersionConfig, ImmersionStatus } from '../../shared/immersion'
import { TOGGLE_HINT } from '../../shared/immersion'

const CSS = `
.imm-bar { display: flex; flex-direction: column; gap: 4px; padding: 4px 2px 0; font-size: 11px; color: #a9a2cc; }
.imm-row { display: flex; align-items: center; gap: 8px; min-height: 20px; }
.imm-toggle { position: relative; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; flex: 0 0 auto; }
.imm-toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }
.imm-track { width: 26px; height: 15px; border-radius: 8px; background: rgba(139, 92, 246, 0.22); border: 1px solid rgba(139, 92, 246, 0.35); position: relative; transition: background 0.15s; }
.imm-thumb { position: absolute; top: 1px; left: 1px; width: 11px; height: 11px; border-radius: 50%; background: #b9b3d6; transition: transform 0.15s, background 0.15s; }
.imm-toggle input:checked + .imm-track { background: linear-gradient(140deg, #5b8def, #6d4aff); border-color: rgba(167, 139, 250, 0.8); }
.imm-toggle input:checked + .imm-track .imm-thumb { transform: translateX(11px); background: #fff; }
.imm-toggle input:focus-visible + .imm-track { outline: 2px solid rgba(167, 139, 250, 0.8); outline-offset: 2px; }
.imm-label { font-weight: 600; color: #c9c2ea; }
.imm-toggle input:checked ~ .imm-label { color: #e4defc; }
.imm-tip { position: absolute; left: 0; bottom: calc(100% + 6px); white-space: nowrap; padding: 5px 8px; border-radius: 7px; background: #120d24; border: 1px solid rgba(139, 92, 246, 0.45); color: #e4defc; font-size: 11px; opacity: 0; pointer-events: none; transform: translateY(3px); transition: opacity 0.12s, transform 0.12s; z-index: 20; box-shadow: 0 6px 18px rgba(0,0,0,0.35); }
.imm-toggle:hover .imm-tip, .imm-toggle:focus-within .imm-tip { opacity: 1; transform: none; }
.imm-status { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
.imm-status[hidden] { display: none; }
.imm-dot { width: 6px; height: 6px; border-radius: 50%; background: #7dd3fc; flex: 0 0 auto; animation: immPulse 1.4s ease-in-out infinite; }
.imm-status.idle .imm-dot { animation: none; background: #8f89ad; }
.imm-status.wait .imm-dot { background: #fbbf24; }
.imm-status.error .imm-dot { animation: none; background: #f87171; }
.imm-line { color: #ddd6fe; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.imm-note { color: #fcd34d; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.imm-note:empty { display: none; }
.imm-btn { border: 1px solid rgba(139, 92, 246, 0.35); background: rgba(139, 92, 246, 0.12); color: #ddd6fe; border-radius: 7px; font: inherit; font-size: 10.5px; padding: 2px 7px; cursor: pointer; flex: 0 0 auto; }
.imm-btn.stop { border-color: rgba(244, 63, 94, 0.4); background: rgba(244, 63, 94, 0.12); color: #fda4af; }
.imm-btn[hidden] { display: none; }
.imm-meta { color: #8a84ab; font-size: 10.5px; display: flex; flex-wrap: wrap; column-gap: 10px; row-gap: 1px; padding-left: 34px; }
.imm-meta span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.imm-meta[hidden] { display: none; }
@keyframes immPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
:root[data-theme='light'] .imm-bar { color: #5b5677; }
:root[data-theme='light'] .imm-label, :root[data-theme='light'] .imm-line { color: #2e2a45; }
:root[data-theme='light'] .imm-meta { color: #6f6a8c; }
:root[data-theme='light'] .imm-tip { background: #fff; color: #2e2a45; border-color: rgba(109, 74, 255, 0.35); }
:root[data-theme='light'] .imm-note { color: #b45309; }
:root[data-theme='light'] .imm-btn { color: #3b2f86; }
`

let styled = false

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function usd(v: number): string {
  if (v <= 0) return '$0.00'
  return v >= 0.1 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`
}

export class ImmersionBar {
  readonly root: HTMLDivElement
  private input: HTMLInputElement
  private status: HTMLDivElement
  private line: HTMLSpanElement
  private note: HTMLSpanElement
  private meta: HTMLDivElement
  private plainBtn: HTMLButtonElement
  private stopBtn: HTMLButtonElement
  private noteTimer = 0
  private hideTimer = 0
  private last: ImmersionStatus | null = null
  private busy = false
  enabled = false

  constructor(private readonly onChange?: (enabled: boolean) => void) {
    if (!styled) {
      styled = true
      const style = document.createElement('style')
      style.textContent = CSS
      document.head.append(style)
    }
    this.root = el('div', 'imm-bar')
    const row = el('div', 'imm-row')
    const toggle = el('label', 'imm-toggle')
    this.input = el('input')
    this.input.type = 'checkbox'
    this.input.setAttribute('role', 'switch')
    this.input.setAttribute('aria-label', 'Погружение')
    this.input.setAttribute('aria-description', TOGGLE_HINT)
    const track = el('span', 'imm-track')
    track.append(el('span', 'imm-thumb'))
    toggle.append(this.input, track, el('span', 'imm-label', 'Погружение'), el('span', 'imm-tip', TOGGLE_HINT))
    this.input.addEventListener('change', () => {
      const want = this.input.checked
      void window.deepe.immersionToggle(want).then((cfg) => this.applyConfig(cfg))
    })

    this.status = el('div', 'imm-status')
    this.status.hidden = true
    this.status.setAttribute('aria-live', 'polite')
    this.line = el('span', 'imm-line')
    this.note = el('span', 'imm-note')
    this.plainBtn = el('button', 'imm-btn', 'Ответить в обычном режиме')
    this.plainBtn.hidden = true
    this.plainBtn.addEventListener('click', () => {
      this.plainBtn.disabled = true
      void window.deepe.immersionPlain().finally(() => {
        this.plainBtn.disabled = false
      })
    })
    this.stopBtn = el('button', 'imm-btn stop', 'Остановить')
    this.stopBtn.hidden = true
    this.stopBtn.addEventListener('click', () => window.deepe.chatStop())
    this.status.append(el('span', 'imm-dot'), this.line, this.note, this.plainBtn, this.stopBtn)
    row.append(toggle, this.status)

    this.meta = el('div', 'imm-meta')
    this.meta.hidden = true
    this.root.append(row, this.meta)

    void window.deepe.immersionGet().then((cfg) => this.applyConfig(cfg))
    window.deepe.onImmersion((cfg) => this.applyConfig(cfg))
    void window.deepe.immersionStatus().then((s) => {
      if (s && !['done', 'stopped', 'closed'].includes(s.phase)) this.applyStatus(s)
    })
  }

  applyConfig(cfg: ImmersionConfig): void {
    this.enabled = cfg.enabled
    this.input.checked = cfg.enabled
    this.onChange?.(cfg.enabled)
  }

  /** Окно знает, идёт ли ход: кнопка «Остановить» в строке нужна только для задачи на паузе. */
  setBusy(busy: boolean): void {
    this.busy = busy
    if (this.last) this.applyStatus(this.last)
  }

  /** Событие чата: строка статуса «Погружения». */
  handle(type: string, payload: Record<string, unknown>): void {
    if (type === 'immersion') this.applyStatus(payload as unknown as ImmersionStatus)
  }

  private applyStatus(s: ImmersionStatus): void {
    const fresh = !this.last || this.last.taskId !== s.taskId
    if (!fresh && this.last && s.note && s.note !== this.last.note) this.flashNote(s.note)
    else if (fresh && s.note) this.flashNote(s.note)
    this.last = s
    window.clearTimeout(this.hideTimer)
    const finished = s.phase === 'done' || s.phase === 'stopped' || s.phase === 'closed'
    const waiting = s.phase === 'wait' || Boolean(s.offerPlain)
    this.status.hidden = false
    this.status.className = `imm-status${finished ? ' idle' : waiting ? ' wait' : s.phase === 'error' ? ' error' : ''}`
    this.line.textContent = s.line
    this.plainBtn.hidden = !s.offerPlain
    this.stopBtn.hidden = !(waiting && !this.busy)
    const spend = `≈ ${usd(s.spentUsd)} (оценка по тарифу) · ${s.profileLabel}${s.threshold ? ` · порог ${s.threshold}` : ''}`
    const counters = el('span', undefined, `З${s.number} · шагов ${s.steps} · консультаций ${s.consults} · обращений к API ${s.calls}`)
    const money = el('span', undefined, spend)
    money.title = 'Стоимость рассчитана по тарифу DeepSeek, фактическое списание может отличаться'
    this.meta.replaceChildren(counters, money)
    this.meta.hidden = false
    if (finished) {
      this.hideTimer = window.setTimeout(() => {
        this.status.hidden = true
        this.meta.hidden = true
      }, 6000)
    }
  }

  private flashNote(text: string): void {
    window.clearTimeout(this.noteTimer)
    this.note.textContent = `· ${text}`
    this.noteTimer = window.setTimeout(() => {
      this.note.textContent = ''
    }, 5000)
  }
}
