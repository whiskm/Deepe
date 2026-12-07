/**
 * Панель Deepe на телефоне (docs/REMOTE_PLAN.md, разделы 8.1, 8.2 и 8.3).
 *
 * Файлы панели приходят с ПК по каналу и лежат в Cache Storage под /pc/<версия>/. В panel/index.html
 * перед модулем панели вставляется мост ../web-bridge/bridge.js. Service worker (web/src/sw.ts)
 * отдаёт эти файлы фрейму панели. Мост берёт оболочку window.parent.deepeShell: её методы здесь.
 */
import type { JsonValue } from '../../shared/protocol.ts'
import type { RemoteDownloadRef, WebShell } from '../../../../sdk'
import { pluginFrameUrl } from './frames.ts'
import type { Rpc } from './rpc.ts'

/** Кэш файлов панели одной версии; имя содержит версию, старые кэши удаляются. */
export const PANEL_CACHE = 'deepe-panel-'
const ENTRY = 'panel/index.html'
const BRIDGE = '<script src="../web-bridge/bridge.js"></script>'
/** Признак, что версия скачана целиком. */
const COMPLETE = '.complete'
const PARALLEL = 4

/** То же, что у оболочки (server/index.ts): 'unsafe-inline' для стилей нужен панели. */
const PANEL_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self'; frame-src 'self'; worker-src 'self'"

export interface PanelHooks {
  /** длинная операция: текст в строке состояния или null, когда закончилась */
  busy(text: string | null): void
  /** короткое сообщение внизу экрана; action: кнопка с действием */
  notice(text: string, action?: { label: string; run(): void }): void
}

function panelUrl(version: string, path: string): string {
  return `${location.origin}/pc/${version}/${path}`
}

/** Путь файла панели от ПК: только обычные имена, без «..» и пустых частей. */
function safePath(path: string): boolean {
  return /^[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/.test(path) && !path.split('/').some((p) => p === '..' || p === '.')
}

/** Мост перед модулем панели: window.deepe готов до её запуска. */
export function injectBridge(html: string): string {
  const at = html.search(/<script\s+type="module"/i)
  if (at >= 0) return html.slice(0, at) + BRIDGE + '\n    ' + html.slice(at)
  const head = html.search(/<\/head>/i)
  return head >= 0 ? html.slice(0, head) + BRIDGE + html.slice(head) : BRIDGE + html
}

async function pool<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) await run(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/** Выбрать файлы на телефоне. Отмена: пустой список. */
function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (accept) input.accept = accept
    input.multiple = multiple
    input.hidden = true
    document.body.append(input)
    let settled = false
    const finish = (files: File[]): void => {
      if (settled) return
      settled = true
      input.remove()
      window.removeEventListener('focus', onFocus)
      resolve(files)
    }
    // браузеры без события cancel: окно выбора закрылось, а change так и не пришёл
    const onFocus = (): void => void setTimeout(() => finish([...(input.files ?? [])]), 1500)
    input.addEventListener('change', () => finish([...(input.files ?? [])]))
    input.addEventListener('cancel', () => finish([]))
    window.addEventListener('focus', onFocus)
    input.click()
  })
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function percent(done: number, total: number): string {
  return total > 0 ? `${Math.floor((done / total) * 100)}%` : ''
}

export class Panel {
  private readonly rpc: Rpc
  private readonly stage: HTMLElement
  private readonly hooks: PanelHooks
  private frame: HTMLIFrameElement | null = null
  private version = ''
  private opening: Promise<void> | null = null
  readonly shell: WebShell

  constructor(rpc: Rpc, stage: HTMLElement, hooks: PanelHooks) {
    this.rpc = rpc
    this.stage = stage
    this.hooks = hooks
    this.shell = this.makeShell()
  }

  get iframe(): HTMLIFrameElement | null {
    return this.frame
  }

  get shown(): boolean {
    return this.frame !== null && !this.stage.hidden
  }

  /** Канал с ПК открылся: свежие файлы панели и новая загрузка фрейма (события без связи пропущены). */
  open(): Promise<void> {
    this.opening ??= this.load().finally(() => {
      this.opening = null
    })
    return this.opening
  }

  hide(): void {
    this.stage.hidden = true
  }

  /** «Выйти» или отключение: фрейм снят, подписки забыты. */
  destroy(): void {
    this.frame?.remove()
    this.frame = null
    this.version = ''
    this.stage.hidden = true
    this.rpc.clearListeners()
  }

  private async load(): Promise<void> {
    this.hooks.busy('Получаю список файлов панели…')
    try {
      const bundle = await this.rpc.bundle()
      if (!/^[0-9a-f]{1,64}$/.test(bundle.version) || !bundle.files.includes(ENTRY)) throw new Error('ПК прислал неверный список файлов панели')
      await this.install(bundle.version, bundle.files.filter(safePath))
      await navigator.serviceWorker.ready
      this.show(bundle.version)
    } finally {
      this.hooks.busy(null)
    }
  }

  private async install(version: string, files: string[]): Promise<void> {
    const name = PANEL_CACHE + version
    const cache = await caches.open(name)
    if (!(await cache.match(panelUrl(version, COMPLETE)))) {
      let done = 0
      await pool(files, PARALLEL, async (path) => {
        const file = await this.rpc.file({ type: 'bundleFile', path })
        const headers = new Headers({ 'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff' })
        let body: Blob = file.blob
        if (path === ENTRY) {
          body = new Blob([injectBridge(await file.blob.text())], { type: file.mime })
          headers.set('Content-Security-Policy', PANEL_CSP)
        }
        await cache.put(panelUrl(version, path), new Response(body, { headers }))
        this.hooks.busy(`Загружаю панель с ПК: ${++done} из ${files.length}`)
      })
      await cache.put(panelUrl(version, COMPLETE), new Response('ok'))
    }
    for (const key of await caches.keys()) {
      if (key.startsWith(PANEL_CACHE) && key !== name) await caches.delete(key)
    }
  }

  private show(version: string): void {
    // подписки старой панели не нужны: новая загрузка подпишется заново
    this.rpc.clearListeners()
    const src = `/pc/${version}/${ENTRY}`
    if (!this.frame) {
      this.frame = document.createElement('iframe')
      this.frame.id = 'panel'
      this.frame.title = 'Deepe'
      this.frame.allow = 'clipboard-write'
      this.stage.append(this.frame)
      this.frame.src = src
    } else if (this.version !== version) {
      this.frame.src = src
    } else {
      this.frame.contentWindow?.location.reload()
    }
    this.version = version
    this.stage.hidden = false
  }

  // ─── оболочка для моста панели ─────────────────────────────────────────────

  private makeShell(): WebShell {
    const rpc = this.rpc
    const hooks = this.hooks
    const uploadAll = async (files: File[], attach: boolean): Promise<string[]> => {
      const paths: string[] = []
      try {
        for (const [i, file] of files.entries()) {
          const label = files.length > 1 ? `Отправляю файл ${i + 1} из ${files.length}` : `Отправляю ${file.name}`
          hooks.busy(label)
          paths.push(await rpc.upload(file, attach, (sent, total) => hooks.busy(`${label}: ${percent(sent, total)}`)))
        }
      } finally {
        hooks.busy(null)
      }
      return paths
    }
    const shell: WebShell = {
      via: 'deepe.remote',
      invoke: (channel, ...args) => rpc.call(channel, args),
      send: (channel, ...args) => rpc.send(channel, args),
      on: (channel, listener) => rpc.on(channel, (...args: JsonValue[]) => listener(...args)),
      upload: async ({ accept, multiple }) => {
        const files = await pickFiles(accept, multiple)
        return files.length > 0 ? uploadAll(files, false) : []
      },
      attach: async () => {
        const files = await pickFiles('', true)
        if (files.length === 0) return
        try {
          await uploadAll(files, true)
        } catch (err) {
          hooks.notice(err instanceof Error ? err.message : String(err))
          throw err
        }
      },
      download: async (ref: RemoteDownloadRef) => {
        hooks.busy('Скачиваю файл с ПК…')
        try {
          const file = await rpc.file({ type: 'fileGet', ref }, (done, total) => hooks.busy(`Скачиваю файл с ПК: ${percent(done, total)}`))
          saveBlob(file.blob, file.name)
          // Safari может не начать скачивание без нажатия: кнопка повторяет его по касанию
          hooks.notice(`Файл получен: ${file.name}`, { label: 'Сохранить', run: () => saveBlob(file.blob, file.name) })
        } catch (err) {
          hooks.notice(`Файл не скачался: ${err instanceof Error ? err.message : String(err)}`)
          throw err
        } finally {
          hooks.busy(null)
        }
      },
      openExternal: (url) => {
        let parsed: URL
        try {
          parsed = new URL(url)
        } catch {
          return
        }
        if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return
        window.open(parsed.href, '_blank', 'noopener,noreferrer')
      },
      pluginUrl: (pluginId, path) => pluginFrameUrl(pluginId, path)
    }
    return Object.freeze(shell)
  }
}
