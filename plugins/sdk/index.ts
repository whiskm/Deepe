/**
 * SDK плагинов Deepe: типы API хоста v2 и помощник definePlugin.
 *
 *   import { definePlugin } from '../../sdk'
 *   export = definePlugin(async (host) => { … return { deactivate() {} } })
 *
 * Сборка: `pnpm plugins:build` (scripts/build-plugins.cjs) собирает index.ts в один index.js.
 * Описание API и разрешений: docs/PLUGINS-DEV.md.
 */
export type * from '../../src/shared/plugin-api'
export type { PluginFieldDef, PluginManifest, PluginValue } from '../../src/shared/plugins'
export type { WebShell } from '../../src/shared/web-shell'
export type { RemoteDownloadRef } from '../../src/shared/api'
import type { PluginEntry } from '../../src/shared/plugin-api'

/** Точка входа плагина с проверкой типов. Возвращает ту же функцию. */
export function definePlugin(entry: PluginEntry): PluginEntry {
  return entry
}
