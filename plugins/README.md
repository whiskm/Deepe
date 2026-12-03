# Плагины Deepe

Плагины расширяют Дипи: добавляют инструменты модели, реакции на события чата, настройки,
интерфейс (виджеты, секции настроек, пункты меню), перехват сообщений и дополнения
системного промпта — вплоть до полной замены логики приложения.
Управление — на вкладке **«Плагины»** панели: установка из каталога или файла, обновление,
включение/выключение, настройки, сброс и удаление.

> **Полное руководство разработчика (с нуля, вручную): [docs/PLUGINS-DEV.md](../docs/PLUGINS-DEV.md)** —
> манифест, настройки, весь host API с примерами, уровни плагинов, безопасность, отладка, публикация.

> ⚠️ Плагины исполняются в главном процессе **с правами Deepe** (доступ к файлам и сети).
> Ставь только те, которым доверяешь.

## Устройство плагина

Плагин — папка с `manifest.json` и CommonJS-модулем (по умолчанию `index.js`).
Модуль экспортирует функцию активации:

```js
module.exports = function (host) {
  // активация: регистрируем инструменты, подписываемся на события
  return {
    deactivate: function () {
      // очистка при выключении/удалении плагина
    }
  }
}
```

### manifest.json

```json
{
  "api": 1,
  "id": "example.hello",
  "name": "Привет-плагин",
  "version": "1.0.0",
  "description": "Что делает плагин",
  "aiDescription": "Подробное описание для Дипи: что делает, когда и как пользоваться инструментами (показывается инструментом plugins list/catalog/info)",
  "author": "whiskm",
  "homepage": "https://github.com/whiskm/deepe",
  "minApp": "0.19.0",
  "main": "index.js",
  "settings": [
    { "key": "greeting", "label": "Приветствие", "type": "text", "default": "Привет!" }
  ]
}
```

- `api` — версия API хоста (сейчас `1`; плагин с другим значением не загрузится);
- `id` — уникальный: латиница, цифры, точка, дефис, подчёркивание;
- `aiDescription` — подробное описание **для Дипи**: она читает его инструментом `plugins`
  (list/catalog/info) и понимает, что плагин умеет и когда им пользоваться;
- `settings` — настройки плагина. Типы: `text`, `textarea`, `password`, `number`, `range`,
  `boolean`, `select` (с `options: [{value, label}]`), `color`. Для number/range — `min`, `max`,
  `step`, `unit`.

## API хоста (api 1)

```js
host.appVersion                 // версия Deepe
host.id                         // id плагина
host.log('...')                 // лог в консоль приложения

host.settings.get(key)          // значение настройки
host.settings.set(key, value)   // сохранить (значения проверяются по схеме)
host.settings.all()             // все значения
host.settings.reset()           // сбросить к умолчаниям

host.tools.register({           // инструмент для модели (tool calling)
  name: 'plugin_hello',         // имя: не может совпадать с инструментами Deepe
  description: '...',           // что делает и когда звать
  parameters: { type: 'object', properties: {...} }, // JSON Schema
  dangerous: false              // true — с подтверждением пользователя
}, async (args) => 'ответ модели')

host.tools.unregister(name)

host.events.on('chat:event', (ev) => {})     // любое событие чата: {type, payload}
host.events.on('chat:user', (payload) => {}) // только сообщения пользователя
host.events.on('settings:changed', (bundle) => {}) // настройки Deepe изменились
host.events.on('presence:changed', (p) => {})      // awake | asleep | hidden
host.events.on('plugin:settings', (ev) => {})      // свои настройки: {id, key, values}
host.events.off(event, handler)

host.chat.canAsk()              // можно ли сейчас написать от лица Дипи
host.chat.send('текст')         // сообщение Дипи в текущий чат + маленький диалог

host.screen.capture()           // снимок экрана: {data: Buffer, mime} или null
host.app.getSetting(key)        // прочитать настройку Deepe
host.app.setSetting(key, value) // изменить настройку Deepe
host.app.getStoredSetting(key)  // сырое значение из файла настроек (даже ключей старых версий) — для миграции
host.memory.facts(n)            // факты долговременной памяти пользователя (до n штук)
host.notify('текст')            // уведомление Windows

// разговор и модель: контекст чата и запрос к модели как у ядра (бюджет, журнал трат)
host.chat.recent(n)             // последние сообщения текущего чата: [{role, text}]
host.llm.complete({ system, user, image?, model?, maxTokens, temperature, thinking, label, kind })
                                // один запрос к модели; null — нет ключа, лимит или ошибка
host.events.on('contact', ...)  // пользователь написал или кликнул Дипи (payload.text)
host.events.on('plugin:settings', ...) // свои настройки изменились

// окна и UI Automation (хелпер v5) — управление окнами без снимков экрана
host.windows.focus(query)                 // найти окно, вывести на передний план → {ok, name, rect, client}
host.windows.rect(query)                  // прямоугольники окна без фокуса
host.windows.foreground()                 // активное окно: {title, fullscreen} или null
host.windows.elements(query, {depth, wake}) // дерево UIA: {ok, count, elements:[{type,name,x,y,w,h}]}
host.windows.click(query, x, y, {button, double, force})   // клик в координатах окна → {ok, changed, text}
host.windows.clickElement(query, 'name'|'type', needle, {button, force, wake}) // клик по элементу

// режим управления ПК и общая с ядром память кликов
host.pilot.active()             // включён ли режим управления ПК
host.pilot.ensure()             // включить его (щит и блокировка ввода, как у ui_*)
host.input.guard(x, y)          // защита от циклов: null — можно, иначе текст отказа
host.input.remember(x, y, changed) // запомнить клик в общей памяти (для guard)

// «Погружение»: движок живёт в приложении, включает и управляет им только плагин
host.immersion.arm()            // захватить ход чата (сообщения запускают задачи); false — занят другим плагином
host.immersion.disarm()         // вернуть обычный цикл чата (вызывается и при деактивации автоматически)
host.immersion.config()         // { enabled, profiles:[{id,name}] }
host.immersion.setEnabled(v)    // вкл/выкл режим (тумблер)
host.immersion.chatProfile()    // профиль текущего чата
host.immersion.setChatProfile(id)
host.immersion.status()         // задача текущего чата или null
host.immersion.statusText()     // строка для get_settings
host.immersion.recover()        // закрыть задачи, прерванные прошлым завершением
host.immersion.plain()          // «Ответить в обычном режиме» для задачи на паузе
```

События чата: `chat:event` приходит на всё (`user`, `start`, `done`, `error`, `tool`, `mood`,
`attachment`, `confirm`…), `chat:<тип>` — на конкретный тип.

## Установка

- **Каталог**: вкладка «Плагины» → «Установить» у записи. Каталог берётся из
  `plugins/catalog.json` (поставляется с Deepe) и дополняется удалённым каталогом
  (настройка «Плагины → Адрес каталога плагинов», по умолчанию — GitHub-репозиторий Deepe).
- **Из файла**: «Установить из файла…» — zip-архив (с `manifest.json` в корне или в единственной
  папке) или папка плагина (удобно при разработке: правки подхватываются переустановкой папки).
- Установленные плагины лежат в `%APPDATA%\Deepe\plugins\<id>\`.

## Публикация в каталоге

1. Положи исходник в `plugins/src/<id>/` (см. `plugins/src/pilot.plus`).
2. `node scripts/pack-plugin.js` — соберёт `plugins/packages/<id>-<version>.zip` и запишет
   `sha256` в `plugins/catalog.json`.
3. Добавь запись в `plugins/catalog.json`: `url` — прямой адрес zip (например,
   `https://raw.githubusercontent.com/<repo>/main/plugins/packages/<id>-<version>.zip`),
   `sha256` — контрольная сумма (проверяется перед распаковкой).
4. Запушь каталог и zip в репозиторий — плагин появится на вкладке «Плагины» у всех.

## Встроенные плагины

Для переноса функций Deepe в систему плагинов есть механизм встроенных плагинов:
регистрация в коде через `registerBuiltinPlugin(manifest, factory)` (см. `src/main/plugins.ts`).
Встроенный плагин появляется в списке установленных и каталоге с меткой «встроенный»: его нельзя
удалить, только выключить и сбросить; обновляется он вместе с Deepe. Сейчас встроенных плагинов
нет — по умолчанию у нового пользователя не установлено ничего, доступен только каталог.

«Пилот+» (`plugins/src/pilot.plus`, id `pilot.plus`) — обычный внешний плагин каталога: управление
окнами (`window_focus`, `window_click`, `window_elements`, `window_click_element`) с настройками
`maxDepth`, `maxElements`, `wakeAccessibility`. Для него host API расширен разделами `windows`,
`pilot` и `input`.
