# Плагины Deepe: руководство разработчика (API 2)

Плагин добавляет Дипи возможность: инструмент для модели, вкладку в панели, скин, эмоцию,
реакцию на события чата. Ядро Deepe даёт плагину хост (`host`) с разрешениями, а логика живёт
в самом плагине. Пример: «Пилот+» сам строит тексты ответов и правила кликов, ядро отдаёт ему
только сырые данные окон через хелпер.

Плагин бывает трёх видов, их можно смешивать в одном плагине:

| Вид | Что внутри | Пример |
| --- | --- | --- |
| Оформление без кода | `manifest.json` и файлы: скины, эмоции, анимации | `plugins/examples/example.night`, `example.moods` |
| Код | `index.ts` или `index.js`: инструменты, события, перехват чата | `plugins/src/deepe.curiosity` |
| Окна | HTML-страницы во вкладке, в настройках или под полем ввода | `plugins/examples/example.notes` |

## 1. Доверие и песочница

| | Официальный | Локальный |
| --- | --- | --- |
| Откуда | каталог Deepe (`plugins/catalog.json` этого репозитория) | файл, папка или чужой каталог |
| Где работает код | главный процесс Deepe | скрытое окно-песочница без Node.js |
| Разрешения | все, что перечислены в манифесте | только выданные пользователем |
| Бейдж на карточке | «официальный» | «локальный · песочница» |

Песочница локального плагина: окно Chromium с `sandbox: true`, `contextIsolation: true`,
своей сессией и без доступа к сети, файлам и `require`. Плагин видит только `host`. Каждый вызов
`host` проверяется в главном процессе: невыданное разрешение даёт ошибку
«Плагину «X» не выдано разрешение «…»». Песочница только передаёт вызовы, поэтому обойти
проверку из кода плагина нельзя.

Установка из файла открывает окно согласия со списком разрешений. Низкий риск отмечен заранее,
средний и высокий пользователь отмечает сам. Разрешения меняются потом переключателями на
карточке, плагин при этом перезапускается. Плагин чужого каталога ставится выключенным, если
просит разрешения: пользователь выдаёт их на карточке и включает плагин.

## 2. Структура

```
my.plugin/
  manifest.json        обязательно
  index.ts             код (или index.js); без кода плагин даёт только оформление
  views/main.html      HTML-окна (contributes.views)
  views/main.ts        скрипт окна, сборщик превращает его в main.js
  skins/x/rig.json     скин (contributes.skins) и картинки поз
```

Установленный плагин лежит в `%APPDATA%\deepe\plugins\<id>\` (кнопка «Папка» на карточке).
Хранилище плагина: `%APPDATA%\deepe\plugin-data\<id>\storage.json`, удаляется вместе с плагином.

## 3. manifest.json

```json
{
  "api": 2,
  "id": "my.plugin",
  "name": "Мой плагин",
  "version": "1.0.0",
  "description": "Коротко для людей: карточка и каталог.",
  "aiDescription": "Подробно для Дипи: что делает плагин и когда звать его инструменты.",
  "author": "ты",
  "homepage": "https://github.com/ты/my-plugin",
  "minApp": "0.20.0",
  "permissions": ["tools", "chat.read"],
  "settings": [
    { "key": "greeting", "label": "Приветствие", "type": "text", "default": "Привет!" }
  ],
  "contributes": {
    "views": [{ "id": "main", "title": "Мой плагин", "slot": "tab", "html": "views/main.html" }],
    "skins": [{ "id": "x", "name": "Мой скин", "path": "skins/x", "preview": "preview.webp" }],
    "animations": [{ "name": "my-wave", "kind": "effect", "dur": 1500, "ru": "когда показывать", "css": ".pafx-my-wave { … }" }],
    "moods": [{ "name": "proud", "ru": "гордится собой", "reaction": "my-wave" }]
  }
}
```

| Поле | Обязательное | Смысл |
| --- | --- | --- |
| `api` | да | `2`. Плагин API 1 не устанавливается, официальные обновляются из каталога сами |
| `id` | да | латиница, цифры, точка, дефис, подчёркивание; от 2 до 64 символов |
| `name`, `version` | да | имя и semver; обновление сравнивает версии |
| `description`, `aiDescription` | нет | для людей и для Дипи (`aiDescription` по умолчанию равен `description`) |
| `minApp` | нет | минимальная версия Deepe. Старее: установка отклоняется с текстом «Нужна Deepe X», каталог показывает это на карточке и не скачивает архив |
| `main` | нет | файл кода, по умолчанию `index.js`; нет файла и поля: плагин без кода |
| `permissions` | нет | что плагину нужно (раздел 4) |
| `settings` | нет | поля настроек на карточке (ниже) |
| `contributes` | нет | окна, скины, анимации, эмоции (разделы 7, 8 и 9) |

Поля `settings`: `key`, `label`, `type`, `default`, `help`. Типы: `text`, `textarea`, `password`,
`number` и `range` (с `min`, `max`, `step`, `unit`), `boolean`, `select` (с `options`), `color`.
`hidden: true` прячет служебное поле. Настройки меняют пользователь на карточке и Дипи
инструментом `plugin_control set` (через карточку подтверждения).

## 4. Разрешения

| id | Название | Риск | Что открывает |
| --- | --- | --- | --- |
| `chat.read` | Читать чат | средний | `chat.recent`, события `contact` и `chat-message` |
| `chat.send` | Писать в чат | низкий | `chat.send`: сообщение от лица Дипи |
| `chat.intercept` | Отвечать вместо Дипи | высокий | `chat.intercept`: плагин отвечает вместо Дипи |
| `llm` | Запросы к модели | средний | `llm.complete` за счёт пользователя, с лимитами чата |
| `tools` | Инструменты для Дипи | низкий | `tools.register` |
| `agent` | Инструменты ядра | высокий | `agent.runTool`: команды, файлы, браузер, управление ПК |
| `screen` | Снимок экрана | высокий | `screen.capture` |
| `windows` | Окна программ | средний | `windows.*`: заголовки, положение, элементы |
| `input` | Мышь и клавиатура | высокий | `input.*`: клики, перетаскивание и режим управления ПК |
| `memory` | Память | средний | `memory.facts` |
| `prompt` | Поведение Дипи | средний | `prompt.set`: дополнение системного промпта |
| `app.settings` | Настройки приложения | высокий | `app.getSetting`, `app.setSetting`, `app.storedSetting` |
| `app.control` | Действия Дипи | средний | `app.run`, `app.register` |
| `network` | Интернет | высокий | `fetch` из песочницы и окон, `url()` в CSS анимаций |
| `immersion` | Движок «Погружения» | высокий | только официальным плагинам |
| `remote` | Удалённое подключение | высокий | `remote.*`: панель Deepe на телефоне; только официальным плагинам |
| `extended` | Расширенные возможности | высокий | `extended.*`: план, память и закреплённое чата, слои истории, поиск по чатам; только официальным плагинам |

Без разрешений доступны: свои настройки и хранилище, `ui`, `chibi`, `moods`, `notify`,
`system.idleSeconds`, `chat.canAsk`, событие `plugin:settings`.

Локальному плагину с `app.settings` недоступны секреты (ключ API, адрес API, текст памяти),
а менять он может только настройки, которые может менять и Дипи.

## 5. Код плагина на TypeScript

SDK лежит в `plugins/sdk`. Плагин экспортирует функцию активации:

```ts
import { definePlugin } from '../../sdk'

export default definePlugin(async host => {
  await host.tools.register(
    { name: 'hello', description: 'Поздороваться', parameters: { type: 'object', properties: {} } },
    () => String(host.settings.get('greeting'))
  )
  host.events.on('contact', ({ text }) => host.log('пользователь написал', text.length, 'символов'))
  return {
    deactivate: () => host.log('выключен')
  }
})
```

- Функция вызывается при каждом включении, установке и смене разрешений.
- `deactivate` вызывается при выключении и удалении; ядро ждёт его до 3 секунд.
- Инструменты, события, интерфейс, перехват и дополнение промпта ядро снимает само. Свои
  таймеры плагин закрывает в `deactivate` или по `host.signal`.
- Все вызовы ядра асинхронны. Синхронны только `settings.get` и `settings.all`: значения
  настроек кешируются у плагина и обновляются событием.

Сборка: `pnpm plugins:build <папка>` кладёт архив в `plugins/dist/<id>-<version>.zip`.
esbuild собирает `index.ts` с импортами в один CommonJS-файл, скрипты окон рядом с HTML в IIFE,
остальные файлы копирует, текстовые (HTML, CSS, JS, JSON, SVG, MD) с LF вместо CRLF: архив с Windows
и с Linux получается одинаковым. Архив ставится кнопкой «Установить из файла…». Проверка типов:
`pnpm typecheck` (проверяет и `plugins/`).

Плагин на JavaScript тоже работает: `module.exports = async (host) => { … }`.

## 6. Справочник host

| Раздел | Методы |
| --- | --- |
| общее | `api`, `id`, `appVersion`, `trust`, `permissions`, `signal`, `log(...)`, `has(permission)` |
| `settings` | `get(key)`, `all()`, `set(key, value)`, `reset()` |
| `storage` | `get(key)`, `set(key, json)`, `delete(key)`, `keys()`; до 5 МБ JSON |
| `events` | `on(event, fn)`, `off(event, fn)` |
| `tools` | `register(spec, run)`, `unregister(name)` |
| `chat` | `canAsk()`, `send(text)`, `recent(n)`, `intercept(fn)`, `releaseIntercept()` |
| `llm` | `complete({ system, user, image?, model?, maxTokens?, temperature?, thinking?, label?, kind? })` |
| `agent` | `runTool(name, args)` |
| `screen` | `capture()`: `{ data: base64, mime, width, height }` |
| `windows` | `foreground()`, `focus(q)`, `rect(q)`, `elements(q, { depth, wake })` |
| `input` | `click(q, x, y, opts)`, `clickElement(q, kind, needle, opts)`, `drag(q, x1, y1, x2, y2, opts)` (helper v7), `pilotActive()`, `ensurePilot()`, `guard(x, y, force)`, `remember(x, y, changed)` |
| `memory` | `facts(n)` |
| `prompt` | `set(text)`; пустая строка убирает дополнение |
| `app` | `getSetting`, `setSetting`, `storedSetting`, `run(action, args)`, `register(ability, run)`, `unregister(name)` |
| `system` | `idleSeconds()` |
| `ui` | `widget`, `settingsSection`, `panelTab`, `menuItem`, `refresh`, `handle(method, fn)`, `post(message, view?)`, `openWindow(viewId, { width?, height?, onTop? })`, `closeWindow(viewId)` |
| `chibi` | `mode(name)`, `play(names, seconds?)`, `addAnimation(info)`, `removeAnimation(name)` |
| `moods` | `register({ name, ru, reaction })`, `unregister(name)` |
| `immersion` | `arm`, `disarm`, `config`, `setEnabled`, `recover` (только официальным) |
| `extended` | `arm(settings)`, `disarm()`, `configure(settings)` (только официальным) |
| `remote` | `invoke(channel, args, from)`, `send(channel, args, from)`, `onEvent(fn)`, `offEvent(fn)`, `bundle()`, `filePath(ref)`, `pluginFile(id, path)`, `inbox()`, `attach(paths)` (только официальным) |
| `notify` | уведомление Windows от имени плагина |

События: `contact` (пользователь написал или кликнул по Дипи), `chat-message`,
`presence:changed`, `setting-changed` (нужен `app.settings`), `plugin:settings` (изменились
настройки этого плагина).

Перехват чата (`chat.intercept`): обработчик получает `{ sessionId, text, attachment, signal }`
и возвращает ответ строкой или `null`, тогда отвечает Дипи. Перехват один на приложение.

Удалённое подключение (`remote`): телефон вызывает те же каналы, что окна ПК (`src/shared/api-client.ts`), с
`from: { deviceId, name }`. Что телефону нельзя, решает ядро (`src/shared/phoneRules.ts`): окна и меню ПК, выход,
буфер обмена ПК и изменение самого плагина-посредника дают ошибку «Меняется только на ПК». Сообщение из
`chat:send` с телефона помечается `origin: 'phone'`, модель видит `[с телефона]`. `onEvent` получает события окон
панели, `bundle` отдаёт файлы панели и мост `web-bridge/bridge.js`, `filePath` путь к файлу Дипи или экспорту по
токену, `attach` прикладывает файлы только из папки `inbox()`. Мост на телефоне ждёт оболочку сайта
`window.parent.deepeShell` с методами из `WebShell` (`plugins/sdk`). Подробности: docs/REMOTE_PLAN.md.

Декларативные блоки (`ui.widget`, `ui.settingsSection`, `ui.panelTab`) рисует ядро. Контролы:
`toggle` (`get`, `set`), `select` (`options()`, `get`, `set`), `status` и `text` (`text()`),
`button` (`run()`, строка ответа видна в подсказке). Блоки перерисовываются после вызова
контрола и по `ui.refresh()`.

## 7. HTML-окна

```json
"contributes": { "views": [{ "id": "main", "title": "Заметки", "slot": "tab", "html": "views/main.html", "height": 200 }] }
```

Слоты: `tab` (своя вкладка панели), `settings` (в окне настроек плагина), `composer`
(под полем ввода в панели и маленьком окне, до 240 px), `window` (отдельное окно, его открывает
`host.ui.openWindow(viewId, { width, height, onTop })`; по умолчанию 520 × 640, повторный вызов
поднимает открытое окно, `closeWindow` и выключение плагина закрывают его). `height` задаёт
начальную высоту, дальше окно подстраивается под содержимое (растёт и уменьшается, высота берётся у `body`);
окно слота `window` занимает всё окно.

```html
<!doctype html>
<link rel="stylesheet" href="/__deepe__/view.css" />
<script src="/__deepe__/view.js"></script>
<script src="main.js"></script>
```

`view.js` даёт окну объект `deepe`:

- `deepe.call(method, data)` вызывает обработчик плагина `host.ui.handle(method, (data, view) => …)`
  и возвращает его ответ (JSON);
- `deepe.on(fn)` получает сообщения плагина `host.ui.post(message, view?)`;
- `deepe.info` содержит `{ plugin, view, slot }` после загрузки.

`view.css` задаёт переменные темы (`--bg`, `--text`, `--muted`, `--accent`, `--border`) и
стили кнопок и полей; светлая и тёмная тема переключаются сами. «Размер текста» части «Плагины»
(общий множитель × ползунок «Плагины») приходит в окно переменной `--font-scale` (1 обычно, 1.5 крупнее
в полтора раза): базовый шрифт `view.css` растёт с ней. Свои размеры шрифта пишите так же,
`font-size: calc(12px * var(--font-scale, 1))`, иначе они не меняются.

Ограничения окна: фрейм `sandbox="allow-scripts allow-forms"` без доступа к окну Deepe;
CSP пускает только файлы самого плагина, inline-скрипты запрещены (inline-стили можно);
сеть только с разрешением `network`.

На телефоне (удалённое подключение) окно открывается так же, но файлы приходят с ПК через загрузчик
сайта. Там `fetch` и `XMLHttpRequest` запрещены даже с разрешением `network`: данные окно получает
через `deepe.call`, сеть остаётся на ПК в коде плагина. Пути к файлам окна только относительные или
`/__deepe__/…`, путь выше папки плагина не загрузится.

## 8. Скины

```json
"contributes": { "skins": [{ "id": "night", "name": "Ночная", "path": "skins/night", "preview": "preview.webp" }] }
```

В папке `path` лежит `rig.json` и картинки. Скин накладывается на стандартный rig: позы
(`poses`), эффекты (`effects`), сетки поз (`rigs`), текстуры «Погружения» (`immerse.tex`) и
ходьба (`walk`) из скина заменяют стандартные с тем же именем. Скин может заменить одну позу.
Холст `canvas` обязан быть `[1200, 1312]`, как у стандартного rig
(`src/renderer/public/mascot/rig.json`).

Пользователь выбирает скин в «Настройки → Персонаж → Скин». Выбор хранится, пока плагин
выключен; при выключении Дипи выглядит как обычно, при включении скин возвращается.

## 9. Анимации и эмоции без кода

`contributes.animations`: CSS-оверлей окна персонажа с классом `.pafx-<name>`.
`kind`: `reaction`, `loop` или `effect`; `dur` в мс; `ru` объясняет модели, когда её показывать.
`contributes.moods`: тег `[[mood:<name>]]` в ответе модели запускает анимацию `reaction`
(встроенную или свою). Пример: `plugins/examples/example.moods`.

CSS локального плагина без `network` не может грузить внешние адреса: `url()` только `data:` и
файлы плагина, `@import`, `@font-face`, `image-set` и экранирование `\` запрещены.

## 10. Каталог и публикация

Официальные плагины лежат в `plugins/src/<id>/`. После изменения:

1. поднять `version` в `manifest.json`;
2. `pnpm plugins:build`: пересобирает архивы `plugins/packages/<id>-<version>.zip`, обновляет
   `plugins/catalog.json` (версия, описания, разрешения, sha256, адрес) и удаляет старые архивы;
3. `pnpm test:plugins`: тест сверяет архивы с пересборкой исходников и ставит их. При расхождении
   он называет файлы архива, которые отличаются от свежей сборки.

Свой каталог: JSON `{ "version": 1, "plugins": [ { "id", "name", "version", "url", "sha256",
"minApp", "permissions", … } ] }` по адресу из «Настройки → Плагины → Адрес каталога плагинов». Плагины чужого каталога
ставятся локальными.

## 11. Проверки

- `pnpm typecheck`: типы приложения и плагинов;
- `pnpm test:plugins`: менеджер плагинов, каталог, официальные плагины, примеры без кода;
- `pnpm build && pnpm exec electron scripts/check-plugin-sandbox.cjs`: песочница в настоящем
  Electron (нет Node и сети, отказ без разрешения, окна, скин, установка с окном согласия);
- `pnpm build && pnpm exec electron scripts/check-remote.cjs`: разрешение `remote`, окно слота
  `window` и панель на телефоне с мостом `bridge.js`;
- `pnpm build && pnpm exec electron scripts/check-remote-plugin.cjs`: плагин «Удалённое подключение»
  против своего сервера под `wrangler dev`;
- `pnpm build && pnpm exec electron scripts/check-remote-site.cjs`: сайт удалённого подключения в Chromium
  с эмуляцией iPhone 15 и Pixel 8.

Отладка: `DEEPE_DEBUG_PLUGINS=1` пишет работу менеджера в stderr, `host.log` пишет с префиксом
`[plugin:<id>]`. `DEEPE_DEBUG_CURIOSITY=1`, `DEEPE_CURIOSITY_SEC=5` и
`DEEPE_CURIOSITY_IGNORE_IDLE=1` ускоряют проверку «Любопытства».
