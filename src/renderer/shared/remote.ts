/**
 * Панель на телефоне (плагин «Удалённое подключение»). Мост src/renderer/web-bridge ставит на <html>
 * атрибуты data-remote="phone" и data-remote-via="<id плагина>" до запуска панели.
 */

/** Панель открыта на телефоне. */
export function onPhone(): boolean {
  return document.documentElement.dataset['remote'] === 'phone'
}

/** Плагин, через который открыта панель на телефоне: его карточка меняется только на ПК. */
export function remoteVia(): string {
  return document.documentElement.dataset['remoteVia'] ?? ''
}
