/**
 * Система плагинов Deepe. Менеджер: manager.ts, хост API v2: host.ts, песочница: sandbox.ts,
 * протокол файлов: protocol.ts. Общие типы: src/shared/plugins.ts и src/shared/plugin-api.ts.
 */
export * from './manager'
export { guardViewNetwork, PLUGIN_SCHEME, PLUGIN_SCHEME_PRIVILEGES, servePluginFiles } from './protocol'
export type { HelperClick, HelperElements, HelperWindow } from './registry'
