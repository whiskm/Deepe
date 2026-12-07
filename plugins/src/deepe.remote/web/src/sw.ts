/**
 * Service worker сайта (docs/REMOTE_PLAN.md, разделы 8.1 и 8.5): /sw.js.
 *
 * /pc/<версия>/…: файлы панели из Cache Storage, их туда кладёт оболочка (web/src/panel.ts).
 * Файлы оболочки: сначала сеть, без сети копия из кэша, чтобы сайт открылся и показал «Нет связи».
 * /api/* и ответы ПК не кэшируются. Имена кэшей содержат версию, старые удаляются.
 */
// модуль: своё объявление self не спорит с глобальным из lib WebWorker
export {}
declare const self: ServiceWorkerGlobalScope
/** хэш файлов оболочки и их список: подставляет сборка (build.mjs) */
declare const SHELL_VERSION: string
declare const SHELL_FILES: string[]

const SHELL_CACHE = 'deepe-shell-' + SHELL_VERSION
const PANEL_CACHE = 'deepe-panel-'
const PANEL_PATH = /^\/pc\/([0-9a-f]{1,64})\/(.+)$/

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('deepe-shell-') && key !== SHELL_CACHE) await caches.delete(key)
      }
      await self.clients.claim()
    })()
  )
})

async function panelFile(version: string, url: URL): Promise<Response> {
  const cache = await caches.open(PANEL_CACHE + version)
  const hit = await cache.match(url.origin + url.pathname)
  return hit ?? new Response('Файл панели не загружен с ПК', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}

async function shellFile(request: Request, url: URL): Promise<Response> {
  const key = url.pathname === '/' ? '/index.html' : url.pathname
  const keep = SHELL_FILES.includes(key)
  try {
    const response = await fetch(request)
    if (keep && response.ok) {
      const copy = response.clone()
      void caches.open(SHELL_CACHE).then((cache) => cache.put(key, copy))
    }
    return response
  } catch (err) {
    const cached = keep ? await caches.match(key, { cacheName: SHELL_CACHE }) : undefined
    if (cached) return cached
    throw err
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || request.method !== 'GET' || url.pathname.startsWith('/api/')) return
  const panel = PANEL_PATH.exec(url.pathname)
  if (panel) {
    event.respondWith(panelFile(panel[1], url))
    return
  }
  event.respondWith(shellFile(request, url))
})
