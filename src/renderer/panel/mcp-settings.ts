/**
 * Настройки → Серверы MCP: список серверов с состоянием и инструментами, форма сервера, импорт конфигов
 * Claude Desktop, Claude Code, Cursor, Windsurf и VS Code (найденных на диске или вставленных текстом).
 *
 * Значения ключей (переменные окружения, заголовки) в окно не приходят: main хранит их зашифрованными,
 * форма показывает только имена и «сохранено». Пустое поле значения при правке оставляет старое значение.
 * Оформление: классы карточек и диалогов вкладки «Плагины» (pl-*).
 */
import type { McpConfigSource, McpImportItem, McpServerDraft, McpServerView, McpView } from '../../shared/mcp'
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
.mcp-empty { padding:14px; text-align:center; color:var(--pl-dim); font-size:calc(12.5px * var(--font-scale, 1));
  border:1px dashed var(--pl-line); border-radius:12px; }
`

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
  root.append(
    el(
      'div',
      'section-desc',
      'Сервер MCP даёт Дипи инструменты другой программы или сервиса: GitHub, Notion, базы данных, браузер, файлы. ' +
        'Обычно это команда npx или uvx (нужны Node.js или uv) либо адрес https://…/mcp. Готовые серверы: github.com/modelcontextprotocol/servers.'
    )
  )
  const alert = el('div', 'pl-alert')
  const toolbar = el('div', 'pl-toolbar')
  const summary = el('span', 'pl-state grow')
  toolbar.append(summary, button('Импорт', () => void openImport()), button('+ Сервер', () => openForm(null)))
  const list = el('div', 'pl-grid')
  const catalog = el('div', 'pl-actions')
  const presets = [
    ['GitHub', 'https://api.githubcopilot.com/mcp/', 'Персональный токен GitHub с нужными правами'],
    ['Notion', '', 'Токен интеграции Notion. Дайте интеграции доступ к нужным страницам.'],
    ['Google Календарь', 'https://calendarmcp.googleapis.com/mcp/v1', 'Токен доступа OAuth для Google Календаря'],
    ['Почта · Gmail', 'https://gmailmcp.googleapis.com/mcp/v1', 'Токен доступа OAuth для Gmail']
  ]
  for (const [label, url, help] of presets) {
    catalog.append(button(label, () => {
      const d = dialog(label)
      const token = textInput('')
      token.type = 'password'
      token.autocomplete = 'off'
      const command = 'npx -y @notionhq/notion-mcp-server'
      d.body.append(el('div', 'pl-help', url || command), field('Ключ доступа', token, help),
        el('div', 'pl-help', url.includes('googleapis')
          ? 'Требуется включённый MCP в проекте Google. По истечении срока OAuth обновите токен в настройках сервера.'
          : url ? 'Токен отправляется только этому серверу.' : 'При первом запуске npx скачает программу. Нужен Node.js.'))
      const connect = button('Подключить', () => {
        const secret = token.value.trim().replace(/^Bearer\s+/i, '')
        if (!secret || /\s/.test(secret)) return d.error('Введите токен без пробелов')
        connect.disabled = true
        const draft: McpServerDraft = { name: label, enabled: true, trusted: false, ...(url
          ? { transport: 'http', url, headers: { Authorization: 'Bearer ' + secret } }
          : { transport: 'stdio', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: { NOTION_TOKEN: secret } }) }
        void run(window.deepe.mcpSave(draft)).then(ok => {
          if (ok) { token.value = ''; d.close() }
          else d.error('Проверьте ключ и параметры подключения')
        }).finally(() => { connect.disabled = false })
      }, 'tool-btn primary')
      d.actions.append(button('Отмена', () => d.close()), el('span', 'grow'), connect)
      token.focus()
    }))
  }
  root.append(catalog, toolbar, alert, list)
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
    card.append(head, el('div', 'mcp-launch', launchText(s)))
    if (s.enabled && s.status === 'error' && s.error) card.append(el('div', 'mcp-error', s.error))
    if (s.log && (s.status === 'error' || expanded.has(`${s.id}:log`))) card.append(el('div', 'mcp-log', s.log))

    const trust = el('label', 'pl-flag')
    const trustChk = el('input')
    trustChk.type = 'checkbox'
    trustChk.checked = s.trusted
    trustChk.addEventListener('change', () => void run(window.deepe.mcpSet(s.id, { trusted: trustChk.checked })))
    trust.append(trustChk, document.createTextNode('Доверять: вызывать инструменты без вопроса'))
    trust.title = 'Без этого Дипи спрашивает перед каждым вызовом, который может изменить данные (при «Подтверждения: только для опасных»)'
    card.append(trust)

    if (expanded.has(s.id) && s.tools.length > 0) {
      const tools = el('div', 'mcp-tools')
      for (const t of s.tools) {
        const row = el('label', t.enabled ? 'mcp-tool' : 'mcp-tool off')
        const c = el('input')
        c.type = 'checkbox'
        c.checked = t.enabled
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
    summary.textContent = n === 0 ? 'Серверов нет' : `Серверов: ${n} · Дипи видит инструментов: ${view.visibleTools}${view.visibleTools >= view.maxTools ? ` (предел ${view.maxTools}, выключи лишние)` : ''}`
    if (n === 0) {
      list.append(el('div', 'mcp-empty', 'Добавь сервер кнопкой «+ Сервер» или перенеси готовые из Claude Desktop, Cursor и VS Code кнопкой «Импорт».'))
      return
    }
    for (const s of view.servers) list.append(serverCard(s))
  }

  function update(next: McpView): void {
    view = next
    // открытая форма или импорт не мешают: список под ними обновляется
    render()
  }

  /* ---------- диалог ---------- */

  function dialog(title: string): { body: HTMLElement; actions: HTMLElement; close(): void; error(text?: string): void } {
    const overlay = el('div', 'pl-overlay')
    const box = el('div', 'pl-dialog pl-wide')
    const head = el('div', 'pl-dialog-head')
    head.append(el('span', 'pl-name', title))
    const x = button('✕', () => close(), 'icon-btn')
    x.title = 'Закрыть'
    head.append(x)
    const body = el('div', 'pl-dialog-body')
    const err = el('div', 'pl-alert')
    body.append(err)
    const actions = el('div', 'pl-dialog-actions')
    box.append(head, body, actions)
    overlay.append(box)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    const close = (): void => {
      document.removeEventListener('keydown', onKey, true)
      overlay.remove()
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
    d.body.append(el('div', 'pl-desc', 'Найденные конфиги других программ или JSON с ключом mcpServers (Claude Desktop, Cursor) либо servers (VS Code). Ключи из конфига сохранятся зашифрованными.'))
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

  if (onPhone()) {
    // на телефоне только смотреть: запуск программ и ключи меняются на ПК
    toolbar.querySelectorAll('button').forEach((b) => b.remove())
  }
  void window.deepe.mcpList().then(update)
  return { root, update }
}
