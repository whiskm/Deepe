/**
 * Тумблер «Погружение», выбор профиля погружения и строка статуса задачи под полем ввода — один компонент
 * для мини-чата и панели. Тумблер общий для двух окон (main хранит его в настройках режима и рассылает
 * изменения). Профиль свой у каждого чата: окно сообщает, какой чат открыт (setSession), main хранит выбор
 * в записи чата и рассылает его, чтобы мини-чат и панель с одним чатом показывали одно и то же.
 */
import type { ImmersionConfig, ImmersionStatus } from '../../shared/immersion'
import { TOGGLE_HINT } from '../../shared/immersion'
import { ProfilePicker } from './profile-picker'

const CSS = `
.imm-bar { display: flex; flex-direction: column; gap: 4px; padding: 4px 2px 0; font-size: calc(11px * var(--font-scale, 1)); color: var(--text-2); }
.imm-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-height: 20px; }
.imm-toggle { position: relative; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; flex: 0 0 auto; }
.imm-toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }
.imm-track { width: 26px; height: 15px; border-radius: 8px; background: rgba(var(--tint), 0.22); border: 1px solid rgba(var(--tint), 0.35); position: relative; transition: background 0.15s; }
.imm-thumb { position: absolute; top: 1px; left: 1px; width: 11px; height: 11px; border-radius: 50%; background: var(--text-2); transition: transform 0.15s, background 0.15s; }
.imm-toggle input:checked + .imm-track { background: linear-gradient(140deg, var(--accent), var(--accent-deep)); border-color: rgba(var(--tint-soft), 0.8); }
.imm-toggle input:checked + .imm-track .imm-thumb { transform: translateX(11px); background: #fff; }
.imm-toggle input:focus-visible + .imm-track { outline: 2px solid rgba(var(--tint-soft), 0.8); outline-offset: 2px; }
.imm-label { font-weight: 600; color: var(--text-1); }
.imm-toggle input:checked ~ .imm-label { color: var(--text); }
.imm-tip { position: absolute; left: 0; bottom: calc(100% + 6px); white-space: nowrap; padding: 5px 8px; border-radius: 7px; background: var(--popover); border: 1px solid rgba(var(--tint), 0.45); color: var(--text); font-size: calc(11px * var(--font-scale, 1)); opacity: 0; pointer-events: none; transform: translateY(3px); transition: opacity 0.12s, transform 0.12s; z-index: 20; box-shadow: 0 6px 18px rgba(0,0,0,0.35); }
.imm-toggle:hover .imm-tip, .imm-toggle input:focus-visible ~ .imm-tip { opacity: 1; transform: none; }
.imm-status { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; flex: 1 1 170px; }
.imm-status[hidden] { display: none; }
.imm-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); flex: 0 0 auto; animation: immPulse 1.4s ease-in-out infinite; }
.imm-status.idle .imm-dot { animation: none; background: var(--muted); }
.imm-status.wait .imm-dot { background: rgb(var(--warn)); }
.imm-status.error .imm-dot { animation: none; background: rgb(var(--bad)); }
.imm-line { color: var(--text-hi); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1 1 auto; }
.imm-note { color: var(--warn-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.imm-note:empty { display: none; }
.imm-btn { border: 1px solid rgba(var(--tint), 0.35); background: rgba(var(--tint), 0.12); color: var(--text-hi); border-radius: 7px; font: inherit; font-size: calc(10.5px * var(--font-scale, 1)); padding: 2px 7px; cursor: pointer; flex: 0 0 auto; white-space: nowrap; }
/* свой класс: правило .stop маленького диалога (кнопка ■ 30×30) иначе задевает и эту кнопку */
.imm-btn.imm-stop { border-color: rgba(var(--bad), 0.4); background: rgba(var(--bad), 0.12); color: var(--bad-text); }
.imm-btn[hidden] { display: none; }
.imm-meta { color: var(--muted); font-size: calc(10.5px * var(--font-scale, 1)); display: flex; flex-wrap: wrap; column-gap: 10px; row-gap: 1px; padding-left: 34px; }
.imm-meta span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.imm-meta[hidden] { display: none; }
@keyframes immPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
:root[data-theme='light'] .imm-bar { color: var(--text-2); }
:root[data-theme='light'] .imm-label, :root[data-theme='light'] .imm-line { color: var(--text); }
:root[data-theme='light'] .imm-toggle input:checked ~ .imm-label { color: var(--text); }
:root[data-theme='light'] .imm-meta { color: var(--faint); }
:root[data-theme='light'] .imm-tip { background: var(--popover); color: var(--text); border-color: rgba(var(--tint-strong), 0.35); }
:root[data-theme='light'] .imm-note { color: var(--warn-text); }
:root[data-theme='light'] .imm-btn { color: var(--accent-text); }
`

let styled = false

/**
 * Панель пересоздаёт строку при каждом показе чата: подписки на события main — одна на модуль,
 * событие получают живые строки. Строка, которую уже показывали и убрали из документа, выбывает.
 */
const bars = new Set<ImmersionBar>()
let wired = false

function eachBar(fn: (bar: ImmersionBar) => void): void {
  for (const bar of bars) {
    if (bar.detached()) {
      bars.delete(bar)
      continue
    }
    fn(bar)
  }
}

function wire(): void {
  if (wired) return
  wired = true
  window.deepe.onImmersion((cfg) => eachBar((bar) => bar.applyConfig(cfg)))
  window.deepe.onImmersionChatProfile((change) => eachBar((bar) => bar.chatProfileChanged(change.sessionId, change.profileId)))
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

/** Задача ждёт пользователя: вопрос или выбор «Ответить в обычном режиме». */
function waitingOf(s: ImmersionStatus): boolean {
  return s.phase === 'wait' || Boolean(s.offerPlain)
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
  private readonly picker: ProfilePicker
  /** чат, открытый в этом окне */
  private sessionId: string | null = null
  private profileReq = 0
  private mounted = false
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
      // клик мышью оставлял фокус на тумблере, и подсказка висела, пока не кликнешь мимо:
      // отпускаем фокус, если он поставлен не с клавиатуры (при Tab-фокусе подсказка нужна)
      if (!this.input.matches(':focus-visible')) this.input.blur()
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
    this.stopBtn = el('button', 'imm-btn imm-stop', 'Остановить')
    this.stopBtn.hidden = true
    this.stopBtn.addEventListener('click', () => window.deepe.chatStop())
    this.status.append(el('span', 'imm-dot'), this.line, this.note, this.plainBtn, this.stopBtn)
    this.picker = new ProfilePicker({
      onPick: (id) => this.pickProfile(id),
      onManage: () => window.deepe.openSettings('immersion-profiles')
    })
    row.append(toggle, this.picker.root, this.status)

    this.meta = el('div', 'imm-meta')
    this.meta.hidden = true
    this.root.append(row, this.meta)

    void window.deepe.immersionGet().then((cfg) => this.applyConfig(cfg))
    bars.add(this)
    wire()
    void window.deepe.immersionStatus().then((s) => {
      if (s && !['done', 'stopped', 'closed'].includes(s.phase)) this.applyStatus(s)
    })
  }

  applyConfig(cfg: ImmersionConfig): void {
    this.enabled = cfg.enabled
    this.input.checked = cfg.enabled
    this.picker.setProfiles(cfg.profiles)
    this.picker.setShown(cfg.enabled)
    // профиль чата удалили или переименовали: спросить main, какой профиль у чата теперь
    this.refreshProfile()
    this.onChange?.(cfg.enabled)
  }

  /** Строку показывали, а теперь её нет в документе (панель перерисовала чат). */
  detached(): boolean {
    if (this.root.isConnected) this.mounted = true
    return this.mounted && !this.root.isConnected
  }

  /** Профиль чата сменили в другом окне (или здесь же): показать, если это наш чат. */
  chatProfileChanged(sessionId: string, profileId: string): void {
    if (sessionId === this.sessionId) this.picker.setSelected(profileId)
  }

  /** Окно открыло другой чат (или создало новый): список показывает профиль этого чата, строка — только его задачу. */
  setSession(sessionId: string | null): void {
    if (sessionId === this.sessionId) return
    this.sessionId = sessionId
    this.refreshProfile()
    if (this.last && !this.ours(this.last)) this.hideStatus()
  }

  /** Задача этого чата. Пока окно не знает свой чат (новый чат до первого ответа), показываем любую. */
  private ours(s: ImmersionStatus): boolean {
    return !this.sessionId || !s.sessionId || s.sessionId === this.sessionId
  }

  private hideStatus(): void {
    window.clearTimeout(this.hideTimer)
    this.status.hidden = true
    this.meta.hidden = true
  }

  private refreshProfile(): void {
    const req = ++this.profileReq
    void window.deepe.immersionChatProfile(this.sessionId ?? undefined).then((id) => {
      // ответ на устаревший запрос (чат успели сменить) не применяем
      if (req === this.profileReq) this.picker.setSelected(id)
    })
  }

  private pickProfile(id: string): void {
    const req = ++this.profileReq
    void window.deepe.immersionSetChatProfile(this.sessionId ?? '', id).then((res) => {
      if (req === this.profileReq) this.picker.setSelected(res.profileId)
    })
  }

  /**
   * Окно знает, идёт ли ход: кнопка «Остановить» в строке нужна только для задачи на паузе.
   * Строку не показываем заново: иначе обычный запрос после задачи вытаскивал её последний статус.
   */
  setBusy(busy: boolean): void {
    this.busy = busy
    if (this.last) this.stopBtn.hidden = !(waitingOf(this.last) && !busy)
  }

  /** Событие чата: строка статуса «Погружения». */
  handle(type: string, payload: Record<string, unknown>): void {
    if (type === 'immersion') this.applyStatus(payload as unknown as ImmersionStatus)
  }

  private applyStatus(s: ImmersionStatus): void {
    if (!this.ours(s)) return
    const fresh = !this.last || this.last.taskId !== s.taskId
    if (!fresh && this.last && s.note && s.note !== this.last.note) this.flashNote(s.note)
    else if (fresh && s.note) this.flashNote(s.note)
    this.last = s
    window.clearTimeout(this.hideTimer)
    const finished = s.phase === 'done' || s.phase === 'stopped' || s.phase === 'closed'
    const waiting = waitingOf(s)
    this.status.hidden = false
    this.status.className = `imm-status${finished ? ' idle' : waiting ? ' wait' : s.phase === 'error' ? ' error' : ''}`
    this.line.textContent = s.line
    this.plainBtn.hidden = !s.offerPlain
    this.stopBtn.hidden = !(waiting && !this.busy)
    const spend = `≈ ${usd(s.spentUsd)} (оценка по тарифу) · ${s.threshold ? `лимиты: ${s.threshold}` : s.limitsLabel}`
    const profile = s.profileName ? ` · «${s.profileName}»` : ''
    const counters = el('span', undefined, `З${s.number}${profile} · шагов ${s.steps} · консультаций ${s.consults} · обращений к API ${s.calls}`)
    const money = el('span', undefined, spend)
    money.title = 'Стоимость рассчитана по тарифу DeepSeek, фактическое списание может отличаться'
    this.meta.replaceChildren(counters, money)
    this.meta.hidden = false
    if (finished) {
      this.hideTimer = window.setTimeout(() => this.hideStatus(), 6000)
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
