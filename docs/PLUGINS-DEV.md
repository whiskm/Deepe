# Разработка плагинов для Deepe — полное руководство

Это руководство позволит написать плагин для Deepe **с нуля, вручную** — от самого простого
(инструмент для Дипи) до плагина, который меняет ядро приложения (перехват сообщений,
дополнение системного промпта, собственный агентный цикл, интерфейс в чате и настройках).

Плагин — обычная папка с двумя файлами: `manifest.json` и `index.js` (JavaScript, CommonJS).
Плагины исполняются в главном процессе приложения с правами Node.js — как расширения VS Code.
Установка чужого плагина = запуск чужого кода: Deepe честно предупреждает об этом карточкой
при каждой установке.

---

## 1. Структура плагина

```
plugins/
  src/                       ← исходники плагинов каталога
    <id>/                    ← id плагина (например deepe.curiosity)
      manifest.json
      index.js
  packages/                  ← готовые zip-архивы (собираются scripts/pack-plugin.js)
  catalog.json               ← каталог: записи со ссылками на zip и sha256
```

В установленном виде плагин живёт в `%APPDATA%\deepe\plugins\<id>\` (кнопка «Папка плагина»
на его карточке).

## 2. manifest.json

```json
{
  "api": 1,
  "id": "example.hello",
  "name": "Привет-плагин",
  "version": "1.0.0",
  "description": "Короткое описание для людей (карточка плагина).",
  "aiDescription": "Подробное описание для Дипи: что плагин делает, когда и как пользоваться его инструментами. Она читает это инструментом plugins list/catalog/info.",
  "author": "ты",
  "homepage": "https://github.com/ты/deepe-plugins",
  "minApp": "0.19.0",
  "main": "index.js",
  "settings": [
    { "key": "greeting", "label": "Приветствие", "type": "text", "default": "Привет!", "help": "Что плагин отвечает" },
    { "key": "count", "label": "Сколько раз", "type": "number", "min": 1, "max": 100, "step": 1, "default": 3 },
    { "key": "volume", "label": "Громкость", "type": "range", "min": 0, "max": 100, "step": 5, "unit": "%", "default": 30 },
    { "key": "loud", "label": "Громко", "type": "boolean", "default": false },
    { "key": "style", "label": "Стиль", "type": "select", "options": [{ "value": "fun", "label": "Весело" }, { "value": "dry", "label": "Сухо" }], "default": "fun" },
    { "key": "secret", "label": "Пароль", "type": "password", "default": "" },
    { "key": "memo", "label": "Заметка", "type": "textarea", "default": "" },
    { "key": "accent", "label": "Цвет", "type": "color", "default": "#6d4aff" },
    { "key": "_internal", "label": "", "type": "boolean", "default": false, "hidden": true }
  ]
}
```

Поля манифеста:

| Поле | Обязательное | Смысл |
| --- | --- | --- |
| `api` | да | Версия API хоста, сейчас `1` (новые возможности добавляются аддитивно) |
| `id` | да | Уникальный: латиница, цифры, точка, дефис, подчёркивание |
| `name` | да | Имя для людей |
| `version` | да | semver («1.2.0»); обновление сравнивается по версии |
| `description` | — | Короткое описание (карточка плагина и каталог) |
| `aiDescription` | — | **Описание для Дипи** — что делает, когда и как пользоваться. Если нет — берётся `description` |
| `author`, `homepage` | — | Автор и ссылка |
| `minApp` | — | Минимальная версия Deepe (пусто — любая) |
| `main` | — | Файл точки входа, по умолчанию `index.js` |
| `builtin` | — | Только у встроенных плагинов (регистрируются в коде Deepe) |
| `settings` | — | Схема настроек (см. ниже) |

### Настройки (`settings`)

Каждое поле: `key` (латиница), `label`, `type`, `default`. Типы: `text`, `textarea`,
`password`, `number` (с `min`/`max`/`step`/`unit`), `range`, `boolean`, `select` (с `options`),
`color`. Поле `hidden: true` не показывается в диалоге настроек — для служебных флагов
(миграции). Пароли в списке плагинов маскируются (`•••`), в `plugins list` тоже.

Настройки меняют: пользователь (карточка плагина → «Настройки») и Дипи (инструментом
`plugin_control set` — с карточкой подтверждения). Плагин узнаёт о смене своих настроек
событием `plugin:settings`.

## 3. index.js — точка входа

```js
module.exports = function (host) {
  // ... здесь плагин регистрирует всё, что ему нужно ...

  return {
    // вызывается при выключении/удалении плагина
    deactivate() {
      // освободить таймеры, сокеты и т.п.
    }
  }
}
```

- Функция вызывается при **каждом включении** плагина (включая установку).
- `deactivate()` вызывается при выключении и удалении (ядро ждёт его до 3 секунд).
- Всё, что плагин зарегистрировал через `host` (инструменты, события, интерфейс, перехват,
  дополнение промпта), ядро **снимает автоматически** при деактивации — об этом не нужно
  заботиться, но свои таймеры/сокеты плагин обязан закрыть сам.
- Выключение/включение — горячее, без перезапуска приложения. Это главное свойство
  «пазла»: плагин можно отсоединять и присоединять сколько угодно.

---

## 4. Справочник host API

### Настройки плагина

```js
host.settings.get('key')          // значение настройки (с default)
host.settings.set('key', value)   // сохранить (проверяется по схеме манифеста)
host.settings.all()               // все значения
host.settings.reset()             // вернуть к значениям по умолчанию
```

### Инструменты модели

```js
host.tools.register({
  name: 'my_action',              // латиница; имена ядра заняты — ядро отклонит
  description: 'Что делает инструмент и когда Дипи им пользоваться.',
  parameters: {                    // JSON-schema параметров, как у инструментов ядра
    type: 'object',
    properties: {
      text: { type: 'string', description: 'что передать' }
    },
    required: ['text'],
    additionalProperties: false
  },
  dangerous: false                 // true — каждый вызов спрашивает карточкой у пользователя
}, async (args) => {
  return 'текст результата для Дипи'
})

host.tools.unregister('my_action')
```

Инструмент появляется у Дипи сразу после включения плагина и исчезает при выключении.
Из одного плагина можно регистрировать сколько угодно инструментов.

### События приложения

```js
host.events.on('событие', (payload) => { ... })
host.events.off('событие', handler)
```

| Событие | Payload | Когда |
| --- | --- | --- |
| `contact` | `{ text }` | Пользователь написал в чат или кликнул Дипи |
| `chat-message` | `{ role: 'user'\|'assistant', content, sessionId }` | Новое сообщение в чате |
| `setting-changed` | `{ key, value }` | Одна настройка приложения изменилась |
| `settings:changed` | `SettingsBundle` | Любые настройки изменились (полный пакет) |
| `plugin:settings` | `{ id, key, values }` | Изменились настройки самого плагина |

Ошибки в обработчиках не роняют приложение.

### Чат и сообщения

```js
host.chat.canAsk()                // можно ли сейчас написать от лица Дипи
host.chat.send('текст')           // сообщение Дипи в текущий чат + маленький диалог; false — не вышло
host.chat.recent(4)               // последние сообщения: [{ role, text }] (текст до 200 символов)
```

### Перехват сообщений пользователя (плагин меняет ядро)

```js
const got = host.chat.intercept(async (ctx) => {
  // ctx: { sessionId, text, attachment: { mime, data } | null }
  if (ctx.text.includes('секрет')) {
    return 'Сам отвечу: это сообщение не пошло в модель.' // Дипи ответит этим текстом
  }
  return null // обычный цикл чата
})
if (!got) host.log('перехват занят другим плагином') // слот один на приложение

host.chat.releaseIntercept()      // снять свой перехват
```

Слот перехвата **один** на всё приложение (его же занимает «Погружение» через
`host.immersion.arm`). При деактивации плагина перехват снимается автоматически.

### Запрос к модели (как у ядра)

```js
const answer = await host.llm.complete({
  system: 'Ты Дипи…',
  user: 'Вопрос',
  image: { data: '<base64>', mime: 'image/png' }, // для модели зрения
  model: 'deepseek-chat',          // по умолчанию model.chatModel
  maxTokens: 120,
  temperature: 0.9,
  thinking: false,
  label: 'мой-плагин',             // подпись в журнале трат
  kind: 'chat'                     // или 'vision'
})
// null — нет ключа, лимит не пускает или ошибка; иначе текст ответа
```

Бюджет, лимиты и журнал трат учитываются ядром — плагин не может потратить в обход лимитов.

### Инструменты ядра и способности (агентный плагин)

```js
const result = await host.core.runTool('get_time', {})          // любой инструмент ядра/плагинов
const result2 = await host.app.run('show', {})                  // способность app_control: walk, sleep, wake, hide, show, set_setting…
```

Так плагин строит собственные агентные циклы: `llm.complete` → разбор ответа → `runTool` →
снова `llm.complete`.

### Память и настройки приложения

```js
host.memory.facts(12)                       // факты долговременной памяти (массив строк)
host.app.getSetting('model.chatModel')      // настройка приложения
host.app.setSetting('ui.theme', 'dark')     // изменить настройку приложения
host.app.getStoredSetting('старый.ключ')    // сырое значение из файла настроек (для миграции)
host.notify('Уведомление Windows')          // системное уведомление
```

### Дополнение системного промпта (плагин меняет поведение всех ответов)

```js
host.context.system('Отвечай на всё с подписью «Плагин!».')
```

Текст попадает в системный промпт каждого запроса модели, пока плагин включён.
Пустая строка убирает дополнение; при деактивации снимается автоматически.

### Окна и управление ПК (хелпер v5)

```js
await host.windows.focus('Блокнот')          // → { ok, name, rect, client, focused?, error? }
await host.windows.rect('Блокнот')           // прямоугольники без фокуса
await host.windows.elements('Блокнот', { depth: 8, wake: true })
  // → { ok, count, elements: [{ type, name, x, y, w, h, p? }], calib? }
await host.windows.click('Блокнот', 100, 50, { button: 'left', double: false, force: false })
  // → { ok, changed, text } — координаты от угла клиентской области окна
await host.windows.clickElement('Блокнот', 'name', 'Сохранить', { button: 'left', force: false, wake: true })
  // → { ok, changed, element, elementType, elementRect, invoked, method, text }
host.windows.foreground()                    // → { title, fullscreen? } | null

host.pilot.active()                          // идёт ли режим управления ПК
await host.pilot.ensure()                    // включить его (щит и блокировка ввода)
host.input.guard(x, y)                       // защита от циклов кликов: null — можно
host.input.remember(x, y, changed)           // запомнить клик в общей памяти
```

### Экран

```js
const shot = await host.screen.capture()     // { data: Buffer, mime, width?, height? } | null
```

### Движок «Погружения» (пример «движка в приложении, активируемого плагином»)

```js
host.immersion.arm()                         // захватить ход чата (сообщения → задачи); false — занят
host.immersion.disarm()
host.immersion.config()                      // { enabled, profiles: [{id, name}] }
await host.immersion.setEnabled(true)        // тумблер режима
await host.immersion.chatProfile()
await host.immersion.setChatProfile('standard')
host.immersion.status()                      // задача текущего чата или null
host.immersion.statusText()                  // строка для настроек
host.immersion.recover()                     // закрыть прерванные задачи
host.immersion.plain()                       // «ответить в обычном режиме»
```

`arm()` — тот же единственный слот, что и `chat.intercept`: занят — `false`.

### Декларативный интерфейс (host.ui)

Ядро рисует, логика — у плагина. Всё снимается при деактивации.

```js
host.ui.widget({ id: 'w1', title: 'Мой плагин', controls: [
  { kind: 'toggle', label: 'Включено', hint: 'подсказка', get: () => host.settings.get('on'), set: (v) => host.settings.set('on', v) },
  { kind: 'select', label: 'Стиль', options: () => [{ value: 'fun', label: 'Весело' }], get: () => 'fun', set: (v) => host.settings.set('style', v) },
  { kind: 'status', text: () => 'статус: всё ок' },
  { kind: 'text', label: 'Совет', text: () => 'текст' },
  { kind: 'button', label: 'Тык', run: async () => { /* действие */; return 'результат (в подсказке кнопки)' } }
]})

host.ui.settingsSection({ id: 's1', title: 'Мой плагин', controls: [ /* те же виды */ ] })
host.ui.menuItem({ id: 'm1', label: 'Мой пункт', icon: 'plugins', run: async () => { /* действие */ } })
host.ui.panelTab({ id: 't1', title: 'Моя вкладка', controls: [ /* те же виды */ ] })
host.ui.refresh()  // перерисовать свой интерфейс после смены состояния
```

- `widget` — под полем ввода в панели и мини-чате;
- `settingsSection` — в диалоге **настроек самого плагина** (карточка плагина → «Настройки»);
- `menuItem` — в меню по правому клику на Дипи;
- `panelTab` — **новая вкладка в панели** рядом с «Чат / Плагины / Настройки / Статистика».

Значения (`get`/`options`/`text`) раскрываются в главном процессе при каждой перерисовке;
действия (`set`/`run`) идут через IPC и выполняются в главном процессе — в окна код плагина
не попадает.

Для настроек, которые не укладываются в поля манифеста и контролы host.ui (например,
редактор профилей «Погружения»), у манифеста есть поле `customSettings` — встроенный
расширенный редактор, который показывается **только на карточке плагина** (сейчас
поддерживается `"immersion"`).

### Персонаж: режимы, показ и свои анимации (host.chibi)

```js
host.chibi.mode('greet')                    // поза/реакция: greet, thinking, working, sleep… или имя своей анимации
host.chibi.play(['happy', 'wave'])          // показать анимации по именам (или 'all'); вернёт текст результата

host.chibi.addAnimation({
  name: 'my-wave',                          // уникальное имя (встроенные заняты)
  kind: 'reaction',                         // reaction | loop | effect
  dur: 2000,                                // длительность реакции, мс
  ru: 'описание для модели: неоновая волна',
  css: `@keyframes myWave { 0%{opacity:0} 25%{opacity:1} 75%{opacity:1} 100%{opacity:0} }
        .pafx-my-wave { position:absolute; inset:0;
          background: radial-gradient(circle at 50% 80%, rgba(109,74,255,.45), transparent 65%);
          animation: myWave 2s ease; }`
})                                           // false — имя занято
host.chibi.removeAnimation('my-wave')
```

Анимация играется CSS-оверлеем с классом `pafx-<name>` в окне персонажа (слой поверх
модельки, клики не перехватывает). Она сразу видна модели в `show_animation` (каталог
пересобирается каждый ход) и может быть реакцией своей эмоции. При деактивации плагина
анимация убирается из каталога и из окна персонажа.

### Свои эмоции тегов [[mood:X]] (host.moods)

```js
host.moods.register({ name: 'my-joy', ru: 'особая радость от моего плагина', reaction: 'my-wave' })
host.moods.unregister('my-joy')
```

Эмоция попадает в системный промпт (модель может ставить `[[mood:my-joy]]`), а её
`reaction` — имя анимации (встроенной или своей), которую персонаж сыграет. Снимается
при деактивации.

### Свои действия app_control (host.app.register)

```js
host.app.register({
  name: 'my_action',                         // уникальное имя (встроенные заняты)
  title: 'Моё действие',
  description: 'Что делает и когда Дипи его звать.',  // Дипи видит это в списке app_control
  tier: 'confirm',                           // free — без карточки, confirm — с карточкой, guarded — защитное
  params: [],                                // имена параметров из PARAMS ядра (x, y, to, pace, minutes, key…)
  run: async (args) => 'текст результата для Дипи'
})
host.app.unregister('my_action')
```

Действие появляется в схеме инструмента `app_control` сразу (схема пересобирается каждый
ход), работает и из быстрых команд, проходит ту же проверку аргументов и карточки
подтверждения, что и встроенные. При деактивации снимается вместе с обработчиком.

### Прочее

```js
host.log('...')            // консоль приложения: [plugin:<id>] ...
host.id                    // id плагина
host.appVersion            // версия Deepe
```

---

## 5. Уровни плагинов (от простого к меняющему ядро)

**Уровень 1 — инструмент.** Регистрирует `host.tools.register` — Дипи получает новую
возможность (например, доступ к вашему сервису).

**Уровень 2 — реакции.** Слушает события (`contact`, `chat-message`, `setting-changed`)
и пишет в чат (`host.chat.send`), шлёт уведомления (`host.notify`).

**Уровень 3 — интерфейс.** `host.ui.widget` / `settingsSection` / `menuItem` — плагин
добавляет тумблеры, выборы, статусы и кнопки в композер, настройки и меню Дипи.

**Уровень 4 — агентный.** `host.llm.complete` + `host.core.runTool` + `host.app.run` +
`host.screen.capture` + `host.memory.facts` — собственный цикл «думай → делай → проверяй».

**Уровень 5 — перехват сообщений.** `host.chat.intercept` — плагин отвечает на сообщения
вместо обычного цикла (переводчик, фильтр, свой ассистент).

**Уровень 6 — контекст и эмоции.** `host.context.system` — правила, которые видны модели в каждом
запросе; `host.moods.register` — свои эмоции тегов `[[mood:X]]` со своей реакцией персонажа.

**Уровень 7 — персонаж и действия.** `host.chibi.mode/play/addAnimation` — режимы, показ
и собственные анимации (CSS-оверлеи, видны модели в show_animation); `host.app.register` —
новые действия app_control в схеме модели, с карточками подтверждения и быстрыми командами;
`host.ui.panelTab` — свои вкладки в панели.

**Уровень 8 — движок в приложении.** Для возможностей, которым нужны внутренности ядра
(как «Погружение»): движок остаётся в коде Deepe, спит по умолчанию, а плагин его
активирует и им управляет через отдельное пространство host (образец — `host.immersion`
и `plugins/src/deepe.immersion/index.js`). Такие пространства добавляются в Deepe по
заявке — это работа с исходниками приложения.

---

## 6. Жизненный цикл и гарантии

1. **Установка** — скачивание zip из каталога (проверка sha256), распаковка в
   `%APPDATA%\deepe\plugins\<id>\`, включение. Карточка подтверждения — всегда
   («чужой код с правами Deepe»), даже при политике «Не спрашивать».
2. **Включение** — вызов фабрики `module.exports(host)`, регистрация инструментов,
   событий, интерфейса. Горячее, без перезапуска.
3. **Настройки** — меняются на лету; событие `plugin:settings`.
4. **Обновление** — новая версия из каталога: деактивация → замена файлов → активация.
5. **Выключение** — `deactivate()` (до 3 с) → автоснятие всего (инструменты, события,
   интерфейс, перехват, промпт, слот хода чата).
6. **Удаление** — то же + стирание папки и настроек (если не оставлены на переустановку).
7. **Ошибки** — исключение в инструменте/событии/контроле не роняет приложение; ошибка
   активации помечает плагин «включён, но не загрузился» (видно на карточке и в `plugins list`).

## 7. Безопасность

- Плагин — код с правами Node.js: может читать файлы, сеть, процессы. Устанавливайте
  только те плагины, которым доверяете; Deepe предупреждает об этом при установке.
- Дипи видит плагины и их описания инструментами `plugins` / `plugins list/info`;
  управление — `plugin_control` с карточками: установка и удаление спрашиваются всегда,
  включение/выключение/настройки — по политике подтверждений.
- Имена инструментов ядра заняты: плагин не может их переопределить (`reserved`).
- Внешний текст (страницы, файлы, поиск) в перехваченных ответах остаётся под защитой
  ядра от prompt injection — как и в обычном чате.

## 8. Разработка и отладка

1. Положите плагин в `%APPDATA%\deepe\plugins\<id>\` (или `plugins/src/<id>` в копии
   репозитория) — он появится на вкладке «Плагины». Включение/выключение — мгновенное,
   без перезапуска.
2. Журнал: `[plugin:<id>] ...` в консоли главного процесса; `DEEPE_DEBUG_PLUGINS=1` —
   подробный журнал системы плагинов.
3. Проверка без реального API: мок-сервер `scripts/mock-deepseek.js` (порт 8787) отвечает
   на запросы модели; хелпер ввода заменяется на `scripts/fake-input-helper.js`
   (`DEEPE_FAKE_HELPER=<путь>`).
4. Сценарии: `DEEPE_TEST_SCRIPT='[{"at":1500,"send":"текст"},{"at":9000,"quit":true}]'`
   автоматизируют клики по сценарию (шаги: send, panel, eval, capture, main, menu, quit).
5. Типы: `npm i -D typescript`, `npx tsc --noEmit` — плагин можно писать и на TypeScript,
   скомпилировав в `index.js`.

## 9. Упаковка и публикация в каталог

1. Положите исходник в `plugins/src/<id>/` (манифест + `index.js`).
2. Добавьте запись в `plugins/catalog.json`:

```json
{
  "id": "example.hello",
  "name": "Привет-плагин",
  "version": "1.0.0",
  "description": "…",
  "aiDescription": "…",
  "author": "ты",
  "homepage": "…",
  "minApp": "0.19.0",
  "url": "https://raw.githubusercontent.com/<ты>/<репо>/main/plugins/packages/example.hello-1.0.0.zip",
  "sha256": ""
}
```

3. Запустите `node scripts/pack-plugin.js` — соберёт `plugins/packages/<id>-<version>.zip`,
   посчитает sha256 и запишет его в каталог. Выложите zip в тот же репозиторий (путь из `url`).
4. Пользователь жмёт «Обновить каталог» (или каталог обновится сам) → «Установить».
   sha256 защищает от подмены архива; версии сравниваются по semver — каталог предложит
   «Обновление» при новой версии.

## 10. Полный пример «с нуля»

Файл `manifest.json`:

```json
{
  "api": 1,
  "id": "my.first",
  "name": "Мой первый плагин",
  "version": "1.0.0",
  "description": "Инструмент, виджет и перехват в одном.",
  "aiDescription": "Инструмент my_first_sum: складывает два числа, когда Дипи просит посчитать. Виджет под полем ввода показывает счётчик. На «привет» отвечает сам, без модели.",
  "settings": [
    { "key": "greeting", "label": "Приветствие", "type": "text", "default": "Привет!" }
  ]
}
```

Файл `index.js`:

```js
module.exports = function (host) {
  let count = 0

  // инструмент для Дипи
  host.tools.register(
    {
      name: 'my_first_sum',
      description: 'Сложить два числа: a + b.',
      parameters: {
        type: 'object',
        properties: {
          a: { type: 'number', description: 'первое слагаемое' },
          b: { type: 'number', description: 'второе слагаемое' }
        },
        required: ['a', 'b'],
        additionalProperties: false
      }
    },
    async (args) => `Сумма: ${Number(args.a) + Number(args.b)}.`
  )

  // перехват: на «привет» отвечаем сами
  host.chat.intercept(async (ctx) => {
    if (/^привет/i.test(ctx.text.trim())) return host.settings.get('greeting')
    return null
  })

  // виджет под полем ввода
  host.ui.widget({
    id: 'w',
    title: 'Мой первый плагин',
    controls: [
      { kind: 'status', text: () => `сработал ${count} раз` },
      { kind: 'button', label: 'Посчитать', run: async () => { count += 1; return `уже ${count}` } }
    ]
  })

  host.events.on('chat-message', () => { count += 1; host.ui.refresh() })

  return { deactivate: () => host.log('пока!') }
}
```

Готово: включите плагин — у Дипи появится инструмент `my_first_sum`, под полем ввода —
виджет со счётчиком, а на «привет» она ответит сама, не тратя запрос.

---

Ссылки: [описание системы плагинов](../plugins/README.md), [архитектура](ARCH.md),
[сборка и отладка](BUILD.md), [исходники Пилот+](../plugins/src/pilot.plus/index.js) и
[Любопытства](../plugins/src/deepe.curiosity/index.js) — рабочие примеры уровней 4–7.

## Проверка плагина

После установки зависимостей выполните `pnpm test:plugins`. Проверка устанавливает плагины во временный профиль, вызывает их элементы интерфейса, обновляет код и проверяет откат при ошибке активации. Команда `node scripts/pack-plugin.js` работает на Windows, Linux и macOS.

У каждого инструмента своё имя во всём приложении. Флаг `dangerous: true` включает подтверждение каждого вызова моделью. Для инструментов, управляющих вводом, укажите также `controlsComputer: true`, чтобы действовали режим управления ПК и остановка по Tab. Пароли редактируются в диалоге плагина. Событие `plugin:settings` получает владелец настройки.

`host.signal` прерывается при выключении плагина, а `ctx.signal` в `host.chat.intercept(ctx => …)` также реагирует на кнопку «Остановить». Передавайте сигнал асинхронным операциям. ZIP содержит обычные файлы и папки. Пределы архива составляют 128 МиБ при загрузке, 512 МиБ после распаковки и 20 000 записей.
