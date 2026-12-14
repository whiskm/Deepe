/**
 * Вкладка «Плагины» в панели: установленные плагины (включить/выключить, настройки, сброс,
 * обновление, удаление, папка), каталог (поиск, установка, обновление) и установка из файла.
 * Данные и операции — через IPC `plugins:*`; любое изменение приходит событием `plugins:changed`.
 */
import { PERMISSIONS } from '../../shared/plugin-api'
import type { CatalogEntry, InstalledPluginInfo, PluginFieldDef, PluginOp, PluginOpResult, PluginValue, PluginsView, StagedPlugin } from '../../shared/plugins'
import { icon } from '../shared/icons'
import { renderPluginSection } from '../shared/plugin-ui'
import { renderPluginFrameBlock, viewKey } from '../shared/plugin-views'
import { onPhone, remoteVia } from '../shared/remote'
import { buildImmersionSettings } from './immersion-settings'
import { buildImmersionLimitCard } from './limits-settings'
import { EXTENDED_SETTINGS_CSS, buildExtendedSettings } from './extended-settings'

export const PLUGINS_VIEW_CSS = `
:root {
  --pl-text: var(--text);
  --pl-dim: var(--muted);
  --pl-card: var(--surface);
  --pl-line: var(--line);
  --pl-panel: var(--win-solid);
  --pl-accent: var(--accent-soft);
  --pl-input: var(--field);
}
:root[data-theme='light'] {
  --pl-card: #ffffff;
  --pl-panel: #ffffff;
  --pl-accent: var(--accent-deep);
  --pl-input: #ffffff;
}
.pl-toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }
.pl-toolbar .grow { flex:1; }
.pl-toolbar .pl-state { overflow-wrap:anywhere; }
.pl-note { font-size:calc(12px * var(--font-scale, 1)); color:var(--pl-dim); margin:0 0 12px; line-height:1.45; }
.pl-note b { color:var(--pl-text); }
.pl-alert { display:none; margin:0 0 12px; padding:9px 12px; border-radius:10px; font-size:calc(12.5px * var(--font-scale, 1));
  background:rgba(var(--bad), .14); color:var(--bad-text); border:1px solid rgba(var(--bad), .35); }
.pl-alert.show { display:block; }
/* плашка операции — поверх контента, чтобы не сдвигать вёрстку */
.pl-busy { position:fixed; right:14px; bottom:14px; z-index:55; margin:0; padding:9px 12px; border-radius:10px; font-size:calc(12.5px * var(--font-scale, 1));
  background:var(--popover); color:var(--pl-text); border:1px solid rgba(var(--tint-soft), .35);
  box-shadow:0 12px 32px rgba(var(--shade), .5); pointer-events:none; }
:root[data-theme='light'] .pl-busy { background:#fff; box-shadow:0 12px 32px rgba(var(--shade), .25); }
.pl-busy::before { content:'◌ '; animation:plspin 1s linear infinite; display:inline-block; }
@keyframes plspin { to { transform:rotate(360deg); } }
.pl-grid { display:grid; gap:10px; }
.pl-card { border:1px solid var(--pl-line); border-radius:14px; padding:12px 14px; background:var(--pl-card); }
.pl-head { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.pl-name { font-weight:600; font-size:calc(14px * var(--font-scale, 1)); color:var(--pl-text); }
.pl-ver { font-size:calc(11px * var(--font-scale, 1)); padding:2px 8px; border-radius:999px; background:rgba(var(--tint-soft), .14); color:var(--pl-accent); }
.pl-upd { background:rgba(var(--ok), .14); color:#7ee2a8; }
.pl-builtin { background:rgba(148,163,184,.14); color:#aab6c9; }
.pl-err { background:rgba(var(--bad), .14); color:var(--bad-text); }
.pl-desc { margin:6px 0 4px; font-size:calc(12.5px * var(--font-scale, 1)); color:var(--pl-dim); line-height:1.45; }
.pl-meta { font-size:calc(11.5px * var(--font-scale, 1)); color:var(--pl-dim); opacity:.85; }
.pl-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
.pl-profiles { font-size:calc(11px * var(--font-scale, 1)); color:var(--pl-dim); align-self:center; }
.pl-actions .danger-btn { color:var(--bad-text); border-color:rgba(var(--bad), .45); }
.pl-actions .danger-btn:hover { background:rgba(var(--bad), .12); }
.pl-switch { display:flex; gap:7px; align-items:center; margin-left:auto; font-size:calc(12px * var(--font-scale, 1)); color:var(--pl-dim); cursor:pointer; user-select:none; }
.pl-switch input { margin:0; }
.pl-cat-row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; border:1px solid var(--pl-line);
  border-radius:12px; padding:10px 12px; background:var(--pl-card); }
.pl-cat-row .pl-desc { margin:0; width:100%; }
.pl-cat-row .pl-actions { margin-top:4px; }
.pl-state { font-size:calc(11.5px * var(--font-scale, 1)); color:var(--pl-dim); }
.pl-searchwrap { margin-bottom:10px; }
.pl-searchwrap input.pl-search { width:100%; max-width:none; }
/* диалоги плагинов висят в body, вне вкладки: размер букв берут у ползунка «Плагины» */
.pl-overlay { --font-scale:var(--fs-plugins, 1); font-size:calc(12.5px * var(--font-scale, 1)); position:fixed; inset:0; display:flex; align-items:center; justify-content:center; z-index:60;
  backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); overscroll-behavior:contain; }
.pl-dialog { width:min(520px, calc(100vw - 40px)); max-height:min(560px, calc(100vh - 80px)); display:flex; flex-direction:column;
  background:var(--pl-panel); border:1px solid var(--pl-line); border-radius:16px; overflow:hidden;
  box-shadow:0 24px 64px rgba(var(--shade), .65); }
.pl-dialog.pl-wide { width:min(680px, calc(100vw - 40px)); max-height:calc(100vh - 60px); }
.pl-error { color:var(--bad-text); }
.pl-dialog-head { display:flex; align-items:center; gap:8px; padding:12px 16px; border-bottom:1px solid var(--pl-line); }
.pl-dialog-head .pl-name { flex:1; }
.pl-dialog-body { padding:12px 16px; overflow-y:auto; overscroll-behavior:contain; display:grid; grid-template-columns:minmax(0, 1fr); gap:10px; }
.pl-dialog-actions { display:flex; gap:8px; flex-wrap:wrap; padding:12px 16px; border-top:1px solid var(--pl-line); }
.pl-dialog-actions .grow { flex:1; }
.pl-field { display:grid; gap:4px; }
.pl-field label { font-size:calc(12px * var(--font-scale, 1)); color:var(--pl-dim); }
.pl-field input[type=text], .pl-field input[type=number], .pl-field input[type=password], .pl-field select, .pl-field textarea {
  width:100%; max-width:none; box-sizing:border-box; background:var(--pl-input); border:1px solid var(--pl-line);
  color:var(--pl-text); border-radius:8px; padding:7px 9px; font-size:calc(13px * var(--font-scale, 1)); font-family:inherit; }
.pl-field textarea { min-height:64px; resize:vertical; }
.pl-field input[type=color] { width:44px; height:30px; padding:0; border:1px solid var(--pl-line); border-radius:8px; background:none; }
.pl-field input[type=checkbox] { margin:0; }
.pl-field input[type=range] { accent-color:var(--pl-accent); }
.pl-flag { display:flex; gap:8px; align-items:center; font-size:calc(12.5px * var(--font-scale, 1)); color:var(--pl-text); }
.pl-help { font-size:calc(11px * var(--font-scale, 1)); color:var(--pl-dim); opacity:.8; }
:root[data-theme='light'] .pl-alert { color:var(--bad-text); }
:root[data-theme='light'] .pl-actions .danger-btn { color:var(--bad-text); border-color:rgba(185,28,28,.35); }
:root[data-theme='light'] .pl-upd { color:#177245; }
:root[data-theme='light'] .pl-builtin { color:var(--text-2); }
:root[data-theme='light'] .pl-dialog { box-shadow:0 24px 64px rgba(var(--shade), .25); }
.pl-official { background:rgba(var(--tint-soft), .14); color:#93c5fd; }
.pl-local { background:rgba(var(--warn), .14); color:var(--warn-text); }
:root[data-theme='light'] .pl-official { color:#1d4ed8; }
:root[data-theme='light'] .pl-local { color:var(--warn-text); }
.pl-perms { display:grid; gap:4px; margin-top:8px; }
.pl-perms-title { font-size:calc(11.5px * var(--font-scale, 1)); color:var(--pl-dim); }
.pl-perm { display:flex; gap:8px; align-items:flex-start; font-size:calc(12px * var(--font-scale, 1)); color:var(--pl-text); line-height:1.35; }
.pl-perm input { margin:2px 0 0; flex:0 0 auto; }
.pl-perm .pl-perm-text { display:grid; gap:1px; }
.pl-perm .pl-help { font-size:calc(11px * var(--font-scale, 1)); }
.pl-perm.off { opacity:.6; }
.pl-risk { display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:6px; vertical-align:1px; }
.pl-risk-low { background:#4ade80; }
.pl-risk-medium { background:rgb(var(--warn)); }
.pl-risk-high { background:rgb(var(--bad)); }
.pl-chips { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
.pl-chip { font-size:calc(10.5px * var(--font-scale, 1)); padding:1px 7px; border-radius:999px; border:1px solid var(--pl-line); color:var(--pl-dim); }
.pl-hint { font-size:calc(11.5px * var(--font-scale, 1)); color:var(--warn-text); margin-top:6px; }
:root[data-theme='light'] .pl-hint { color:var(--warn-text); }
`

const OP_LABEL: Record<PluginOp, string> = {
  install: 'устанавливаю',
  update: 'обновляю',
  uninstall: 'удаляю',
  enable: 'включаю',
  disable: 'выключаю',
  refresh: 'обновляю каталог'
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function formatDate(ts: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
}

let root: HTMLElement | null = null
let isStale: () => boolean = () => false
let view: PluginsView | null = null
let search = ''
let lastError = ''
/** плагин, чьи настройки открыты в диалоге */
let dialogId: string | null = null
/** широкий диалог (редактор «Погружения»): Enter не закрывает окно, чтобы не мешать полям */
let dialogWide = false
/** Устройство открытого диалога без значений настроек: пока оно то же, диалог обновляется на месте. */
let dialogShape = ''
/** Обновления полей открытого диалога новыми значениями; поле, которое пользователь правит, не трогается. */
let dialogSyncs: Array<(values: Record<string, PluginValue>) => void> = []
/** Значения настроек приложения для редактора «Погружения» в диалоге, обновляются событием settings:changed. */
let appValues: Record<string, string | number | boolean> = {}
/** Набранное в текстовом или числовом поле сохраняется через столько мс после последней клавиши. */
const TYPE_SAVE_MS = 400

function findInstalled(id: string): InstalledPluginInfo | null {
  return view?.installed.find((p) => p.id === id) ?? null
}

/* ------------------------------ элементы ------------------------------ */

function toolBtn(label: string, onClick: () => void, danger = false): HTMLButtonElement {
  const b = el('button', danger ? 'tool-btn danger-btn' : 'tool-btn', label)
  b.addEventListener('click', onClick)
  return b
}

function switchFor(info: InstalledPluginInfo): HTMLLabelElement {
  const wrap = el('label', 'pl-switch')
  const chk = el('input')
  chk.type = 'checkbox'
  chk.checked = info.enabled
  if (info.id === remoteVia()) chk.dataset['locked'] = 'remote'
  chk.disabled = Boolean(view?.busy) || chk.dataset['locked'] === 'remote'
  wrap.append(chk, info.enabled ? 'Включён' : 'Выключен')
  chk.addEventListener('change', () => {
    void window.deepe.pluginsSetEnabled(info.id, chk.checked).then(showError)
  })
  return wrap
}

function trustBadge(trust: 'official' | 'local'): HTMLElement {
  const badge = el('span', trust === 'official' ? 'pl-ver pl-official' : 'pl-ver pl-local', trust === 'official' ? 'официальный' : 'локальный · песочница')
  badge.title =
    trust === 'official'
      ? 'Из каталога Deepe: работает в главном процессе с правами приложения и получает все разрешения из манифеста'
      : 'Из файла или чужого каталога: работает в изолированном окне без доступа к файлам и программам и получает только выданные разрешения'
  return badge
}

function riskDot(risk: 'low' | 'medium' | 'high'): HTMLElement {
  const dot = el('span', `pl-risk pl-risk-${risk}`)
  dot.title = risk === 'high' ? 'высокий риск' : risk === 'medium' ? 'средний риск' : 'низкий риск'
  return dot
}

/** Строка разрешения с переключателем: на карточке локального плагина и в окне установки. */
function permissionToggle(perm: InstalledPluginInfo['permissions'][number], checked: boolean, onChange: (granted: boolean) => void, disabled = false): HTMLElement {
  const row = el('label', 'pl-perm')
  const chk = el('input')
  chk.type = 'checkbox'
  chk.checked = checked && !perm.officialOnly
  chk.disabled = disabled || perm.officialOnly
  const text = el('span', 'pl-perm-text')
  const name = el('span')
  name.append(riskDot(perm.risk), perm.label)
  text.append(name, el('span', 'pl-help', perm.officialOnly ? `${perm.detail} Только для официальных плагинов.` : perm.detail))
  row.append(chk, text)
  if (perm.officialOnly) row.classList.add('off')
  chk.addEventListener('change', () => onChange(chk.checked))
  return row
}

/**
 * Разрешения на карточке. Официальный плагин: список прав (выданы все). Локальный: переключатели,
 * смена перезапускает плагин с новым набором.
 */
function permissionsBlock(info: InstalledPluginInfo): HTMLElement | null {
  if (info.permissions.length === 0) return null
  const box = el('div', 'pl-perms')
  if (info.trust === 'official' || info.builtin) {
    const chips = el('div', 'pl-chips')
    for (const perm of info.permissions) {
      const chip = el('span', 'pl-chip')
      chip.append(riskDot(perm.risk), perm.label)
      chip.title = perm.detail
      chips.append(chip)
    }
    box.append(el('span', 'pl-perms-title', 'Права:'), chips)
    return box
  }
  box.append(el('span', 'pl-perms-title', 'Разрешения (плагин перезапустится):'))
  for (const perm of info.permissions) {
    box.append(
      permissionToggle(perm, perm.granted, (granted) => void window.deepe.pluginsSetPermission(info.id, perm.id, granted).then(showError), Boolean(view?.busy))
    )
  }
  const missing = info.permissions.filter((p) => !p.granted && !p.officialOnly)
  if (!info.enabled && missing.length > 0 && info.source === 'catalog') {
    box.append(el('div', 'pl-hint', 'Плагин из стороннего каталога установлен выключенным: выдай нужные разрешения и включи его.'))
  }
  return box
}

function installedCard(info: InstalledPluginInfo): HTMLElement {
  const card = el('div', 'pl-card')
  card.dataset['plugin'] = info.id
  const head = el('div', 'pl-head')
  head.append(el('span', 'pl-name', info.name))
  head.append(el('span', 'pl-ver', `v${info.version}`))
  if (info.hasUpdate && info.latestVersion) head.append(el('span', 'pl-ver pl-upd', `обновление v${info.latestVersion}`))
  if (info.builtin) head.append(el('span', 'pl-ver pl-builtin', 'встроенный'))
  else head.append(trustBadge(info.trust))
  if (info.error) head.append(el('span', 'pl-ver pl-err', 'ошибка'))
  head.append(switchFor(info))
  card.append(head)
  if (info.description) card.append(el('div', 'pl-desc', info.description))
  const when = formatDate(info.updatedAt || info.installedAt)
  const meta = el('div', 'pl-meta', [info.author, info.error, when].filter(Boolean).join(' · '))
  card.append(meta)
  const perms = permissionsBlock(info)
  if (perms) card.append(perms)
  // панель на телефоне: плагин, через который она открыта, выключить или удалить нельзя, связь оборвалась бы
  if (info.id === remoteVia()) {
    card.append(el('div', 'pl-hint', 'Настраивается только на ПК: через этот плагин открыта панель на телефоне.'))
    return card
  }
  const actions = el('div', 'pl-actions')
  if (info.customSettings === 'immersion') {
    // «Погружение»: рядом с «Настройки» — подсказка про профили и их число
    const count = el('span', 'pl-profiles', 'профилей: …')
    actions.append(count)
    void window.deepe.immersionGet().then((config) => {
      count.textContent = `профилей: ${config.profiles.length}`
    })
  }
  if (info.settings.schema.some(f => !f.hidden) || info.hasSettingsSection || info.customSettings) actions.append(toolBtn('Настройки', () => openDialog(info.id)))
  if (info.updateNeedsApp) actions.append(needsAppNote(info.updateNeedsApp))
  else if (info.hasUpdate) actions.append(toolBtn('Обновить', () => void window.deepe.pluginsUpdate(info.id).then(showError)))
  if (!info.builtin) {
    if (!onPhone()) actions.append(toolBtn('Папка', () => window.deepe.pluginsOpenFolder(info.id)))
    actions.append(toolBtn('Удалить', () => confirmUninstall(info), true))
  }
  card.append(actions)
  return card
}

function confirmUninstall(info: InstalledPluginInfo): void {
  if (dialogId) closeDialog()
  const overlay = el('div', 'pl-overlay')
  const dialog = el('div', 'pl-dialog')
  const head = el('div', 'pl-dialog-head')
  head.append(el('span', 'pl-name', `Удалить «${info.name}»?`))
  const closeBtn = el('button', 'icon-btn', '✕')
  closeBtn.title = 'Закрыть'
  head.append(closeBtn)
  const body = el('div', 'pl-dialog-body')
  body.append(el('div', 'pl-desc', 'Файлы плагина будут удалены с диска.'))
  if (info.settings.modified) body.append(el('div', 'pl-desc', 'Настройки плагина изменены — их можно сохранить на случай, если поставишь плагин снова.'))
  const actions = el('div', 'pl-dialog-actions')
  const cancel = toolBtn('Отмена', () => finish())
  actions.append(cancel)
  actions.append(el('span', 'grow'))
  if (info.settings.modified) {
    actions.append(toolBtn('Удалить, сохранив настройки', () => {
      finish()
      void window.deepe.pluginsUninstall(info.id, true).then(showError)
    }))
  }
  actions.append(toolBtn('Удалить всё', () => {
    finish()
    void window.deepe.pluginsUninstall(info.id, false).then(showError)
  }, true))
  dialog.append(head, body, actions)
  overlay.append(dialog)
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish()
    }
  }
  const finish = (): void => {
    document.removeEventListener('keydown', onKey, true)
    closers.delete(overlay)
    overlay.remove()
  }
  closeBtn.addEventListener('click', finish)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) finish()
  })
  document.addEventListener('keydown', onKey, true)
  closers.set(overlay, finish)
  mountOverlay(overlay)
}

/** Файл выбран: плагин распакован и ждёт решения пользователя о разрешениях. */
function afterFilePicked(result: PluginOpResult): void {
  if (result.staged) openConsent(result.staged)
  else if (!result.canceled) showError(result)
}

/**
 * Окно установки плагина из файла: что за плагин и какие разрешения просит.
 * Низкий риск отмечен заранее, средний и высокий: по выбору пользователя.
 */
function openConsent(staged: StagedPlugin): void {
  if (dialogId) closeDialog()
  const grants = new Set(staged.permissions.filter((p) => p.risk === 'low' && !p.officialOnly).map((p) => p.id))
  const overlay = el('div', 'pl-overlay')
  const dialog = el('div', 'pl-dialog')
  const head = el('div', 'pl-dialog-head')
  head.append(el('span', 'pl-name', staged.replaces ? `Обновить «${staged.name}»?` : `Установить «${staged.name}»?`))
  head.append(trustBadge('local'))
  const closeBtn = el('button', 'icon-btn', '✕')
  closeBtn.title = 'Отмена'
  head.append(closeBtn)
  const body = el('div', 'pl-dialog-body')
  body.append(el('div', 'pl-meta', `v${staged.version}${staged.author ? ` · ${staged.author}` : ''} · ${staged.id}`))
  if (staged.description) body.append(el('div', 'pl-desc', staged.description))
  if (staged.replaces) body.append(el('div', 'pl-desc', `Заменит установленную версию v${staged.replaces}. Настройки и данные плагина сохранятся.`))
  body.append(
    el(
      'div',
      'pl-desc',
      staged.hasCode
        ? 'Плагин из файла работает в песочнице: без доступа к файлам, программам и сети. Он получит только отмеченные разрешения, их можно поменять потом на карточке.'
        : 'В плагине нет кода: только оформление (окна, скины, анимации, эмоции).'
    )
  )
  if (staged.permissions.length > 0) {
    const perms = el('div', 'pl-perms')
    perms.append(el('span', 'pl-perms-title', 'Плагин просит:'))
    for (const perm of staged.permissions) {
      perms.append(
        permissionToggle(perm, grants.has(perm.id), (granted) => {
          if (granted) grants.add(perm.id)
          else grants.delete(perm.id)
        })
      )
    }
    body.append(perms)
  } else if (staged.hasCode) {
    body.append(el('div', 'pl-desc', 'Разрешений не просит.'))
  }
  const actions = el('div', 'pl-dialog-actions')
  actions.append(toolBtn('Отмена', () => cancel()))
  actions.append(el('span', 'grow'))
  const install = toolBtn(staged.replaces ? 'Обновить' : 'Установить', () => {
    install.disabled = true
    finish()
    void window.deepe.pluginsInstallStaged(staged.token, [...grants]).then(showError)
  })
  actions.append(install)
  dialog.append(head, body, actions)
  overlay.append(dialog)
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
  }
  const finish = (): void => {
    document.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }
  const cancel = (): void => {
    finish()
    void window.deepe.pluginsDiscardStaged(staged.token)
  }
  closeBtn.addEventListener('click', cancel)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) cancel()
  })
  document.addEventListener('keydown', onKey, true)
  // перерисовка вкладки (plugins:changed) и уход с вкладки не закрывают окно: плагин не остаётся неустановленным
  mountOverlay(overlay)
}

/** Вместо кнопки установки или обновления: версия плагина написана для более новой Deepe. */
function needsAppNote(version: string): HTMLElement {
  const note = el('span', 'pl-state', `Нужна Deepe ${version}`)
  note.title = `Эта версия плагина работает в Deepe ${version} и новее. Обновите Deepe.`
  return note
}

function catalogRow(entry: CatalogEntry): HTMLElement {
  const installed = findInstalled(entry.id)
  const row = el('div', 'pl-cat-row')
  row.dataset['plugin'] = entry.id
  const head = el('div', 'pl-head')
  head.append(el('span', 'pl-name', entry.name))
  head.append(el('span', 'pl-ver', `v${entry.version}`))
  if (entry.builtin) head.append(el('span', 'pl-ver pl-builtin', 'встроенный'))
  else if (entry.trust) head.append(trustBadge(entry.trust))
  row.append(head)
  if (entry.description) row.append(el('div', 'pl-desc', entry.description))
  if (entry.permissions && entry.permissions.length > 0) {
    const chips = el('div', 'pl-chips')
    for (const id of entry.permissions) {
      const info = PERMISSIONS[id]
      const chip = el('span', 'pl-chip')
      chip.append(riskDot(info.risk), info.label)
      chip.title = info.detail
      chips.append(chip)
    }
    row.append(chips)
  }
  const actions = el('div', 'pl-actions')
  if (installed) {
    if (installed.builtin) {
      actions.append(el('span', 'pl-state', 'встроена в Deepe'))
    } else if (installed.hasUpdate) {
      if (entry.needsApp) actions.append(needsAppNote(entry.needsApp))
      else actions.append(toolBtn(`Обновить до v${entry.version}`, () => void window.deepe.pluginsUpdate(entry.id).then(showError)))
    } else {
      actions.append(el('span', 'pl-state', 'установлена'))
    }
  } else if (entry.needsApp) {
    actions.append(needsAppNote(entry.needsApp))
  } else {
    actions.append(toolBtn(entry.builtin ? 'Вернуть встроенную' : 'Установить', () => void window.deepe.pluginsInstall(entry.id).then(showError)))
  }
  row.append(actions)
  return row
}

/* ------------------------------ диалог настроек ------------------------------ */

function fieldControl(field: PluginFieldDef, value: PluginValue, id: string): HTMLElement {
  const box = el('div', 'pl-field')
  const label = el('label', undefined, field.label)
  if (field.help) label.title = field.help
  box.append(label)
  const numeric = field.type === 'number' || field.type === 'range'
  /** отложенное сохранение набранного: таймер есть, пока пользователь печатает */
  let typing: ReturnType<typeof setTimeout> | null = null
  const commit = (raw: string | boolean): void => {
    if (typing) clearTimeout(typing)
    typing = null
    // пустое число не сохраняется: поле вернёт сохранённое значение, когда из него уйдут
    if (numeric && (typeof raw !== 'string' || raw.trim() === '' || !Number.isFinite(Number(raw)))) return
    const v: PluginValue = numeric ? Number(raw) : raw
    void window.deepe.pluginsSetSetting(id, field.key, v).then(showError)
  }
  /** Текст и числа сохраняются, пока пользователь печатает, и сразу при уходе из поля. */
  const typed = (input: HTMLInputElement | HTMLTextAreaElement): void => {
    input.addEventListener('input', () => {
      if (typing) clearTimeout(typing)
      typing = setTimeout(() => commit(input.value), TYPE_SAVE_MS)
    })
    input.addEventListener('change', () => commit(input.value))
  }
  /** Новое значение в поле, если пользователь его сейчас не правит. */
  const show = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
    if (document.activeElement === input || typing || input.value === text) return
    input.value = text
  }
  switch (field.type) {
    case 'boolean': {
      const flag = el('label', 'pl-flag')
      const chk = el('input')
      chk.type = 'checkbox'
      chk.checked = Boolean(value)
      chk.addEventListener('change', () => commit(chk.checked))
      flag.append(chk, field.label)
      box.replaceChildren()
      box.append(flag)
      if (field.help) flag.title = field.help
      dialogSyncs.push((values) => (chk.checked = Boolean(values[field.key] ?? field.default)))
      break
    }
    case 'textarea': {
      const ta = el('textarea')
      ta.value = String(value ?? '')
      ta.placeholder = field.placeholder ?? ''
      typed(ta)
      box.append(ta)
      dialogSyncs.push((values) => show(ta, String(values[field.key] ?? field.default ?? '')))
      break
    }
    case 'select': {
      const sel = el('select')
      for (const o of field.options ?? []) {
        const opt = el('option', undefined, o.label)
        opt.value = o.value
        sel.append(opt)
      }
      sel.value = String(value ?? field.default)
      sel.addEventListener('change', () => commit(sel.value))
      box.append(sel)
      dialogSyncs.push((values) => {
        const next = String(values[field.key] ?? field.default)
        if (sel.value !== next) sel.value = next
      })
      break
    }
    case 'color': {
      const input = el('input')
      input.type = 'color'
      const color = (v: PluginValue | undefined): string => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? String(v) : String(field.default ?? 'var(--accent-soft)'))
      input.value = color(value)
      input.addEventListener('change', () => commit(input.value))
      box.append(input)
      dialogSyncs.push((values) => show(input, color(values[field.key])))
      break
    }
    case 'range': {
      const input = el('input')
      input.type = 'range'
      input.min = String(field.min ?? 0)
      input.max = String(field.max ?? 100)
      input.step = String(field.step ?? 1)
      input.value = String(value ?? field.default)
      const readout = el('span', 'pl-help')
      const showReadout = (): void => {
        readout.textContent = `${input.value}${field.unit ? ' ' + field.unit : ''}`
      }
      showReadout()
      // ползунок тянут мышью: значение из main не перебивает его, пока кнопка мыши нажата
      let dragging = false
      input.addEventListener('pointerdown', () => {
        dragging = true
        document.addEventListener('pointerup', () => (dragging = false), { once: true })
      })
      input.addEventListener('input', showReadout)
      input.addEventListener('change', () => commit(input.value))
      box.append(input, readout)
      dialogSyncs.push((values) => {
        const next = String(values[field.key] ?? field.default)
        if (dragging || input.value === next) return
        input.value = next
        showReadout()
      })
      break
    }
    default: {
      const input = el('input')
      input.type = field.type === 'password' ? 'password' : 'text'
      input.value = String(value ?? '')
      input.placeholder = field.placeholder ?? ''
      if (field.type === 'number') {
        input.type = 'number'
        if (typeof field.min === 'number') input.min = String(field.min)
        if (typeof field.max === 'number') input.max = String(field.max)
        if (typeof field.step === 'number') input.step = String(field.step)
      }
      typed(input)
      // из числового поля ушли пустым: вернуть сохранённое значение
      let saved = String(value ?? '')
      input.addEventListener('blur', () => {
        if (field.type === 'number' && input.value.trim() === '') input.value = saved
      })
      box.append(input)
      if (field.help) box.append(el('div', 'pl-help', field.help))
      dialogSyncs.push((values) => {
        saved = String(values[field.key] ?? field.default ?? '')
        show(input, saved)
      })
    }
  }
  return box
}

/** Модальное подтверждение поверх вкладки: Esc, «Отмена» или клик мимо — отмена. */
function openConfirm(options: { title: string; text: string; confirmLabel: string; danger?: boolean; onConfirm: () => void }): void {
  const overlay = el('div', 'pl-overlay pl-confirm')
  const dialog = el('div', 'pl-dialog')
  const head = el('div', 'pl-dialog-head')
  head.append(el('span', 'pl-name', options.title))
  const closeBtn = el('button', 'icon-btn', '✕')
  closeBtn.title = 'Закрыть'
  head.append(closeBtn)
  const body = el('div', 'pl-dialog-body')
  body.append(el('div', 'pl-desc', options.text))
  const actions = el('div', 'pl-dialog-actions')
  actions.append(toolBtn('Отмена', () => finish()))
  actions.append(el('span', 'grow'))
  actions.append(toolBtn(options.confirmLabel, () => {
    finish()
    options.onConfirm()
  }, Boolean(options.danger)))
  dialog.append(head, body, actions)
  overlay.append(dialog)
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish()
    }
  }
  const finish = (): void => {
    document.removeEventListener('keydown', onKey, true)
    closers.delete(overlay)
    overlay.remove()
  }
  closeBtn.addEventListener('click', finish)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) finish()
  })
  document.addEventListener('keydown', onKey, true)
  closers.set(overlay, finish)
  mountOverlay(overlay)
}

/** Открытый диалог настроек (без окон подтверждения поверх него). */
function dialogNode(): HTMLElement | null {
  return document.querySelector<HTMLElement>('body > .pl-overlay.pl-settings')
}

/**
 * Окна поверх вкладки (настройки плагина, подтверждения, установка из файла) живут в body и закрывают всё окно.
 * В карточке вкладки их держать нельзя: у неё в окне приложения backdrop-filter, position: fixed считался от
 * карточки, и диалог уезжал вместе с прокруткой вкладки, а вкладки в шапке оставались доступны.
 * Пока такое окно открыто, .panel под ним inert: вкладки, кнопки шапки и страница не нажимаются, не листаются
 * и не получают фокус с клавиатуры. Список <select> и меню открываются в body и остаются доступны.
 */
function mountOverlay(overlay: HTMLElement): void {
  document.body.append(overlay)
}

/** Закрыть подтверждение без выбора (как «Отмена»): обработчики клавиш снимаются вместе с окном. */
const closers = new Map<HTMLElement, () => void>()

function lockPanel(): void {
  const panel = document.querySelector<HTMLElement>('body > .panel')
  if (panel) panel.inert = document.querySelector('body > .pl-overlay') !== null
}
new MutationObserver(lockPanel).observe(document.body, { childList: true })

/**
 * Ушли с вкладки «Плагины» не через диалог (Дипи открыла чат, кнопка в трее, обучение): набранное в поле
 * сохраняется, диалог настроек и подтверждения закрываются, плашка операции убирается до возврата на вкладку. Окно установки из файла остаётся: в нём решение
 * о разрешениях, и без ответа плагин так и лежит распакованным.
 */
export function closePluginOverlays(): void {
  if (dialogId) {
    commitFocusedField()
    closeDialog()
  }
  for (const finish of [...closers.values()]) finish()
  document.querySelector('body > .pl-busy')?.remove()
}

/**
 * Сохранить набранное в поле диалога, где стоит фокус: change-событие, как при уходе из поля.
 * Только текст и числа: флажки, списки и ползунки сохраняются в момент выбора.
 */
function commitFocusedField(): void {
  const active = document.activeElement
  if (!active || !dialogNode()?.contains(active)) return
  const text = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && ['text', 'number', 'password', 'search'].includes(active.type))
  if (text) active.dispatchEvent(new Event('change', { bubbles: true }))
}

/** Устройство диалога плагина без значений: включён ли он, поля схемы, свой редактор, секции и окна в настройках. */
function dialogShapeOf(info: InstalledPluginInfo): string {
  return JSON.stringify([
    info.name,
    info.version,
    info.enabled,
    info.settings.schema,
    info.customSettings ?? '',
    info.hasSettingsSection,
    info.views.filter((v) => v.slot === 'settings').map((v) => v.id)
  ])
}

/** Новые значения в полях открытого диалога, без его перестройки: фокус и прокрутка остаются. */
function syncDialog(): void {
  const info = dialogId ? findInstalled(dialogId) : null
  if (!info) return
  for (const sync of dialogSyncs) sync(info.settings.values)
}

/**
 * Клавиши в диалоге настроек: Enter и Escape закрывают его, набранное в поле сохраняется
 * (настройки сохраняются сразу, отменять нечего). Перехватываем на фазе перехвата,
 * чтобы панель не закрылась своим Escape.
 */
function dialogKeydown(e: KeyboardEvent): void {
  if (!dialogId) return
  // поверх диалога открыто подтверждение — клавиши для него, диалог не трогаем
  if (document.querySelector('body > .pl-confirm')) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    commitFocusedField()
    closeDialog()
    return
  }
  if (e.key === 'Enter') {
    // широкий диалог (профили «Погружения»): Enter — не «сохранить и закрыть», поля живут внутри
    if (dialogWide) return
    // в многострочном поле Enter — перенос строки, а не закрытие
    if (e.target instanceof HTMLTextAreaElement) return
    // на кнопках Enter — нажатие самой кнопки (Сбросить/Готово), не наш обработчик
    if (e.target instanceof HTMLButtonElement) return
    e.preventDefault()
    e.stopPropagation()
    commitFocusedField()
    closeDialog()
  }
}

function openDialog(id: string): void {
  const info = findInstalled(id)
  if (!info) return
  closeDialog()
  dialogId = id
  dialogShape = dialogShapeOf(info)
  // «Погружение»: редактор профилей и лимит встраиваются прямо в диалог, диалог широкий.
  // «Расширенные возможности»: настройки разделами с пояснениями и шаблоны чата
  const isImmersion = info.customSettings === 'immersion'
  const isExtended = info.customSettings === 'extended'
  dialogWide = isImmersion || isExtended
  const overlay = el('div', 'pl-overlay pl-settings')
  const dialog = el('div', dialogWide ? 'pl-dialog pl-wide' : 'pl-dialog')
  const head = el('div', 'pl-dialog-head')
  head.append(el('span', 'pl-name', `Настройки «${info.name}»`))
  const close = el('button', 'icon-btn', '✕')
  close.title = 'Закрыть'
  close.addEventListener('click', () => {
    commitFocusedField()
    closeDialog()
  })
  head.append(close)
  const body = el('div', 'pl-dialog-body')
  const visible = info.settings.schema.filter((f) => !f.hidden)
  const settingsViews = info.views.filter((v) => v.slot === 'settings')
  if (visible.length === 0 && !info.hasSettingsSection && !info.customSettings && settingsViews.length === 0) {
    body.append(el('div', 'pl-desc', 'У плагина нет настроек.'))
  } else {
    for (const field of visible) {
      body.append(fieldControl(field, info.settings.values[field.key] ?? field.default, id))
    }
  }
  // секции интерфейса плагина (host.ui.settingsSection) — здесь же, в диалоге самого плагина
  const sectionSlot = el('div')
  // HTML-окна плагина в настройках (слот settings): пересоздаются только при смене набора окон
  const frameSlot = el('div', 'plugin-frames')
  body.append(sectionSlot, frameSlot)
  refreshDialogSections = () => { void window.deepe.pluginsUi().then((ui) => {
    if (dialogId !== id || !body.isConnected) return
    const mine = ui.sections.filter((s) => s.pluginId === info.id)
    // секции пересобираются, только если плагин их поменял: фокус в их контролах не теряется
    const sectionsKey = JSON.stringify(mine)
    if (sectionSlot.dataset['key'] !== sectionsKey) {
      sectionSlot.dataset['key'] = sectionsKey
      sectionSlot.replaceChildren()
      if (mine.length > 0) sectionSlot.append(el('div', 'pl-desc', 'Ещё от плагина:'))
      for (const section of mine) sectionSlot.append(renderPluginSection(section))
    }
    const views = ui.views.filter((v) => v.pluginId === info.id && v.slot === 'settings')
    const key = viewKey(views)
    if (frameSlot.dataset['key'] !== key) {
      frameSlot.dataset['key'] = key
      frameSlot.replaceChildren(...views.map((v) => renderPluginFrameBlock(v)))
    }
  }) }
  refreshDialogSections()
  if (isExtended) {
    body.prepend(buildExtendedSettings(info, { field: (def, value) => fieldControl(def, value, id), sync: (update) => dialogSyncs.push(update) }))
  }
  // встроенный расширенный редактор настроек (манифест customSettings):
  // профили «Погружения» и лимит трат — прямо здесь, в окне настроек плагина
  if (isImmersion) {
    const slot = el('div', 'pl-immersion-settings')
    slot.append(el('div', 'pl-desc', 'Загружаю профили…'))
    body.append(slot)
    void window.deepe.getSettings().then((bundle) => {
      if (dialogId !== id || !slot.isConnected) return
      slot.replaceChildren()
      try {
        // живые значения: лимит перерисовывается после каждого изменения и читает их заново
        appValues = bundle.values as Record<string, string | number | boolean>
        slot.append(buildImmersionSettings(() => appValues), buildImmersionLimitCard(() => appValues))
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err)
        console.error('[plugins] immersion settings render failed', err)
        slot.append(el('div', 'pl-desc pl-error', `Не удалось показать профили «Погружения»: ${text}. Перезапустите приложение и попробуйте снова.`))
      }
    })
  }
  const actions = el('div', 'pl-dialog-actions')
  actions.append(el('span', 'pl-state grow', 'Настройки сохраняются сразу'))
  actions.append(toolBtn('Сбросить всё', () =>
    openConfirm({
      title: `Сбросить настройки «${info.name}»?`,
      text: 'Все поля плагина вернутся к значениям по умолчанию. Это нельзя отменить.',
      confirmLabel: 'Сбросить',
      danger: true,
      onConfirm: () => void window.deepe.pluginsResetSettings(id).then(showError)
    })
  ))
  actions.append(toolBtn('Готово', () => {
    commitFocusedField()
    closeDialog()
  }))
  dialog.append(head, body, actions)
  overlay.append(dialog)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target !== overlay) return
    // клик мимо окна: поле теряет фокус уже после удаления диалога, change не придёт
    commitFocusedField()
    closeDialog()
  })
  document.addEventListener('keydown', dialogKeydown, true)
  mountOverlay(overlay)
}

let refreshDialogSections: (() => void) | null = null
window.deepe.onPluginsUiChanged(() => { if (dialogId && !isStale()) refreshDialogSections?.() })
window.deepe.onSettings((bundle) => {
  appValues = bundle.values as Record<string, string | number | boolean>
})

function closeDialog(): void {
  refreshDialogSections = null
  document.removeEventListener('keydown', dialogKeydown, true)
  dialogId = null
  dialogWide = false
  dialogShape = ''
  dialogSyncs = []
  dialogNode()?.remove()
}

function showError(result: { ok: boolean; error?: string } | PluginsView | void): void {
  if (!result) return
  if ('installed' in result) lastError = ''
  else if (result.ok) lastError = ''
  else if (result.error) lastError = result.error
  const alert = root?.querySelector('.pl-alert') as HTMLElement | null
  if (alert) {
    alert.textContent = lastError
    alert.classList.toggle('show', Boolean(lastError))
  }
}

/** Плашка «идёт операция»: фиксированная, без сдвига вёрстки; на время операции блокирует кнопки. */
function updateBusy(): void {
  if (!root || !view) return
  const busy = view.busy
  // в body, как диалоги: в карточке окна приложения position: fixed считается от карточки и плашка уезжает с прокруткой
  let toast = document.querySelector<HTMLElement>('body > .pl-busy')
  if (busy) {
    const name = findInstalled(busy.id)?.name ?? view.catalog.find((c) => c.id === busy.id)?.name ?? busy.id
    if (!toast) {
      toast = el('div', 'pl-busy')
      document.body.append(toast)
    }
    toast.textContent = `${OP_LABEL[busy.op]} «${name}»…`
  } else if (toast) {
    toast.remove()
  }
  for (const node of root.querySelectorAll<HTMLButtonElement>('.pl-toolbar .tool-btn, .pl-actions .tool-btn')) {
    node.disabled = Boolean(busy)
  }
  // выключатель плагина, через который открыта панель на телефоне, закрыт всегда
  for (const node of root.querySelectorAll<HTMLInputElement>('.pl-switch input')) node.disabled = Boolean(busy) || node.dataset['locked'] === 'remote'
}

/** Совпадают ли данные вкладки, кроме плашки операции. */
function sameData(a: PluginsView, b: PluginsView): boolean {
  return (
    JSON.stringify([a.installed, a.catalog, a.catalogError, a.catalogUrl, a.dir]) ===
    JSON.stringify([b.installed, b.catalog, b.catalogError, b.catalogUrl, b.dir])
  )
}

/** Совпадает ли всё, кроме значений настроек и плашки операции: значения на карточках не видны. */
function sameCards(a: PluginsView, b: PluginsView): boolean {
  const cards = (v: PluginsView): string =>
    JSON.stringify([v.installed.map((p) => ({ ...p, settings: { schema: p.settings.schema } })), v.catalog, v.catalogError, v.catalogUrl, v.dir])
  return cards(a) === cards(b)
}

/* ------------------------------ каркас ------------------------------ */

function render(): void {
  if (!root || !view) return
  const v = view
  const scroll = root.scrollTop
  // диалог того же устройства остаётся на месте: фокус, курсор, прокрутка и окна плагина живут дальше.
  // Устройство поменялось (обновление плагина): диалог открывается заново на том же месте прокрутки
  const dialogScroll = dialogNode()?.querySelector('.pl-dialog-body')?.scrollTop ?? 0
  const open = dialogId ? findInstalled(dialogId) : null
  const keep = open && dialogShape === dialogShapeOf(open) ? dialogNode() : null
  let reopen: string | null = null
  if (open && !keep) reopen = open.id
  else if (dialogId && !open) {
    // плагин удалили, пока диалог был открыт: снимаем обработчик клавиш
    closeDialog()
  }
  // диалог и подтверждения живут в body (mountOverlay): перерисовка вкладки их не трогает, фокус и нажатие мыши
  // в них не прерываются; устройство диалога поменялось: он открывается заново ниже
  if (!keep && reopen) closeDialog()
  root.replaceChildren()
  const page = document.createDocumentFragment()

  const toolbar = el('div', 'pl-toolbar')
  const refresh = toolBtn('Обновить каталог', () => void window.deepe.pluginsRefresh().then(showError))
  refresh.prepend(icon('refresh', 14))
  toolbar.append(refresh)
  const fromFile = toolBtn('Установить из файла…', () => void window.deepe.pluginsInstallFile().then(afterFilePicked))
  fromFile.prepend(icon('upload', 14))
  // метки data-tour: элементы, которые подсвечивает обучение (src/shared/welcome.ts)
  fromFile.dataset['tour'] = 'plugins-file'
  toolbar.append(fromFile)
  toolbar.append(el('span', 'pl-state grow'))
  toolbar.append(el('span', 'pl-state', `Папка плагинов: ${v.dir}`))
  page.append(toolbar)
  const note = el('p', 'pl-note')
  note.textContent = 'Плагины расширяют Дипи: добавляют инструменты модели, реакции на события чата и свои настройки.'
  page.append(note)
  const warn = el('p', 'pl-note')
  const official = document.createElement('b')
  official.textContent = 'Официальные'
  const local = document.createElement('b')
  local.textContent = 'Плагины из файла и чужих каталогов'
  warn.append(official, ' плагины из каталога Deepe работают с правами приложения. ', local, ' работают в песочнице: без доступа к файлам и программам, только с разрешениями, которые ты выдал. Разрешения меняются на карточке плагина.')
  page.append(warn)

  const alert = el('div', 'pl-alert')
  if (lastError) {
    alert.textContent = lastError
    alert.classList.add('show')
  }
  page.append(alert)

  if (v.catalogError) page.append(el('div', 'pl-note', `Каталог в интернете недоступен: ${v.catalogError} (показан встроенный каталог).`))

  /* установленные */
  const section = el('div', 'section')
  section.dataset['tour'] = 'plugins-installed'
  const head = el('div', 'section-head')
  head.append(el('div', 'section-title', 'Установленные'))
  head.append(el('div', 'badge', String(v.installed.length)))
  section.append(head)
  const grid = el('div', 'pl-grid')
  if (v.installed.length === 0) {
    grid.append(el('div', 'empty-note', 'Плагинов пока нет — установи их из каталога ниже или из файла.'))
  } else {
    for (const info of v.installed) grid.append(installedCard(info))
  }
  section.append(grid)
  page.append(section)

  /* каталог */
  const cat = el('div', 'section')
  cat.dataset['tour'] = 'plugins-catalog'
  const catHead = el('div', 'section-head')
  catHead.append(el('div', 'section-title', 'Каталог'))
  catHead.append(el('div', 'badge', String(v.catalog.length)))
  cat.append(catHead)
  const searchWrap = el('div', 'pl-searchwrap')
  const searchInput = el('input', 'pl-search')
  searchInput.type = 'text'
  searchInput.placeholder = 'Найти плагин…'
  searchInput.value = search
  searchInput.addEventListener('input', () => {
    search = searchInput.value.toLowerCase()
    const rows = [...cat.querySelectorAll<HTMLElement>('.pl-cat-row')]
    for (const row of rows) {
      const text = row.textContent?.toLowerCase() ?? ''
      row.style.display = text.includes(search) ? '' : 'none'
    }
  })
  searchWrap.append(searchInput)
  cat.append(searchWrap)
  const list = el('div', 'pl-grid')
  if (v.catalog.length === 0) {
    list.append(el('div', 'empty-note', 'Каталог пуст. Плагин можно установить из zip-архива или папки.'))
  } else {
    for (const entry of v.catalog) list.append(catalogRow(entry))
  }
  cat.append(list)
  page.append(cat)

  root.insertBefore(page, root.firstChild)
  root.scrollTop = scroll
  if (keep) syncDialog()
  if (reopen) {
    openDialog(reopen)
    const body = dialogNode()?.querySelector('.pl-dialog-body')
    if (body) body.scrollTop = dialogScroll
  }
  updateBusy()
}

/** Нарисовать вкладку. stale() истинно, если пользователь уже ушёл на другую вкладку. */
export async function renderPlugins(container: HTMLElement, stale: () => boolean): Promise<void> {
  root = container
  isStale = stale
  container.innerHTML = ''
  container.append(el('div', 'empty-note', 'Считаю…'))
  const data = await window.deepe.pluginsList()
  if (stale()) return
  view = data
  render()
}

/**
 * Событие plugins:changed: перерисовать, если вкладка открыта. Смена только плашки операции: без перестройки.
 * Сменились только значения настроек (их сохранил диалог): поля диалога обновляются на месте, карточки остаются.
 */
export function applyPluginsChange(next: PluginsView): void {
  if (!root || isStale()) return
  const before = view
  view = next
  if (before && sameData(before, next)) updateBusy()
  else if (before && sameCards(before, next)) {
    syncDialog()
    updateBusy()
  } else render()
}
