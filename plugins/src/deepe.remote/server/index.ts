/**
 * Worker «deepe-remote» (docs/REMOTE_PLAN.md, разделы 4, 7.9, 12).
 * /api/health отвечает сам Worker, остальное /api/* уходит в единственный объект Hub,
 * прочие адреса отдают файлы оболочки сайта. Все ответы получают заголовки защиты.
 */
import { ASSETS, type Asset } from 'deepe-remote:assets'
import { PROTOCOL_VERSION, type HealthResponse } from '../shared/protocol.ts'
import type { Env } from './env.ts'

export { Hub } from './hub.ts'

const SECURITY: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
}

/** 'unsafe-inline' для стилей нужен панели: она ставит стили элементам. */
const SHELL_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self'; frame-src 'self'; worker-src 'self'"

/**
 * Загрузчик HTML-окна плагина (web/src/frame.ts): фрейм с sandbox, своё происхождение. Скрипты только
 * загрузчика и blob: из файлов окна, без сети, фреймов и форм (docs/REMOTE_PLAN.md, раздел 8.4).
 */
const FRAME_PAGE = '/plugin-frame.html'
const FRAME_CSP =
  "default-src 'none'; script-src 'self' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; " +
  "media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

const decoded = new Map<string, Uint8Array<ArrayBuffer>>()

function bodyOf(path: string, file: Asset): Uint8Array<ArrayBuffer> {
  let bytes = decoded.get(path)
  if (!bytes) {
    const binary = atob(file.body)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    decoded.set(path, bytes)
  }
  return bytes
}

function health(env: Env): Response {
  const body: HealthResponse = { ok: true, version: env.DEEPE_REMOTE_VERSION || 'dev', protocol: PROTOCOL_VERSION }
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  })
}

function asset(request: Request, url: URL): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Метод не поддерживается', { status: 405 })
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  const file = Object.hasOwn(ASSETS, path) ? ASSETS[path] : undefined
  if (!file) return new Response('Не найдено', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  const headers = new Headers({ 'Content-Type': file.type, 'Cache-Control': 'no-cache', ETag: file.etag })
  if (file.type.startsWith('text/html')) headers.set('Content-Security-Policy', path === FRAME_PAGE ? FRAME_CSP : SHELL_CSP)
  if (request.headers.get('If-None-Match') === file.etag) return new Response(null, { status: 304, headers })
  return new Response(request.method === 'HEAD' ? null : bodyOf(path, file), { headers })
}

function secure(response: Response): Response {
  const out = new Response(response.body, response)
  for (const [name, value] of Object.entries(SECURITY)) out.headers.set(name, value)
  return out
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api/health') return secure(health(env))
    if (url.pathname.startsWith('/api/')) {
      const response = await env.HUB.get(env.HUB.idFromName('hub')).fetch(request)
      // ответ 101 несёт сокет: его заголовки не меняются
      return response.status === 101 ? response : secure(response)
    }
    return secure(asset(request, url))
  }
} satisfies ExportedHandler<Env>
