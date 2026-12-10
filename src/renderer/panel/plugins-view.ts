/**
 * Вкладка «Плагины» в панели: установленные плагины (включить/выключить, настройки, сброс,
 * обновление, удаление, папка), каталог (поиск, установка, обновление) и установка из файла.
 * Данные и операции — через IPC `plugins:*`; любое изменение приходит событием `plugins:changed`.
 */
import { PERMISSIONS } from '../../shared/plugin-api'
import type { CatalogEntry, InstalledPluginInfo, PluginFieldDef, PluginOp, PluginOpResult, PluginValue, PluginsView, StagedPlugin } from '../../shared/plugins'
import { renderPluginSection } from '../shared/plugin-ui'
import { renderPluginFrameBlock, viewKey } from '../shared/plugin-views'
import { onPhone, remoteVia } from '../shared/remote'
import { buildImmersionSettings } from './immersion-settings'
import { buildImmersionLimitCard } from './limits-settings'
import { EXTENDED_SETTINGS_CSS, buildExtendedSettings } from './extended-settings'

export const PLUGINS_VIEW_CSS = `
:root {
  --pl-text: #e7e4f2;
  --pl-dim: #9d95b7;
  --pl-card: rgba(255,255,255,.03);
  --pl-line: rgba(255,255,255,.09);
  --pl-panel: #19122f;
  --pl-accent: #c4b5fd;
  --pl-input: rgba(255,255,255,.05);
}
:root[data-theme='light'] {
  --pl-text: #2a2348;
  --pl-dim: #6b648a;
  --pl-card: #ffffff;
  --pl-line: rgba(109,74,255,.15);
  --pl-panel: #ffffff;
  --pl-accent: #6d4aff;
  --pl-input: #ffffff;
}
.pl-toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }
.pl-toolbar .grow { flex:1; }
.pl-toolbar .pl-state { overflow-wrap:anywhere; }
.pl-note { font-size:12px; color:var(--pl-dim); margin:0 0 12px; line-height:1.45; }
.pl-note b { color:var(--pl-text); }
.pl-alert { display:none; margin:0 0 12px; padding:9px 12px; border-radius:10px; font-size:12.5px;
  background:rgba(239,68,68,.14); color:#ff9d9d; border:1px solid rgba(239,68,68,.35); }
.pl-alert.show { display:block; }
/* плашка операции — поверх контента, чтобы не сдвигать вёрстку */
.pl-busy { position:fixed; right:14px; bottom:14px; z-index:55; margin:0; padding:9px 12px; border-radius:10px; font-size:12.5px;
  background:rgba(40,30,72,.96); color:var(--pl-text); border:1px solid rgba(196,181,253,.35);
  box-shadow:0 12px 32px rgba(4,2,12,.5); pointer-events:none; }
:root[data-theme='light'] .pl-busy { background:#fff; box-shadow:0 12px 32px rgba(60,40,120,.25); }
.pl-busy::before { content:'◌ '; animation:plspin 1s linear infinite; display:inline-block; }
@keyframes plspin { to { transform:rotate(360deg); } }
.pl-grid { display:grid; gap:10px; }
.pl-card { border:1px solid var(--pl-line); border-radius:14px; padding:12px 14px; background:var(--pl-card); }
.pl-head { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.pl-name { font-weight:600; font-size:14px; color:var(--pl-text); }
.pl-ver { font-size:11px; padding:2px 8px; border-radius:999px; background:rgba(196,181,253,.14); color:var(--pl-accent); }
.pl-upd { background:rgba(74,222,128,.14); color:#7ee2a8; }
.pl-builtin { background:rgba(148,163,184,.14); color:#aab6c9; }
.pl-err { background:rgba(239,68,68,.14); color:#ff9d9d; }
.pl-desc { margin:6px 0 4px; font-size:12.5px; color:var(--pl-dim); line-height:1.45; }
.pl-meta { font-size:11.5px; color:var(--pl-dim); opacity:.85; }
.pl-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
.pl-profiles { font-size:11px; color:var(--pl-dim); align-self:center; }
.pl-actions .danger-btn { color:#ff9d9d; border-color:rgba(239,68,68,.45); }
.pl-actions .danger-btn:hover { background:rgba(239,68,68,.12); }
.pl-switch { display:flex; gap:7px; align-items:center; margin-left:auto; font-size:12px; color:var(--pl-dim); cursor:pointer; user-select:none; }
.pl-switch input { margin:0; }
.pl-cat-row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; border:1px solid var(--pl-line);
  border-radius:12px; padding:10px 12px; background:var(--pl-card); }
.pl-cat-row .pl-desc { margin:0; width:100%; }
.pl-cat-row .pl-actions { margin-top:4px; }
.pl-state { font-size:11.5px; color:var(--pl-dim); }
.pl-searchwrap { margin-bottom:10px; }
.pl-searchwrap input.pl-search { width:100%; max-width:none; }
.pl-overlay { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; z-index:60;
  backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); }
.pl-dialog { width:min(520px, calc(100vw - 40px)); max-height:min(560px, calc(100vh - 80px)); display:flex; flex-direction:column;
  background:var(--pl-panel); border:1px solid var(--pl-line); border-radius:16px; overflow:hidden;
  box-shadow:0 24px 64px rgba(4,2,12,.65); }
.pl-dialog.pl-wide { width:min(680px, calc(100vw - 40px)); max-height:calc(100vh - 60px); }
.pl-error { color:#fca5a5; }
.pl-dialog-head { display:flex; align-items:center; gap:8px; padding:12px 16px; border-bottom:1px solid var(--pl-line); }
.pl-dialog-head .pl-name { flex:1; }
.pl-dialog-body { padding:12px 16px; overflow-y:auto; display:grid; grid-template-columns:minmax(0, 1fr); gap:10px; }
.pl-dialog-actions { display:flex; gap:8px; flex-wrap:wrap; padding:12px 16px; border-top:1px solid var(--pl-line); }
.pl-dialog-actions .grow { flex:1; }
.pl-field { display:grid; gap:4px; }
.pl-field label { font-size:12px; color:var(--pl-dim); }
.pl-field input[type=text], .pl-field input[type=number], .pl-field input[type=password], .pl-field select, .pl-field textarea {
  width:100%; max-width:none; box-sizing:border-box; background:var(--pl-input); border:1px solid var(--pl-line);
  color:var(--pl-text); border-radius:8px; padding:7px 9px; font-size:13px; font-family:inherit; }
.pl-field textarea { min-height:64px; resize:vertical; }
.pl-field input[type=color] { width:44px; height:30px; padding:0; border:1px solid var(--pl-line); border-radius:8px; background:none; }
.pl-field input[type=checkbox] { margin:0; }
.pl-field input[type=range] { accent-color:var(--pl-accent); }
.pl-flag { display:flex; gap:8px; align-items:center; font-size:12.5px; color:var(--pl-text); }
.pl-help { font-size:11px; color:var(--pl-dim); opacity:.8; }
:root[data-theme='light'] .pl-alert { color:#b91c1c; }
:root[data-theme='light'] .pl-actions .danger-btn { color:#b91c1c; border-color:rgba(185,28,28,.35); }
:root[data-theme='light'] .pl-upd { color:#177245; }
:root[data-theme='light'] .pl-builtin { color:#5b5480; }
:root[data-theme='light'] .pl-dialog { box-shadow:0 24px 64px rgba(60,40,120,.25); }
.pl-official { background:rgba(96,165,250,.14); color:#93c5fd; }
.pl-local { background:rgba(251,191,36,.14); color:#fcd34d; }
:root[data-theme='light'] .pl-official { color:#1d4ed8; }
:root[data-theme='light'] .pl-local { color:#92400e; }
.pl-perms { display:grid; gap:4px; margin-top:8px; }
.pl-perms-title { font-size:11.5px; color:var(--pl-dim); }
.pl-perm { display:flex; gap:8px; align-items:flex-start; font-size:12px; color:var(--pl-text); line-height:1.35; }
.pl-perm input { margin:2px 0 0; flex:0 0 auto; }
.pl-perm .pl-perm-text { display:grid; gap:1px; }
.pl-perm .pl-help { font-size:11px; }
.pl-perm.off { opacity:.6; }
.pl-risk { display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:6px; vertical-align:1px; }
.pl-risk-low { background:#4ade80; }
.pl-risk-medium { background:#fbbf24; }
.pl-risk-high { background:#f87171; }
.pl-chips { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
.pl-chip { font-size:10.5px; padding:1px 7px; border-radius:999px; border:1px solid var(--pl-line); color:var(--pl-dim); }
.pl-hint { font-size:11.5px; color:#fcd34d; margin-top:6px; }
:root[data-theme='light'] .pl-hint { color:#92400e; }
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
    overlay.remove()
  }
  closeBtn.addEventListener('click', finish)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) finish()
  })
  document.addEventListener('keydown', onKey, true)
  root?.append(overlay)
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
  // в body: перерисовка вкладки (plugins:changed) не должна закрыть окно и оставить плагин неустановленным
  document.body.append(overlay)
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
  const commit = (raw: string | boolean): void => {
    let v: PluginValue = raw
    if (field.type === 'number' || field.type === 'range') v = Number(raw)
    void window.deepe.pluginsSetSetting(id, field.key, v).then(showError)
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
      break
    }
    case 'textarea': {
      const ta = el('textarea')
      ta.value = String(value ?? '')
      ta.placeholder = field.placeholder ?? ''
      ta.addEventListener('change', () => commit(ta.value))
      box.append(ta)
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
      break
    }
    case 'color': {
      const input = el('input')
      input.type = 'color'
      input.value = /^#[0-9a-fA-F]{6}$/.test(String(value)) ? String(value) : String(field.default ?? '#c4b5fd')
      input.addEventListener('change', () => commit(input.value))
      box.append(input)
      break
    }
    case 'range': {
      const input = el('input')
      input.type = 'range'
      input.min = String(field.min ?? 0)
      input.max = String(field.max ?? 100)
      input.step = String(field.step ?? 1)
      input.value = String(value ?? field.default)
      const readout = el('span', 'pl-help', `${input.value}${field.unit ? ' ' + field.unit : ''}`)
      input.addEventListener('input', () => (readout.textContent = `${input.value}${field.unit ? ' ' + field.unit : ''}`))
      input.addEventListener('change', () => commit(input.value))
      box.append(input, readout)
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
      input.addEventListener('change', () => commit(input.value))
      box.append(input)
      if (field.help) box.append(el('div', 'pl-help', field.help))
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
    overlay.remove()
  }
  closeBtn.addEventListener('click', finish)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) finish()
  })
  document.addEventListener('keydown', onKey, true)
  root?.append(overlay)
}

/** Сохранить значение поля, в котором стоит фокус: change-событие, как при уходе из поля. */
function commitFocusedField(): void {
  const active = document.activeElement
  if (active instanceof HTMLInputElement || active instanceof HTMLSelectElement || active instanceof HTMLTextAreaElement) {
    active.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

/**
 * Клавиши в диалоге настроек: Enter — сохранить поле и закрыть, Escape — закрыть без изменений.
 * Перехватываем на фазе перехвата, чтобы панель не закрылась своим Escape.
 */
function dialogKeydown(e: KeyboardEvent): void {
  if (!dialogId) return
  // поверх диалога открыто подтверждение — клавиши для него, диалог не трогаем
  if (root?.querySelector('.pl-confirm')) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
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
  // «Погружение»: редактор профилей и лимит встраиваются прямо в диалог, диалог широкий.
  // «Расширенные возможности»: настройки разделами с пояснениями и шаблоны чата
  const isImmersion = info.customSettings === 'immersion'
  const isExtended = info.customSettings === 'extended'
  dialogWide = isImmersion || isExtended
  const overlay = el('div', 'pl-overlay')
  const dialog = el('div', dialogWide ? 'pl-dialog pl-wide' : 'pl-dialog')
  const head = el('div', 'pl-dialog-head')
  head.append(el('span', 'pl-name', `Настройки «${info.name}»`))
  const close = el('button', 'icon-btn', '✕')
  close.title = 'Закрыть'
  close.addEventListener('click', closeDialog)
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
    sectionSlot.replaceChildren()
    const mine = ui.sections.filter((s) => s.pluginId === info.id)
    if (mine.length > 0) sectionSlot.append(el('div', 'pl-desc', 'Ещё от плагина:'))
    for (const section of mine) sectionSlot.append(renderPluginSection(section))
    const views = ui.views.filter((v) => v.pluginId === info.id && v.slot === 'settings')
    const key = viewKey(views)
    if (frameSlot.dataset['key'] !== key) {
      frameSlot.dataset['key'] = key
      frameSlot.replaceChildren(...views.map((v) => renderPluginFrameBlock(v)))
    }
  }) }
  refreshDialogSections()
  if (isExtended) {
    body.prepend(buildExtendedSettings(info, { field: (def, value) => fieldControl(def, value, id) }))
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
        const values = bundle.values as Record<string, string | number | boolean>
        slot.append(buildImmersionSettings(() => values), buildImmersionLimitCard(() => values))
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
  actions.append(toolBtn('Готово', closeDialog))
  dialog.append(head, body, actions)
  overlay.append(dialog)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) closeDialog()
  })
  document.addEventListener('keydown', dialogKeydown, true)
  root?.append(overlay)
}

let refreshDialogSections: (() => void) | null = null
window.deepe.onPluginsUiChanged(() => { if (dialogId && !isStale()) refreshDialogSections?.() })

function closeDialog(): void {
  refreshDialogSections = null
  document.removeEventListener('keydown', dialogKeydown, true)
  dialogId = null
  dialogWide = false
  root?.querySelector('.pl-overlay')?.remove()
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
  let toast = root.querySelector<HTMLElement>('.pl-busy')
  if (busy) {
    const name = findInstalled(busy.id)?.name ?? view.catalog.find((c) => c.id === busy.id)?.name ?? busy.id
    if (!toast) {
      toast = el('div', 'pl-busy')
      root.append(toast)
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

/* ------------------------------ каркас ------------------------------ */

function render(): void {
  if (!root || !view) return
  const v = view
  const scroll = root.scrollTop
  // настройка изменилась при открытом диалоге: он открывается заново на том же месте прокрутки
  const dialogScroll = root.querySelector('.pl-dialog-body')?.scrollTop ?? 0
  let reopen: string | null = null
  if (dialogId && findInstalled(dialogId)) reopen = dialogId
  else if (dialogId) {
    // плагин удалили, пока диалог был открыт: снимаем обработчик клавиш
    document.removeEventListener('keydown', dialogKeydown, true)
    dialogId = null
  }
  root.innerHTML = ''

  const toolbar = el('div', 'pl-toolbar')
  toolbar.append(toolBtn('⟳ Обновить каталог', () => void window.deepe.pluginsRefresh().then(showError)))
  toolbar.append(toolBtn('Установить из файла…', () => void window.deepe.pluginsInstallFile().then(afterFilePicked)))
  toolbar.append(el('span', 'pl-state grow'))
  toolbar.append(el('span', 'pl-state', `Папка плагинов: ${v.dir}`))
  root.append(toolbar)
  const note = el('p', 'pl-note')
  note.textContent = 'Плагины расширяют Дипи: добавляют инструменты модели, реакции на события чата и свои настройки.'
  root.append(note)
  const warn = el('p', 'pl-note')
  const official = document.createElement('b')
  official.textContent = 'Официальные'
  const local = document.createElement('b')
  local.textContent = 'Плагины из файла и чужих каталогов'
  warn.append(official, ' плагины из каталога Deepe работают с правами приложения. ', local, ' работают в песочнице: без доступа к файлам и программам, только с разрешениями, которые ты выдал. Разрешения меняются на карточке плагина.')
  root.append(warn)

  const alert = el('div', 'pl-alert')
  if (lastError) {
    alert.textContent = lastError
    alert.classList.add('show')
  }
  root.append(alert)

  if (v.catalogError) root.append(el('div', 'pl-note', `Каталог в интернете недоступен: ${v.catalogError} (показан встроенный каталог).`))

  /* установленные */
  const section = el('div', 'section')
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
  root.append(section)

  /* каталог */
  const cat = el('div', 'section')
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
  root.append(cat)

  root.scrollTop = scroll
  if (reopen) {
    openDialog(reopen)
    const body = root.querySelector('.pl-dialog-body')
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

/** Событие plugins:changed: перерисовать, если вкладка открыта. Смена только плашки операции — без перестройки. */
export function applyPluginsChange(next: PluginsView): void {
  if (!root || isStale()) return
  const onlyBusy = view !== null && sameData(view, next)
  view = next
  if (onlyBusy) updateBusy()
  else render()
}
