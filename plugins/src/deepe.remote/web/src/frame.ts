/**
 * Загрузчик HTML-окна плагина на телефоне (docs/REMOTE_PLAN.md, раздел 8.4): /plugin-frame.js.
 *
 * Работает во фрейме панели с sandbox без allow-same-origin, у фрейма своё непрозрачное
 * происхождение. Файлы окна приходят от оболочки сайта (web/src/frames.ts) сообщениями. Скрипты,
 * стили и картинки окна становятся адресами blob: этого фрейма, затем HTML окна пишется
 * в документ через document.write. CSP загрузчика (server/index.ts) не пускает фрейм в сеть.
 * Файлы, которые окно запросит само уже после загрузки (fetch), на телефоне недоступны.
 */
import type { FrameAnswer } from './frames.ts'

interface Loaded {
  type: string
  data: ArrayBuffer
}

const BASE = 'https://plugin.invalid/'
let seq = 0
const waiting = new Map<number, { resolve(file: Loaded): void; reject(err: Error): void }>()

function isAnswer(value: unknown): value is FrameAnswer {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (v['deepeFrame'] !== 'file' || typeof v['id'] !== 'number') return false
  return v['ok'] === true ? typeof v['type'] === 'string' && v['data'] instanceof ArrayBuffer : typeof v['error'] === 'string'
}

function onMessage(event: MessageEvent<unknown>): void {
  if (event.source !== window.top || !isAnswer(event.data)) return
  const answer = event.data
  const wait = waiting.get(answer.id)
  if (!wait) return
  waiting.delete(answer.id)
  if (answer.ok) wait.resolve({ type: answer.type, data: answer.data })
  else wait.reject(new Error(answer.error))
}

function get(path: string): Promise<Loaded> {
  const id = ++seq
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    window.top?.postMessage({ deepeFrame: 'get', id, path }, '*')
  })
}

/** Путь файла внутри плагина: относительно файла base, «/» в начале значит корень плагина. Чужой адрес: null. */
function resolvePath(base: string, ref: string): string | null {
  const value = ref.trim()
  if (!value || value.startsWith('#') || value.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(value)) return null
  try {
    const url = new URL(value, BASE + base.split('/').map(encodeURIComponent).join('/'))
    if (url.origin + '/' !== BASE) return null
    return decodeURIComponent(url.pathname.slice(1))
  } catch {
    return null
  }
}

/** Файл плагина как адрес blob: этого фрейма; одинаковые пути запрашиваются один раз. */
const blobs = new Map<string, Promise<string>>()

function blobUrl(path: string, type?: string): Promise<string> {
  let url = blobs.get(path)
  if (!url) {
    url = get(path).then((file) => URL.createObjectURL(new Blob([file.data], { type: type ?? file.type })))
    blobs.set(path, url)
  }
  return url
}

/** CSS: адреса url() внутри файла становятся blob:, @import не поддерживается. */
async function inlineCss(css: string, base: string): Promise<string> {
  const refs = [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)]
  const urls = await Promise.all(
    refs.map(async (m) => {
      const path = resolvePath(base, m[2])
      return path ? blobUrl(path).catch(() => null) : null
    })
  )
  let i = 0
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole) => {
    const url = urls[i++]
    return url === null || url === undefined ? whole : `url("${url}")`
  })
}

async function rewrite(doc: Document, base: string): Promise<void> {
  const jobs: Promise<void>[] = []
  for (const meta of doc.querySelectorAll('meta[http-equiv], base')) meta.remove()
  for (const script of doc.querySelectorAll('script[src]')) {
    const path = resolvePath(base, script.getAttribute('src') ?? '')
    if (!path) continue
    script.removeAttribute('integrity')
    jobs.push(blobUrl(path, 'text/javascript').then((url) => script.setAttribute('src', url)))
  }
  for (const link of doc.querySelectorAll('link[href]')) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/)
    const path = resolvePath(base, link.getAttribute('href') ?? '')
    if (!rel.includes('stylesheet') || !path) {
      if (path) link.remove()
      continue
    }
    jobs.push(
      get(path)
        .then((file) => inlineCss(new TextDecoder().decode(file.data), path))
        .then((css) => {
          const style = doc.createElement('style')
          style.textContent = css
          link.replaceWith(style)
        })
    )
  }
  for (const style of doc.querySelectorAll('style')) {
    const text = style.textContent ?? ''
    if (text.includes('url(')) jobs.push(inlineCss(text, base).then((css) => void (style.textContent = css)))
  }
  for (const el of doc.querySelectorAll('img[src], source[src], audio[src], video[src], input[type="image"][src], track[src]')) {
    const path = resolvePath(base, el.getAttribute('src') ?? '')
    if (!path) continue
    el.removeAttribute('srcset')
    jobs.push(blobUrl(path).then((url) => el.setAttribute('src', url), () => undefined))
  }
  await Promise.all(jobs)
}

function fail(message: string): void {
  window.removeEventListener('message', onMessage)
  document.body.textContent = ''
  const p = document.createElement('p')
  p.style.cssText = 'font: 13px system-ui, sans-serif; color: #f87171; margin: 8px;'
  p.textContent = `Окно плагина не загрузилось: ${message}`
  document.body.append(p)
}

async function start(): Promise<void> {
  const hash = location.hash.slice(1)
  const slash = hash.indexOf('/')
  if (slash < 0) return fail('нет пути окна')
  const path = hash
    .slice(slash + 1)
    .split('/')
    .map((part) => decodeURIComponent(part))
    .join('/')
  const page = await get(path)
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(page.data), 'text/html')
  await rewrite(doc, path)
  window.removeEventListener('message', onMessage)
  document.open()
  document.write('<!doctype html>' + doc.documentElement.outerHTML)
  document.close()
}

window.addEventListener('message', onMessage)
start().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)))
