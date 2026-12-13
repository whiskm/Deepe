/**
 * «Расширенные возможности» в окне чата. Одна реализация для мини-чата и панели:
 * - строка над полем ввода: план, закреплённое, память чата, настройки чата;
 * - карточка чата поверх ленты с вкладками «План», «Память», «Закреплено», «Чат»;
 * - пометки в ленте: черты «дословно» и «сокращённо», закреплённые сообщения;
 * - кнопка 📌 мини-чата и меню «новый чат по шаблону».
 * Данные живут в main (src/main/extended.ts): окно читает состояние и шлёт действия, main рассылает
 * extended:changed, и все открытые окна перечитывают состояние.
 */
import type { PluginsView } from '../../shared/plugins'
import type {
  ChatOp,
  ChatSettingDef,
  ChatSettingValue,
  ExtendedReply,
  ExtendedState,
  MemoryItem,
  MemorySection,
  PinItem,
  PlanStatus,
  TemplateCall
} from '../../shared/extended'
import {
  CHAT_SETTINGS,
  CHAT_SETTING_GROUPS,
  EXTENDED_PLUGIN_ID,
  MEMORY_ITEM_MAX,
  MEMORY_SECTIONS,
  MEMORY_SECTION_HINTS,
  MEMORY_SECTION_LABELS,
  PIN_TITLE_MAX,
  PINS_LIMIT,
  TEMPLATE_NAME_MAX,
  memoryChars,
  pinTitle,
  pinsChars,
  pinsFit,
  planProgress,
  settingText,
  templateSummary
} from '../../shared/extended'
import { plural } from '../../shared/plural'
import { droppedPaths } from './attachments'
import { onPhone } from './remote'

/** Плагин включён и загрузился без ошибки: строка нужна. Движок ещё может не успеть включиться (state.active). */
export function extendedPluginOn(plugins: PluginsView | null): boolean {
  return Boolean(plugins?.installed.some((p) => p.id === EXTENDED_PLUGIN_ID && p.enabled && !p.error))
}

const CSS = `
.ext-scope { --x-text: #ede9fe; --x-dim: #a9a2cc; --x-faint: #7f789e; --x-line: rgba(139, 92, 246, 0.26); --x-bg: #1b1531;
  --x-card: rgba(139, 92, 246, 0.08); --x-hover: rgba(139, 92, 246, 0.18); --x-accent: #c4b5fd; --x-input: rgba(255, 255, 255, 0.05);
  --x-warn: #fcd34d; --x-bad: #fda4af; --x-good: #86efac; --x-active: #7dd3fc; }
:root[data-theme='light'] .ext-scope { --x-text: #2a2348; --x-dim: #5f5880; --x-faint: #8a84a8; --x-line: rgba(109, 74, 255, 0.2); --x-bg: #fbfaff;
  --x-card: rgba(109, 74, 255, 0.05); --x-hover: rgba(109, 74, 255, 0.11); --x-accent: #5b3fe0; --x-input: #ffffff;
  --x-warn: #b45309; --x-bad: #be123c; --x-good: #15803d; --x-active: #0369a1; }

.ext-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px 2px 2px; font-size: calc(11px * var(--font-scale, 1)); color: var(--x-dim); min-width: 0; }
.ext-bar[hidden] { display: none; }
.ext-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; border: 1px solid var(--x-line); background: var(--x-card);
  color: var(--x-text); border-radius: 999px; padding: 2px 8px; font: inherit; font-size: calc(11px * var(--font-scale, 1)); line-height: 15px; cursor: pointer; white-space: nowrap; }
.ext-chip:hover { background: var(--x-hover); }
.ext-chip:focus-visible { outline: 2px solid var(--x-accent); outline-offset: 1px; }
.ext-chip .ext-chip-sub { color: var(--x-dim); overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ext-chip.mod { border-color: var(--x-accent); }
.ext-chip.mod::after { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--x-accent); }
.ext-chip.open { background: var(--x-hover); border-color: var(--x-accent); }
.ext-chip.plan { max-width: 260px; }
.ext-note { flex: 1 1 120px; min-width: 0; color: var(--x-good); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: calc(10.5px * var(--font-scale, 1)); }
.ext-note.bad { color: var(--x-bad); }
.ext-note:empty { display: none; }

/* карточка чата поверх ленты */
.ext-card { position: absolute; inset: 0; z-index: 30; display: flex; flex-direction: column; background: var(--x-bg); color: var(--x-text);
  border-bottom: 1px solid var(--x-line); font-size: calc(12px * var(--font-scale, 1)); animation: extIn 0.14s ease-out; user-select: none; }
@keyframes extIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.ext-head { display: flex; align-items: center; gap: 2px; padding: 6px 6px 0 8px; border-bottom: 1px solid var(--x-line); flex: 0 0 auto; }
.ext-tab { border: none; background: transparent; color: var(--x-dim); font: inherit; font-size: calc(12px * var(--font-scale, 1)); padding: 6px 8px 7px; cursor: pointer;
  border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
.ext-tab:hover { color: var(--x-text); }
.ext-tab.on { color: var(--x-text); border-bottom-color: var(--x-accent); font-weight: 600; }
.ext-tab .ext-count { color: var(--x-faint); font-weight: 400; margin-left: 3px; }
.ext-head .grow { flex: 1; }
.ext-x { border: none; background: transparent; color: var(--x-dim); width: 24px; height: 24px; border-radius: 7px; cursor: pointer; font-size: calc(12px * var(--font-scale, 1)); flex: 0 0 auto; }
.ext-x:hover { background: var(--x-hover); color: var(--x-text); }
.ext-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px 10px 12px; display: flex; flex-direction: column; gap: 8px;
  scrollbar-width: thin; scrollbar-color: rgba(139, 92, 246, 0.45) transparent; }
.ext-foot { flex: 0 0 auto; min-height: 0; padding: 0 10px; font-size: calc(11px * var(--font-scale, 1)); color: var(--x-good); }
.ext-foot:not(:empty) { padding: 5px 10px 6px; border-top: 1px solid var(--x-line); }
.ext-foot.bad { color: var(--x-bad); }
.ext-hint { color: var(--x-dim); font-size: calc(11px * var(--font-scale, 1)); line-height: 1.45; }
.ext-hint b { color: var(--x-text); font-weight: 600; }
.ext-meter { display: grid; gap: 3px; font-size: calc(10.5px * var(--font-scale, 1)); color: var(--x-dim); }
.ext-meter-bar { height: 4px; border-radius: 3px; background: var(--x-card); border: 1px solid var(--x-line); overflow: hidden; }
.ext-meter-fill { height: 100%; background: linear-gradient(90deg, #5b8def, #8b5cf6); border-radius: 3px; }
.ext-meter.over .ext-meter-fill { background: #f59e0b; }
.ext-meter.over { color: var(--x-warn); }
.ext-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ext-row .grow { flex: 1; }
.ext-btn { border: 1px solid var(--x-line); background: var(--x-card); color: var(--x-text); border-radius: 7px; font: inherit; font-size: calc(11px * var(--font-scale, 1));
  padding: 3px 9px; cursor: pointer; white-space: nowrap; }
.ext-btn:hover { background: var(--x-hover); }
.ext-btn:disabled { opacity: 0.5; cursor: default; }
.ext-btn.primary { background: linear-gradient(140deg, #5b8def, #6d4aff); border-color: transparent; color: #fff; }
.ext-btn.danger { color: var(--x-bad); }
.ext-btn.armed { background: rgba(244, 63, 94, 0.16); border-color: rgba(244, 63, 94, 0.5); color: var(--x-bad); }
.ext-icon { border: none; background: transparent; color: var(--x-dim); width: 22px; height: 22px; border-radius: 6px; cursor: pointer; font-size: calc(11.5px * var(--font-scale, 1));
  line-height: 22px; padding: 0; flex: 0 0 auto; }
.ext-icon:hover { background: var(--x-hover); color: var(--x-text); }
.ext-icon:disabled { opacity: 0.35; cursor: default; background: transparent; }
.ext-icon.on { color: var(--x-accent); }
.ext-empty { color: var(--x-dim); font-size: calc(11.5px * var(--font-scale, 1)); line-height: 1.5; padding: 6px 0; }

.ext-input, .ext-area, .ext-select { width: 100%; box-sizing: border-box; background: var(--x-input); color: var(--x-text); border: 1px solid var(--x-line);
  border-radius: 7px; padding: 5px 7px; font: inherit; font-size: calc(12px * var(--font-scale, 1)); user-select: text; }
.ext-area { min-height: 54px; resize: vertical; line-height: 1.4; }
.ext-input:focus, .ext-area:focus, .ext-select:focus { outline: none; border-color: var(--x-accent); }
.ext-select { padding: 4px 6px; }
.ext-editor { display: grid; gap: 5px; padding: 6px; border: 1px dashed var(--x-accent); border-radius: 8px; background: var(--x-card); }
.ext-count-line { font-size: calc(10px * var(--font-scale, 1)); color: var(--x-faint); text-align: right; }

/* план */
.ext-plan-head { display: flex; align-items: baseline; gap: 8px; }
.ext-plan-title { font-weight: 600; font-size: calc(12.5px * var(--font-scale, 1)); flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ext-plan-steps { display: grid; gap: 2px; }
.ext-step { display: grid; grid-template-columns: 22px 16px minmax(0, 1fr); align-items: start; gap: 4px; padding: 3px 2px; border-radius: 6px; }
.ext-step:hover { background: var(--x-card); }
.ext-step .ext-num { color: var(--x-faint); font-size: calc(10.5px * var(--font-scale, 1)); line-height: 22px; text-align: right; }
.ext-step-text { line-height: 1.4; padding-top: 3px; overflow-wrap: anywhere; user-select: text; }
.ext-step-note { display: block; color: var(--x-dim); font-size: calc(10.5px * var(--font-scale, 1)); }
.ext-step-when { display: block; color: var(--x-faint); font-size: calc(10px * var(--font-scale, 1)); }
.ext-step.done .ext-step-text, .ext-step.skipped .ext-step-text { color: var(--x-dim); }
.ext-step.skipped .ext-step-text { text-decoration: line-through; }
.ext-step.active .ext-step-text { color: var(--x-text); font-weight: 600; }
.ext-step .ext-icon.st-done { color: var(--x-good); }
.ext-step .ext-icon.st-active { color: var(--x-active); }

/* память и закреплённое */
.ext-sec { display: grid; gap: 3px; }
.ext-sec-head { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: calc(11.5px * var(--font-scale, 1)); }
.ext-sec-head .ext-count { color: var(--x-faint); font-weight: 400; }
.ext-sec-head .grow { flex: 1; }
.ext-sec-hint { color: var(--x-faint); font-size: calc(10.5px * var(--font-scale, 1)); line-height: 1.35; margin-top: -2px; }
.ext-item { display: flex; align-items: flex-start; gap: 4px; padding: 4px 4px 4px 7px; border-radius: 7px; background: var(--x-card); border: 1px solid transparent; }
.ext-item:hover { border-color: var(--x-line); }
.ext-item.locked { border-left: 2px solid var(--x-accent); }
.ext-item-text { flex: 1; min-width: 0; line-height: 1.42; overflow-wrap: anywhere; white-space: pre-wrap; user-select: text; padding-top: 2px; }
.ext-by { font-size: calc(9.5px * var(--font-scale, 1)); color: var(--x-faint); border: 1px solid var(--x-line); border-radius: 999px; padding: 0 5px; margin-left: 4px; white-space: nowrap; }
.ext-acts { display: flex; gap: 0; flex: 0 0 auto; opacity: 0.55; transition: opacity 0.12s; }
.ext-item:hover .ext-acts, .ext-pin:hover .ext-acts, .ext-acts:focus-within { opacity: 1; }
.ext-pin { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 7px; align-items: start; padding: 6px 4px 6px 7px; border-radius: 8px;
  background: var(--x-card); border: 1px solid transparent; }
.ext-pin:hover { border-color: var(--x-line); }
.ext-pin.cut { border-left: 2px solid #f59e0b; }
.ext-pin-icon { width: 34px; height: 34px; border-radius: 7px; display: grid; place-items: center; background: var(--x-hover); font-size: calc(15px * var(--font-scale, 1)); overflow: hidden; }
.ext-pin-icon img { width: 100%; height: 100%; object-fit: cover; cursor: zoom-in; }
.ext-pin-main { min-width: 0; display: grid; gap: 2px; }
.ext-pin-title { font-weight: 600; font-size: calc(11.5px * var(--font-scale, 1)); overflow-wrap: anywhere; }
.ext-pin-meta { color: var(--x-faint); font-size: calc(10px * var(--font-scale, 1)); }
.ext-pin-meta .warn { color: var(--x-warn); }
.ext-pin-text { color: var(--x-dim); font-size: calc(11px * var(--font-scale, 1)); line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 46px; overflow: hidden;
  cursor: pointer; user-select: text; }
.ext-pin-text.open { max-height: 260px; overflow-y: auto; cursor: auto; }
.ext-drop { border: 1px dashed var(--x-line); border-radius: 8px; padding: 7px; text-align: center; color: var(--x-faint); font-size: calc(10.5px * var(--font-scale, 1)); }
.ext-card.dragging .ext-drop { border-color: var(--x-accent); color: var(--x-text); background: var(--x-hover); }
.ext-viewer { position: absolute; inset: 0; z-index: 2; background: rgba(8, 5, 20, 0.88); display: grid; place-items: center; cursor: zoom-out; padding: 10px; }
.ext-viewer img { max-width: 100%; max-height: 100%; border-radius: 8px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5); }

/* как Дипи помнит чат */
.ext-layers { display: grid; gap: 3px; padding: 7px 8px; border-radius: 8px; background: var(--x-card); border: 1px solid var(--x-line); }
.ext-layers-title { font-weight: 600; font-size: calc(11px * var(--font-scale, 1)); margin-bottom: 2px; }
.ext-layer { display: grid; grid-template-columns: 10px minmax(0, 1fr); gap: 6px; font-size: calc(10.5px * var(--font-scale, 1)); line-height: 1.4; color: var(--x-dim); }
.ext-layer::before { content: ''; width: 8px; height: 8px; border-radius: 2px; margin-top: 3px; background: var(--x-faint); }
.ext-layer.l1::before { background: #8b5cf6; }
.ext-layer.l2::before { background: #5b8def; }
.ext-layer.l3::before { background: #38bdf8; }
.ext-layer.l4::before { background: #94a3b8; }
.ext-layer.off { opacity: 0.55; }
.ext-layer b { color: var(--x-text); font-weight: 600; }

/* настройки чата */
.ext-group { display: grid; gap: 4px; }
.ext-group-title { font-size: calc(10.5px * var(--font-scale, 1)); text-transform: uppercase; letter-spacing: 0.5px; color: var(--x-faint); margin-top: 2px; }
.ext-set { display: grid; grid-template-columns: minmax(0, 1fr) minmax(120px, 46%); gap: 2px 8px; align-items: center; padding: 4px 6px; border-radius: 7px;
  border-left: 2px solid transparent; }
.ext-set:hover { background: var(--x-card); }
.ext-set.mod { border-left-color: var(--x-accent); background: var(--x-card); }
.ext-set-label { font-size: calc(11.5px * var(--font-scale, 1)); overflow-wrap: anywhere; }
.ext-set-ctl { display: flex; gap: 3px; align-items: center; min-width: 0; }
.ext-set-ctl .ext-select, .ext-set-ctl .ext-input { flex: 1; min-width: 0; }
.ext-set-help { grid-column: 1 / -1; color: var(--x-faint); font-size: calc(10px * var(--font-scale, 1)); line-height: 1.35; }
.ext-set-help .ext-global { color: var(--x-dim); }
.ext-tpl { display: grid; gap: 6px; padding: 8px; border-radius: 8px; background: var(--x-card); border: 1px solid var(--x-line); }
.ext-tpl-name { font-weight: 600; }
.ext-tpl-actions { flex-wrap: wrap; }
.ext-tpl-actions .ext-select { flex: 1 1 160px; min-width: 0; }
.ext-flag { display: inline-flex; align-items: center; gap: 5px; font-size: calc(11px * var(--font-scale, 1)); color: var(--x-dim); cursor: pointer; }
.ext-flag input { margin: 0; }

/* меню шаблонов */
.ext-menu { position: fixed; z-index: 80; min-width: 200px; max-width: min(320px, calc(100vw - 16px)); max-height: 60vh; overflow-y: auto; padding: 4px;
  border-radius: 10px; background: var(--x-bg); border: 1px solid var(--x-line); box-shadow: 0 12px 32px rgba(4, 2, 12, 0.5); font-size: calc(12px * var(--font-scale, 1)); color: var(--x-text); }
:root[data-theme='light'] .ext-menu { box-shadow: 0 12px 32px rgba(60, 40, 120, 0.25); }
.ext-menu-title { padding: 4px 8px 5px; color: var(--x-faint); font-size: calc(10.5px * var(--font-scale, 1)); }
.ext-menu-item { display: grid; gap: 1px; width: 100%; text-align: left; border: none; background: transparent; color: var(--x-text); font: inherit;
  padding: 5px 8px; border-radius: 7px; cursor: pointer; }
.ext-menu-item:hover, .ext-menu-item:focus-visible { background: var(--x-hover); outline: none; }
.ext-menu-item small { color: var(--x-faint); font-size: calc(10px * var(--font-scale, 1)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* пометки в ленте */
.ext-mark { display: flex; align-items: center; gap: 8px; margin: 2px 4px; font-size: calc(10px * var(--font-scale, 1)); color: var(--x-faint); cursor: help; user-select: none; flex: 0 0 auto; }
.ext-mark::before, .ext-mark::after { content: ''; flex: 1; border-top: 1px dashed var(--x-line); }
.ext-mark.full { color: var(--x-dim); }
.msg-pin { position: absolute; top: 4px; width: 22px; height: 22px; padding: 0; border-radius: 6px; cursor: pointer; font: inherit; font-size: calc(11px * var(--font-scale, 1));
  line-height: 20px; text-align: center; user-select: none; opacity: 0; transition: opacity 0.15s, background 0.15s; display: none;
  border: 1px solid rgba(139, 92, 246, 0.3); background: rgba(30, 22, 60, 0.92); }
:root.ext-pins .msg-pin { display: block; }
.msg-assistant .msg-pin { right: 30px; }
.bubble-user { position: relative; }
.msg-user .msg-pin { left: -28px; top: 50%; margin-top: -11px; }
.msg:hover .msg-pin, .msg-pin:focus-visible { opacity: 1; }
.msg.ext-pinned .msg-pin { opacity: 1; background: rgba(139, 92, 246, 0.35); border-color: rgba(196, 181, 253, 0.7); }
.msg.ext-pinned .bubble-assistant { border-color: rgba(196, 181, 253, 0.55); }
.msg.ext-pinned .bubble-user { box-shadow: 0 0 0 1.5px rgba(196, 181, 253, 0.75); }
.bubble-assistant.streaming .msg-pin { display: none; }
:root[data-theme='light'] .msg-pin { background: rgba(255, 255, 255, 0.95); }
:root[data-theme='light'] .msg.ext-pinned .msg-pin { background: #ede9fe; }
.msg-check { display: block; margin-top: 4px; font-size: calc(10px * var(--font-scale, 1)); line-height: 1.2; color: rgba(134, 239, 172, 0.8); user-select: none; cursor: help; }
.msg-check.fixed { color: rgba(252, 211, 77, 0.85); }
:root[data-theme='light'] .msg-check { color: #15803d; }
:root[data-theme='light'] .msg-check.fixed { color: #b45309; }
@media (prefers-reduced-motion: reduce) { .ext-card { animation: none; } }
`

let styled = false
function ensureStyles(): void {
  if (styled) return
  styled = true
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function button(text: string, title: string, cls = 'ext-btn'): HTMLButtonElement {
  const b = el('button', cls, text)
  b.type = 'button'
  if (title) b.title = title
  return b
}

const num = new Intl.NumberFormat('ru-RU')

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  // ошибка IPC приходит с префиксом «Error invoking remote method …: Error: …»
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** Кнопка, которая просит нажать второй раз: «Очистить» → «Точно очистить?». */
function confirmButton(text: string, armedText: string, title: string, onConfirm: () => void): HTMLButtonElement {
  const b = button(text, title, 'ext-btn danger')
  let timer = 0
  b.addEventListener('click', () => {
    if (b.classList.contains('armed')) {
      window.clearTimeout(timer)
      b.classList.remove('armed')
      b.textContent = text
      onConfirm()
      return
    }
    b.classList.add('armed')
    b.textContent = armedText
    timer = window.setTimeout(() => {
      b.classList.remove('armed')
      b.textContent = text
    }, 3500)
  })
  return b
}

/* ------------------------------------- модели ------------------------------------- */

let modelList: Promise<string[]> | null = null

/** Модели DeepSeek для выбора модели чата: список один на окно. */
function models(): Promise<string[]> {
  const list = (modelList ??= window.deepe
    .immersionModels()
    .then((all) => all.map((m) => m.id))
    .catch(() => [] as string[]))
  // нет сети или ключа: в следующий раз спросить снова
  void list.then((ids) => {
    if (ids.length === 0 && modelList === list) modelList = null
  })
  return list
}

/* --------------------------------- подписки на main --------------------------------- */

const bars = new Set<ExtendedBar>()
let wired = false

function eachBar(fn: (bar: ExtendedBar) => void): void {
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
  window.deepe.onExtendedChanged((change) => eachBar((bar) => bar.changed(change.sessionId)))
  window.deepe.onExtendedPopupPin((pinned) => eachBar((bar) => bar.popupPinChanged(pinned)))
}

/* -------------------------------------- строка -------------------------------------- */

type CardTab = 'plan' | 'memory' | 'pins' | 'settings'

const TAB_TITLES: Record<CardTab, string> = { plan: 'План', memory: 'Память', pins: 'Закреплено', settings: 'Чат' }

export interface ExtendedBarOptions {
  /** лента сообщений: черты памяти и закреплённые сообщения */
  messages: HTMLElement
  /** куда открывается карточка чата: обёртка ленты (position: relative) */
  cardHost: HTMLElement
  /** мини-чат: строка короче */
  compact: boolean
  /** окно открывает чат (новый чат по шаблону) */
  openSession: (id: string | null) => void
  /** кнопка 📌 в шапке мини-чата */
  pinButton?: HTMLButtonElement
  /** кнопка ▾ рядом с «Новый»: меню шаблонов */
  newMenuButton?: HTMLButtonElement
}

export class ExtendedBar {
  readonly root: HTMLDivElement
  private state: ExtendedState | null = null
  private sessionId: string | null = null
  private busy = false
  private req = 0
  private mounted = false
  private card: ExtendedCard | null = null
  private readonly chips: HTMLDivElement
  private readonly note: HTMLSpanElement
  private noteTimer = 0
  private menu: HTMLDivElement | null = null
  private readonly onPinClick = (): void => this.togglePopupPin()
  private readonly onMenuClick = (e: MouseEvent): void => {
    e.stopPropagation()
    if (e.currentTarget instanceof HTMLElement) this.templateMenu(e.currentTarget)
  }

  constructor(private readonly opts: ExtendedBarOptions) {
    ensureStyles()
    this.root = el('div', 'ext-bar ext-scope')
    this.root.hidden = true
    this.chips = el('div', 'ext-row')
    this.note = el('span', 'ext-note')
    this.note.setAttribute('role', 'status')
    this.root.append(this.chips, this.note)
    opts.pinButton?.addEventListener('click', this.onPinClick)
    opts.newMenuButton?.addEventListener('click', this.onMenuClick)
    bars.add(this)
    wire()
  }

  /** Строка была в документе и её убрали (панель перерисовала чат): события ей больше не нужны. */
  detached(): boolean {
    if (this.root.isConnected) {
      this.mounted = true
      return false
    }
    return this.mounted
  }

  /** Плагин выключили: строка, карточка, пометки и кнопки уходят. */
  destroy(): void {
    bars.delete(this)
    this.req += 1
    this.closeCard()
    this.closeMenu()
    this.root.remove()
    this.state = null
    this.decorate()
    document.documentElement.classList.remove('ext-pins')
    const { pinButton, newMenuButton } = this.opts
    if (pinButton) {
      pinButton.hidden = true
      pinButton.removeEventListener('click', this.onPinClick)
    }
    if (newMenuButton) {
      newMenuButton.hidden = true
      newMenuButton.removeEventListener('click', this.onMenuClick)
    }
  }

  setSession(id: string | null): void {
    this.sessionId = id
    void this.refresh()
  }

  setBusy(busy: boolean): void {
    this.busy = busy
    this.syncButtons()
  }

  /** События чата: после ответа границы памяти сдвигаются. */
  handle(type: string, payload: Record<string, unknown>): void {
    if (type !== 'done' && type !== 'error') return
    const id = typeof payload.sessionId === 'string' ? payload.sessionId : null
    if (!id || id === this.sessionId) void this.refresh()
  }

  /** main сообщил об изменении: чата (его id) или настроек и шаблонов (''). */
  changed(sessionId: string): void {
    if (!sessionId || sessionId === this.sessionId || sessionId === this.state?.sessionId) void this.refresh()
  }

  popupPinChanged(pinned: boolean): void {
    if (this.state) this.state = { ...this.state, popupPinned: pinned }
    this.syncButtons()
  }

  async refresh(): Promise<void> {
    const req = ++this.req
    try {
      const state = await window.deepe.extendedState(this.sessionId ?? undefined)
      if (req !== this.req) return
      this.apply(state, false)
    } catch (err) {
      console.error('[extended] state failed', err)
    }
  }

  private visible(): boolean {
    return Boolean(this.state?.active)
  }

  private apply(state: ExtendedState, force: boolean): void {
    this.state = state
    const on = this.visible()
    this.root.hidden = !on
    document.documentElement.classList.toggle('ext-pins', on && state.settings.pins && Boolean(state.sessionId))
    this.renderChips()
    this.decorate()
    this.syncButtons()
    if (!this.card) return
    if (!on || cardTabs(state).length === 0) this.closeCard()
    else this.card.update(state, force)
  }

  private renderChips(): void {
    const st = this.state
    this.chips.replaceChildren()
    if (!st || !st.active) return
    const s = st.settings
    const d = st.data
    const open = this.card?.tab ?? null
    const chip = (tab: CardTab, text: string, title: string, sub = '', extra = ''): void => {
      const b = button(text, title, `ext-chip ${tab}${extra}${open === tab ? ' open' : ''}`)
      if (sub) b.append(el('span', 'ext-chip-sub', sub))
      b.addEventListener('click', () => (this.card?.tab === tab ? this.closeCard() : this.openCard(tab)))
      this.chips.append(b)
    }
    if (s.plan && d.plan) {
      const p = planProgress(d.plan)
      const current = p.current >= 0 ? d.plan.steps[p.current].text : ''
      const title = `План задачи${d.plan.title ? ` «${d.plan.title}»` : ''}: сделано ${p.done} из ${p.total}${current ? `\nСейчас: ${current}` : ''}\nНажмите, чтобы открыть план`
      chip('plan', `▤ План ${p.done}/${p.total}`, title, !this.opts.compact && current ? current : '')
    }
    if (s.pins) {
      const n = d.pins.length
      const title = n
        ? `Закреплено ${plural(n, 'пункт', 'пункта', 'пунктов')}: Дипи помнит их весь чат.\nНажмите, чтобы посмотреть, добавить текст, файлы или картинки`
        : 'Закрепить текст, файлы или картинки: Дипи будет помнить их весь чат.\nСообщение из ленты закрепляет кнопка 📌 у сообщения'
      chip('pins', n ? `📌 Закреплено ${n}` : '📌 Закрепить', title)
    }
    if (s.memory) {
      const n = d.memory.length
      const title = n
        ? `Память чата: ${plural(n, 'запись', 'записи', 'записей')}, ${num.format(memoryChars(d.memory))} из ${num.format(s.memoryLimit)} символов.\nДипи ведёт её сама и видит в каждом ответе. Нажмите, чтобы посмотреть и поправить`
        : 'Память чата пока пуста: Дипи запишет сюда цель, требования и решения, когда разговор начнётся.\nНажмите, чтобы добавить самому'
      chip('memory', n ? `🧠 Память ${n}` : '🧠 Память', title)
    }
    if (s.chatSettings) {
      const mods = Object.keys(d.overrides).length
      const tpl = st.templates.templates.find((t) => t.id === d.templateId)
      const title =
        (tpl ? `Шаблон «${tpl.name}».\n` : '') +
        (mods ? `Свои настройки у этого чата: ${plural(mods, 'настройка', 'настройки', 'настроек')}.` : 'Чат работает на общих настройках.') +
        '\nНажмите, чтобы задать модель, уровень размышления, шаги и память только для этого чата'
      chip('settings', '⚙ Чат', title, tpl && !this.opts.compact ? `«${tpl.name}»` : '', mods ? ' mod' : '')
    }
  }

  /** Черты «дословно» и «сокращённо» в ленте и отметка закреплённых сообщений. Ранние сообщения: после «Показать ранние». */
  decorate(): void {
    const box = this.opts.messages
    for (const old of box.querySelectorAll('.ext-mark')) old.remove()
    const st = this.state
    const on = Boolean(st && st.active && st.sessionId)
    const pinned = new Map<number, string>()
    if (st && on && st.settings.pins) for (const p of st.data.pins) if (p.fromTs) pinned.set(p.fromTs, p.id)
    const rows = [...box.querySelectorAll<HTMLElement>('.msg[data-ts]')]
    const tsOf = (row: HTMLElement): number => Number(row.dataset['ts'] ?? 0)
    for (const row of rows) {
      const id = pinned.get(tsOf(row))
      row.classList.toggle('ext-pinned', Boolean(id))
      const b = row.querySelector<HTMLElement>('.msg-pin')
      if (b) b.title = id ? `Закреплено (${id}): Дипи помнит это сообщение весь чат. Нажмите, чтобы открепить` : 'Закрепить: Дипи будет помнить это сообщение весь чат'
    }
    if (!st || !on) return
    const w = st.window
    const place = (ts: number, cls: string, text: string, title: string): void => {
      if (!ts) return
      const i = rows.findIndex((r) => tsOf(r) >= ts)
      // выше первой показанной строки граница не видна (мини-чат показывает конец чата)
      if (i < 0 || (i === 0 && tsOf(rows[0]) !== ts)) return
      const mark = el('div', `ext-mark ${cls}`, text)
      mark.title = title
      rows[i].before(mark)
    }
    const always = 'Закреплённое и память чата Дипи видит всегда, а точные слова старых сообщений находит поиском по чату.'
    if (w.shortFromTs) {
      place(
        w.shortFromTs,
        'short',
        'Дипи помнит сокращённо ↓',
        `Ниже этой черты, до черты «дословно», Дипи видит реплики сокращённо: без шагов инструментов, длинное обрезано.\nВыше черты: ${w.chronicleTurns ? `хроника (${plural(w.chronicleTurns, 'ход', 'хода', 'ходов')}, по строке на ход)` : 'хроника'}${w.summary ? ' и краткая сводка' : ''}.\n${always}`
      )
    }
    place(
      w.fullFromTs,
      'full',
      'Дипи помнит дословно ↓',
      `Сообщения ниже этой черты Дипи видит целиком.\nВыше черты ${w.shortFromTs ? 'старое сокращается постепенно' : w.summary ? 'остаётся краткая сводка' : 'сообщения Дипи не видит'}.\n${always}`
    )
  }

  /** Кнопка 📌 у сообщения: закрепить или открепить. */
  async pinMessage(ts: number): Promise<void> {
    const id = this.state?.sessionId
    if (!id) return
    try {
      const r = await window.deepe.extendedPinMessage(id, ts)
      this.reply(r)
    } catch (err) {
      this.flash(errorText(err), true)
    }
  }

  private reply(r: ExtendedReply): boolean {
    this.apply(r.state, true)
    if (!r.ok) this.flash(r.error, true)
    else if (r.note) this.flash(r.note, false)
    return r.ok
  }

  /** Короткая пометка: в карточке, если она открыта, иначе в строке. */
  private flash(text: string, bad: boolean): void {
    if (this.card) {
      this.card.flash(text, bad)
      return
    }
    window.clearTimeout(this.noteTimer)
    this.note.textContent = text
    this.note.title = text
    this.note.classList.toggle('bad', bad)
    this.noteTimer = window.setTimeout(() => (this.note.textContent = ''), bad ? 7000 : 4000)
  }

  private syncButtons(): void {
    const st = this.state
    const on = this.visible()
    const pin = this.opts.pinButton
    if (pin) {
      const show = Boolean(on && st?.settings.pinPopup)
      const pinned = Boolean(show && st?.popupPinned)
      pin.hidden = !show
      pin.classList.toggle('on', pinned)
      pin.setAttribute('aria-pressed', String(pinned))
      pin.title = pinned
        ? 'Окно закреплено: не прячется, когда вы кликаете в другое окно. Нажмите, чтобы открепить'
        : 'Закрепить окно: оно не будет прятаться, когда вы кликаете в другое окно'
    }
    const menu = this.opts.newMenuButton
    if (menu) {
      menu.hidden = !(on && st?.settings.chatSettings && st.templates.templates.length > 0)
      menu.disabled = this.busy
      menu.title = this.busy ? 'Дипи выполняет задачу. Новый чат можно начать после ответа' : 'Новый чат по шаблону'
    }
  }

  private togglePopupPin(): void {
    const next = !this.state?.popupPinned
    void window.deepe
      .extendedPopupPin(next)
      .then((pinned) => this.popupPinChanged(pinned))
      .catch((err: unknown) => this.flash(errorText(err), true))
  }

  /* ------------------------------ меню «новый по шаблону» ------------------------------ */

  templateMenu(anchor: HTMLElement): void {
    if (this.menu) {
      this.closeMenu()
      return
    }
    const st = this.state
    if (!st || this.busy) return
    const menu = el('div', 'ext-menu ext-scope')
    menu.setAttribute('role', 'menu')
    menu.append(el('div', 'ext-menu-title', 'Новый чат'))
    const item = (title: string, sub: string, id: string): void => {
      const b = el('button', 'ext-menu-item')
      b.type = 'button'
      b.setAttribute('role', 'menuitem')
      b.append(el('span', undefined, title), el('small', undefined, sub))
      b.title = sub
      b.addEventListener('click', () => {
        this.closeMenu()
        void window.deepe
          .extendedNewChat(id)
          .then((meta) => this.opts.openSession(meta.id))
          .catch((err: unknown) => this.flash(errorText(err), true))
      })
      menu.append(b)
    }
    const def = st.templates.templates.find((t) => t.id === st.templates.defaultId)
    item('Без шаблона', def ? `обычные настройки, без «${def.name}»` : 'обычные настройки', '')
    for (const t of st.templates.templates) item(`${t.id === st.templates.defaultId ? '★ ' : ''}${t.name}`, templateSummary(t), t.id)
    document.body.append(menu)
    const r = anchor.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))
    const below = r.bottom + 4 + menu.offsetHeight <= window.innerHeight - 8
    menu.style.left = `${left}px`
    menu.style.top = `${below ? r.bottom + 4 : Math.max(8, r.top - 4 - menu.offsetHeight)}px`
    this.menu = menu
    const outside = (e: MouseEvent): void => {
      if (!menu.contains(e.target as Node)) this.closeMenu()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      this.closeMenu()
    }
    window.setTimeout(() => document.addEventListener('mousedown', outside), 0)
    window.addEventListener('keydown', key, true)
    this.menuCleanup = () => {
      document.removeEventListener('mousedown', outside)
      window.removeEventListener('keydown', key, true)
    }
    menu.querySelector<HTMLButtonElement>('.ext-menu-item')?.focus()
  }

  private menuCleanup: (() => void) | null = null

  private closeMenu(): void {
    this.menuCleanup?.()
    this.menuCleanup = null
    this.menu?.remove()
    this.menu = null
  }

  /* -------------------------------------- карточка -------------------------------------- */

  openCard(tab: CardTab): void {
    const st = this.state
    if (!st || !st.active) return
    if (!st.sessionId) {
      this.flash('Откройте чат: у пустого окна ещё нет чата', true)
      return
    }
    if (!this.card) {
      this.card = new ExtendedCard(this.opts.cardHost, {
        act: (op) => this.act(op),
        template: (op) => this.template(op),
        pinFiles: () => this.pinFiles(),
        pinPaths: (paths) => this.pinPaths(paths),
        close: () => this.closeCard(),
        onTab: () => this.renderChips()
      })
    }
    this.card.show(st, tab)
    this.renderChips()
  }

  closeCard(): void {
    if (!this.card) return
    this.card.destroy()
    this.card = null
    this.renderChips()
  }

  private async act(op: ChatOp): Promise<boolean> {
    const id = this.state?.sessionId
    if (!id) return false
    try {
      return this.reply(await window.deepe.extendedOp(id, op))
    } catch (err) {
      this.flash(errorText(err), true)
      return false
    }
  }

  private async template(op: TemplateCall): Promise<boolean> {
    const id = this.state?.sessionId ?? ''
    try {
      return this.reply(await window.deepe.extendedTemplate(id, op))
    } catch (err) {
      this.flash(errorText(err), true)
      return false
    }
  }

  private async pinFiles(): Promise<void> {
    const id = this.state?.sessionId
    if (!id) return
    try {
      const r = await window.deepe.extendedPinFiles(id)
      if (r) this.reply(r)
    } catch (err) {
      this.flash(errorText(err), true)
    }
  }

  private async pinPaths(paths: string[]): Promise<void> {
    const id = this.state?.sessionId
    if (!id || paths.length === 0) return
    this.flash('Закрепляю…', false)
    try {
      this.reply(await window.deepe.extendedPinPaths(id, paths))
    } catch (err) {
      this.flash(errorText(err), true)
    }
  }
}

/** Вкладки карточки по настройкам плагина. */
function cardTabs(st: ExtendedState): CardTab[] {
  const s = st.settings
  const tabs: CardTab[] = []
  if (s.plan) tabs.push('plan')
  if (s.memory) tabs.push('memory')
  if (s.pins) tabs.push('pins')
  if (s.chatSettings) tabs.push('settings')
  return tabs
}

/* ------------------------------------ карточка чата ------------------------------------ */

interface CardContext {
  act: (op: ChatOp) => Promise<boolean>
  template: (op: TemplateCall) => Promise<boolean>
  pinFiles: () => Promise<void>
  pinPaths: (paths: string[]) => Promise<void>
  close: () => void
  /** открыта другая вкладка: строка подсвечивает её кнопку */
  onTab: () => void
}

/** Поля, где печатают: пока в них фокус, карточка не перерисовывается. */
const TYPING_INPUTS = new Set(['text', 'number', 'search', 'password', 'url', 'email'])

const STATUS_NEXT: Record<PlanStatus, PlanStatus> = { todo: 'active', active: 'done', done: 'skipped', skipped: 'todo' }
/** Время отметки шага: сегодня только часы, раньше с датой. */
function markTime(ts: number): string {
  const d = new Date(ts)
  const today = new Date().toDateString() === d.toDateString()
  return d.toLocaleString('ru-RU', today ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

const STATUS_ICON: Record<PlanStatus, string> = { todo: '○', active: '▶', done: '✓', skipped: '⊘' }
const STATUS_WORD: Record<PlanStatus, string> = { todo: 'к выполнению', active: 'выполняется', done: 'сделан', skipped: 'пропущен' }
const PIN_ICON: Record<PinItem['kind'], string> = { text: '📝', file: '📄', image: '🖼' }

class ExtendedCard {
  readonly root: HTMLDivElement
  tab: CardTab = 'memory'
  private state: ExtendedState | null = null
  private readonly head: HTMLDivElement
  private readonly body: HTMLDivElement
  private readonly foot: HTMLDivElement
  private footTimer = 0
  /** открытый редактор: пока он есть, обновления из main ждут (pending) */
  private editor: HTMLElement | null = null
  private pending: ExtendedState | null = null
  /** развёрнутые тексты закреплённого */
  private readonly expanded = new Set<string>()
  private depth = 0
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    const viewer = this.root.querySelector('.ext-viewer')
    if (viewer) viewer.remove()
    else if (this.editor) this.closeEditor()
    else this.ctx.close()
  }

  constructor(
    private readonly host: HTMLElement,
    private readonly ctx: CardContext
  ) {
    this.root = el('div', 'ext-card ext-scope')
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', 'Этот чат')
    this.head = el('div', 'ext-head')
    this.body = el('div', 'ext-body')
    this.foot = el('div', 'ext-foot')
    this.foot.setAttribute('role', 'status')
    this.root.append(this.head, this.body, this.foot)
    // настройки чата: обновление ждёт, пока поле в фокусе, и приходит, когда фокус ушёл
    this.body.addEventListener('focusout', () => window.setTimeout(() => this.flushPending(), 0))
    this.wireDrop()
    host.append(this.root)
    window.addEventListener('keydown', this.onKey, true)
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKey, true)
    this.root.remove()
  }

  show(state: ExtendedState, tab: CardTab): void {
    const tabs = cardTabs(state)
    this.tab = tabs.includes(tab) ? tab : tabs[0]
    this.editor = null
    this.pending = null
    this.state = state
    this.render(true)
  }

  /**
   * Новое состояние из main. Пока открыт редактор, оно ждёт (pending): иначе перерисовка стёрла бы
   * недописанный текст. force: ответ на действие из самой карточки, поле в фокусе не мешает.
   */
  update(state: ExtendedState, force: boolean): void {
    const sameChat = this.state?.sessionId === state.sessionId
    if (!sameChat) {
      // открыт другой чат: правки прежнего не переносятся
      this.editor = null
      this.expanded.clear()
    }
    if (this.editor || (!force && this.focusedField())) {
      this.pending = state
      return
    }
    this.pending = null
    this.state = state
    const tabs = cardTabs(state)
    if (!tabs.includes(this.tab)) this.tab = tabs[0]
    this.render(!sameChat)
  }

  private takePending(): void {
    if (this.pending) this.state = this.pending
    this.pending = null
    if (this.state && !cardTabs(this.state).includes(this.tab)) this.tab = cardTabs(this.state)[0]
  }

  /**
   * В поле карточки печатают: перерисовка подождёт до ухода из поля, чтобы не сбить набор.
   * Списки и флажки перерисовке не мешают: она возвращает им фокус (render, data-ext-key).
   */
  private focusedField(): boolean {
    const a = document.activeElement
    if (!a || !this.body.contains(a)) return false
    return a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && TYPING_INPUTS.has(a.type))
  }

  private flushPending(): void {
    if (!this.pending || this.editor || this.focusedField()) return
    const next = this.pending
    this.pending = null
    this.update(next, true)
  }

  flash(text: string, bad: boolean): void {
    window.clearTimeout(this.footTimer)
    this.foot.textContent = text
    this.foot.classList.toggle('bad', bad)
    this.footTimer = window.setTimeout(() => (this.foot.textContent = ''), bad ? 8000 : 4000)
  }

  /* ---------------------------------- каркас ---------------------------------- */

  private render(resetScroll: boolean): void {
    const st = this.state
    if (!st) return
    const scroll = this.body.scrollTop
    this.head.replaceChildren()
    for (const tab of cardTabs(st)) {
      const b = button(TAB_TITLES[tab], '', `ext-tab${tab === this.tab ? ' on' : ''}`)
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(tab === this.tab))
      const count = tab === 'memory' ? st.data.memory.length : tab === 'pins' ? st.data.pins.length : 0
      if (count > 0) b.append(el('span', 'ext-count', String(count)))
      if (tab === 'plan' && st.data.plan) {
        const p = planProgress(st.data.plan)
        b.append(el('span', 'ext-count', `${p.done}/${p.total}`))
      }
      if (tab === 'settings' && Object.keys(st.data.overrides).length > 0) b.append(el('span', 'ext-count', '●'))
      b.addEventListener('click', () => {
        if (this.tab === tab) return
        this.tab = tab
        this.editor = null
        this.takePending()
        this.render(true)
        this.ctx.onTab()
      })
      this.head.append(b)
    }
    this.head.append(el('span', 'grow'))
    const x = button('✕', 'Закрыть (Esc)', 'ext-x')
    x.addEventListener('click', () => this.ctx.close())
    this.head.append(x)

    // фокус на списке или флажке карточки переходит на тот же контрол новой отрисовки
    const active = document.activeElement
    const focusKey = active instanceof HTMLElement && this.body.contains(active) ? active.dataset['extKey'] : undefined
    this.body.replaceChildren()
    if (this.tab === 'plan') this.renderPlan(st)
    else if (this.tab === 'memory') this.renderMemory(st)
    else if (this.tab === 'pins') this.renderPins(st)
    else this.renderSettings(st)
    this.body.scrollTop = resetScroll ? 0 : scroll
    if (focusKey) this.body.querySelector<HTMLElement>(`[data-ext-key="${window.CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true })
  }

  /** Один редактор за раз: открыть новый значит закрыть прежний без сохранения. */
  private openEditor(editor: HTMLElement, replace: HTMLElement | null, after: HTMLElement | null = null): void {
    if (this.editor) this.closeEditor()
    editor.classList.add('ext-editor')
    if (replace) replace.replaceWith(editor)
    else if (after) after.after(editor)
    this.editor = editor
    editor.querySelector<HTMLElement>('textarea, input')?.focus()
  }

  private closeEditor(): void {
    this.editor = null
    this.takePending()
    this.render(false)
  }

  /** Сохранить из редактора: при ошибке редактор остаётся, текст не теряется; ответ main ждёт в pending. */
  private async saveEditor(run: () => Promise<boolean>): Promise<void> {
    const editor = this.editor
    if (!editor) return
    const buttons = [...editor.querySelectorAll('button')]
    for (const b of buttons) b.disabled = true
    const ok = await run()
    if (this.editor !== editor) return
    if (ok) {
      this.closeEditor()
      return
    }
    for (const b of buttons) b.disabled = false
    editor.querySelector<HTMLElement>('textarea, input')?.focus()
  }

  /** Поле с текстом и кнопками «Сохранить» / «Отмена»; Ctrl+Enter или Enter в однострочном сохраняют. */
  private textEditor(opts: { title?: { value: string; placeholder: string }; text?: { value: string; placeholder: string; max: number; rows?: number }; save: string; onSave: (title: string, text: string) => Promise<boolean>; extra?: HTMLElement }): HTMLDivElement {
    const box = el('div')
    let title: HTMLInputElement | null = null
    let text: HTMLTextAreaElement | null = null
    if (opts.title) {
      title = el('input', 'ext-input')
      title.type = 'text'
      title.maxLength = PIN_TITLE_MAX
      title.value = opts.title.value
      title.placeholder = opts.title.placeholder
      box.append(title)
    }
    const counter = el('div', 'ext-count-line')
    if (opts.text) {
      const t = el('textarea', 'ext-area')
      t.value = opts.text.value
      t.placeholder = opts.text.placeholder
      t.maxLength = opts.text.max
      t.rows = opts.text.rows ?? 3
      const count = (): void => {
        counter.textContent = `${num.format(t.value.length)} / ${num.format(opts.text?.max ?? 0)}`
      }
      t.addEventListener('input', count)
      count()
      text = t
      box.append(t, counter)
    }
    if (opts.extra) box.append(opts.extra)
    const row = el('div', 'ext-row')
    const save = button(opts.save, 'Ctrl+Enter', 'ext-btn primary')
    const cancel = button('Отмена', 'Esc')
    row.append(save, cancel)
    box.append(row)
    const run = (): void => void this.saveEditor(() => opts.onSave(title?.value ?? '', text?.value ?? ''))
    save.addEventListener('click', run)
    cancel.addEventListener('click', () => this.closeEditor())
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return
      if (e.ctrlKey || e.metaKey || e.target instanceof HTMLInputElement) {
        e.preventDefault()
        run()
      }
    })
    return box
  }

  /* ----------------------------------- план ----------------------------------- */

  private renderPlan(st: ExtendedState): void {
    const plan = st.data.plan
    if (!plan) {
      this.body.append(
        el(
          'div',
          'ext-empty',
          'Плана пока нет. Для задачи из нескольких шагов Дипи сама составит план и будет отмечать сделанное: так она не теряет нить в длинной работе. Можно попросить словами: «составь план и иди по шагам».'
        )
      )
      return
    }
    const p = planProgress(plan)
    const head = el('div', 'ext-plan-head')
    head.append(el('div', 'ext-plan-title', plan.title || 'План задачи'), el('span', 'ext-hint', `сделано ${p.done} из ${p.total}`))
    const meter = el('div', 'ext-meter')
    const bar = el('div', 'ext-meter-bar')
    const fill = el('div', 'ext-meter-fill')
    fill.style.width = `${p.total ? Math.round((p.done / p.total) * 100) : 0}%`
    bar.append(fill)
    meter.append(bar)
    const steps = el('div', 'ext-plan-steps')
    plan.steps.forEach((s, i) => {
      const row = el('div', `ext-step ${s.status}`)
      const st0 = button(STATUS_ICON[s.status], `Шаг ${STATUS_WORD[s.status]}. Нажмите: ${STATUS_WORD[STATUS_NEXT[s.status]]}`, `ext-icon st-${s.status}`)
      st0.addEventListener('click', () => void this.ctx.act({ op: 'planStep', n: i + 1, status: STATUS_NEXT[s.status] }))
      const text = el('div', 'ext-step-text', s.text)
      if (s.note) text.append(el('span', 'ext-step-note', s.note))
      if (s.doneAt > 0) text.append(el('span', 'ext-step-when', `${s.doneBy === 'user' ? 'отметили вы' : 'отметила Дипи'}, ${markTime(s.doneAt)}`))
      row.append(el('span', 'ext-num', `${i + 1}.`), st0, text)
      steps.append(row)
    })
    const actions = el('div', 'ext-row')
    actions.append(el('span', 'grow'), confirmButton('Убрать план', 'Точно убрать?', 'Дипи перестанет видеть этот план', () => void this.ctx.act({ op: 'planClear' })))
    this.body.append(
      head,
      meter,
      steps,
      el('div', 'ext-hint', 'План ведёт Дипи: закончив шаг, она отмечает его и пишет, что сделано. Под шагом видно, кто и когда его отметил. Значок шага меняет его состояние: ○ к выполнению, ▶ сейчас, ✓ сделан, ⊘ пропущен. Дипи увидит правку в следующем ответе.'),
      actions
    )
  }

  /* ---------------------------------- память ---------------------------------- */

  private renderMemory(st: ExtendedState): void {
    const items = st.data.memory
    const used = memoryChars(items)
    const limit = st.settings.memoryLimit
    const intro = el('div', 'ext-hint')
    intro.append(
      'Дипи сама записывает сюда главное из этого чата и видит это в каждом ответе, даже когда старые сообщения уже забыты. Править можно всё; запись с ',
      el('b', undefined, '🔒'),
      ' Дипи не изменит и не удалит.'
    )
    this.body.append(intro, meterEl(used, limit, used > limit ? 'Больше предела: Дипи сожмёт память при следующем ответе' : ''))
    for (const section of MEMORY_SECTIONS) this.body.append(this.memorySection(section, items.filter((m) => m.section === section)))
    const actions = el('div', 'ext-row')
    actions.append(
      el('span', 'grow'),
      confirmButton('Очистить память', 'Точно очистить?', 'Удалить все записи, кроме закреплённых 🔒', () => void this.ctx.act({ op: 'memClear' }))
    )
    if (items.length > 0) this.body.append(actions)
    this.body.append(layersEl(st))
  }

  private memorySection(section: MemorySection, items: MemoryItem[]): HTMLElement {
    const box = el('div', 'ext-sec')
    const head = el('div', 'ext-sec-head')
    head.append(el('span', undefined, MEMORY_SECTION_LABELS[section]))
    if (items.length > 0) head.append(el('span', 'ext-count', String(items.length)))
    head.append(el('span', 'grow'))
    const add = button('＋', `Добавить в «${MEMORY_SECTION_LABELS[section]}»`, 'ext-icon')
    head.append(add)
    box.append(head)
    if (items.length === 0) box.append(el('div', 'ext-sec-hint', MEMORY_SECTION_HINTS[section]))
    for (const item of items) box.append(this.memoryItem(item))
    add.addEventListener('click', () => {
      const editor = this.textEditor({
        text: { value: '', placeholder: MEMORY_SECTION_HINTS[section], max: MEMORY_ITEM_MAX, rows: 2 },
        save: 'Добавить',
        onSave: (_t, text) => this.ctx.act({ op: 'memAdd', section, text })
      })
      this.openEditor(editor, null, head)
    })
    return box
  }

  private memoryItem(item: MemoryItem): HTMLElement {
    const row = el('div', `ext-item${item.locked ? ' locked' : ''}`)
    const text = el('div', 'ext-item-text', item.text)
    if (item.by === 'user') text.append(el('span', 'ext-by', 'вы'))
    text.title = `${item.id} · ${item.by === 'user' ? 'записали вы' : 'записала Дипи'}${item.updatedAt ? `, ${new Date(item.updatedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}\nДвойной клик: изменить`
    const acts = el('div', 'ext-acts')
    const lock = button(item.locked ? '🔒' : '🔓', item.locked ? 'Закреплено: Дипи не изменит и не удалит. Нажмите, чтобы открепить' : 'Закрепить: Дипи не сможет изменить или удалить', `ext-icon${item.locked ? ' on' : ''}`)
    lock.addEventListener('click', () => void this.ctx.act({ op: 'memLock', id: item.id, locked: !item.locked }))
    const edit = button('✎', 'Изменить', 'ext-icon')
    const del = button('✕', 'Удалить', 'ext-icon')
    del.addEventListener('click', () => void this.ctx.act({ op: 'memRemove', id: item.id }))
    const open = (): void => {
      const sel = el('select', 'ext-select')
      for (const s of MEMORY_SECTIONS) {
        const o = el('option', undefined, MEMORY_SECTION_LABELS[s])
        o.value = s
        sel.append(o)
      }
      sel.value = item.section
      const editor = this.textEditor({
        text: { value: item.text, placeholder: '', max: MEMORY_ITEM_MAX, rows: 3 },
        save: 'Сохранить',
        extra: sel,
        onSave: (_t, value) => this.ctx.act({ op: 'memEdit', id: item.id, text: value, section: sel.value as MemorySection })
      })
      this.openEditor(editor, row)
    }
    edit.addEventListener('click', open)
    text.addEventListener('dblclick', open)
    acts.append(lock, edit, del)
    row.append(text, acts)
    return row
  }

  /* -------------------------------- закреплённое -------------------------------- */

  private renderPins(st: ExtendedState): void {
    const pins = st.data.pins
    const limit = st.settings.pinsLimit
    const fit = pinsFit(pins, limit)
    const used = pinsChars(pins.filter((p) => fit.has(p.id)))
    const intro = el('div', 'ext-hint')
    intro.append(
      'Это Дипи помнит весь чат: ваши указания, справку, файлы, картинки. В каждом запросе видно до ',
      el('b', undefined, `${num.format(limit)} символов`),
      '; что не поместилось, Дипи видит заголовком и открывает сама. Сообщение из ленты закрепляет кнопка 📌 у сообщения.'
    )
    this.body.append(intro)
    if (pins.length > 0) this.body.append(meterEl(pinsChars(pins), limit, fit.size < pins.length ? `Целиком видно ${fit.size} из ${pins.length}: остальное только заголовком` : ''))
    const actions = el('div', 'ext-row')
    const addText = button('＋ Текст', 'Закрепить свой текст: указания, справку, требования')
    actions.append(addText)
    if (!onPhone()) {
      const files = button('📎 Файлы…', 'Закрепить файлы или картинки с компьютера')
      files.addEventListener('click', () => void this.ctx.pinFiles())
      actions.append(files)
    }
    this.body.append(actions)
    if (!onPhone()) this.body.append(el('div', 'ext-drop', 'или перетащите файлы и картинки сюда'))
    addText.addEventListener('click', () => {
      const editor = this.textEditor({
        title: { value: '', placeholder: 'Заголовок (необязательно)' },
        text: { value: '', placeholder: 'Что Дипи должна помнить весь чат', max: PINS_LIMIT.max, rows: 4 },
        save: 'Закрепить',
        onSave: (title, text) => this.ctx.act({ op: 'pinText', title, text })
      })
      this.openEditor(editor, null, actions)
    })
    if (pins.length === 0) {
      this.body.append(el('div', 'ext-empty', 'Пока ничего не закреплено.'))
      return
    }
    pins.forEach((p, i) => this.body.append(this.pinRow(p, i, pins.length, fit.has(p.id))))
  }

  private pinRow(p: PinItem, index: number, total: number, fits: boolean): HTMLElement {
    const row = el('div', `ext-pin${fits ? '' : ' cut'}`)
    const icon = el('div', 'ext-pin-icon')
    if (p.kind === 'image' && p.thumb) {
      const img = el('img')
      img.src = p.thumb
      img.alt = pinTitle(p)
      img.title = 'Открыть картинку'
      img.addEventListener('click', () => void this.viewImage(p))
      icon.append(img)
    } else icon.textContent = PIN_ICON[p.kind]
    const main = el('div', 'ext-pin-main')
    main.append(el('div', 'ext-pin-title', pinTitle(p)))
    const meta = el('div', 'ext-pin-meta')
    const parts = [p.id, p.kind === 'image' ? (p.width && p.height ? `${p.width}×${p.height}` : 'картинка') : `${num.format(p.text.length)} симв.`]
    if (p.fromTs) parts.push('из сообщения')
    if (p.kind === 'file' && p.source && p.source !== p.title) parts.push(p.source)
    meta.append(parts.join(' · '))
    if (p.truncated) meta.append(' · ', el('span', 'warn', 'файл обрезан'))
    if (!fits) meta.append(' · ', el('span', 'warn', 'не помещается: Дипи видит заголовок и открывает по номеру'))
    if (p.kind === 'image' && !p.text) meta.append(' · ', el('span', 'warn', 'описание готовится'))
    main.append(meta)
    if (p.text) {
      const text = el('div', `ext-pin-text${this.expanded.has(p.id) ? ' open' : ''}`, p.kind === 'image' ? `Описание: ${p.text}` : p.text)
      text.title = 'Нажмите, чтобы развернуть'
      text.addEventListener('click', () => {
        if (window.getSelection()?.toString()) return
        if (this.expanded.has(p.id)) this.expanded.delete(p.id)
        else this.expanded.add(p.id)
        text.classList.toggle('open')
      })
      main.append(text)
    }
    const acts = el('div', 'ext-acts')
    const up = button('↑', 'Выше: Дипи читает закреплённое по порядку, верхнее точно поместится', 'ext-icon')
    up.disabled = index === 0
    up.addEventListener('click', () => void this.ctx.act({ op: 'pinMove', id: p.id, dir: -1 }))
    const down = button('↓', 'Ниже', 'ext-icon')
    down.disabled = index === total - 1
    down.addEventListener('click', () => void this.ctx.act({ op: 'pinMove', id: p.id, dir: 1 }))
    const edit = button('✎', p.kind === 'file' ? 'Изменить заголовок' : p.kind === 'image' ? 'Изменить заголовок и описание' : 'Изменить', 'ext-icon')
    edit.addEventListener('click', () => {
      const editor = this.textEditor({
        title: { value: p.title, placeholder: 'Заголовок' },
        text: p.kind === 'file' ? undefined : { value: p.text, placeholder: p.kind === 'image' ? 'Описание картинки: его Дипи видит в каждом запросе' : '', max: PINS_LIMIT.max, rows: 5 },
        save: 'Сохранить',
        onSave: (title, text) => this.ctx.act(p.kind === 'file' ? { op: 'pinEdit', id: p.id, title } : { op: 'pinEdit', id: p.id, title, text })
      })
      this.openEditor(editor, row)
    })
    const del = button('✕', 'Открепить', 'ext-icon')
    del.addEventListener('click', () => void this.ctx.act({ op: 'pinRemove', id: p.id }))
    acts.append(up, down, edit, del)
    row.append(icon, main, acts)
    return row
  }

  private async viewImage(p: PinItem): Promise<void> {
    const id = this.state?.sessionId
    if (!id) return
    const url = await window.deepe.extendedPinImage(id, p.id).catch(() => null)
    if (!url) {
      this.flash('Картинка не найдена', true)
      return
    }
    this.root.querySelector('.ext-viewer')?.remove()
    const viewer = el('div', 'ext-viewer')
    const img = el('img')
    img.src = url
    img.alt = pinTitle(p)
    viewer.title = 'Закрыть'
    viewer.append(img)
    viewer.addEventListener('click', () => viewer.remove())
    this.root.append(viewer)
  }

  /** Перетаскивание файлов на вкладку «Закреплено»: файлы закрепляются, а не прикладываются к сообщению. */
  private wireDrop(): void {
    const files = (e: DragEvent): boolean => this.tab === 'pins' && !onPhone() && Boolean(e.dataTransfer?.types.includes('Files'))
    this.root.addEventListener('dragenter', (e) => {
      if (!files(e)) return
      e.preventDefault()
      e.stopPropagation()
      this.depth += 1
      this.root.classList.add('dragging')
    })
    this.root.addEventListener('dragover', (e) => {
      if (!files(e)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    })
    this.root.addEventListener('dragleave', (e) => {
      if (!files(e)) return
      e.stopPropagation()
      this.depth = Math.max(0, this.depth - 1)
      if (this.depth === 0) this.root.classList.remove('dragging')
    })
    this.root.addEventListener('drop', (e) => {
      if (!files(e)) return
      e.preventDefault()
      e.stopPropagation()
      this.depth = 0
      this.root.classList.remove('dragging')
      void this.ctx.pinPaths(droppedPaths(e))
    })
  }

  /* ------------------------------- настройки чата ------------------------------- */

  private renderSettings(st: ExtendedState): void {
    this.body.append(this.templateBlock(st))
    const ov = st.data.overrides
    for (const group of CHAT_SETTING_GROUPS) {
      const defs = CHAT_SETTINGS.filter((d) => d.group === group.id)
      const box = el('div', 'ext-group')
      box.append(el('div', 'ext-group-title', group.title))
      for (const def of defs) box.append(this.settingRow(st, def, ov[def.key]))
      this.body.append(box)
    }
    const actions = el('div', 'ext-row')
    actions.append(
      el('span', 'ext-hint', 'Меняются только у этого чата и действуют со следующего ответа. Дипи тоже может их менять, спросив вас.'),
      el('span', 'grow')
    )
    if (Object.keys(ov).length > 0) {
      actions.append(confirmButton('Сбросить все', 'Точно сбросить?', 'Вернуть чату общие настройки и отвязать шаблон', () => void this.ctx.act({ op: 'resetAll' })))
    }
    this.body.append(actions)
  }

  private templateBlock(st: ExtendedState): HTMLElement {
    const t = st.templates
    const box = el('div', 'ext-tpl')
    const current = t.templates.find((x) => x.id === st.data.templateId)
    const head = el('div', 'ext-row')
    head.append(el('span', 'ext-hint', 'Шаблон:'), el('span', 'ext-tpl-name', current ? `«${current.name}»` : 'нет'))
    if (current) head.title = templateSummary(current)
    box.append(head)

    const row = el('div', 'ext-row ext-tpl-actions')
    if (t.templates.length > 0) {
      const apply = el('select', 'ext-select')
      apply.dataset['extKey'] = 'template:apply'
      apply.title = 'Настройки чата заменятся настройками шаблона, его тексты закрепятся'
      const first = el('option', undefined, 'Применить шаблон…')
      first.value = ''
      apply.append(first)
      for (const x of t.templates) {
        const o = el('option', undefined, `${x.id === t.defaultId ? '★ ' : ''}${x.name}`)
        o.value = x.id
        o.title = templateSummary(x)
        apply.append(o)
      }
      apply.addEventListener('change', () => {
        const id = apply.value
        if (id) void this.ctx.template({ op: 'apply', id })
      })
      row.append(apply)
    }
    const save = button('Сохранить как шаблон…', 'Сохранить настройки этого чата (и закреплённые тексты) под именем: их можно применить к другому чату или ставить новым чатам')
    row.append(save)
    if (current) {
      const overwrite = button('Обновить шаблон', `Записать в «${current.name}» текущие настройки и закреплённые тексты этого чата`)
      overwrite.addEventListener('click', () => void this.ctx.template({ op: 'overwrite', id: current.id, pins: true }))
      row.append(overwrite)
    }
    box.append(row)
    save.addEventListener('click', () => {
      const withPins = el('label', 'ext-flag')
      const chk = el('input')
      chk.type = 'checkbox'
      chk.checked = st.data.pins.some((p) => p.kind === 'text')
      withPins.append(chk, 'с закреплёнными текстами (файлы и картинки в шаблон не входят)')
      const editor = this.textEditor({
        title: { value: '', placeholder: `Имя шаблона, до ${TEMPLATE_NAME_MAX} символов` },
        save: 'Сохранить',
        extra: withPins,
        onSave: (name) => this.ctx.template({ op: 'save', name, pins: chk.checked })
      })
      const input = editor.querySelector('input')
      if (input) input.maxLength = TEMPLATE_NAME_MAX
      this.openEditor(editor, null, row)
    })

    if (t.templates.length > 0) {
      const def = el('div', 'ext-row')
      const sel = el('select', 'ext-select')
      sel.dataset['extKey'] = 'template:default'
      sel.style.flex = '1'
      sel.style.minWidth = '0'
      const none = el('option', undefined, 'обычные настройки')
      none.value = ''
      sel.append(none)
      for (const x of t.templates) {
        const o = el('option', undefined, x.name)
        o.value = x.id
        sel.append(o)
      }
      sel.value = t.defaultId
      sel.title = 'С какими настройками начинается каждый новый чат. Другой шаблон: кнопка ▾ рядом с «Новый»'
      sel.addEventListener('change', () => void this.ctx.template({ op: 'default', id: sel.value }))
      def.append(el('span', 'ext-hint', 'Новые чаты:'), sel)
      box.append(def)
    }
    return box
  }

  private settingRow(st: ExtendedState, def: ChatSettingDef, value: ChatSettingValue | undefined): HTMLElement {
    const mod = value !== undefined
    const row = el('div', `ext-set${mod ? ' mod' : ''}`)
    row.append(el('span', 'ext-set-label', def.label))
    const ctl = el('div', 'ext-set-ctl')
    const global = st.globals[def.key]
    const globalText = global === undefined ? 'не задано' : settingText(def, global)
    const set = (v: ChatSettingValue | null): void => {
      void this.ctx.act(v === null ? { op: 'reset', key: def.key } : { op: 'set', key: def.key, value: v })
    }
    if (def.type === 'number') {
      const input = el('input', 'ext-input')
      input.type = 'number'
      input.dataset['extKey'] = def.key
      if (def.min !== undefined) input.min = String(def.min)
      if (def.max !== undefined) input.max = String(def.max)
      if (def.step !== undefined) input.step = String(def.step)
      input.value = mod ? String(value) : ''
      input.placeholder = `общее: ${globalText}`
      input.title = `${def.min ?? ''}…${def.max ?? ''}. Пусто: как в общих настройках`
      input.addEventListener('change', () => set(input.value.trim() === '' ? null : Number(input.value)))
      ctl.append(input)
    } else {
      const sel = el('select', 'ext-select')
      sel.dataset['extKey'] = def.key
      const inherit = el('option', undefined, `как в общих: ${globalText}`)
      inherit.value = '__inherit'
      sel.append(inherit)
      const options: Array<{ value: string; label: string }> =
        def.type === 'boolean'
          ? [
              { value: 'true', label: 'вкл.' },
              { value: 'false', label: 'выкл.' }
            ]
          : def.type === 'select'
            ? (def.options ?? [])
            : []
      for (const o of options) {
        const opt = el('option', undefined, o.label)
        opt.value = o.value
        sel.append(opt)
      }
      if (def.type === 'model') {
        const addModel = (id: string): void => {
          if ([...sel.options].some((o) => o.value === id)) return
          const opt = el('option', undefined, id)
          opt.value = id
          sel.append(opt)
        }
        if (mod) addModel(String(value))
        void models().then((ids) => {
          for (const id of ids) addModel(id)
          sel.value = mod ? String(value) : '__inherit'
        })
      }
      sel.value = mod ? String(value) : '__inherit'
      sel.addEventListener('change', () => {
        if (sel.value === '__inherit') set(null)
        else if (def.type === 'boolean') set(sel.value === 'true')
        else set(sel.value)
      })
      ctl.append(sel)
    }
    if (mod) {
      const reset = button('↺', `Как в общих настройках: ${globalText}`, 'ext-icon')
      reset.addEventListener('click', () => set(null))
      ctl.append(reset)
    }
    row.append(ctl)
    const help = el('div', 'ext-set-help', def.help)
    if (mod) help.append(' · ', el('span', 'ext-global', `общее: ${globalText}`))
    row.append(help)
    return row
  }
}

/** Полоса «занято X из Y символов». */
function meterEl(used: number, limit: number, warn: string): HTMLElement {
  const box = el('div', `ext-meter${used > limit ? ' over' : ''}`)
  box.append(el('span', undefined, `Занято ${num.format(used)} из ${num.format(limit)} символов${warn ? `. ${warn}` : ''}`))
  const bar = el('div', 'ext-meter-bar')
  const fill = el('div', 'ext-meter-fill')
  fill.style.width = `${Math.min(100, limit > 0 ? Math.round((used / limit) * 100) : 0)}%`
  bar.append(fill)
  box.append(bar)
  return box
}

/** «Как Дипи помнит этот чат»: слои памяти с числами этого чата. */
function layersEl(st: ExtendedState): HTMLElement {
  const box = el('div', 'ext-layers')
  box.append(el('div', 'ext-layers-title', 'Как Дипи помнит этот чат'))
  const s = st.settings
  const w = st.window
  const layer = (cls: string, title: string, text: string, off = false): void => {
    const row = el('div', `ext-layer ${cls}${off ? ' off' : ''}`)
    const span = el('span')
    span.append(el('b', undefined, title), ` ${text}`)
    row.append(span)
    box.append(row)
  }
  const replies = st.data.overrides['model.historyMessages'] ?? st.globals['model.historyMessages']
  layer('l1', 'Всегда:', `закреплённое (${st.data.pins.length}), память чата (${st.data.memory.length})${s.firstTurn ? ', начало чата' : ''}${s.plan && st.data.plan ? ', план' : ''}.`)
  layer('l2', 'Дословно:', `последние ${replies ?? 30} реплик${w.fullFromTs ? ', черта в ленте «дословно»' : ', сейчас весь чат'}.`)
  const gradualOn = (st.data.overrides['ext.gradual'] ?? s.gradual) !== false
  layer('l3', 'Сокращённо и хроника:', gradualOn ? `ещё ${s.shortReplies} реплик без шагов инструментов, раньше по строке на ход${w.chronicleTurns ? ` (сейчас ${plural(w.chronicleTurns, 'ход', 'хода', 'ходов')})` : ''}.` : 'выключено: старое сразу уходит в сводку.', !gradualOn)
  layer('l4', 'Сводка и поиск:', `${w.summary ? 'самое старое свёрнуто в краткую сводку. ' : ''}${s.search ? 'Точные слова Дипи находит поиском по чату.' : 'Поиск по чатам выключен.'}`)
  return box
}
