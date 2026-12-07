/**
 * HTML-окна плагинов на телефоне (docs/REMOTE_PLAN.md, раздел 8.4), сторона оболочки.
 *
 * Панель создаёт фрейм окна с sandbox без allow-same-origin. Такой фрейм service worker не
 * обслуживает, поэтому его адрес /plugin-frame.html это загрузчик с сервера. Загрузчик
 * (web/src/frame.ts) просит у оболочки файлы окна сообщением { deepeFrame: 'get' }, оболочка
 * получает их у ПК (pluginFile) и отвечает. Плагин оболочка берёт из атрибута src фрейма, который
 * поставила панель: код окна не может попросить файлы чужого плагина.
 */
import { LIMITS } from '../../shared/protocol.ts'
import type { Rpc } from './rpc.ts'

export const FRAME_PAGE = '/plugin-frame.html'

/** Адрес окна плагина на сайте: загрузчик, id плагина и путь в адресе после «#». */
export function pluginFrameUrl(pluginId: string, path: string): string {
  return `${FRAME_PAGE}#${encodeURIComponent(pluginId)}/${path.split('/').map(encodeURIComponent).join('/')}`
}

interface GetMessage {
  deepeFrame: 'get'
  id: number
  path: string
}

export type FrameAnswer =
  | { deepeFrame: 'file'; id: number; ok: true; type: string; data: ArrayBuffer }
  | { deepeFrame: 'file'; id: number; ok: false; error: string }

function isGet(value: unknown): value is GetMessage {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    v['deepeFrame'] === 'get' &&
    Number.isSafeInteger(v['id']) &&
    typeof v['path'] === 'string' &&
    v['path'].length > 0 &&
    v['path'].length <= LIMITS.path
  )
}

/** Фрейм окна плагина внутри панели, чьё окно прислало сообщение, и id его плагина. */
function frameOf(panel: HTMLIFrameElement | null, source: MessageEventSource): { win: Window; pluginId: string } | null {
  const doc = panel?.contentDocument
  if (!doc) return null
  for (const frame of doc.querySelectorAll('iframe')) {
    const win = frame.contentWindow
    if (!win || win !== source) continue
    const sandbox = frame.getAttribute('sandbox')
    if (sandbox === null || sandbox.split(/\s+/).includes('allow-same-origin')) return null
    const src = frame.getAttribute('src') ?? ''
    if (!src.startsWith(FRAME_PAGE + '#')) return null
    try {
      const pluginId = decodeURIComponent(src.slice(FRAME_PAGE.length + 1).split('/')[0])
      return pluginId ? { win, pluginId } : null
    } catch {
      return null
    }
  }
  return null
}

/** Отвечать загрузчикам окон плагинов файлами с ПК. */
export function servePluginFrames(panel: () => HTMLIFrameElement | null, rpc: Pick<Rpc, 'file'>): void {
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    const data = event.data
    if (!isGet(data) || !event.source) return
    const target = frameOf(panel(), event.source)
    if (!target) return
    const { win, pluginId } = target
    rpc
      .file({ type: 'pluginFile', pluginId, path: data.path.replace(/^\/+/, '') })
      .then(async (file) => {
        const buffer = await file.blob.arrayBuffer()
        const answer: FrameAnswer = { deepeFrame: 'file', id: data.id, ok: true, type: file.mime, data: buffer }
        win.postMessage(answer, '*', [buffer])
      })
      .catch((err: unknown) => {
        const answer: FrameAnswer = { deepeFrame: 'file', id: data.id, ok: false, error: err instanceof Error ? err.message : String(err) }
        win.postMessage(answer, '*')
      })
  })
}
