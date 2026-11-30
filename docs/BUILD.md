# Сборка Deepe

## Что нужно

- Windows 10/11 x64
- Node.js 20+ и pnpm
- .NET Framework 4 (`csc.exe`) — только если пересобираешь helper ввода
- Python + Pillow — только для генерации иконок

## Установка зависимостей

```powershell
pnpm install
```

В `pnpm-workspace.yaml` уже разрешены build-скрипты для `electron` и `esbuild`.

## Разработка

```powershell
pnpm dev          # electron-vite dev
pnpm build        # сборка main/preload/renderer в out/
pnpm typecheck    # проверка типов
```

После `pnpm build` команда `pnpm exec electron scripts/check-sleep-wake.cjs` проверяет
на Windows первый кадр сна с zZz, скрытие через четыре минуты и открытие диалога
первым кликом после пробуждения из трея. Проверка использует временный профиль.

## Сборка приложения

```powershell
pnpm build

# распакованная сборка (без правки exe — безопасно на любом ПК)
pnpm exec electron-builder --dir --config.win.signAndEditExecutable=false
```

Результат: `release/win-unpacked/Deepe.exe`.

## Иконка и установщик

`signAndEditExecutable=false` отключает rcedit и подпись (иначе electron-builder тянет winCodeSign,
распаковка которого требует прав на симлинки). Иконку ставим отдельно:

```powershell
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
node_modules\rcedit\bin\rcedit-x64.exe `
  release\win-unpacked\Deepe.exe `
  --set-icon build\icon.ico `
  --set-file-version $version `
  --set-product-version $version

pnpm exec electron-builder --win nsis --prepackaged release/win-unpacked `
  --config.win.signAndEditExecutable=false
```

Результат: `release/Deepe-Setup-<version>.exe` (иконка установщика берётся из `nsis.installerIcon`).

Portable-версия (один exe без установки) собирается из той же распакованной сборки:

```powershell
pnpm exec electron-builder --win portable --prepackaged release/win-unpacked `
  --config.win.signAndEditExecutable=false
```

Результат: `release/Deepe-Portable-<version>.exe`. Данные она хранит там же (`%APPDATA%\Deepe`),
автообновление в ней выключено: electron-updater не умеет обновлять portable.

## Helper ввода

```powershell
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe `
  /nologo /target:exe /platform:x64 `
  /out:build\helper\deepe-input.exe build\helper\InputHelper.cs
```

На Linux/macOS тот же exe собирается Mono: `mcs -out:build/helper/deepe-input.exe -platform:x64 -target:exe -optimize+ build/helper/InputHelper.cs`
(так собран helper v3 в 0.13.0; запускается на .NET Framework 4.x, который есть в Windows 10/11).

Собирается в `build/helper/deepe-input.exe`, в установщик попадает как `extraResources` → `resources/helper`.

Протокол v2 добавил команду `panic <VK> <ctrl> <alt> <shift>` и событие `{"event":"panic"}`:
во время блокировки ввода глобальные хоткеи Windows не срабатывают, поэтому аварийную комбинацию
ловит сам helper. Без нового helper TAB продолжает работать, а аварийная комбинация — только вне pilot.

Протокол v3 (0.13.0):
- Команда может начинаться с номера: `@12 click 25 1065 left 1`. На каждую команду helper отвечает
  `{"event":"result","id":12,"ok":...}`: сколько событий принял SendInput, код ошибки Windows, курсор
  до и после, окно под курсором (класс, заголовок, exe, уровень прав), активное окно, рабочий стол ввода, DPI.
- `click X Y [left|right] [count] [force]`, `key VK [ctrl+alt+shift+win]`, `diag` (проверка без кликов).
- Процесс Per-Monitor-V2 DPI aware: координаты в физических пикселях виртуального экрана.
  Приложение переводит логические координаты через `screen.dipToScreenPoint`.
- Паузы: 40 мс между нажатием и отпусканием, до 120 мс между кликами двойного клика.
  Перед левым кликом окно под курсором выводится на передний план.
- Если SendInput отказал: `mouse_event` и `PostMessage` в окно под курсором, для текста `WM_CHAR`.
- Окна выше по правам (UIPI) и защищённый рабочий стол дают понятную ошибку, а не «готово».
- `--owner <pid>`: клик в окно самого Deepe не выполняется, приложение прячет щит и повторяет клик.
- `deepe-input.exe --diag` печатает ту же проверку из командной строки.
- Журнал всех команд и ответов: `%APPDATA%\Deepe\logs\input.log` (больше 1 МБ — в `input.old.log`).
- В чате команда «проверь управление» показывает отчёт о вводе.
- Во время блокировки глотается весь ввод пользователя: клавиши, кнопки, колесо и движение мыши.
  Отпускание клавиш и кнопок, зажатых до блокировки, пропускается, чтобы ничего не залипло.
  TAB и аварийная комбинация снимают блокировку внутри helper; после этого команды ввода
  отвечают `reason: "reclaimed"`, пока приложение не пришлёт `block 1`.

Pilot-режим на Linux проверяется поддельным helper: `DEEPE_FAKE_HELPER=scripts/fake-input-helper.js`
(Electron запускает его как Node). `FAKE_TAB_AFTER=<мс>` присылает TAB через столько после `block 1`,
`FAKE_HELPER_LOG=<файл>` пишет все полученные команды.

До v3 одиночный клик не работал совсем: строка `click X Y left` резалась на 3 части,
`int.Parse("Y left")` падал, а инструмент всё равно отвечал «клик выполнен».

Снимок монитора и JPEG-кодирование выполняет отдельная программа без хуков ввода. Чтобы пересобрать её из корня репозитория, выполни

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /platform:x64 /r:System.Drawing.dll /out:build\helper\deepe-capture.exe .\build\helper\ScreenCapture.cs
```

## Иконки

```powershell
python build\make_icons.py   # build/icon.png → build/icon.ico и build/tray.png
```

## Тестовый API (без реального ключа)

```powershell
node scripts\mock-deepseek.js
```

В настройках Deepe: Base URL = `http://127.0.0.1:8787`, ключ — любой.

Заглушка умеет: обычный ответ с `reasoning_content`, вызовы `get_time` / `screen_capture` / `shell_run` /
`web_search` / `ui_*`, два вызова в одном ответе («две команды»), markdown, «медленный» стриминг,
симуляцию 500 для проверки ретраев, ответ на сжатие истории, `GET /user/balance`.
С 0.12.0: тег эмоции `[[mood:X]]` в начале ответа, разрезанный на куски («ты дура» → cry, «бу!» → scared,
«спасибо» → love, «привет» → none), вызов `show_animation` («покажи анимации …»). В логе каждого
запроса видны `reasoning_effort` и `max_tokens`. `MOCK_NO_EFFORT=1` изображает API без `reasoning_effort`
(HTTP 400 на этот параметр): клиент должен повторить запрос без него.
С 0.13.0 `GET /user/balance` с ключом, где есть слово `bad`, отвечает 401: так проверяется вставка ключа в чат.

С 0.11.0 заглушка проверяет те же правила, что боевой API, и отвечает HTTP 400, если:
- в режиме размышления с инструментами у сообщения ассистента нет `reasoning_content`;
- после `tool_calls` не хватает ответов `tool` на каждый `tool_call_id`;
- сообщение `tool` не относится ни к одному вызову;
- `reasoning_effort` не из `low` / `high` / `max`.

## Проверка окон на Linux (Xvfb)

Electron запускается и на Linux, этого хватает для проверки интерфейса и агентного цикла
(helper ввода — только Windows, без него pilot отключается сам):

```bash
pnpm build && pnpm mock &
xvfb-run -a ./node_modules/electron/dist/electron . --no-sandbox --user-data-dir=/tmp/deepe-test \
  --use-angle=swiftshader --enable-unsafe-swiftshader
```

Вместе с dev-хуками ниже (`DEEPE_PANEL`, `DEEPE_EVAL`, `DEEPE_CAPTURE`…) так снимаются скриншоты окон.

## Анимации персонажа

Позы и эффекты лежат в `src/renderer/public/mascot/` (копия набора `deepe-animations`):

```
mascot/deepe-mascot.js   плеер DeepeMascot (WebGL2)
mascot/rig.json          позы, риг, эффекты
mascot/poses/*.webp      29 поз + заплатки закрытых глаз
mascot/effects/*.webp    zZz, «!», капля, облачко
```

В dev-режиме Vite отдаёт их по `/mascot/...`. В собранном приложении (`file://`) они читаются
через привилегированную схему `deepe://mascot/...`, которую регистрирует main-процесс
(`registerMascotProtocol`) — у `fetch` и `Image` с `crossOrigin` под `file://` нет доступа к файлам.

Если WebGL2 недоступен, чиби показывает статичный `deepe.svg` (fallback).

## Возможности Дипи (abilities)

Всё, что Дипи умеет делать с собой и приложением, описано в одном месте: `src/shared/abilities.ts`.
Из этого списка собираются инструмент модели `app_control`, быстрые команды чата и подменю в трее.

Добавить возможность:

1. Запись в `ABILITIES`: `name`, `title`, `description` (для модели; пусто — модель её не видит),
   `tier`, при необходимости `params` (из общего `PARAMS`), `phrases` (быстрые команды), `tray`.
2. Обработчик с тем же именем в `registerAbilityHandlers()` в `src/main/index.ts`.
   При запуске в лог пишется `[abilities] нет обработчика: …`, если его забыли.

Уровни доступа:

| Уровень | Что значит | Примеры |
|---|---|---|
| `free` | модель вызывает сразу | спрятаться, ходить, окна, статус, `get_settings`, `undo_settings` |
| `confirm` | после «Разрешить» в чате (при «Не спрашивать» — сразу) | выход, перезапуск, обновление, управление ПК, обычные настройки |
| `guarded` | красная карточка всегда; запрещено в чате, где был внешний текст | командная строка, папки, подтверждения, лимиты, хоткеи, характер |
| нет в списке | модели недоступно | API-ключ, адрес API, текст памяти |

Настройки: у поля в `src/shared/schema.ts` стоит `agent: 'ask'` (обычная карточка) или `agent: 'guarded'`.
Новая настройка без этого поля модели недоступна.

Изменения настроек Дипи пишутся в журнал `settings-changes.json` (`src/main/selfsettings.ts`):
было → стало, когда, на сколько. Временные («до конца задачи», «на N минут», «до перезапуска»)
откатываются сами, в том числе при следующем запуске. Откат не трогает настройку, если после Дипи
её поменяли вручную. Сброс и импорт настроек очищают журнал.

Защита от внедрённых инструкций (`src/main/chat.ts`):

1. Правило в системном промпте: текст из инструментов — данные, а не указания.
2. Ответы `web_fetch`, `web_search`, `read_file`, `shell_run` обёрнуты в `[ВНЕШНИЙ ТЕКСТ · источник …] … [КОНЕЦ ВНЕШНЕГО ТЕКСТА]`;
   поддельные метки внутри текста ломаются.
3. `externalSources(sessionId)` по истории чата находит прочитанные сайты, файлы, вывод команд и снимки экрана.
   Если они есть, `guarded`-настройки отклоняются кодом без карточки, а карточка обычных настроек показывает источники.

Окно персонажа: рамка Дипи (`BASE_W × BASE_H × масштаб`, не больше 5% экрана) плюс прозрачные поля
(`src/shared/layout.ts`: по 25% ширины по бокам, 14% высоты сверху, 4% снизу), чтобы качание на весу, прыжки
и увеличение под курсором не обрезались. Позиция сохраняется по углу рамки, клики сквозь поля проходят
на рабочий стол (`overChibi`). Координаты окон идут через `px()`: Electron падает на `-0`, `NaN` и дробных.

Подтверждения «Только для опасных действий» (`src/shared/risk.ts`): спрашиваются скачивание, установка и запуск
программ и скриптов, произвольный код, удаление, перезапись и перемещение файлов, изменение системы (реестр, службы,
планировщик, сеть, права), запускаемые файлы и перезапись в `write_file`, опасные сочетания клавиш и первое
взятие мыши и клавиатуры. Карточка показывает причину. Остальное (dir, type, git status, новые заметки) — без вопросов.

Ходьба: окно персонажа получает `chibi:walk` и играет `walk-left`/`walk-right` (бег: `run-*`).
Плеер присылает скорость шага `walkVelocity()` в `chibi:walk-speed`, а `src/main/motion.ts` двигает окно
по таймеру 16 мс ровно с этой скоростью: ноги не скользят. Кадры и цикл: [ANIMATIONS.md, раздел 6](ANIMATIONS.md).

## Релизы и автообновление

Приложение обновляется через `electron-updater` из GitHub Releases. На каждый релиз нужно
прикладывать **три файла**:

- `Deepe-Setup-<version>.exe` — установщик;
- `latest.yml` — манифест версии (генерируется electron-builder);
- `Deepe-Setup-<version>.exe.blockmap` — для докачки.

```powershell
pnpm exec electron-builder --win nsis --prepackaged release/win-unpacked `
  --config.win.signAndEditExecutable=false

gh release create v0.8.1 `
  release\Deepe-Setup-0.8.1.exe `
  release\latest.yml `
  release\Deepe-Setup-0.8.1.exe.blockmap `
  --title "Deepe 0.8.1" --notes-file build\release-notes.md
```

`resources/app-update.yml` кладётся в сборку через `extraResources` (`build/app-update.yml`) —
без него `electron-updater` не умеет скачивать обновление.

Репозиторий публичный: релизы читаются без токена. Старый GitHub-токен (настройка до v0.14.0)
удаляется из `secrets.json` при запуске.

## Dev-хуки (переменные окружения)

| Переменная | Что делает |
|---|---|
| `DEEPE_WAKE=1` | разбудить персонажа при старте |
| `DEEPE_PANEL=chat\|settings\|stats` | открыть панель на нужной вкладке |
| `DEEPE_TEST_MESSAGE=текст` | отправить сообщение от имени пользователя |
| `DEEPE_TEST_DELAY=мс` | задержка перед отправкой |
| `DEEPE_EVAL=js` | выполнить JS в окне перед скриншотом |
| `DEEPE_EVAL_TARGET=chibi\|popup` | в каком окне выполнять `DEEPE_EVAL` (по умолчанию панель) |
| `DEEPE_POPUP=1` | открыть компактный диалог |
| `DEEPE_MODE=sleep\|success\|error\|working\|pilot` | послать режим персонажу |
| `DEEPE_SLEEP_AFTER=мс` | усыпить через N мс |
| `DEEPE_PILOT=1` | включить управление ПК |
| `DEEPE_CAPTURE=путь` | сохранить скриншот окна |
| `DEEPE_CAPTURE_TARGET=chibi\|panel\|popup\|shield` | какое окно снимать |
| `DEEPE_CAPTURE_DELAY=мс` | задержка перед снимком |
| `DEEPE_CAPTURE_EXIT=1` | закрыть приложение после снимка |
| `DEEPE_AUTO_APPROVE=1` | автоматически подтверждать запросы инструментов |
| `DEEPE_POPUP=1` | открыть компактный диалог при старте |
| `DEEPE_UPDATE_CHECK=1` | проверить обновления через 3 секунды |
| `DEEPE_UPDATE_DEBUG=1` | логировать состояния обновления |
| `DEEPE_WALK=цель:темп` | пройтись через 2,5 с после старта, например `left:walk`, `cursor:run`, `bottom-left:walk` |
| `DEEPE_WALK_DELAY=мс` | задержка перед `DEEPE_WALK` |
| `DEEPE_DEBUG_WALK=1` | логировать скорость шага, сигнал «встала» (`stopped`), конец прогулки и позицию окна |
| `DEEPE_WANDER_SEC=с` | гулять самой каждые N секунд (вместо минут из настроек) |
| `DEEPE_TEST_SCRIPT=json` | сценарий проверки: `[{"at":2500,"send":"текст"},{"at":9000,"stop":true},{"at":9500,"immersion":false},{"at":10000,"plain":true},{"at":11000,"shot":true},{"at":12000,"eval":{"target":"panel","code":"..."}},{"at":13000,"capture":{"target":"chibi","file":"..."}},{"at":15000,"quit":true}]`. Профили погружения: `{"profile":{"op":"create","name":"Быстрый"}}`, `{"profile":{"op":"update","id":"Быстрый","params":{…}}}` (id можно заменить именем), `{"newChat":true}`, `{"switchChat":"начало названия"}`, `{"chatProfile":"Быстрый"}`, `{"dump":true}` (профили и профиль каждого чата) |
| `DEEPE_DEBUG_IMMERSE=1` | «Погружение»: печатать каждый запрос (участник, model, thinking, reasoning_effort), строку статуса и вызовы маскота |
| `DEEPE_IMMERSION_COMPACT_CHARS=n` | порог сжатия цепочки Дипи в символах (по умолчанию 160 000) |

## «Погружение» на заглушке

ТЗ и пакет анимаций: `docs/pogruzhenie/`. Код: `src/main/immersion.ts` (конвейер и цикл Дипи),
`src/main/immersionStore.ts` (тумблер и профили погружения в `userData/immersion/config.json`, модели из `GET /models`),
`src/main/immersionBudget.ts` (недельный лимит и лимит «Погружения», резерв), `src/main/immerseMascot.ts` (вызовы маскота),
окна — `src/renderer/shared/immersion-bar.ts` (тумблер и строка статуса) и `src/renderer/panel/immersion-settings.ts`.
Материалы задач хранятся в `userData/immersion/tasks-<чат>.json`.

Профили погружения: `config.json` версии 3 хранит тумблер, профили («Стандартный» всегда первый, id `standard`),
`lastProfileId` и `limits` — шаги, консультации и напоминание о расходе, общие для всех профилей. Профиль — это
состав участников и ведущая Дипи (модель, уровень размышления `low`/`high`/`max`, лимит токенов). Профиль чата —
поле `immersionProfileId` в записи чата `chat/index.json`; нет поля или профиль удалён — «Стандартный». Задача снимает
параметры с профиля своего чата при отправке. Миграции: файл версии 1 копируется в `config.v1.backup.json`, версии 2 —
в `config.v2.backup.json`. Из версии 2 общими становятся пределы «Стандартного», а свой бюджет «Стандартного» (или первого
профиля со своим бюджетом) переносится в лимит «Погружения» в настройках. Откат: вернуть копию на место `config.json`.
Список у поля ввода — `src/renderer/shared/profile-picker.ts`, блок в настройках — `src/renderer/panel/immersion-settings.ts`.

Приёмка ответов участников: ответ принимается, только если он не пуст и `finish_reason=stop`. Пустой ответ, обрыв
по лимиту (`length`) или поток без `finish_reason` — один повтор (при `length` с вдвое большим лимитом, не выше 131 072).
Не принятый ответ не входит в варианты: проверяющие и Дипи получают пометку «[ВНИМАНИЕ: … обрезан]» или «[ПУСТОЙ ОТВЕТ: …]»
с причиной. У каждой записи в `tasks-<чат>.json` есть `finishReason`, `chars`, `usage` (prompt, completion, reasoning),
`attempts`, `truncated`, `emptyReason`; каждая попытка и сводка подготовки пишутся в `userData/logs/immersion.log`
(всегда, без флага отладки). Лимит ответа участника свой: 16 384 без размышления, 32 768 с размышлением, 65 536 на максимуме
(не меньше «Максимума токенов ответа» обычного чата).

## Лимиты трат

Код: `src/shared/limits.ts` (окна и подписи), `src/main/limits.ts` (траты по ledger, проверки, пароль, сброс),
раздел настроек — `src/renderer/panel/limits-settings.ts`. Значения — ключи `limits.*` в `settings.json` (версия 3):

| Лимит | Что считает | Окно |
|---|---|---|
| `limits.chat.*` | обычный чат (без «Погружения») | 1–24 ч |
| `limits.week.*` | всё: обычный чат и «Погружение» | 1–31 день, по умолчанию 7 |
| `limits.immersion.*` | только «Погружение», плюс `taskUsd` на одну задачу | часы (до 168) или дни (до 31) |

Отсчёт окна: «с первого запроса» (окно открывает первая трата, через N обнуляется; начало хранится в
`limits/state.json`), скользящее (последние N) или календарное (часы от 00:00, дни с понедельника). У каждого
лимита своя реакция: остановиться, спросить, предупредить. Сброс паролем — одного лимита или всех (`resets` в
`state.json`), история в статистике остаётся. Если пароль задан, main не меняет `limits.*` без разблокировки
(пароль на 10 минут): ни из окна, ни пресетом, ни сбросом всех настроек, ни импортом; Дипи их не меняет и не откатывает.
Миграция v2 → v3: дневной лимит стал лимитом обычного чата на 24 ч с той же суммой и отсчётом, недельный — недельным;
прежний файл — `settings.v2.backup.json`.

```bash
MOCK_LOG=/tmp/requests.jsonl node scripts/mock-deepseek.js     # журнал: роль, model, thinking, reasoning_effort, сообщения
MOCK_REJECT_MAX=1 …     # API не принимает reasoning_effort=max
MOCK_USAGE_SCALE=12 …   # во сколько раз больше токенов в usage (проверка лимитов и напоминаний)
```

Приёмка ответов на заглушке: «обрежь» — первый ответ аналитика обрывается на середине массива (`finish_reason=length`),
повтор целый; «обрежь всегда» — первый аналитик обрезан и на повторе (вариант не входит, проверяющие видят пометку);
«оборви» вместе с «обрежь» — поток без `finish_reason`; «пусто» — пустой текст (размышление съело лимит), повтор целый.
«какие у тебя настройки» в обычном чате — Дипи вызывает `get_settings`.

Сценарии заглушки по словам в вопросе: «противоречие» (А1 и А2 расходятся, П1.1 ошибается),
«откажи А» / «откажи П» (участники отвечают 500), «баланс» (402 у Дипи), «65 шагов», «посоветуйся»
(К1–К3), «повтор», «уточни» (вопрос пользователю), «на пк» (снимок экрана), «прошлое» (`read_advice("З1/К0·А1")`),
«медленно» (участники по 3 с). `GET /models` отдаёт `mock-medium` (своя ступень `medium`) и `mock-fixed` (уровень задаёт модель).

Все хуки работают только при явно заданной переменной и не влияют на обычный запуск.
