/**
 * Мост панели на телефоне: строит `window.deepe` внутри фрейма сайта удалённого подключения.
 *
 * Сборка: out/renderer/web-bridge/bridge.js, обычный скрипт (не модуль). Сайт вставляет его в
 * panel/index.html перед модулем панели, поэтому `window.deepe` готов до запуска панели.
 * Вызовы уходят оболочке сайта (`window.parent.deepeShell`, src/shared/web-shell.ts). То, что
 * телефон делает сам (ссылки, буфер обмена, вид панели, выбор и скачивание файлов), мост делает здесь.
 * Каналы, запрещённые телефону, на ПК не отправляются.
 */
import { createDeepeApi, type ApiTransport } from '../../shared/api-client'
import type { RemoteDownloadRef } from '../../shared/api'
import { PHONE_DENIED, PHONE_RULES } from '../../shared/phoneRules'
import type { PluginUiView } from '../../shared/plugins'
import type { WebShell } from '../../shared/web-shell'

type Listener = (...args: unknown[]) => void

/** Каналы, где ПК отвечает файлом для скачивания (`download`): телефон скачивает его сразу. */
const DOWNLOADS = new Set(['chat:saveFile', 'chat:showFile', 'chat:export', 'settings:export', 'settings:exportAll', 'stats:export'])
/** Каналы, где на ПК открылось бы окно выбора файла: на телефоне файл выбирается и выгружается здесь. */
const UPLOADS: Readonly<Record<string, string>> = {
  'settings:import': '.json,application/json',
  'settings:importAll': '.json,application/json',
  'plugins:installFile': '.zip,application/zip'
}
const PLUGIN_PREFIX = 'deepe-plugin://'

function isDownload(value: unknown): value is RemoteDownloadRef {
  if (!value || typeof value !== 'object') return false
  const ref = value as Record<string, unknown>
  return (ref['kind'] === 'out' && typeof ref['id'] === 'string') || (ref['kind'] === 'download' && typeof ref['token'] === 'string')
}

/** HTML-окна плагинов на сайте: адреса сайта вместо deepe-plugin://, без окон плагина-посредника. */
function phoneViews(shell: WebShell, ui: PluginUiView): PluginUiView {
  const views = ui.views
    .filter((v) => v.pluginId !== shell.via && v.slot !== 'window' && v.url.startsWith(PLUGIN_PREFIX))
    .map((v) => {
      const rest = v.url.slice(PLUGIN_PREFIX.length)
      const path = rest.slice(rest.indexOf('/') + 1).split('/').map(decodeURIComponent).join('/')
      return { ...v, url: shell.pluginUrl(v.pluginId, path) }
    })
  return { ...ui, views }
}

function phoneTransport(shell: WebShell): ApiTransport {
  const local = new Map<string, Set<Listener>>()
  const emit = (channel: string, ...args: unknown[]): void => {
    for (const listener of local.get(channel) ?? []) listener(...args)
  }
  const upload = async (channel: string, accept: string): Promise<unknown> => {
    const [path] = await shell.upload({ accept, multiple: false })
    if (path) return shell.invoke(channel, path)
    return channel === 'plugins:installFile' ? { ok: true, canceled: true, view: await shell.invoke('plugins:list') } : { ok: false, canceled: true }
  }
  return {
    invoke: async (channel, ...args) => {
      if (PHONE_RULES[channel] === 'deny') throw new Error(PHONE_DENIED)
      const accept = UPLOADS[channel]
      if (accept) return upload(channel, accept)
      const result = await shell.invoke(channel, ...args)
      if (channel === 'plugins:ui' && result && typeof result === 'object') return phoneViews(shell, result as PluginUiView)
      const download = result && typeof result === 'object' ? (result as { download?: unknown }).download : undefined
      if (DOWNLOADS.has(channel) && isDownload(download)) {
        void shell.download(download).catch((err: unknown) => console.error('[bridge] download failed', err))
      }
      return result
    },
    send: (channel, ...args) => {
      switch (channel) {
        case 'shell:openExternal':
          shell.openExternal(String(args[0] ?? ''))
          return
        case 'clipboard:write':
          void navigator.clipboard?.writeText(String(args[0] ?? '')).catch(() => undefined)
          return
        case 'panel:open':
          emit('panel:view', args[0] ?? 'chat')
          return
        case 'panel:settings':
          emit('panel:view', 'settings')
          emit('panel:section', String(args[0] ?? ''))
          return
        case 'chat:pickFiles':
          void shell.attach().catch((err: unknown) => console.error('[bridge] attach failed', err))
          return
      }
      // окна, мышка и меню ПК: на телефоне делать нечего, на ПК это всё равно запрещено
      if (PHONE_RULES[channel] !== 'deny') shell.send(channel, ...args)
    },
    on: (channel, listener) => {
      const fn = listener as Listener
      if (!local.has(channel)) local.set(channel, new Set())
      local.get(channel)?.add(fn)
      shell.on(channel, fn)
    },
    // путей ПК у файлов телефона нет: перетаскивание файлов в чат на телефоне не работает, есть 📎
    pathForFile: () => ''
  }
}

function start(): void {
  const parent = window.parent as Window & { deepeShell?: WebShell }
  const shell = parent !== window ? parent.deepeShell : undefined
  if (!shell) {
    console.error('[bridge] нет оболочки сайта (window.parent.deepeShell): панель не подключена к ПК')
    return
  }
  document.documentElement.dataset['remote'] = 'phone'
  document.documentElement.dataset['remoteVia'] = shell.via
  window.deepe = createDeepeApi(phoneTransport(shell))
}

start()
