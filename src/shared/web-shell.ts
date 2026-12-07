/**
 * Оболочка сайта удалённого подключения: что она даёт мосту панели на телефоне.
 *
 * Панель Deepe на телефоне работает во фрейме сайта плагина «Удалённое подключение». Мост
 * (src/renderer/web-bridge) берёт оболочку из `window.parent.deepeShell` и строит через неё
 * `window.deepe`. Оболочку пишет плагин: она шифрует вызовы и шлёт их на ПК, принимает события
 * и файлы. Сами каналы и правила телефона: src/shared/api-client.ts и src/shared/phoneRules.ts.
 */
import type { RemoteDownloadRef } from './api'

export interface WebShell {
  /** id плагина, через который открыта панель: его карточка на телефоне только для чтения */
  readonly via: string
  /** канал с ответом: ответ ПК или ошибка (отказ «Меняется только на ПК», нет связи) */
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  /** канал без ответа */
  send(channel: string, ...args: unknown[]): void
  /** событие окон панели с ПК */
  on(channel: string, listener: (...args: unknown[]) => void): void
  /** выбрать файлы на телефоне и выгрузить их в папку входящих на ПК; ответ: пути на ПК, пусто при отмене */
  upload(options: { accept: string; multiple: boolean }): Promise<string[]>
  /** выбрать файлы или фото на телефоне и приложить их к следующему сообщению (host.remote.attach на ПК) */
  attach(): Promise<void>
  /** скачать файл с ПК на телефон */
  download(ref: RemoteDownloadRef): Promise<void>
  /** открыть ссылку на телефоне: только http, https и mailto */
  openExternal(url: string): void
  /** адрес файла HTML-окна плагина на сайте (раздел 8.4 docs/REMOTE_PLAN.md); path без «/» в начале */
  pluginUrl(pluginId: string, path: string): string
}
