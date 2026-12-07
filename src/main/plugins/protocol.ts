/**
 * Протокол `deepe-plugin://<id>/<путь>`: файлы плагина для HTML-окон, скинов и песочницы.
 *
 * Отдаёт только файлы из папки включённого плагина, служебные скрипты `/__deepe__/…` и страницу
 * песочницы. Каждый ответ несёт Content-Security-Policy: скрипты только из папки плагина, без eval,
 * без фреймов и форм. Запросы в интернет разрешены официальным плагинам и плагинам с разрешением
 * network; остальным их режет CSP и фильтр webRequest сессии.
 */
import { protocol, session, type Session } from 'electron'
import { promises as fs } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { registry, type PluginInstance } from './registry'
import { RUNNER_JS, START_JS, VIEW_CSS, VIEW_JS, runnerHtml } from './runtime'

export const PLUGIN_SCHEME = 'deepe-plugin'

/** Вызывается до app.whenReady (вместе с регистрацией схемы deepe). */
export const PLUGIN_SCHEME_PRIVILEGES = {
  scheme: PLUGIN_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
} as const

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav'
}

/** Плагин по хосту адреса: стандартная схема приводит хост к нижнему регистру. */
export function pluginByHost(host: string): PluginInstance | undefined {
  const key = host.toLowerCase()
  for (const p of registry.plugins.values()) if (p.manifest.id.toLowerCase() === key) return p
  return undefined
}

export function pluginUrl(id: string, path: string): string {
  const clean = path.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
  return `${PLUGIN_SCHEME}://${id.toLowerCase()}/${clean}`
}

export function mayUseNetwork(p: PluginInstance): boolean {
  return p.trust === 'official' || p.granted.has('network')
}

function csp(p: PluginInstance): string {
  const self = `'self' ${PLUGIN_SCHEME}://${p.manifest.id.toLowerCase()}`
  const net = mayUseNetwork(p) ? ' https: wss:' : ''
  return [
    `default-src ${self}`,
    `script-src ${self}`,
    `style-src ${self} 'unsafe-inline'`,
    `img-src ${self} data: blob:${net}`,
    `font-src ${self} data:`,
    `media-src ${self} data: blob:${net}`,
    `connect-src ${self}${net}`,
    `worker-src ${self} blob:`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
}

function respond(p: PluginInstance, body: string | Buffer, type: string, status = 200): Response {
  return new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    status,
    headers: {
      'content-type': type,
      'content-security-policy': csp(p),
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
      'cache-control': 'no-cache'
    }
  })
}

const notFound = (): Response => new Response('not found', { status: 404 })

async function handle(request: Request): Promise<Response> {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return notFound()
  }
  const p = pluginByHost(url.hostname)
  if (!p || !p.enabled || !p.dir) return notFound()
  let relative: string
  try {
    relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
  } catch {
    return notFound()
  }
  if (relative.startsWith('__deepe__/')) {
    switch (relative) {
      case '__deepe__/runner.html':
        return p.trust === 'local' ? respond(p, runnerHtml(p.manifest.main ?? 'index.js'), MIME['.html']) : notFound()
      case '__deepe__/runner.js':
        return respond(p, RUNNER_JS, MIME['.js'])
      case '__deepe__/start.js':
        return respond(p, START_JS, MIME['.js'])
      case '__deepe__/view.js':
        return respond(p, VIEW_JS, MIME['.js'])
      case '__deepe__/view.css':
        return respond(p, VIEW_CSS, MIME['.css'])
      default:
        return notFound()
    }
  }
  const file = await pluginFile(p, relative)
  return file ? respond(p, file.body, file.type) : notFound()
}

export interface PluginFile {
  type: string
  body: Buffer
}

/**
 * Файл из папки плагина по пути внутри неё: без `..`, скрытых файлов и неизвестных типов.
 * Для телефона (`host.remote.pluginFile`) отдаются и общие файлы окон `__deepe__/view.js` и `view.css`.
 */
export async function pluginFile(p: PluginInstance, relative: string, maxBytes = 64 * 1024 * 1024): Promise<PluginFile | null> {
  if (!p.dir) return null
  if (relative === '__deepe__/view.js') return { type: MIME['.js'], body: Buffer.from(VIEW_JS) }
  if (relative === '__deepe__/view.css') return { type: MIME['.css'], body: Buffer.from(VIEW_CSS) }
  if (!relative || relative.split('/').some(part => part === '..' || part.startsWith('.'))) return null
  const root = normalize(p.dir + sep)
  const file = normalize(join(root, relative))
  if (!file.startsWith(root)) return null
  const type = MIME[extname(file).toLowerCase()]
  if (!type) return null
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > maxBytes) return null
    return { type, body: await fs.readFile(file) }
  } catch {
    return null
  }
}

const served = new WeakSet<Session>()

/** Подключить протокол к сессии: по умолчанию (окна Deepe) и к сессиям песочниц. */
export function servePluginFiles(target: Session = session.defaultSession): void {
  if (served.has(target)) return
  served.add(target)
  if (target === session.defaultSession) protocol.handle(PLUGIN_SCHEME, handle)
  else target.protocol.handle(PLUGIN_SCHEME, handle)
}

/** Адрес запроса из окна плагина: сетевой и плагину сеть не разрешена. */
function blockedRequest(url: string, initiator: string): boolean {
  if (!/^(https?|wss?):/i.test(url)) return false
  const match = /^deepe-plugin:\/\/([^/]+)/i.exec(initiator)
  if (!match) return false
  const p = pluginByHost(match[1])
  return !p || !mayUseNetwork(p)
}

/**
 * Окна Deepe показывают HTML-окна плагинов во фреймах: их запросы в интернет режутся,
 * если плагину сеть не разрешена (CSP делает то же, это второй рубеж).
 */
export function guardViewNetwork(): void {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => {
    let frameUrl = ''
    try {
      // фрейм может быть уже уничтожен: тогда Electron бросает при обращении к нему
      frameUrl = details.frame?.url ?? ''
    } catch {
      frameUrl = ''
    }
    callback({ cancel: blockedRequest(details.url, frameUrl || details.referrer || '') })
  })
}
