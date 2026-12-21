/**
 * Что телефону можно из каналов окон Deepe. Правила задаёт ядро: плагин «Удалённое подключение»
 * их расширить не может. Главный процесс проверяет их в src/main/apiRoutes.ts, мост панели на
 * телефоне (src/renderer/web-bridge) по ним не шлёт на ПК то, что там всё равно запрещено.
 */

/**
 * Что делает канал, когда его вызывает телефон.
 * - allow: тот же обработчик, что для окон ПК.
 * - deny: отказ «Меняется только на ПК». Окна, мышка и меню ПК, выход из Deepe, буфер обмена ПК.
 * - phone: свой обработчик для телефона (`phoneRoute`): без окон Windows «Открыть» и «Сохранить».
 */
export type PhoneRule = 'allow' | 'deny' | 'phone'

export const PHONE_RULES: Readonly<Record<string, PhoneRule>> = {
  'voice:status': 'deny',
  'voice:manage': 'deny',
  'voice:begin': 'deny',
  'voice:test': 'deny',
  'voice:listening': 'deny',
  'voice:transcribe': 'deny',
  'voice:cancel': 'deny',
  'settings:get': 'allow',
  'settings:set': 'allow',
  'settings:reset': 'allow',
  'settings:applyPreset': 'allow',
  'settings:hotkeyErrors': 'allow',
  'settings:export': 'phone',
  'settings:import': 'phone',
  'settings:exportAll': 'phone',
  'settings:importAll': 'phone',
  'app:status': 'allow',
  'app:quit': 'deny',

  'chat:list': 'allow',
  'chat:new': 'allow',
  'chat:load': 'allow',
  'chat:delete': 'allow',
  'chat:rename': 'allow',
  'chat:folders': 'allow',
  'chat:folderCreate': 'allow',
  'chat:folderRename': 'allow',
  'chat:folderDelete': 'allow',
  'chat:folderCollapse': 'allow',
  'chat:move': 'allow',
  'chat:send': 'allow',
  'chat:current': 'allow',
  'chat:stop': 'allow',
  'chat:confirm': 'allow',
  'chat:saveFile': 'phone',
  'chat:showFile': 'phone',
  'chat:restoreChanges': 'allow',
  // перенос из изолированной копии: подтверждение и откат только в окне ПК
  'sandbox:transferAnswer': 'deny',
  'sandbox:transferRollback': 'deny',
  'sandbox:transferStates': 'deny',
  'sandbox:transferPending': 'deny',
  // выбор папки проекта открывает диалог Windows и даёт Дипи доступ к папке: только на ПК
  'chat:project': 'deny',
  'chat:export': 'phone',
  'chat:clearAttachment': 'allow',
  'chat:removeAttachment': 'allow',
  'chat:typing': 'allow',
  'chat:captureScreen': 'allow',
  // файлы и картинки телефон выбирает у себя и прикладывает через host.remote.attach
  'chat:pickFiles': 'deny',
  'chat:attachPaths': 'deny',
  'chat:pasteImage': 'deny',
  'chat:window': 'deny',

  'immersion:get': 'allow',
  'immersion:profile': 'allow',
  'immersion:role': 'allow',
  'immersion:limits': 'allow',
  'immersion:profileUsage': 'allow',
  'immersion:chatProfile': 'allow',
  'immersion:setChatProfile': 'allow',
  'immersion:toggle': 'allow',
  'immersion:models': 'allow',
  'immersion:status': 'allow',
  'immersion:plain': 'allow',

  'extended:state': 'allow',
  'extended:op': 'allow',
  'extended:template': 'allow',
  'extended:pinMessage': 'allow',
  'extended:pinImage': 'allow',
  'extended:newChat': 'allow',
  // окно выбора файлов и пути ПК; мини-чат есть только на ПК
  'extended:pinFiles': 'deny',
  'extended:pinPaths': 'deny',
  'extended:popupPin': 'deny',

  'selfsettings:list': 'allow',
  'selfsettings:revert': 'allow',
  'balance:get': 'allow',
  'limits:state': 'allow',
  'limits:setPassword': 'allow',
  'limits:reset': 'allow',
  'limits:unlock': 'allow',
  'stats:summary': 'allow',
  'stats:daily': 'allow',
  'stats:heatmap': 'allow',
  'stats:activity': 'allow',
  'economy:stats': 'allow',
  'economy:reset': 'allow',
  'stats:export': 'phone',
  'update:state': 'allow',
  'update:check': 'allow',
  'update:download': 'allow',
  'update:install': 'allow',
  'pilot:state': 'allow',
  'pilot:toggle': 'allow',

  'plugins:list': 'allow',
  'plugins:install': 'allow',
  'plugins:installFile': 'phone',
  'plugins:installStaged': 'phone',
  'plugins:discardStaged': 'allow',
  'plugins:setPermission': 'allow',
  'plugins:view-call': 'allow',
  'plugins:update': 'allow',
  'plugins:uninstall': 'allow',
  'plugins:setEnabled': 'allow',
  'plugins:setSetting': 'allow',
  'plugins:resetSettings': 'allow',
  'plugins:refresh': 'allow',
  'plugins:ui': 'allow',
  'plugins:ui-call': 'allow',
  'plugins:menu-run': 'allow',
  'plugins:openFolder': 'deny',

  // С телефона можно посмотреть расписание и историю.
  'schedule:list': 'allow',
  'schedule:save': 'deny',
  'schedule:remove': 'deny',
  'schedule:set': 'deny',
  'schedule:run': 'deny',

  // серверы MCP запускают программы на ПК и хранят ключи: с телефона только смотреть
  'mcp:list': 'allow',
  'mcp:save': 'deny',
  'mcp:remove': 'deny',
  'mcp:set': 'deny',
  'mcp:restart': 'deny',
  'mcp:sources': 'deny',
  'mcp:parse': 'deny',
  'mcp:import': 'deny',

  'presence:wake': 'allow',
  'presence:sleep': 'allow',
  // «пользователь за ПК»: с телефона это неправда
  'presence:activity': 'deny',
  'shell:showItem': 'deny',
  // ссылки и копирование телефон выполняет у себя
  'shell:openExternal': 'deny',
  'clipboard:write': 'deny',
  'panel:open': 'deny',
  'panel:settings': 'deny',
  'panel:close': 'deny',
  'panel:shell': 'deny',
  'ui:wallpaperPick': 'deny',
  'popup:close': 'deny',
  'mini:close': 'deny',
  'mini:expand': 'deny',
  'mini:size': 'deny',
  'chibi:walk-speed': 'deny',
  'chibi:click': 'deny',
  'chibi:menu': 'deny',
  // конструктор правил кликов есть только в настройках на ПК
  'clicks:catalog': 'deny',
  'chibi:dropFiles': 'deny',
  // «Знакомство» живёт в окнах ПК: мастер, карточка обучения и подсветка
  'welcome:get': 'deny',
  'welcome:key': 'deny',
  'welcome:name': 'deny',
  'welcome:finish': 'deny',
  'welcome:size': 'deny',
  'welcome:tour': 'deny',
  'welcome:open': 'deny',
  'welcome:event': 'deny',
  'menu:ready': 'deny',
  'menu:pick': 'deny',
  'menu:close': 'deny',
  'window:dragStart': 'deny',
  'window:dragMove': 'deny',
  'window:dragEnd': 'deny',
  // раздел «Опыт» управляется только с ПК; в чате разрешено чтение кратких заголовков для индикатора
  'experience:overview': 'deny',
  'experience:list': 'deny',
  'experience:get': 'deny',
  'experience:summaries': 'allow',
  'experience:edit': 'deny',
  'experience:pin': 'deny',
  'experience:archive': 'deny',
  'experience:delete': 'deny',
  'experience:restoreVersion': 'deny',
  'experience:feedback': 'deny',
  'experience:proposals': 'deny',
  'experience:acceptProposal': 'deny',
  'experience:resolveProposal': 'deny',
  'experience:rejectProposal': 'deny',
  'experience:reports': 'deny',
  'experience:runReview': 'deny',
  'experience:cancelReview': 'deny',
  'experience:clear': 'deny',
  'experience:export': 'deny',
  'experience:importPreview': 'deny',
  'experience:importConfirm': 'deny'
}

/**
 * Каналы, где первый аргумент это id плагина. Плагин, через который пришёл вызов телефона,
 * этими каналами не меняется: выключение или удаление с телефона оборвало бы связь.
 */
export const PLUGIN_ID_CHANNELS: ReadonlySet<string> = new Set([
  'plugins:install',
  'plugins:update',
  'plugins:uninstall',
  'plugins:setEnabled',
  'plugins:setSetting',
  'plugins:resetSettings',
  'plugins:setPermission',
  'plugins:view-call',
  'plugins:ui-call',
  'plugins:menu-run'
])

export const PHONE_DENIED = 'Меняется только на ПК'
