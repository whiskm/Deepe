/**
 * Браузер Дипи: отдельный Chrome или Edge со своим профилем, управление через Chrome DevTools Protocol.
 *
 * Зачем: сайты через мышь и снимки экрана это десятки шагов и промахи по координатам. Здесь страница
 * читается как список элементов с номерами, клик и ввод идут по номеру, ответ сразу содержит новый список.
 * Мышь и клавиатура пользователя не заняты, он может работать, пока Дипи заполняет форму.
 *
 * Безопасность:
 * - профиль отдельный (папка browser в данных Deepe): входы и пароли из браузера пользователя не видны;
 * - порт отладки случайный (--remote-debugging-port=0) и слушает только 127.0.0.1;
 * - скрипт Дипи работает в изолированном мире страницы: сайт не может подменить его функции;
 * - открываются только адреса http(s); загрузка файлов с диска на сайт не поддерживается;
 * - текст страниц для модели помечается как внешний (chat.ts, EXTERNAL_TOOLS).
 */
import { app, nativeImage } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { get } from './settings'
import { parseKey } from '../shared/keyNames'
import { plural } from '../shared/plural'
import { PAGE_SCRIPT } from './browserPage'

/* ------------------------------ клиент CDP ------------------------------ */

type Json = Record<string, unknown>
type Listener = (method: string, params: Json, sessionId: string | undefined) => void

interface Pending {
  resolve: (result: Json) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const rec = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0)
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** JSON-RPC поверх WebSocket к браузеру; вкладки через flatten-сессии (sessionId в сообщении). */
class Cdp {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<Listener>()
  closed = false

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (e) => this.onMessage(typeof e.data === 'string' ? e.data : ''))
    ws.addEventListener('close', () => this.onClose())
  }

  static connect(url: string, ms = 5000): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      const timer = setTimeout(() => {
        ws.close()
        reject(new Error('браузер не ответил'))
      }, ms)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(new Cdp(ws))
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('нет связи с браузером'))
      })
    })
  }

  send(method: string, params: Json = {}, sessionId?: string, ms = 15000): Promise<Json> {
    if (this.closed) return Promise.reject(new Error('браузер закрыт'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`браузер не ответил на ${method} за ${Math.round(ms / 1000)} с`))
      }, ms)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
    })
  }

  on(listener: Listener): void {
    this.listeners.add(listener)
  }

  off(listener: Listener): void {
    this.listeners.delete(listener)
  }

  close(): void {
    this.closed = true
    try {
      this.ws.close()
    } catch {
      // уже закрыт
    }
  }

  private onMessage(data: string): void {
    let msg: Json
    try {
      msg = rec(JSON.parse(data))
    } catch {
      return
    }
    const id = typeof msg.id === 'number' ? msg.id : null
    if (id !== null) {
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      clearTimeout(p.timer)
      const error = rec(msg.error)
      if (msg.error) p.reject(new Error(str(error.message) || 'ошибка браузера'))
      else p.resolve(rec(msg.result))
      return
    }
    const method = str(msg.method)
    if (!method) return
    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : undefined
    for (const l of this.listeners) l(method, rec(msg.params), sessionId)
  }

  private onClose(): void {
    this.closed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error('браузер закрыт'))
    }
    this.pending.clear()
    for (const l of this.listeners) l('Deepe.closed', {}, undefined)
  }
}

/* ------------------------------ запуск ------------------------------ */

interface Tab {
  targetId: string
  sessionId: string
  frameId: string
  url: string
  /** изолированный мир со скриптом Дипи; null: документ сменился, создать заново */
  contextId: number | null
  loading: boolean
  dialog: { type: string; message: string } | null
  /** снимок screenshot уменьшен: пиксель снимка = shotScale CSS-пикселя страницы */
  shotScale: number
}

let cdp: Cdp | null = null
let proc: ChildProcess | null = null
let tab: Tab | null = null
/** Вкладки, открытые со страницы (target=_blank, window.open) после прошлого действия. */
const openedTabs: string[] = []
/** Скачивания с прошлого действия: строки для ответа. */
const downloadNotes: string[] = []
const downloadNames = new Map<string, string>()
const dialogWaiters = new Set<() => void>()
let queue: Promise<unknown> = Promise.resolve()

const IS_WIN = process.platform === 'win32'
const profileDir = (): string => join(app.getPath('userData'), 'browser')
const portFile = (): string => join(profileDir(), 'DevToolsActivePort')

/** Где искать браузер: путь из настройки, иначе Chrome, иначе Edge. */
export function browserCandidates(): string[] {
  const own = [process.env.DEEPE_BROWSER ?? '', String(get<string>('agent.browserPath') ?? '')].map((s) => s.trim()).filter(Boolean)
  if (own.length > 0) return own.slice(0, 1)
  if (IS_WIN) {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files'
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    const local = process.env.LOCALAPPDATA || ''
    const chrome = 'Google\\Chrome\\Application\\chrome.exe'
    const edge = 'Microsoft\\Edge\\Application\\msedge.exe'
    return [join(pf, chrome), join(pf86, chrome), ...(local ? [join(local, chrome)] : []), join(pf86, edge), join(pf, edge)]
  }
  if (process.platform === 'darwin') {
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('остановлено'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('остановлено'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function readPort(): Promise<string | null> {
  try {
    const [port, path] = (await fs.readFile(portFile(), 'utf8')).split(/\r?\n/)
    if (!/^\d+$/.test(port?.trim() ?? '') || !path?.startsWith('/devtools/browser/')) return null
    return `ws://127.0.0.1:${port.trim()}${path.trim()}`
  } catch {
    return null
  }
}

async function launch(): Promise<Cdp> {
  // браузер Дипи остался открытым с прошлого запуска Deepe: подключиться к нему
  const old = await readPort()
  if (old) {
    try {
      return await Cdp.connect(old, 1500)
    } catch {
      await fs.rm(portFile(), { force: true })
    }
  }
  const path = browserCandidates().find((p) => existsSync(p))
  if (!path) {
    const custom = browserCandidates()
    if (process.env.DEEPE_BROWSER || String(get<string>('agent.browserPath') ?? '').trim()) {
      throw new Error(`не найден браузер по пути «${custom[0]}». Проверь Настройки → Агент → «Браузер Дипи»`)
    }
    throw new Error('не нашла Chrome или Edge. Укажи путь к chrome.exe или msedge.exe в Настройки → Агент → «Браузер Дипи»')
  }
  await fs.mkdir(profileDir(), { recursive: true })
  await fs.rm(portFile(), { force: true })
  const args = [
    `--user-data-dir=${profileDir()}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    // свёрнутое или закрытое другими окно не должно засыпать: Дипи работает с ним в фоне
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling'
  ]
  if (process.env.DEEPE_BROWSER_HEADLESS === '1') args.push('--headless=new', '--window-size=1280,900')
  if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox')
  args.push('about:blank')
  const child = spawn(path, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false })
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-600)
  })
  let exited = false
  child.once('exit', () => {
    exited = true
    if (proc === child) proc = null
  })
  child.once('error', () => {
    exited = true
  })
  proc = child
  // На свежем Windows-раннере первый запуск Chrome с чистым профилем бывает дольше 20 с.
  const timeoutSec = process.env.GITHUB_ACTIONS === 'true' && process.env.DEEPE_BROWSER_HEADLESS === '1' ? 60 : 20
  const deadline = Date.now() + timeoutSec * 1000
  let lastError: unknown
  while (Date.now() < deadline) {
    const url = await readPort()
    const remaining = deadline - Date.now()
    if (url && remaining > 0) {
      try {
        return await Cdp.connect(url, Math.min(5000, remaining))
      } catch (err) {
        // DevToolsActivePort может появиться до готовности WebSocket.
        // Повторяем только подключение к этому процессу, до отправки любых команд.
        lastError = err
      }
    }
    if (exited) {
      const why = stderr.trim().split(/\r?\n/).pop() ?? ''
      throw new Error(
        'браузер закрылся сразу после запуска. Если окно браузера Дипи уже открыто без управления, закрой его и повтори' + (why ? ` (${why.slice(0, 200)})` : '')
      )
    }
    await sleep(Math.min(lastError ? 500 : 100, Math.max(0, deadline - Date.now())))
  }
  child.kill()
  if (lastError) throw lastError
  throw new Error(`браузер не открыл порт управления за ${timeoutSec} с (возможно, отладку запрещает политика организации)`)
}

async function connection(): Promise<Cdp> {
  if (cdp && !cdp.closed) return cdp
  tab = null
  const c = await launch()
  c.on(onEvent)
  cdp = c
  await c.send('Target.setDiscoverTargets', { discover: true })
  await c.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: app.getPath('downloads'), eventsEnabled: true }).catch(() => undefined)
  return c
}

function onEvent(method: string, params: Json, sessionId: string | undefined): void {
  if (method === 'Deepe.closed') {
    tab = null
    if (cdp?.closed) cdp = null
    return
  }
  if (method === 'Target.targetCreated') {
    const info = rec(params.targetInfo)
    if (str(info.type) === 'page' && str(info.openerId)) openedTabs.push(str(info.targetId))
    return
  }
  if (method === 'Target.targetDestroyed' || method === 'Target.detachedFromTarget') {
    if (tab && (str(params.targetId) === tab.targetId || str(params.sessionId) === tab.sessionId)) tab = null
    return
  }
  if (method === 'Browser.downloadWillBegin') {
    const name = str(params.suggestedFilename) || 'файл'
    downloadNames.set(str(params.guid), name)
    downloadNotes.push(`Началось скачивание «${name}» в папку ${app.getPath('downloads')}.`)
    return
  }
  if (method === 'Browser.downloadProgress') {
    const state = str(params.state)
    const name = downloadNames.get(str(params.guid)) ?? 'файл'
    if (state === 'completed') downloadNotes.push(`Скачан файл «${name}».`)
    else if (state === 'canceled') downloadNotes.push(`Скачивание «${name}» отменено.`)
    return
  }
  const t = tab
  if (!t || sessionId !== t.sessionId) return
  switch (method) {
    case 'Page.frameStartedLoading':
      if (str(params.frameId) === t.frameId) t.loading = true
      break
    case 'Page.frameStoppedLoading':
      if (str(params.frameId) === t.frameId) t.loading = false
      break
    case 'Page.frameNavigated': {
      const frame = rec(params.frame)
      if (str(frame.id) === t.frameId) {
        t.contextId = null
        t.url = str(frame.url)
      }
      break
    }
    case 'Page.navigatedWithinDocument':
      if (str(params.frameId) === t.frameId) t.url = str(params.url)
      break
    case 'Page.javascriptDialogOpening':
      t.dialog = { type: str(params.type), message: str(params.message) }
      for (const w of dialogWaiters) w()
      break
    case 'Page.javascriptDialogClosed':
      t.dialog = null
      break
  }
}

async function attach(c: Cdp, targetId: string): Promise<Tab> {
  const old = tab
  const res = await c.send('Target.attachToTarget', { targetId, flatten: true })
  const t: Tab = { targetId, sessionId: str(res.sessionId), frameId: targetId, url: '', contextId: null, loading: false, dialog: null, shotScale: 1 }
  tab = t
  if (old && old.sessionId !== t.sessionId) void c.send('Target.detachFromTarget', { sessionId: old.sessionId }).catch(() => undefined)
  await c.send('Page.enable', {}, t.sessionId)
  const tree = rec(rec(await c.send('Page.getFrameTree', {}, t.sessionId)).frameTree)
  const frame = rec(tree.frame)
  t.frameId = str(frame.id) || targetId
  t.url = str(frame.url)
  // окно браузера не в фокусе (пользователь работает в другой программе): страница всё равно считает себя активной
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }, t.sessionId).catch(() => undefined)
  return t
}

interface PageTarget {
  targetId: string
  title: string
  url: string
}

async function pageTargets(c: Cdp): Promise<PageTarget[]> {
  const res = await c.send('Target.getTargets')
  const infos = Array.isArray(res.targetInfos) ? res.targetInfos.map(rec) : []
  return infos
    .filter((i) => str(i.type) === 'page' && !/^(devtools|chrome-extension|extension):/.test(str(i.url)))
    .map((i) => ({ targetId: str(i.targetId), title: str(i.title), url: str(i.url) }))
}

async function currentTab(c: Cdp): Promise<Tab> {
  if (tab) return tab
  const pages = await pageTargets(c)
  const id = pages[0]?.targetId ?? str((await c.send('Target.createTarget', { url: 'about:blank' })).targetId)
  return attach(c, id)
}

/* ------------------------------ скрипт на странице ------------------------------ */

async function world(c: Cdp, t: Tab): Promise<number> {
  if (t.contextId !== null) return t.contextId
  const res = await c.send('Page.createIsolatedWorld', { frameId: t.frameId, worldName: 'deepe', grantUniveralAccess: false }, t.sessionId)
  const id = num(res.executionContextId)
  const run = await c.send('Runtime.evaluate', { expression: PAGE_SCRIPT, contextId: id, returnByValue: true }, t.sessionId)
  if (run.exceptionDetails) throw new Error(`скрипт Дипи не встал на страницу: ${exceptionText(rec(run.exceptionDetails))}`)
  t.contextId = id
  return id
}

function exceptionText(ex: Json): string {
  const e = rec(ex.exception)
  return str(e.description).split('\n')[0] || str(ex.text) || 'ошибка'
}

/** Вызвать функцию скрипта Дипи на странице: pageValue(c, t, 'list', 'фильтр', 0, 40). */
async function pageValue(c: Cdp, t: Tab, fn: string, ...args: Array<string | number | boolean>): Promise<unknown> {
  const expression = `globalThis.__deepe.${fn}(${args.map((a) => JSON.stringify(a)).join(', ')})`
  for (let attempt = 0; ; attempt++) {
    const contextId = await world(c, t)
    try {
      const res = await c.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true }, t.sessionId, 20000)
      if (res.exceptionDetails) throw new Error(exceptionText(rec(res.exceptionDetails)))
      return rec(res.result).value
    } catch (err) {
      // документ сменился (переход по ссылке): старого мира больше нет, создать на новой странице
      if (attempt === 0 && /context|destroyed|__deepe|Cannot read properties of undefined/i.test(errText(err))) {
        t.contextId = null
        continue
      }
      throw err
    }
  }
}

/** То же, ответ объектом. */
async function page(c: Cdp, t: Tab, fn: string, ...args: Array<string | number | boolean>): Promise<Json> {
  return rec(await pageValue(c, t, fn, ...args))
}

/* ------------------------------ ожидание ------------------------------ */

/** Команда, которую может задержать окно alert/confirm: ждать её или появления окна. */
function untilDialog(t: Tab, work: Promise<unknown>): Promise<void> {
  work.catch(() => undefined)
  if (t.dialog) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const done = (): void => {
      dialogWaiters.delete(done)
      resolve()
    }
    dialogWaiters.add(done)
    work.then(done, (err: unknown) => {
      dialogWaiters.delete(done)
      reject(err instanceof Error ? err : new Error(String(err)))
    })
  })
}

/** Состояние документа в основном мире страницы; '' если страница занята или ещё не ответила. */
async function readyState(c: Cdp, t: Tab): Promise<string> {
  try {
    const res = await c.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, t.sessionId, 2000)
    return str(rec(res.result).value)
  } catch {
    return ''
  }
}

/** Ждать конца загрузки главного фрейма: событие frameStoppedLoading и readyState complete. false: не дождалась. */
async function waitLoad(c: Cdp, t: Tab, ms: number, signal?: AbortSignal): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (t.dialog || tab !== t) return true
    if (!t.loading && (await readyState(c, t)) === 'complete') return true
    await sleep(100, signal)
  }
  return false
}

async function settle(c: Cdp, t: Tab): Promise<void> {
  if (t.dialog) return
  await page(c, t, 'settle', 300, 2000).catch(() => undefined)
}

/* ------------------------------ ответы ------------------------------ */

interface Row {
  n: number
  kind: string
  label: string
  href: string
  where: string
  value?: string
  checked?: boolean
  selected?: boolean
  expanded?: boolean
  disabled?: boolean
}

function rowLine(r: Row): string {
  let s = `${r.n}. ${r.kind}`
  if (r.label) s += ` «${r.label}»`
  if (r.value !== undefined) s += ` = «${r.value}»`
  if (r.checked !== undefined) s += r.checked ? ' [x]' : ' [ ]'
  if (r.selected) s += ' (выбрано)'
  if (r.expanded !== undefined) s += r.expanded ? ' (раскрыто)' : ' (свёрнуто)'
  if (r.disabled) s += ' (недоступно)'
  if (r.href) s += ` → ${r.href}`
  if (r.where) s += ` (${r.where})`
  return s
}

function toRow(v: unknown): Row {
  const r = rec(v)
  const row: Row = { n: num(r.n), kind: str(r.kind), label: str(r.label), href: str(r.href), where: str(r.where) }
  if (typeof r.value === 'string') row.value = r.value
  if (typeof r.checked === 'boolean') row.checked = r.checked
  if (r.selected === true) row.selected = true
  if (typeof r.expanded === 'boolean') row.expanded = r.expanded
  if (r.disabled === true) row.disabled = true
  return row
}

const LIST_LIMIT = 60
const AFTER_LIMIT = 40
const TEXT_PREVIEW = 1500
const TEXT_CHUNK = 6000

function tidy(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Список элементов страницы: заголовок, адрес, при with_text начало текста. */
async function snapshot(c: Cdp, t: Tab, opts: { filter?: string; offset?: number; limit?: number; withText?: boolean }): Promise<string> {
  const filter = opts.filter ?? ''
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  const limit = opts.limit ?? LIST_LIMIT
  const res = await page(c, t, 'list', filter, offset, limit)
  const rows = Array.isArray(res.rows) ? res.rows.map(toRow) : []
  const total = num(res.total)
  const matched = num(res.matched)
  const scroll = rec(res.scroll)
  if (str(res.url)) t.url = str(res.url)
  const out: string[] = [`Страница «${str(res.title) || 'без заголовка'}»`, readableUrl(str(res.url))]
  const height = num(scroll.total)
  if (height > num(scroll.h) + 20) out.push(`Прокрутка: ${num(scroll.y)} из ${height} px, окно ${num(scroll.h)} px.`)
  if (opts.withText) {
    const text = tidy(str(await pageValue(c, t, 'text')))
    if (text) {
      const head = text.length > TEXT_PREVIEW ? `${text.slice(0, TEXT_PREVIEW)}…` : text
      out.push('', text.length > TEXT_PREVIEW ? `Текст (начало, ${TEXT_PREVIEW} из ${text.length} символов; весь: action text):` : 'Текст:', head)
    }
  }
  out.push('')
  if (total === 0) out.push('Элементов для клика и ввода нет.')
  else if (filter && matched === 0) out.push(`Под filter «${filter}» ничего нет (всего элементов ${total}).`)
  else if (offset >= matched) out.push(`offset ${offset} за концом списка: элементов ${matched}.`)
  else {
    const what = filter ? `под filter «${filter}» ${matched} из ${total}` : `${total}`
    const range = rows.length < matched ? `, показано ${rows.length}${offset ? ` с ${offset + 1}-го` : ''}` : ''
    out.push(`Элементы (${what}${range}). Номер нужен для click, type, select, hover, drag:`)
    for (const r of rows) out.push(rowLine(r))
    if (offset + rows.length < matched) out.push(`Ещё ${matched - offset - rows.length}: action read с offset ${offset + rows.length} или с filter.`)
  }
  const frames = Array.isArray(res.frames) ? res.frames.map(rec) : []
  if (frames.length > 0) {
    out.push(
      'Фреймы других сайтов (их элементов нет в списке; внутрь только через screenshot и click с x, y): ' +
        frames
          .slice(0, 5)
          .map((f) => `${str(f.title) ? `«${str(f.title)}» ` : ''}${str(f.host) || 'фрейм'} (${num(f.x)}, ${num(f.y)}, ${num(f.w)}×${num(f.h)})`)
          .join('; ')
    )
  }
  return out.join('\n')
}

/** Адрес для модели: %D0%BA… раскодировано в буквы, если получается. */
function readableUrl(url: string): string {
  try {
    return decodeURI(url)
  } catch {
    return url
  }
}

function dialogNote(t: Tab): string {
  const d = t.dialog
  if (!d) return ''
  const kind = d.type === 'alert' ? 'сообщение' : d.type === 'confirm' ? 'вопрос ОК/Отмена' : d.type === 'prompt' ? 'запрос текста' : 'вопрос перед уходом со страницы'
  return `На странице окно (${kind}): «${d.message.slice(0, 300)}». Пока оно открыто, страница ждёт. Ответь: action dialog с accept true (ОК) или false (Отмена)${d.type === 'prompt' ? ', текст в text' : ''}.`
}

function takeDownloads(): string[] {
  return downloadNotes.splice(0, downloadNotes.length)
}

/** Номер не подошёл: объяснение и, если страница сменилась, свежий список. */
async function refusal(c: Cdp, t: Tab, index: number, res: Json): Promise<string> {
  const error = str(res.error)
  const what = str(res.label) ? `${str(res.kind)} «${str(res.label)}»` : str(res.kind)
  if (error === 'nolist') {
    return `Номер ${index} не из этой страницы: она сменилась после прошлого списка. Действие НЕ выполнено. Свежий список:\n\n${await snapshot(c, t, { limit: AFTER_LIMIT })}`
  }
  if (error === 'range') return `Номера ${index} нет: в последнем списке ${num(res.total)} элементов. Действие НЕ выполнено.`
  if (error === 'stale') {
    const count = num(res.count)
    const why = count === 0 ? 'его больше нет на странице' : `похожих (${what}) теперь ${count}`
    return `№${index} ${what} перерисован: ${why}. Действие НЕ выполнено. Свежий список:\n\n${await snapshot(c, t, { limit: AFTER_LIMIT })}`
  }
  if (error === 'covered') {
    const by = rec(res.by)
    const inside = Array.isArray(by.inside) && by.inside.length > 0 ? ` В нём: ${by.inside.map(str).join(', ')}.` : ''
    return `№${index} ${what} закрыт другим элементом: ${str(by.text)}.${inside} Клик НЕ выполнен: закрой перекрытие (часто это баннер cookies или окно) или нажми с force: true.`
  }
  if (error === 'hidden') return `№${index} ${what} сейчас не виден (нулевой размер). Действие НЕ выполнено: возможно, его надо сначала раскрыть.`
  if (error === 'offscreen') return `№${index} ${what} не удалось показать в окне. Действие НЕ выполнено: попробуй scroll с index или force: true.`
  if (error === 'notext') return `№${index} ${what} не поле для текста. Действие НЕ выполнено: для списка select, для флажка и кнопки click.`
  if (error === 'readonly') return `№${index} ${what} только для чтения или недоступно. Действие НЕ выполнено.`
  if (error === 'notselect') return `№${index} ${what} не выпадающий список select. Действие НЕ выполнено: нажми его (click) и выбери вариант из нового списка.`
  if (error === 'options') {
    const options = Array.isArray(res.options) ? res.options.map(str) : []
    const head = num(res.count) === 0 ? 'Такого варианта нет' : `Подходит ${plural(num(res.count), 'вариант', 'варианта', 'вариантов')}`
    return `${head}. Действие НЕ выполнено. Варианты (${num(res.total)}): ${options.map((o) => `«${o}»`).join(', ')}.`
  }
  return `Действие НЕ выполнено: ${error || 'неизвестная ошибка'}.`
}

/** После клика, ввода, клавиши: дождаться реакции, сказать, что изменилось, и дать свежий список. */
async function afterAction(c: Cdp, before: { url: string; print: string }, head: string, signal?: AbortSignal): Promise<string> {
  await sleep(250, signal)
  const notes: string[] = []
  let t = await currentTab(c)
  if (openedTabs.length > 0) {
    const id = openedTabs[openedTabs.length - 1]
    openedTabs.length = 0
    try {
      t = await attach(c, id)
      await c.send('Target.activateTarget', { targetId: id }).catch(() => undefined)
      notes.push('Открылась новая вкладка, дальше работаю в ней (список вкладок: action tabs).')
    } catch {
      // вкладку уже закрыли
    }
  }
  if (t.dialog) return [head, ...notes, dialogNote(t)].join('\n')
  const loaded = await waitLoad(c, t, 15000, signal)
  await settle(c, t)
  notes.push(...takeDownloads())
  if (t.dialog) return [head, ...notes, dialogNote(t)].join('\n')
  const print = str(await pageValue(c, t, 'fingerprint').catch(() => ''))
  const url = print.split('#')[0]
  const moved = url !== before.url
  if (!loaded) notes.push('Страница ещё грузится (ждала 15 с).')
  if (print && print === before.print && notes.length === 0) notes.push('Видимой реакции нет: адрес, текст и поля страницы не изменились.')
  const view = await snapshot(c, t, { limit: AFTER_LIMIT, withText: moved })
  return [head, ...notes, '', view].join('\n')
}

async function beforeAction(c: Cdp, t: Tab): Promise<{ url: string; print: string }> {
  takeDownloads()
  openedTabs.length = 0
  const print = str(await pageValue(c, t, 'fingerprint').catch(() => ''))
  return { url: print.split('#')[0], print }
}

/* ------------------------------ ввод ------------------------------ */

async function mouseClick(c: Cdp, t: Tab, x: number, y: number): Promise<void> {
  const s = t.sessionId
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, s)
  await untilDialog(t, c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }, s))
  if (t.dialog) return
  await untilDialog(t, c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 }, s))
}

interface Point {
  x: number
  y: number
}

/**
 * Перетащить мышью из from в to (CSS-пиксели окна страницы). Перенос HTML5 (draggable, dataTransfer) Chrome
 * отдаёт событием Input.dragIntercepted: тогда drop идёт событиями dispatchDragEvent с теми же данными.
 * Без него (ползунки, доски на pointer events) достаточно движения с зажатой кнопкой. Кнопка отпускается всегда.
 */
async function mouseDrag(c: Cdp, t: Tab, from: Point, to: Point, signal?: AbortSignal): Promise<'html5' | 'mouse' | 'dialog'> {
  const s = t.sessionId
  const got: { data: Json | null } = { data: null }
  const listener: Listener = (method, params, sessionId) => {
    if (method === 'Input.dragIntercepted' && sessionId === s) got.data = rec(params.data)
  }
  c.on(listener)
  // перехват только на время действия: иначе пользователь не сможет сам перетаскивать в этом окне
  await c.send('Input.setInterceptDrags', { enabled: true }, s).catch(() => undefined)
  let pressed = false
  let at: Point = from
  const move = (p: Point): Promise<Json> => {
    at = p
    return c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: pressed ? 'left' : 'none', buttons: pressed ? 1 : 0 }, s)
  }
  try {
    await move(from)
    await untilDialog(t, c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 }, s))
    if (t.dialog) return 'dialog'
    pressed = true
    await sleep(60, signal)
    const dist = Math.hypot(to.x - from.x, to.y - from.y)
    const steps = 12
    for (let k = 1; k <= steps && !got.data; k++) {
      // первый шаг 6 px: страница замечает начало переноса (порог у библиотек 3-5 px)
      const f = k === 1 ? Math.min(1, 6 / Math.max(1, dist)) : k / steps
      await move({ x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f })
      await sleep(16, signal)
    }
    if (!got.data) await sleep(150, signal)
    const data = got.data
    if (data) {
      for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) {
        await c.send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data }, s)
        if (type !== 'drop') await sleep(50, signal)
      }
      at = to
      return 'html5'
    }
    // наведение над целью: списки и доски показывают место вставки не сразу
    await move({ x: to.x + 1, y: to.y })
    await sleep(80, signal)
    await move(to)
    await sleep(80, signal)
    return 'mouse'
  } finally {
    c.off(listener)
    if (pressed) await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 }, s).catch(() => undefined)
    await c.send('Input.setInterceptDrags', { enabled: false }, s).catch(() => undefined)
  }
}

interface KeyDef {
  key: string
  code: string
  text?: string
}

const KEYS: Record<number, KeyDef> = {
  8: { key: 'Backspace', code: 'Backspace' },
  9: { key: 'Tab', code: 'Tab' },
  13: { key: 'Enter', code: 'Enter', text: '\r' },
  27: { key: 'Escape', code: 'Escape' },
  32: { key: ' ', code: 'Space', text: ' ' },
  33: { key: 'PageUp', code: 'PageUp' },
  34: { key: 'PageDown', code: 'PageDown' },
  35: { key: 'End', code: 'End' },
  36: { key: 'Home', code: 'Home' },
  37: { key: 'ArrowLeft', code: 'ArrowLeft' },
  38: { key: 'ArrowUp', code: 'ArrowUp' },
  39: { key: 'ArrowRight', code: 'ArrowRight' },
  40: { key: 'ArrowDown', code: 'ArrowDown' },
  45: { key: 'Insert', code: 'Insert' },
  46: { key: 'Delete', code: 'Delete' }
}

function keyDef(vk: number): KeyDef | null {
  if (KEYS[vk]) return KEYS[vk]
  if (vk >= 65 && vk <= 90) {
    const ch = String.fromCharCode(vk).toLowerCase()
    return { key: ch, code: `Key${ch.toUpperCase()}`, text: ch }
  }
  if (vk >= 48 && vk <= 57) {
    const ch = String.fromCharCode(vk)
    return { key: ch, code: `Digit${ch}`, text: ch }
  }
  if (vk >= 112 && vk <= 135) return { key: `F${vk - 111}`, code: `F${vk - 111}` }
  return null
}

/** Нажать клавишу или сочетание на странице. Ошибка: строка с объяснением. */
async function pressKey(c: Cdp, t: Tab, combo: string): Promise<string | null> {
  const parsed = parseKey(combo)
  if (typeof parsed === 'string') return parsed
  const def = keyDef(parsed.vk)
  if (!def) return `Клавиша «${combo}» в браузере не поддерживается. Есть: enter, tab, esc, space, backspace, delete, стрелки, home, end, pageup, pagedown, f1..f24, буквы и цифры с ctrl, alt, shift.`
  const m = parsed.modifiers
  const modifiers = (m.includes('alt') ? 1 : 0) | (m.includes('ctrl') ? 2 : 0) | (m.includes('win') ? 4 : 0) | (m.includes('shift') ? 8 : 0)
  let key = def.key
  let text = def.text
  if (m.includes('shift') && text && /^[a-z]$/.test(text)) {
    key = text.toUpperCase()
    text = key
  }
  // ctrl+a и подобные: команда, а не ввод буквы
  if (modifiers & 7) text = undefined
  const base = { modifiers, windowsVirtualKeyCode: parsed.vk, nativeVirtualKeyCode: parsed.vk, key, code: def.code }
  const down = text ? { ...base, type: 'keyDown', text, unmodifiedText: text } : { ...base, type: 'rawKeyDown' }
  await untilDialog(t, c.send('Input.dispatchKeyEvent', down, t.sessionId))
  if (!t.dialog) await untilDialog(t, c.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, t.sessionId))
  return null
}

/* ------------------------------ действия ------------------------------ */

export const BROWSER_ACTIONS = [
  'open', 'read', 'text', 'click', 'type', 'select', 'key', 'hover', 'scroll', 'drag',
  'back', 'forward', 'reload', 'tabs', 'switch', 'close', 'screenshot', 'dialog'
] as const

export interface BrowserShot {
  data: Buffer
  mime: string
  width: number
  height: number
}

export interface BrowserResult {
  text: string
  shot?: BrowserShot
}

/** Адрес для open: http(s) или домен без схемы. null: не адрес сайта. */
export function siteUrl(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).href
    } catch {
      return null
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+:\d+(\/|$)/.test(s)) return null
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$|\?|#)/i.test(s) || /^localhost(:\d+)?(\/|$)/i.test(s)) {
    try {
      return new URL(`${/^localhost|^127\./i.test(s) ? 'http' : 'https'}://${s}`).href
    } catch {
      return null
    }
  }
  return null
}

const intArg = (v: unknown): number | null => {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

async function openAction(args: Json, signal?: AbortSignal): Promise<string> {
  const url = siteUrl(str(args.url))
  if (!url) return 'Нужен адрес сайта: https://… или домен вроде example.com. Файлы и другие схемы этот браузер не открывает.'
  const c = await connection()
  let t = await currentTab(c)
  if (args.new_tab === true) {
    const created = await c.send('Target.createTarget', { url: 'about:blank' })
    t = await attach(c, str(created.targetId))
  }
  if (t.dialog) return dialogNote(t)
  takeDownloads()
  openedTabs.length = 0
  // уход со страницы может спросить «Покинуть сайт?» (beforeunload): тогда переход ждёт ответа
  const nav = c.send('Page.navigate', { url }, t.sessionId, 30000)
  await untilDialog(t, nav)
  if (t.dialog) return dialogNote(t)
  const res = await nav
  const error = str(res.errorText)
  const notes: string[] = []
  if (error) {
    await sleep(300, signal)
    const got = takeDownloads()
    if (got.length > 0) return got.join('\n')
    return `Страница не открылась: ${error} (${url}).`
  }
  const loaded = await waitLoad(c, t, 15000, signal)
  if (t.dialog) return dialogNote(t)
  await settle(c, t)
  if (!loaded) notes.push('Страница ещё грузится (ждала 15 с), список может быть неполным.')
  notes.push(...takeDownloads())
  return [...notes, await snapshot(c, t, { withText: true })].join('\n')
}

async function textAction(c: Cdp, t: Tab, args: Json): Promise<string> {
  const text = tidy(str(await pageValue(c, t, 'text')))
  if (!text) return 'На странице нет текста.'
  const find = str(args.find).trim()
  if (find) {
    const low = text.toLowerCase()
    const needle = find.toLowerCase()
    const hits: string[] = []
    let count = 0
    for (let at = low.indexOf(needle); at >= 0; at = low.indexOf(needle, at + needle.length)) {
      count += 1
      if (hits.length < 10) {
        const from = Math.max(0, at - 150)
        const to = Math.min(text.length, at + needle.length + 150)
        hits.push(`[символ ${at}] ${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\n+/g, ' ')}${to < text.length ? '…' : ''}`)
      }
    }
    if (count === 0) return `«${find}» на странице не найдено (текста ${text.length} символов).`
    return `«${find}» найдено: ${plural(count, 'совпадение', 'совпадения', 'совпадений')}${count > hits.length ? `, показано ${hits.length}` : ''}:\n${hits.join('\n')}`
  }
  const offset = Math.max(0, Math.floor(num(args.offset)))
  if (offset >= text.length) return `offset ${offset} за концом текста: в нём ${text.length} символов.`
  const part = text.slice(offset, offset + TEXT_CHUNK)
  const end = offset + part.length
  const tail = end < text.length ? `\n\nДальше: action text с offset ${end} (всего ${text.length}).` : ''
  return `Текст страницы, символы ${offset}-${end} из ${text.length}:\n${part}${tail}`
}

async function clickAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const index = intArg(args.index)
  const hasPoint = args.x !== undefined && args.y !== undefined && Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))
  if (!index && !hasPoint) return 'Укажи index (номер из списка read) или x и y по снимку screenshot.'
  const before = await beforeAction(c, t)
  if (!index) {
    const scale = t.shotScale || 1
    const x = Number(args.x) / scale
    const y = Number(args.y) / scale
    const metrics = await c.send('Page.getLayoutMetrics', {}, t.sessionId)
    const vp = rec(metrics.cssLayoutViewport)
    if (x < 0 || y < 0 || x > num(vp.clientWidth) || y > num(vp.clientHeight)) {
      return `Точка (${Number(args.x)}, ${Number(args.y)}) вне окна страницы. Координаты берутся со снимка screenshot.`
    }
    const at = rec(await page(c, t, 'at', x, y).catch(() => ({})))
    await mouseClick(c, t, x, y)
    return afterAction(c, before, `Клик в точку (${Number(args.x)}, ${Number(args.y)}) снимка: ${str(at.text) || 'элемент'}.`, signal)
  }
  const p = await page(c, t, 'point', index)
  if (p.error) {
    if (str(p.error) === 'covered' || str(p.error) === 'offscreen') {
      if (args.force === true) {
        const r = await page(c, t, 'jsClick', index)
        if (r.error) return refusal(c, t, index, r)
        return afterAction(c, before, `Клик по №${index} ${str(r.kind)} «${str(r.label)}» через страницу (элемент закрыт другим).`, signal)
      }
    }
    return refusal(c, t, index, p)
  }
  await mouseClick(c, t, num(p.x), num(p.y))
  const moved = p.moved === true ? ' Сайт перерисовал элемент, нашла его заново по подписи.' : ''
  return afterAction(c, before, `Клик по №${index} ${str(p.kind)} «${str(p.label)}».${moved}`, signal)
}

const finite = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))

/** Точка элемента-цели в окне или текст отказа. */
async function dragTarget(c: Cdp, t: Tab, args: Json, scroll: boolean): Promise<(Point & { label: string; scrolled: boolean }) | string> {
  const toIndex = intArg(args.to_index)
  if (toIndex) {
    const q = await page(c, t, 'reveal', toIndex, scroll)
    if (q.error) return refusal(c, t, toIndex, q)
    return { x: num(q.x), y: num(q.y), label: `№${toIndex} ${str(q.kind)}${str(q.label) ? ` «${str(q.label)}»` : ''}`, scrolled: q.scrolled === true }
  }
  const q = await page(c, t, 'textPoint', str(args.to_text))
  if (str(q.error) === 'many') {
    const samples = Array.isArray(q.samples) ? q.samples.map((v) => `«${str(v)}»`).join(', ') : ''
    return `Текст «${str(args.to_text)}» есть на странице ${plural(num(q.count), 'раз', 'раза', 'раз')} (${samples}). Перетаскивание НЕ выполнено: уточни to_text или возьми to_index.`
  }
  if (q.error) return `Видимого текста «${str(args.to_text)}» на странице нет. Перетаскивание НЕ выполнено: проверь текст (action text с find) или возьми to_index.`
  return { x: num(q.x), y: num(q.y), label: `текст «${str(q.text)}»`, scrolled: q.scrolled === true }
}

async function dragAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const index = intArg(args.index)
  const fromShot = finite(args.x) && finite(args.y)
  const toShot = finite(args.to_x) && finite(args.to_y)
  if (!index && !fromShot) return 'Укажи, что тащить: index из списка read или x и y по снимку screenshot.'
  if (!intArg(args.to_index) && !str(args.to_text).trim() && !toShot) {
    return 'Укажи, куда тащить: to_index из списка read, to_text (видимый текст на странице, например заголовок колонки) или to_x и to_y по снимку screenshot.'
  }
  const metrics = await c.send('Page.getLayoutMetrics', {}, t.sessionId)
  const vp = rec(metrics.cssLayoutViewport)
  const inView = (p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x <= num(vp.clientWidth) && p.y <= num(vp.clientHeight)
  const scale = t.shotScale || 1
  const before = await beforeAction(c, t)
  const scrollBefore = num(rec(await page(c, t, 'scrollInfo')).y)
  let from: Point
  let fromLabel: string
  if (index) {
    const p = await page(c, t, 'point', index, true)
    if (p.error) return refusal(c, t, index, p)
    from = { x: num(p.x), y: num(p.y) }
    fromLabel = `№${index} ${str(p.kind)}${str(p.label) ? ` «${str(p.label)}»` : ''}`
  } else {
    from = { x: Number(args.x) / scale, y: Number(args.y) / scale }
    if (!inView(from)) return `Точка (${Number(args.x)}, ${Number(args.y)}) вне окна страницы. Координаты берутся со снимка screenshot.`
    fromLabel = `точку (${Number(args.x)}, ${Number(args.y)}) снимка`
  }
  let to: Point
  let toLabel: string
  if (toShot) {
    // точка снимка верна, только пока страница не прокрутилась
    if (num(rec(await page(c, t, 'scrollInfo')).y) !== scrollBefore) {
      return `Чтобы показать ${fromLabel}, страница прокрутилась, и точка снимка устарела. Перетаскивание НЕ выполнено: сделай screenshot и повтори.`
    }
    to = { x: Number(args.to_x) / scale, y: Number(args.to_y) / scale }
    if (!inView(to)) return `Точка (${Number(args.to_x)}, ${Number(args.to_y)}) вне окна страницы. Координаты берутся со снимка screenshot.`
    toLabel = `точку (${Number(args.to_x)}, ${Number(args.to_y)}) снимка`
  } else {
    const target = await dragTarget(c, t, args, true)
    if (typeof target === 'string') return target
    to = target
    toLabel = target.label
    if (target.scrolled) {
      // цель была за краем окна: страница прокрутилась, источник ищется заново и должен остаться в окне
      if (!index) return `Чтобы показать ${toLabel}, страница прокрутилась, и точка снимка устарела. Перетаскивание НЕ выполнено: сделай screenshot и повтори.`
      const p = await page(c, t, 'reveal', index, false)
      if (p.error) return refusal(c, t, index, p)
      from = { x: num(p.x), y: num(p.y) }
      if (!inView(from)) {
        return `${fromLabel} и ${toLabel} не помещаются в окне вместе. Перетаскивание НЕ выполнено: перетащи в два шага через точку у края окна или прокрути блок (scroll с index).`
      }
    }
  }
  if (Math.hypot(to.x - from.x, to.y - from.y) < 3) return `${fromLabel} уже в этом месте: начало и конец совпадают. Перетаскивание НЕ выполнено.`
  const how = await mouseDrag(c, t, from, to, signal)
  if (how === 'dialog') return afterAction(c, before, `Нажатие на ${fromLabel} открыло окно, перетаскивание прервано.`, signal)
  const note = how === 'html5' ? ' Сайт принял перенос как drag and drop (HTML5).' : ''
  return afterAction(c, before, `Перетащила ${fromLabel} на ${toLabel}.${note}`, signal)
}

async function typeAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const index = intArg(args.index)
  if (!index) return 'Укажи index поля из списка read.'
  const text = str(args.text)
  const clear = args.clear !== false
  const before = await beforeAction(c, t)
  const f = await page(c, t, 'focus', index, clear)
  if (f.error) return refusal(c, t, index, f)
  if (text) await untilDialog(t, c.send('Input.insertText', { text }, t.sessionId))
  else if (clear) await pressKey(c, t, 'delete')
  const v = await page(c, t, 'value', index).catch(() => ({}) as Json)
  const got = str(v.value)
  const what = `№${index} ${str(f.kind)}${str(f.label) ? ` «${str(f.label)}»` : ''}`
  let head: string
  if (f.password === true) {
    head = `Ввела в ${what}: ${num(v.length)} символов (пароль не показываю).`
  } else {
    const shown = got.length > 200 ? `${got.slice(0, 200)}…` : got
    head = `Ввела в ${what}. Поле показывает «${shown}».`
    const want = text.replace(/\r\n/g, '\n').trim()
    const have = got.replace(/\r\n/g, '\n').trim()
    const ok = clear ? have === want : have.endsWith(want)
    if (!ok) head += ' Это не совпадает с введённым: поле меняет ввод (маска, формат, лимит длины) или ввод ушёл не туда.'
  }
  if (args.enter === true && !t.dialog) {
    const err = await pressKey(c, t, 'enter')
    if (err) head += ` ${err}`
    else head += ' Нажала Enter.'
  }
  return afterAction(c, before, head, signal)
}

async function selectAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const index = intArg(args.index)
  if (!index) return 'Укажи index выпадающего списка из read.'
  const option = str(args.option ?? args.text)
  if (!option.trim()) return 'Укажи option: текст варианта.'
  const before = await beforeAction(c, t)
  const r = await page(c, t, 'choose', index, option)
  if (r.error) return refusal(c, t, index, r)
  return afterAction(c, before, `В №${index} ${str(r.kind)} «${str(r.label)}» выбрано «${str(r.chosen)}».`, signal)
}

async function keyAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const combo = str(args.key).trim()
  if (!combo) return 'Укажи key: enter, tab, esc, down, ctrl+a…'
  const before = await beforeAction(c, t)
  const err = await pressKey(c, t, combo)
  if (err) return err
  return afterAction(c, before, `Нажала ${combo}.`, signal)
}

async function hoverAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const index = intArg(args.index)
  if (!index) return 'Укажи index элемента из read.'
  const before = await beforeAction(c, t)
  const p = await page(c, t, 'point', index)
  if (p.error) return refusal(c, t, index, p)
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: num(p.x), y: num(p.y) }, t.sessionId)
  return afterAction(c, before, `Навела указатель на №${index} ${str(p.kind)} «${str(p.label)}».`, signal)
}

async function scrollAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  const direction = str(args.direction) || 'down'
  if (!['up', 'down', 'left', 'right'].includes(direction)) return 'direction: up, down, left или right.'
  const metrics = await c.send('Page.getLayoutMetrics', {}, t.sessionId)
  const vp = rec(metrics.cssLayoutViewport)
  const w = num(vp.clientWidth) || 1280
  const h = num(vp.clientHeight) || 800
  const dy = direction === 'down' ? Math.round(h * 0.8) : direction === 'up' ? -Math.round(h * 0.8) : 0
  const dx = direction === 'right' ? Math.round(w * 0.8) : direction === 'left' ? -Math.round(w * 0.8) : 0
  const index = intArg(args.index)
  const was = rec(await page(c, t, 'scrollInfo'))
  const countBefore = num(rec(await page(c, t, 'list', '', 0, 0)).total)
  let x = w / 2
  let y = h / 2
  if (index) {
    const p = await page(c, t, 'center', index)
    if (p.error) return refusal(c, t, index, p)
    x = Math.min(Math.max(num(p.x), 1), w - 1)
    y = Math.min(Math.max(num(p.y), 1), h - 1)
  }
  await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: dx, deltaY: dy }, t.sessionId)
  // плавная прокрутка Windows идёт 150-300 мс: ждать, пока положение перестанет меняться
  let now = rec(await page(c, t, 'scrollInfo'))
  for (let i = 0; i < 15; i++) {
    await sleep(100, signal)
    const next = rec(await page(c, t, 'scrollInfo'))
    const still = num(next.y) === num(now.y)
    now = next
    if (still && (num(now.y) !== num(was.y) || i >= 4)) break
  }
  await settle(c, t)
  now = rec(await page(c, t, 'scrollInfo'))
  const word = { up: 'вверх', down: 'вниз', left: 'влево', right: 'вправо' }[direction]
  const lines: string[] = []
  if (!index && dy !== 0 && num(now.y) === num(was.y)) {
    lines.push(`Страница не прокрутилась ${word}: это её край или прокручивается блок внутри (укажи index элемента в нём).`)
  } else {
    lines.push(`Прокрутила ${word}${index ? ` у №${index}` : ''}. Видна часть ${num(now.y)}-${num(now.y) + num(now.h)} из ${num(now.total)} px.`)
  }
  const fresh = rec(await page(c, t, 'list', '', countBefore, AFTER_LIMIT))
  const added = num(fresh.total) - countBefore
  if (added > 0) {
    const rows = Array.isArray(fresh.rows) ? fresh.rows.map(toRow) : []
    lines.push(`Подгрузились новые элементы (${added}):`, ...rows.map(rowLine))
    if (added > rows.length) lines.push(`Ещё ${added - rows.length}: action read с offset ${countBefore + rows.length}.`)
  }
  return lines.join('\n')
}

async function historyAction(c: Cdp, t: Tab, action: 'back' | 'forward' | 'reload', signal?: AbortSignal): Promise<string> {
  const before = await beforeAction(c, t)
  if (action === 'reload') {
    await c.send('Page.reload', {}, t.sessionId)
    return afterAction(c, before, 'Обновила страницу.', signal)
  }
  const h = await c.send('Page.getNavigationHistory', {}, t.sessionId)
  const entries = Array.isArray(h.entries) ? h.entries.map(rec) : []
  const target = num(h.currentIndex) + (action === 'back' ? -1 : 1)
  if (target < 0) return 'Назад некуда: это первая страница вкладки.'
  if (target >= entries.length) return 'Вперёд некуда.'
  await c.send('Page.navigateToHistoryEntry', { entryId: num(entries[target].id) }, t.sessionId)
  return afterAction(c, before, action === 'back' ? 'Назад.' : 'Вперёд.', signal)
}

async function tabsAction(c: Cdp): Promise<string> {
  const pages = await pageTargets(c)
  if (pages.length === 0) return 'Вкладок нет.'
  const current = tab?.targetId
  return [
    `Вкладки (${pages.length}):`,
    ...pages.map((p, i) => `${i + 1}. «${p.title || 'без заголовка'}» ${p.url}${p.targetId === current ? ' (текущая)' : ''}`),
    'Перейти: action switch с tab. Закрыть: action close с tab.'
  ].join('\n')
}

async function switchAction(c: Cdp, args: Json): Promise<string> {
  const n = intArg(args.tab)
  const pages = await pageTargets(c)
  if (!n || n > pages.length) return `Укажи tab от 1 до ${pages.length} (список: action tabs).`
  const t = await attach(c, pages[n - 1].targetId)
  await c.send('Target.activateTarget', { targetId: t.targetId }).catch(() => undefined)
  return `Перешла на вкладку ${n}.\n\n${await snapshot(c, t, { limit: AFTER_LIMIT, withText: true })}`
}

async function closeAction(c: Cdp, args: Json): Promise<string> {
  const pages = await pageTargets(c)
  const n = intArg(args.tab)
  const target = n ? pages[n - 1] : pages.find((p) => p.targetId === tab?.targetId)
  if (!target) return n ? `Вкладки ${n} нет (список: action tabs).` : 'Нет текущей вкладки.'
  // последняя вкладка: сначала пустая, иначе закроется всё окно браузера
  if (pages.length === 1) await c.send('Target.createTarget', { url: 'about:blank' })
  await c.send('Target.closeTarget', { targetId: target.targetId })
  if (tab?.targetId === target.targetId) tab = null
  let left = await pageTargets(c)
  for (let waited = 0; waited < 3000 && left.some((p) => p.targetId === target.targetId); waited += 100) {
    await sleep(100)
    left = await pageTargets(c)
  }
  const t = await currentTab(c)
  return `Закрыла вкладку «${target.title || target.url}». Осталось вкладок: ${left.length}. Текущая: «${(left.find((p) => p.targetId === t.targetId)?.title ?? '') || t.url}».`
}

async function screenshotAction(c: Cdp, t: Tab): Promise<BrowserResult> {
  const metrics = await c.send('Page.getLayoutMetrics', {}, t.sessionId)
  const vp = rec(metrics.cssLayoutViewport)
  const cssW = num(vp.clientWidth) || 1280
  const cssH = num(vp.clientHeight) || 800
  let res: Json
  try {
    res = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, t.sessionId, 8000)
  } catch {
    // свёрнутое окно не рисует кадры: показать вкладку и снять ещё раз
    await c.send('Page.bringToFront', {}, t.sessionId).catch(() => undefined)
    res = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, t.sessionId, 8000)
  }
  let img = nativeImage.createFromBuffer(Buffer.from(str(res.data), 'base64'))
  if (img.isEmpty()) return { text: 'Снимок страницы не получился.' }
  // пиксель снимка = CSS-пиксель страницы; широкое окно ужимается до 1280, чтобы не тратить токены
  const width = Math.min(cssW, 1280)
  const scale = width / cssW
  img = img.resize({ width, height: Math.round(cssH * scale), quality: 'good' })
  t.shotScale = scale
  const size = img.getSize()
  return {
    text: `Снимок страницы ${size.width}×${size.height}${scale < 1 ? ` (уменьшен в ${(1 / scale).toFixed(2)} раза)` : ''}. Клик по точке снимка: action click с x и y.`,
    shot: { data: img.toJPEG(80), mime: 'image/jpeg', width: size.width, height: size.height }
  }
}

async function dialogAction(c: Cdp, t: Tab, args: Json, signal?: AbortSignal): Promise<string> {
  if (!t.dialog) return 'Окна alert/confirm/prompt на странице нет.'
  const accept = args.accept !== false
  const text = str(args.text)
  const was = t.dialog
  await c.send('Page.handleJavaScriptDialog', text ? { accept, promptText: text } : { accept }, t.sessionId)
  t.dialog = null
  return afterAction(c, { url: '', print: '' }, `Окно «${was.message.slice(0, 100)}»: ${accept ? 'ОК' : 'Отмена'}.`, signal)
}

async function run(args: Json, signal?: AbortSignal): Promise<BrowserResult> {
  const action = str(args.action)
  if (!(BROWSER_ACTIONS as readonly string[]).includes(action)) return { text: `action: ${BROWSER_ACTIONS.join(', ')}.` }
  if (action === 'open') return { text: await openAction(args, signal) }
  const c = await connection()
  if (action === 'tabs') return { text: await tabsAction(c) }
  if (action === 'switch') return { text: await switchAction(c, args) }
  if (action === 'close') return { text: await closeAction(c, args) }
  const t = await currentTab(c)
  if (action === 'dialog') return { text: await dialogAction(c, t, args, signal) }
  if (t.dialog) return { text: dialogNote(t) }
  switch (action) {
    case 'read':
      return { text: await snapshot(c, t, { filter: str(args.filter), offset: num(args.offset), withText: !str(args.filter) && !num(args.offset) }) }
    case 'text':
      return { text: await textAction(c, t, args) }
    case 'click':
      return { text: await clickAction(c, t, args, signal) }
    case 'type':
      return { text: await typeAction(c, t, args, signal) }
    case 'select':
      return { text: await selectAction(c, t, args, signal) }
    case 'key':
      return { text: await keyAction(c, t, args, signal) }
    case 'hover':
      return { text: await hoverAction(c, t, args, signal) }
    case 'drag':
      return { text: await dragAction(c, t, args, signal) }
    case 'scroll':
      return { text: await scrollAction(c, t, args, signal) }
    case 'back':
    case 'forward':
    case 'reload':
      return { text: await historyAction(c, t, action, signal) }
    case 'screenshot':
      return screenshotAction(c, t)
    default:
      return { text: `action: ${BROWSER_ACTIONS.join(', ')}.` }
  }
}

/** Действие инструмента browser. Вызовы идут по очереди: два действия на одной странице не перемешиваются. */
export function browserAction(args: Json, signal?: AbortSignal): Promise<BrowserResult> {
  const next = queue.then(async () => {
    try {
      return await run(args, signal)
    } catch (err) {
      return { text: `Браузер: ${errText(err)}. Действие НЕ выполнено.` }
    }
  })
  queue = next.catch(() => undefined)
  return next
}

/** Сайт текущей вкладки: подпись внешнего текста в чате. */
export function browserHost(): string {
  try {
    return tab?.url ? new URL(tab.url).hostname : ''
  } catch {
    return ''
  }
}

/** Выход из Deepe: закрыть браузер Дипи (у него свой профиль, другие окна пользователя не затронуты). */
export async function closeBrowser(): Promise<void> {
  const c = cdp
  cdp = null
  tab = null
  if (!c || c.closed) return
  await c.send('Browser.close', {}, undefined, 3000).catch(() => undefined)
  c.close()
  const child = proc
  if (child && child.exitCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill()
        resolve()
      }, 3000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}
