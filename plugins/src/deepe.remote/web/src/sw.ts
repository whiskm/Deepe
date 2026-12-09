/**
 * Service worker сайта (docs/REMOTE_PLAN.md, разделы 8.1, 8.5 и 10): /sw.js.
 *
 * /pc/<версия>/…: файлы панели из Cache Storage, их туда кладёт оболочка (web/src/panel.ts).
 * Файлы оболочки: сначала сеть, без сети копия из кэша, чтобы сайт открылся и показал «Нет связи».
 * /api/* и ответы ПК не кэшируются. Имена кэшей содержат версию, старые удаляются.
 * Уведомления: браузер расшифровывает сообщение ПК сам, здесь оно показывается. Нажатие открывает чат.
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

// ─── уведомления ─────────────────────────────────────────────────────────────

interface Note {
  title: string
  body: string
  tag: string
  chat: string
}

function field(value: Record<string, unknown>, key: string, max: number): string {
  const v = value[key]
  return typeof v === 'string' ? v.slice(0, max) : ''
}

/** Текст от ПК (pc/push.ts). Испорченное сообщение всё равно показывается: userVisibleOnly требует уведомления. */
function readNote(data: PushMessageData | null): Note {
  let value: unknown = null
  try {
    value = data?.json()
  } catch {
    value = null
  }
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  return {
    title: field(record, 'title', 60) || 'Deepe',
    body: field(record, 'body', 300) || 'Дипи ответила',
    tag: field(record, 'tag', 80) || 'deepe',
    chat: field(record, 'chat', 64)
  }
}

self.addEventListener('push', (event) => {
  const note = readNote(event.data)
  // tag по id чата: новое уведомление этого чата заменяет старое
  event.waitUntil(self.registration.showNotification(note.title, { body: note.body, tag: note.tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { chat: note.chat } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data: unknown = event.notification.data
  const chat = data && typeof data === 'object' && 'chat' in data && typeof data.chat === 'string' ? data.chat : ''
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
      if (open) {
        await open.focus()
        if (chat) open.postMessage({ deepeChat: chat })
        return
      }
      await self.clients.openWindow(chat ? `/?chat=${encodeURIComponent(chat)}` : '/')
    })()
  )
})
