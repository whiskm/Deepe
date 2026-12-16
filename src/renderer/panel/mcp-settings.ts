/**
 * Настройки → Серверы MCP: список серверов с состоянием и инструментами, форма сервера, импорт конфигов
 * Claude Desktop, Claude Code, Cursor, Windsurf и VS Code (найденных на диске или вставленных текстом).
 *
 * Значения ключей (переменные окружения, заголовки) в окно не приходят: main хранит их зашифрованными,
 * форма показывает только имена и «сохранено». Пустое поле значения при правке оставляет старое значение.
 * Оформление: классы карточек и диалогов вкладки «Плагины» (pl-*).
 */
import type { McpConfigSource, McpImportItem, McpServerDraft, McpServerView, McpView } from '../../shared/mcp'
import { icon } from '../shared/icons'
import { onPhone } from '../shared/remote'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function button(label: string, onClick: () => void, cls = 'tool-btn'): HTMLButtonElement {
  const b = el('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', onClick)
  return b
}

export const MCP_SETTINGS_CSS = `
.mcp-card .pl-actions { margin-top:8px; }
.mcp-status { display:inline-flex; align-items:center; gap:6px; font-size:calc(11.5px * var(--font-scale, 1)); color:var(--pl-dim); }
.mcp-dot { width:8px; height:8px; border-radius:50%; background:rgba(148,163,184,.6); flex:0 0 auto; }
.mcp-dot.ready { background:#4ade80; }
.mcp-dot.connecting { background:rgb(var(--warn)); animation:mcppulse 1s ease-in-out infinite; }
.mcp-dot.error { background:rgb(var(--bad)); }
@keyframes mcppulse { 50% { opacity:.35; } }
.mcp-launch { font-family:ui-monospace, Consolas, monospace; font-size:calc(11.5px * var(--font-scale, 1)); color:var(--pl-dim);
  overflow-wrap:anywhere; margin-top:6px; }
.mcp-error { margin-top:6px; font-size:calc(12px * var(--font-scale, 1)); color:var(--bad-text); overflow-wrap:anywhere; line-height:1.4; }
.mcp-log { margin-top:6px; max-height:140px; overflow:auto; white-space:pre-wrap; font-family:ui-monospace, Consolas, monospace;
  font-size:calc(11px * var(--font-scale, 1)); color:var(--pl-dim); background:var(--pl-input); border:1px solid var(--pl-line);
  border-radius:8px; padding:6px 8px; }
.mcp-tools { display:grid; gap:2px; margin-top:8px; }
.mcp-tool { display:flex; gap:8px; align-items:flex-start; font-size:calc(12px * var(--font-scale, 1)); color:var(--pl-text); line-height:1.35; cursor:pointer; }
.mcp-tool input { margin:2px 0 0; flex:0 0 auto; }
.mcp-tool .pl-help { display:block; }
.mcp-tool.off { opacity:.55; }
.mcp-badge { font-size:calc(10px * var(--font-scale, 1)); padding:0 6px; border-radius:999px; border:1px solid var(--pl-line); color:var(--pl-dim); margin-left:6px; }
.mcp-badge.ro { color:#7ee2a8; border-color:rgba(var(--ok), .4); }
.mcp-badge.danger { color:var(--bad-text); border-color:rgba(var(--bad), .4); }
.mcp-pairs { display:grid; gap:6px; }
.mcp-pair { display:grid; grid-template-columns:minmax(0, 2fr) minmax(0, 3fr) auto; gap:6px; align-items:center; }
.mcp-pair input { width:100%; box-sizing:border-box; background:var(--pl-input); border:1px solid var(--pl-line); color:var(--pl-text);
  border-radius:8px; padding:6px 8px; font-size:calc(12.5px * var(--font-scale, 1)); font-family:inherit; }
.mcp-seg { display:flex; gap:6px; }
.mcp-seg .tool-btn.active { border-color:var(--pl-accent); color:var(--pl-accent); }
.mcp-import-row { display:flex; gap:8px; align-items:flex-start; border:1px solid var(--pl-line); border-radius:10px; padding:8px 10px; }
.mcp-import-row input { margin:3px 0 0; }
.mcp-import-row .grow { flex:1; min-width:0; }
.mcp-page { container-type:inline-size; }
:root .mcp-page .section.mcp-settings { border:0; background:none; overflow:visible; }
.mcp-intro { margin:6px 2px 16px; }
.mcp-intro h2 { margin:0 0 5px; font-size:1.45em; font-weight:650; letter-spacing:-.025em; color:var(--text); }
.mcp-intro p { color:var(--text-2); margin:0; line-height:1.5; }
.mcp-catalog { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
.mcp-service { position:relative; display:grid; grid-template-columns:1fr auto; gap:12px 6px;
  text-align:left; align-items:center; min-width:0; cursor:pointer; font:inherit; color:var(--text);
  padding:14px; border-radius:15px; border:1px solid var(--line);
  background:linear-gradient(125deg,rgba(var(--tint),.055),transparent 85%),var(--pl-card);
  transition:background-color .16s,border-color .16s; }
.mcp-service:hover { background-color:rgba(var(--tint),.14); border-color:var(--focus); }
.mcp-service:focus-visible, .mcp-page summary:focus-visible, .mcp-connection summary:focus-visible {
  outline:2px solid var(--pl-accent); outline-offset:2px; }
.mcp-mark { width:36px; height:36px; flex:none; border-radius:11px; display:grid; place-items:center;
  background:white; box-shadow:0 2px 6px #0001,inset 0 0 0 1px #0001; }
.mcp-mark svg { width:75%; height:75%; }
.mcp-mark.github { background:#24292f; box-shadow:inset 0 0 0 1px #ffffff24; }
.mcp-service-copy { grid-column:1/-1; min-width:0; overflow-wrap:anywhere; }
.mcp-service-copy strong { display:block; line-height:1.3; font-size:1.14em; font-weight:600; }
.mcp-service-copy small { display:block; line-height:1.4; font-size:.96em; color:var(--text-2); margin-top:4px; }
.mcp-service > .icon { color:var(--muted); }
.mcp-service:hover > .icon { color:var(--pl-accent); }
.mcp-settings .pl-toolbar { gap:10px; margin:12px 0 0; }
.mcp-settings .pl-toolbar .tool-btn { flex:1 1 125px; min-height:38px; display:flex; align-items:center;
  justify-content:center; gap:7px; border-radius:11px; font-size:1em; padding:7px; white-space:normal; }
.mcp-settings .pl-toolbar .icon { color:var(--pl-accent); }
.mcp-settings .pl-alert.show { margin:12px 0; }
.mcp-settings .pl-state:not(:empty) { display:flex; align-items:center; gap:6px; justify-content:space-between; flex-wrap:wrap; margin:22px 0 10px; font-size:1.06em; font-weight:600; color:var(--text); }
.mcp-settings .pl-grid:empty { display:none; }
.mcp-card { min-width:0; overflow-wrap:anywhere; }
.mcp-card .pl-head, .mcp-card .pl-switch { row-gap:8px; }
.mcp-card .pl-flag { margin-top:12px; }
.mcp-card .pl-actions .tool-btn { white-space:normal; height:auto; min-height:32px; }
.mcp-more { border-top:1px solid var(--line); margin:16px 0; }
.mcp-more summary, .mcp-connection summary, .mcp-card summary {
  list-style:none; display:flex; align-items:center; gap:8px; line-height:1.45; cursor:pointer; color:var(--muted); }
.mcp-more summary { padding:14px 2px; }
.mcp-more summary:hover, .mcp-connection summary:hover, .mcp-card summary:hover { color:var(--text); }
.mcp-more summary .icon:last-child { margin-left:auto; }
.mcp-connection summary .icon, .mcp-card summary .icon { flex:none; }
.mcp-more[open] > summary .icon:last-child, .mcp-connection details[open] .icon, .mcp-card details[open] .icon { transform:rotate(180deg); }
.mcp-card details { margin-top:10px; font-size:.95em; }
.pl-overlay.mcp-overlay { --font-scale:var(--fs-settings, 1); }
.mcp-overlay .pl-dialog-head .pl-name { overflow-wrap:anywhere; min-width:0; }
.mcp-overlay .pl-field { grid-template-columns:minmax(0,1fr); }
.mcp-overlay .pl-dialog-body { overflow-wrap:anywhere; grid-auto-rows:max-content; }
.mcp-overlay .pl-dialog-actions { flex-shrink:0; }
.mcp-connection.pl-dialog { width:min(416px,calc(100vw - 32px)); border-radius:20px; }
.mcp-connection .pl-dialog-head { padding:20px 20px 0; gap:12px; border:0; }
.mcp-connection .pl-name { font-size:1.35em; line-height:1.25; overflow-wrap:anywhere; }
.mcp-connection .pl-dialog-body { padding:18px 20px; gap:14px; line-height:1.5; }
.mcp-connection .pl-field { gap:7px; min-width:0; }
.mcp-connection .pl-field label { color:var(--text); font-size:1.04em; font-weight:600; }
.mcp-connection .pl-field input[type=password] { min-width:0; padding:11px; border-radius:10px; }
.mcp-connection .pl-help { font-size:.96em; color:var(--text-2); opacity:1; }
.mcp-connection .pl-alert { margin:0; }
.mcp-connection .pl-dialog-actions { padding:14px 20px 18px; }
.mcp-connection .tool-btn { min-height:36px; height:auto; padding:8px 14px; font-size:1.02em; }
.mcp-hint { display:flex; gap:8px; color:var(--muted); align-items:flex-start; font-size:.96em; }
.mcp-hint .icon { flex:none; color:var(--pl-accent); margin-top:2px; }
@container (max-width:29em) {
  .mcp-catalog { grid-template-columns:minmax(0,1fr); }
}
@container (max-width:29em) or (min-width:550px) {
  .mcp-service { grid-template-columns:auto minmax(0,1fr) auto; gap:12px; padding:14px; }
  .mcp-service-copy { grid-column:2; grid-row:1; }
  .mcp-service > .icon { grid-column:3; grid-row:1; }
}
@container (max-width:29em) {
  .mcp-intro { margin:0 2px 10px; }
  .mcp-intro h2 { font-size:1.28em; overflow-wrap:anywhere; }
  .mcp-service { gap:10px; padding:9px 12px; border-radius:12px; }
  .mcp-service-copy small { margin-top:1px; }
  .mcp-service-copy strong { font-size:1.06em; }
  .mcp-catalog { gap:7px; }
}
@container (min-width:550px) and (width > 29em) {
  .mcp-intro { margin:20px 0 24px; }
  .mcp-intro h2 { font-size:1.85em; margin-bottom:8px; }
  .mcp-intro p { font-size:1.1em; }
  .mcp-catalog { gap:16px; }
  .mcp-service { padding:22px 20px; gap:16px; }
  .mcp-mark { width:46px; height:46px; border-radius:14px; }
  .mcp-service-copy strong { font-size:1.25em; }
  .mcp-service-copy small { font-size:1.04em; }
  .mcp-settings .pl-toolbar { margin-top:20px; }
  .mcp-settings .pl-toolbar .tool-btn { flex:0 1 auto; padding:8px 15px; }
  .mcp-more { margin-top:24px; }
}
`

const services = [
  {
    id: 'github', name: 'GitHub', use: 'Код и задачи',
    url: 'https://api.githubcopilot.com/mcp/',
    help: 'В настройках GitHub создайте персональный токен. Дайте ему доступ только к нужным репозиториям.',
    mark: '<g fill="none" stroke="white" stroke-width="2.2"><circle cx="7" cy="6" r="2.5"/><circle cx="7" cy="22" r="2.5"/><circle cx="21" cy="6" r="2.5"/><path d="M7 8v11m14-11c0 9-14 3-14 11"/></g>'
  },
  {
    id: 'notion', name: 'Notion', use: 'Заметки и базы данных',
    url: '', help: 'Создайте интеграцию в Notion и откройте ей доступ к нужным страницам.',
    mark: '<path d="M3 4 20 2l5 4v18L8 26l-5-4Z" fill="#171717"/><path d="m6 5 14-1 3 2L9 7Zm3 4 14-1v14L9 24Z" fill="white"/><path d="m11 11 4-.4 4 6V11h-1V10l4-.4v1l-1 .3v10l-2 .2-5-7v6l1 .1v1l-4 .4v-1l1-.4v-8l-1-.2Z"/>'
  },
  {
    id: 'calendar', name: 'Google Календарь', use: 'Встречи и события',
    url: 'https://calendarmcp.googleapis.com/mcp/v1',
    help: 'Включите MCP для Календаря в проекте Google и получите токен OAuth с доступом к календарю.',
    mark: '<path fill="#4285f4" d="M2 3h19v5H7v13H2Z"/><path fill="#34a853" d="M2 21h19v5H2Z"/><path fill="#fbbc04" d="M21 8h5v13h-5Z"/><path fill="#ea4335" d="M21 3h5v5h-5Zm0 18h5l-5 5Z"/><text x="14" y="18" fill="#1967d2" font-family="Arial,sans-serif" font-size="10" font-weight="bold" text-anchor="middle">31</text>'
  },
  {
    id: 'gmail', name: 'Gmail', use: 'Письма и черновики',
    url: 'https://gmailmcp.googleapis.com/mcp/v1',
    help: 'Включите MCP для Gmail в проекте Google и получите токен OAuth с доступом к почте.',
    mark: '<path fill="#4285f4" d="M1 8h5v15H3a2 2 0 0 1-2-2Z"/><path fill="#34a853" d="M22 8h5v13a2 2 0 0 1-2 2h-3Z"/><path fill="#ea4335" d="m1 6 5 1 8 6 8-6 5-1v4L14 19 1 10Z"/><path fill="#c5221f" d="M1 10V8Q1 3 6 7v6.5Z"/><path fill="#fbbc04" d="M22 7q5-4 5 1v2l-5 3.5Z"/>'
  }
] as const

type Service = typeof services[number]

function serviceMark(service: Service): HTMLElement {
  const mark = el('span', 'mcp-mark ' + service.id)
  mark.setAttribute('aria-hidden', 'true')
  // Разметка берётся из локального каталога.
  mark.innerHTML = `<svg viewBox="0 0 28 28">${service.mark}</svg>`
  return mark
}

const STATUS_TEXT: Record<string, string> = { off: 'выключен', connecting: 'запускается…', ready: 'готов', error: 'ошибка' }

function launchText(s: { transport: string; command: string; args: string[]; url: string }): string {
  return s.transport === 'http' ? s.url : [s.command, ...s.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')
}

/** Строки «ИМЯ = значение» формы: имена видны, значения скрыты. */
function pairsEditor(title: string, hint: string, rows: Array<{ name: string; set: boolean }>, secretLabel: string): { node: HTMLElement; read(): Record<string, string | null> | string } {
  const wrap = el('div', 'pl-field')
  wrap.append(el('label', undefined, title))
  const list = el('div', 'mcp-pairs')
  const entries: Array<{ name: HTMLInputElement; value: HTMLInputElement; set: boolean }> = []
  const add = (name = '', set = false): void => {
    const row = el('div', 'mcp-pair')
    const n = el('input')
    n.type = 'text'
    n.placeholder = 'ИМЯ'
    n.value = name
    n.spellcheck = false
    const v = el('input')
    v.type = 'password'
    v.placeholder = set ? `${secretLabel} сохранено, пусто: не менять` : 'значение'
    v.autocomplete = 'off'
    const entry = { name: n, value: v, set }
    const del = button('✕', () => {
      entries.splice(entries.indexOf(entry), 1)
      row.remove()
    }, 'icon-btn')
    del.title = 'Убрать'
    row.append(n, v, del)
    entries.push(entry)
    list.append(row)
  }
  for (const r of rows) add(r.name, r.set)
  wrap.append(list, button('+ Добавить', () => add()), el('div', 'pl-help', hint))
  return {
    node: wrap,
    read() {
      const out: Record<string, string | null> = {}
      for (const e of entries) {
        const name = e.name.value.trim()
        if (!name) continue
        if (Object.hasOwn(out, name)) return `«${name}» указано дважды`
        out[name] = e.value.value === '' && e.set ? null : e.value.value
      }
      return out
    }
  }
}

export interface McpSettingsHandle {
  root: HTMLElement
  update(view: McpView): void
}

/** Карточка раздела «Серверы MCP» (поля схемы раздела main.ts добавляет под ней). */
export function buildMcpSettings(withHead: boolean): McpSettingsHandle {
  const root = el('div', withHead ? 'section mcp-settings' : 'section page-card mcp-settings')
  root.dataset.section = 'mcp-servers'
  if (withHead) {
    const head = el('div', 'section-head')
    head.append(el('div', 'section-title', 'Серверы MCP'))
    root.append(head)
  }
  const alert = el('div', 'pl-alert')
  const list = el('div', 'pl-grid')
  const summary = el('div', 'pl-state')
  const intro = el('div', 'mcp-intro')
  if (onPhone()) {
    intro.append(el('p', '', 'Добавлять сервисы и управлять доступом можно на компьютере.'))
    root.append(intro)
  } else {
    intro.append(el('h2', '', 'Подключить сервис'),
      el('p', '', 'Выберите сервис, чтобы работать с ним прямо в чате.'))
    const catalog = el('div', 'mcp-catalog')
    for (const service of services) {
      const card = button('', () => connectService(service), 'mcp-service')
      card.dataset.service = service.id
      card.setAttribute('aria-haspopup', 'dialog')
      const copy = el('span', 'mcp-service-copy')
      copy.append(el('strong', '', service.name), el('small', '', service.use))
      card.append(serviceMark(service), icon('chevron-right', 17), copy)
      catalog.append(card)
    }
    const toolbar = el('div', 'pl-toolbar')
    const custom = button('Свой сервер', () => openForm(null))
    custom.dataset.action = 'add-server'
    custom.prepend(icon('plus'))
    const load = button('Импорт', () => void openImport())
    load.prepend(icon('download'))
    load.title = 'Перенести серверы из других приложений или JSON'
    toolbar.append(custom, load)
    root.append(intro, catalog, toolbar)
  }
  root.append(alert, summary, list)

  function connectService(service: Service): void {
    const { name, url, help } = service
    const d = dialog(name, service)
    const token = textInput('', 'Вставьте токен')
    token.id = 'mcp-service-token'
    token.type = 'password'
    token.autocomplete = 'off'
    const input = field('Токен доступа', token, help)
    input.querySelector('label')!.htmlFor = token.id
    const hint = el('div', 'mcp-hint')
    hint.append(icon(url ? 'lock' : 'info'), el('span', '', !url
      ? 'Нужен Node.js. При первом подключении npx скачает сервер Notion.'
      : service.id === 'github' ? 'Токен будет отправлен только в GitHub.'
      : 'Когда срок действия токена истечёт, замените его в настройках сервера.'))
    const details = el('details')
    const toggle = el('summary', '', url ? 'Адрес сервера' : 'Команда запуска')
    toggle.prepend(icon('chevron-down', 14))
    details.append(toggle, el('div', 'mcp-launch', url || 'npx -y @notionhq/notion-mcp-server'))
    d.body.append(input, hint, details)
    const connect = button('Подключить', async () => {
      const secret = token.value.trim().replace(/^Bearer\s+/i, '')
      if (!secret || /\s/.test(secret)) {
        d.error(secret ? 'В токене не должно быть пробелов.' : 'Вставьте токен доступа.')
        token.setAttribute('aria-invalid', 'true')
        token.focus()
        return
      }
      connect.disabled = true
      connect.textContent = 'Подключаю…'
      const draft: McpServerDraft = { name, enabled: true, trusted: false, ...(url
        ? { transport: 'http', url, headers: { Authorization: 'Bearer ' + secret } }
        : { transport: 'stdio', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: { NOTION_TOKEN: secret } }) }
      try {
        const r = await window.deepe.mcpSave(draft)
        update(r.view)
        if (!r.ok) return d.error(r.error || 'Проверьте токен и повторите попытку.')
        token.value = ''
        d.close()
        const added = Array.from(list.children).find(c => (c as HTMLElement).dataset.server === r.id)
        added?.scrollIntoView({ block: 'nearest' })
      } catch {
        d.error('Не удалось сохранить подключение. Попробуйте ещё раз.')
      } finally {
        connect.disabled = false
        connect.textContent = 'Подключить'
      }
    }, 'tool-btn primary')
    token.addEventListener('input', () => {
      token.removeAttribute('aria-invalid')
      d.error()
    })
    token.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) connect.click()
    })
    d.actions.append(button('Отмена', d.close), el('span', 'grow'), connect)
    token.focus()
  }

  let view: McpView = { servers: [], visibleTools: 0, maxTools: 80 }
  const expanded = new Set<string>()

  const showError = (text?: string): void => {
    alert.textContent = text ?? ''
    alert.classList.toggle('show', Boolean(text))
  }

  const run = async (op: Promise<{ ok: boolean; error?: string; view: McpView }>): Promise<boolean> => {
    try {
      const r = await op
      update(r.view)
      showError(r.ok ? undefined : r.error)
      return r.ok
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  function serverCard(s: McpServerView): HTMLElement {
    const card = el('div', 'pl-card mcp-card')
    card.dataset.server = s.id
    const head = el('div', 'pl-head')
    head.append(el('span', 'pl-name', s.name), el('span', 'pl-ver', s.transport === 'http' ? 'HTTP' : 'программа'))
    if (s.serverName) head.append(el('span', 'pl-meta', `${s.serverName}${s.serverVersion ? ` ${s.serverVersion}` : ''}`))
    const status = el('span', 'mcp-status')
    const dot = el('span', `mcp-dot ${s.enabled ? s.status : 'off'}`)
    const enabledTools = s.tools.filter((t) => t.enabled).length
    status.append(dot, document.createTextNode(s.enabled && s.status === 'ready' ? `готов · ${enabledTools} из ${s.tools.length}` : STATUS_TEXT[s.enabled ? s.status : 'off']))
    const toggle = el('label', 'pl-switch')
    const chk = el('input')
    chk.type = 'checkbox'
    chk.checked = s.enabled
    chk.addEventListener('change', () => void run(window.deepe.mcpSet(s.id, { enabled: chk.checked })))
    toggle.append(chk, document.createTextNode('Включён'))
    head.append(status, toggle)
    const info = el('details')
    const caption = el('summary', '', s.transport === 'http' ? 'Адрес сервера' : 'Команда запуска')
    caption.prepend(icon('chevron-down', 14))
    info.append(caption, el('div', 'mcp-launch', launchText(s)))
    info.open = expanded.has(s.id + ':info')
    info.ontoggle = () => {
      if (info.open) expanded.add(s.id + ':info')
      else expanded.delete(s.id + ':info')
    }
    card.append(head, info)
    if (s.enabled && s.status === 'error' && s.error) card.append(el('div', 'mcp-error', s.error))
    if (s.log && (s.status === 'error' || expanded.has(`${s.id}:log`))) card.append(el('div', 'mcp-log', s.log))

    const trust = el('label', 'pl-flag')
    const trustChk = el('input')
    trustChk.type = 'checkbox'
    trustChk.checked = s.trusted
    trustChk.addEventListener('change', () => void run(window.deepe.mcpSet(s.id, { trusted: trustChk.checked })))
    trust.append(trustChk, document.createTextNode('Доверять: вызывать инструменты без вопроса'))
    trust.title = 'Без этого Дипи спрашивает перед каждым вызовом, который может изменить данные (при «Подтверждения: только для опасных»)'
    if (!onPhone()) card.append(trust)
    else toggle.remove()

    if (expanded.has(s.id) && s.tools.length > 0) {
      const tools = el('div', 'mcp-tools')
      for (const t of s.tools) {
        const row = el('label', t.enabled ? 'mcp-tool' : 'mcp-tool off')
        const c = el('input')
        c.type = 'checkbox'
        c.checked = t.enabled
        c.disabled = onPhone()
        c.addEventListener('change', () => void run(window.deepe.mcpSet(s.id, { tool: t.name, toolEnabled: c.checked })))
        const text = el('span')
        const name = el('b', undefined, t.title && t.title !== t.name ? `${t.title} (${t.name})` : t.name)
        text.append(name)
        if (t.readOnly) text.append(el('span', 'mcp-badge ro', 'чтение'))
        else if (t.destructive) text.append(el('span', 'mcp-badge danger', 'может удалить'))
        if (t.description) text.append(el('span', 'pl-help', t.description.length > 220 ? `${t.description.slice(0, 219)}…` : t.description))
        row.append(c, text)
        tools.append(row)
      }
      card.append(tools)
    }

    const actions = el('div', 'pl-actions')
    if (s.tools.length > 0) {
      actions.append(button(expanded.has(s.id) ? 'Скрыть инструменты' : `Инструменты (${s.tools.length})`, () => {
        if (expanded.has(s.id)) expanded.delete(s.id)
        else expanded.add(s.id)
        render()
      }))
    }
    if (onPhone()) {
      card.append(actions)
      return card
    }
    const check = button('Проверить', () => {
      check.disabled = true
      check.textContent = 'Проверяю…'
      void run(window.deepe.mcpRestart(s.id)).finally(() => {
        check.disabled = false
        check.textContent = 'Проверить'
      })
    })
    check.title = 'Перезапустить сервер и заново получить список инструментов'
    actions.append(check)
    if (s.log && s.status !== 'error') {
      actions.append(button(expanded.has(`${s.id}:log`) ? 'Скрыть вывод' : 'Вывод программы', () => {
        const key = `${s.id}:log`
        if (expanded.has(key)) expanded.delete(key)
        else expanded.add(key)
        render()
      }))
    }
    actions.append(button('Изменить', () => openForm(s)))
    actions.append(button('Удалить', () => {
      if (window.confirm(`Удалить сервер «${s.name}» вместе с сохранёнными ключами?`)) void run(window.deepe.mcpRemove(s.id))
    }, 'tool-btn danger-btn'))
    card.append(actions)
    return card
  }

  function render(): void {
    list.innerHTML = ''
    const n = view.servers.length
    summary.textContent = n ? `Мои подключения · ${n}` : ''
    if (n) summary.append(el('span', 'pl-meta', `Доступно инструментов: ${view.visibleTools}`))
    if (n && view.visibleTools >= view.maxTools) {
      list.append(el('div', 'pl-help', `Достигнут предел инструментов (${view.maxTools}). Отключите ненужные.`))
    }
    for (const s of view.servers) list.append(serverCard(s))
  }

  function update(next: McpView): void {
    view = next
    // открытая форма или импорт не мешают: список под ними обновляется
    render()
  }

  /* ---------- диалог ---------- */

  function dialog(title: string, service?: Service): { body: HTMLElement; actions: HTMLElement; close(): void; error(text?: string): void } {
    const overlay = el('div', 'pl-overlay mcp-overlay')
    const box = el('div', 'pl-dialog pl-wide')
    const opener = document.activeElement
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    box.setAttribute('aria-label', title)
    const head = el('div', 'pl-dialog-head')
    if (service) {
      box.classList.add('mcp-connection')
      head.append(serviceMark(service))
    }
    head.append(el('span', 'pl-name', title))
    const x = button('✕', () => close(), 'icon-btn')
    x.title = 'Закрыть'
    x.setAttribute('aria-label', x.title)
    head.append(x)
    const body = el('div', 'pl-dialog-body')
    const err = el('div', 'pl-alert')
    err.setAttribute('role', 'alert')
    body.append(err)
    const actions = el('div', 'pl-dialog-actions')
    box.append(head, body, actions)
    overlay.append(box)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Tab') {
        const focusable = Array.from(box.querySelectorAll<HTMLElement>('button:enabled, input:enabled, textarea:enabled, select:enabled, summary'))
          .filter(node => node.getClientRects().length)
        const first = focusable[0], last = focusable[focusable.length - 1]
        if (!box.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault()
          const target = e.shiftKey ? last : first
          target?.focus()
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    const close = (): void => {
      document.removeEventListener('keydown', onKey, true)
      if (!overlay.isConnected) return
      overlay.remove()
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close()
    })
    document.addEventListener('keydown', onKey, true)
    document.body.append(overlay)
    return {
      body,
      actions,
      close,
      error(text) {
        err.textContent = text ?? ''
        err.classList.toggle('show', Boolean(text))
        if (text) err.scrollIntoView({ block: 'nearest' })
      }
    }
  }

  function field(label: string, input: HTMLElement, help?: string): HTMLElement {
    const f = el('div', 'pl-field')
    f.append(el('label', undefined, label), input)
    if (help) f.append(el('div', 'pl-help', help))
    return f
  }

  function textInput(value: string, placeholder = ''): HTMLInputElement {
    const i = el('input')
    i.type = 'text'
    i.value = value
    i.placeholder = placeholder
    i.spellcheck = false
    return i
  }

  function openForm(s: McpServerView | null): void {
    const d = dialog(s ? `Сервер «${s.name}»` : 'Новый сервер MCP')
    let transport = s?.transport ?? 'stdio'
    const name = textInput(s?.name ?? '', 'github')
    const seg = el('div', 'mcp-seg')
    const stdioBtn = button('Программа на ПК', () => setTransport('stdio'))
    const httpBtn = button('Адрес (HTTP)', () => setTransport('http'))
    seg.append(stdioBtn, httpBtn)
    const command = textInput(s?.command ?? '', 'npx')
    const args = el('textarea')
    args.value = (s?.args ?? []).join('\n')
    args.placeholder = '-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\я\\Documents'
    args.spellcheck = false
    const cwd = textInput(s?.cwd ?? '', 'необязательно')
    const env = pairsEditor('Переменные окружения', 'Токены и ключи программы, например GITHUB_PERSONAL_ACCESS_TOKEN. Хранятся зашифрованными.', s?.env ?? [], 'значение')
    const url = textInput(s?.url ?? '', 'https://example.com/mcp')
    const headers = pairsEditor('Заголовки HTTP', 'Например Authorization со значением Bearer <токен>. Хранятся зашифрованными.', s?.headers ?? [], 'значение')
    const stdioBox = el('div', 'pl-dialog-body')
    stdioBox.style.padding = '0'
    stdioBox.append(
      field('Команда', command, 'npx (Node.js), uvx (Python, uv), node, python или полный путь к программе'),
      field('Аргументы, по одному в строке', args),
      field('Рабочая папка', cwd),
      env.node
    )
    const httpBox = el('div', 'pl-dialog-body')
    httpBox.style.padding = '0'
    httpBox.append(field('Адрес сервера', url, 'Streamable HTTP или старый SSE (адрес …/sse): Deepe определит сам'), headers.node)
    const setTransport = (t: 'stdio' | 'http'): void => {
      transport = t
      stdioBtn.classList.toggle('active', t === 'stdio')
      httpBtn.classList.toggle('active', t === 'http')
      stdioBox.hidden = t !== 'stdio'
      httpBox.hidden = t !== 'http'
    }
    setTransport(transport)
    d.body.append(field('Имя', name, 'Короткое, латиницей лучше всего: из него получаются имена инструментов (mcp_имя_инструмент)'), seg, stdioBox, httpBox)
    const save = button(s ? 'Сохранить' : 'Добавить', () => {
      const envMap = env.read()
      const headerMap = headers.read()
      if (typeof envMap === 'string') return d.error(envMap)
      if (typeof headerMap === 'string') return d.error(headerMap)
      const draft: McpServerDraft = {
        id: s?.id,
        name: name.value,
        transport,
        command: command.value,
        args: args.value.split('\n').map((a) => a.trim()).filter(Boolean),
        cwd: cwd.value,
        url: url.value,
        env: transport === 'stdio' ? envMap : {},
        headers: transport === 'http' ? headerMap : {}
      }
      save.disabled = true
      void window.deepe
        .mcpSave(draft)
        .then((r) => {
          update(r.view)
          if (!r.ok) return d.error(r.error)
          if (r.id && !s) expanded.add(r.id)
          d.close()
        })
        .finally(() => {
          save.disabled = false
        })
    }, 'tool-btn primary')
    d.actions.append(button('Отмена', () => d.close()), el('span', 'grow'), save)
    name.focus()
  }

  async function openImport(): Promise<void> {
    const d = dialog('Импорт серверов MCP')
    d.body.append(el('div', 'pl-desc', 'Выберите настройки другого приложения или вставьте JSON. Перед импортом можно выбрать нужные серверы.'))
    const sources = el('div', 'pl-actions')
    const text = el('textarea')
    text.placeholder = '{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }\n  }\n}'
    text.spellcheck = false
    text.style.minHeight = '120px'
    const items = el('div', 'pl-grid')
    const go = button('Импортировать', () => undefined, 'tool-btn primary')
    go.disabled = true
    let current: { text?: string; source?: string } = {}
    let checks: Array<{ item: McpImportItem; box: HTMLInputElement }> = []

    const show = async (input: { text?: string; source?: string }): Promise<void> => {
      current = input
      const r = await window.deepe.mcpParse(input)
      items.innerHTML = ''
      checks = []
      d.error(r.errors.length && r.items.length === 0 ? r.errors.join('. ') : undefined)
      for (const item of r.items) {
        const row = el('label', 'mcp-import-row')
        const box = el('input')
        box.type = 'checkbox'
        box.checked = !item.warning || item.warning.startsWith('есть')
        const info = el('div', 'grow')
        const title = el('div', 'pl-head')
        title.append(el('span', 'pl-name', item.name), el('span', 'pl-ver', item.transport === 'http' ? 'HTTP' : 'программа'))
        if (item.exists) title.append(el('span', 'pl-ver pl-local', 'заменит'))
        if (!item.enabled) title.append(el('span', 'pl-ver pl-builtin', 'выключен'))
        info.append(title, el('div', 'mcp-launch', launchText(item)))
        const keys = [...item.env, ...item.headers]
        if (keys.length) info.append(el('div', 'pl-meta', `Ключи: ${keys.join(', ')}`))
        if (item.warning) info.append(el('div', 'pl-hint', item.warning))
        row.append(box, info)
        items.append(row)
        checks.push({ item, box })
      }
      if (r.items.length > 0 && r.errors.length > 0) items.append(el('div', 'pl-hint', `Пропущено: ${r.errors.join('; ')}`))
      go.disabled = checks.length === 0
    }

    const found: McpConfigSource[] = await window.deepe.mcpSources().catch(() => [])
    for (const src of found) {
      const b = button(`${src.label} (${src.count})`, () => {
        for (const other of sources.querySelectorAll('.tool-btn')) other.classList.remove('active')
        b.classList.add('active')
        void show({ source: src.id })
      })
      b.title = src.path
      sources.append(b)
    }
    if (found.length === 0) sources.append(el('span', 'pl-meta', 'Конфигов Claude Desktop, Cursor, Windsurf и VS Code на этом ПК не нашлось.'))
    const parse = button('Разобрать текст', () => void show({ text: text.value }))
    d.body.append(sources, field('Или вставь JSON', text), parse, items)
    go.addEventListener('click', () => {
      const names = checks.filter((c) => c.box.checked).map((c) => c.item.name)
      if (names.length === 0) return d.error('Отметь хотя бы один сервер')
      go.disabled = true
      void window.deepe
        .mcpImport({ ...current, names })
        .then((r) => {
          update(r.view)
          if (r.imported === 0) return d.error(r.errors.join('; ') || 'Ничего не импортировано')
          d.close()
          showError(r.errors.length ? `Импортировано ${r.imported}. Не вышло: ${r.errors.join('; ')}` : undefined)
        })
        .finally(() => {
          go.disabled = false
        })
    })
    d.actions.append(button('Отмена', () => d.close()), el('span', 'grow'), go)
    if (found.length === 1) (sources.querySelector('.tool-btn') as HTMLButtonElement | null)?.click()
  }

  void window.deepe.mcpList().then(update)
  return { root, update }
}
