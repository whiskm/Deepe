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
node_modules\rcedit\bin\rcedit-x64.exe `
  release\win-unpacked\Deepe.exe `
  --set-icon build\icon.ico `
  --set-file-version "0.7.1" `
  --set-product-version "0.7.1"

pnpm exec electron-builder --win nsis --prepackaged release/win-unpacked `
  --config.win.signAndEditExecutable=false
```

Результат: `release/Deepe-Setup-<version>.exe` (иконка установщика берётся из `nsis.installerIcon`).

## Helper ввода

```powershell
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe `
  /nologo /target:exe /platform:x64 `
  /out:build\helper\deepe-input.exe build\helper\InputHelper.cs
```

Собирается в `build/helper/deepe-input.exe`, в установщик попадает как `extraResources` → `resources/helper`.

## Иконки

```powershell
python build\make_icons.py   # build/icon.png (256) и build/tray.png (32)
python build\ico.py          # build/icon.ico из icon.png
```

## Тестовый API (без реального ключа)

```powershell
node scripts\mock-deepseek.js
```

В настройках Deepe: Base URL = `http://127.0.0.1:8787`, ключ — любой.

Заглушка умеет: обычный ответ с `reasoning_content`, вызовы `get_time` / `screen_capture` / `shell_run` /
`ui_*`, markdown, «медленный» стриминг, симуляцию 500 для проверки ретраев, ответ на сжатие истории.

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

Приватный репозиторий: обновления требуют GitHub-токен (Настройки → Система → «GitHub-токен для
обновлений», PAT с доступом к релизам). Токен хранится через DPAPI. Если репозиторий публичный,
токен не нужен.

## Dev-хуки (переменные окружения)

| Переменная | Что делает |
|---|---|
| `DEEPE_WAKE=1` | разбудить персонажа при старте |
| `DEEPE_PANEL=chat\|settings\|stats` | открыть панель на нужной вкладке |
| `DEEPE_TEST_MESSAGE=текст` | отправить сообщение от имени пользователя |
| `DEEPE_TEST_DELAY=мс` | задержка перед отправкой |
| `DEEPE_EVAL=js` | выполнить JS в панели перед скриншотом |
| `DEEPE_MODE=sleep\|success\|error\|working\|pilot` | послать режим персонажу |
| `DEEPE_SLEEP_AFTER=мс` | усыпить через N мс |
| `DEEPE_PILOT=1` | включить управление ПК |
| `DEEPE_FAKE_FULLSCREEN=1` | сымитировать полноэкранное приложение |
| `DEEPE_CAPTURE=путь` | сохранить скриншот окна |
| `DEEPE_CAPTURE_TARGET=chibi\|panel\|menu\|point\|shield` | какое окно снимать |
| `DEEPE_CAPTURE_DELAY=мс` | задержка перед снимком |
| `DEEPE_CAPTURE_EXIT=1` | закрыть приложение после снимка |
| `DEEPE_AUTO_APPROVE=1` | автоматически подтверждать запросы инструментов |
| `DEEPE_POPUP=1` | открыть компактный диалог при старте |
| `DEEPE_UPDATE_CHECK=1` | проверить обновления через 3 секунды |
| `DEEPE_UPDATE_DEBUG=1` | логировать состояния обновления |

Все хуки работают только при явно заданной переменной и не влияют на обычный запуск.
