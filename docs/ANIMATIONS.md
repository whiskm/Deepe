# Анимационные ассеты для Дипи — ТЗ для Codex

Цель: сделать набор ассетов, из которых приложение соберёт живые анимации без искажения арта.

## 0. Формат: SVG не обязателен

Приложение работает в Chromium, поэтому подойдёт любой веб-формат. Варианты по убыванию удобства:

| Формат | Как отдавать | Плюсы | Минусы |
|---|---|---|---|
| **SVG-позы** (рекомендуется) | `happy.svg`, `sleep-a.svg` … | резкость на любом DPI, маленький вес, можно перекрашивать | сложнее рисовать много поз |
| **PNG-спрайт-лист** | один файл на анимацию: кадры в ряд, прозрачный фон | любой художник/генератор, легко проверить | крупнее файлы, при 2× масштабе ~1 МБ на анимацию |
| **APNG / WebP (animated)** | один файл на состояние | проще всего интегрировать | нельзя плавно смешивать кадры, только цельный цикл |
| **Lottie (JSON)** | `.json` из After Effects / LottieFiles | очень плавно, вектор | нужен плеер `lottie-web`, вес |
| **Rive (`.riv`)** | файл + state machine | интерактивность, но нужен рантайм | избыточно для текущей задачи |

**Общие требования для любого формата:**
- холст 600×656 (для растров — 2×, то есть 1200×1312 на кадр);
- прозрачный фон, персонаж в той же позе и на том же месте, что в `deepe.svg`;
- одинаковый масштаб и точка опоры между файлами/кадрами — иначе при смене состояния будет дёрганье;
- имя файла = имя состояния из манифеста; для спрайт-листов — `happy.png` + строка в манифесте;
- вес одной анимации — до ~5 МБ.

Если Codex делает спрайт-листы, в манифесте достаточно указать кадры:

```json
{
  "animations": {
    "happy": { "file": "happy.png", "frames": 6, "fps": 12, "loop": false, "holdMs": 900 },
    "sleep": { "file": "sleep.png", "frames": 4, "fps": 3, "loop": true }
  }
}
```

Плеер для спрайтов я сделаю сам (CSS `steps()` или canvas), от художника нужны только кадры.

## 1. Технические требования для SVG (обязательно)

- `viewBox="0 0 600 656"`, тот же масштаб и положение персонажа, что в базовом `deepe.svg`.
  Ничего не сдвигать и не масштабировать между файлами — иначе при смене кадров будет «дёрганье».
- Прозрачный фон. Без `<image>`, `<filter>`, `<mask>`, `<clipPath>`, `<style>` и CSS-анимаций внутри.
- Сохранить палитру, толщину обводки (2.6), стиль. Силуэт не меняется, кроме той части, которая анимируется.
- Стабильные `id` слоёв, как в базовом файле:
  `tail`, `legs`, `skirt`, `far-hand`, `sailor-smock`, `hair-back`, `fins` (`fin-left`, `fin-right`),
  `face`, `eyes` (`eye-left`, `eye-right`), `mouth`, `hair-front`, `star-clip`, `waving-hand`, `motion-marks`.
- Каждая поза — отдельный `.svg` в папке `animations/`, имена kebab-case по списку ниже.
- Слои (если делаем плавную анимацию) — в `animations/layers/`.
- В каждом файле — невидимые якоря (точки вращения), можно в конце документа:
  ```svg
  <g id="anchors" opacity="0">
    <circle id="pivot-neck" cx="300" cy="360" r="1" fill="none"/>
    <circle id="pivot-tail" cx="200" cy="470" r="1" fill="none"/>
    <circle id="pivot-wrist-left" cx="196" cy="330" r="1" fill="none"/>
    <circle id="pivot-shoulder-left" cx="215" cy="400" r="1" fill="none"/>
    <circle id="pivot-shoulder-right" cx="385" cy="400" r="1" fill="none"/>
  </g>
  ```
- Манифест `animations/manifest.json` (см. §2).

## 2. Манифест

```json
{
  "version": 1,
  "base": "deepe.svg",
  "animations": {
    "idle":    { "files": ["idle-a.svg", "idle-b.svg"], "fps": 2, "loop": true, "fade": 300 },
    "blink":   { "files": ["blink.svg"], "holdMs": 120, "fade": 0 },
    "happy":   { "files": ["happy.svg"], "holdMs": 900, "fade": 150 },
    "sleep":   { "files": ["sleep-a.svg", "sleep-b.svg"], "fps": 0.5, "loop": true },
    "thinking":{ "files": ["thinking.svg"], "fade": 150 },
    "wave":    { "files": ["wave-a.svg", "wave-b.svg"], "fps": 4, "loop": true },
    "error":   { "files": ["sad.svg"], "holdMs": 1200, "fade": 150 }
  },
  "layers": {
    "pupils":      "layers/pupils.svg",
    "eyes-closed": "layers/eyes-closed.svg",
    "eyes-happy":  "layers/eyes-happy.svg",
    "eyes-wide":   "layers/eyes-wide.svg",
    "mouth-open":  "layers/mouth-open.svg",
    "mouth-o":     "layers/mouth-o.svg",
    "mouth-flat":  "layers/mouth-flat.svg",
    "brows-up":    "layers/brows-up.svg",
    "brows-sad":   "layers/brows-sad.svg",
    "arm-left-up": "layers/arm-left-up.svg",
    "arm-right-up":"layers/arm-right-up.svg",
    "tail-1":      "layers/tail-1.svg",
    "tail-2":      "layers/tail-2.svg",
    "tail-3":      "layers/tail-3.svg"
  }
}
```

`fade` — кроссфейд между кадрами в мс, `holdMs` — сколько держать кадр, `fps` — частота кадров.

## 3. Список поз (файлы)

### Жизнь и фон
1. `idle-a.svg`, `idle-b.svg` — вдох/выдох, отличие только в корпусе и плечах (1–2 мм), для покадрового дыхания.
2. `blink.svg` — глаза закрыты (ресницы вниз), остальное как в базовом.
3. `look-left.svg`, `look-right.svg` — голова и зрачки в сторону, корпус неподвижен.
4. `wave-a.svg`, `wave-b.svg` — два положения машущей руки (кисть/предплечье).
5. `ear-twitch.svg` — плавники-уши подёрнулись.
6. `tail-1.svg`, `tail-2.svg`, `tail-3.svg` — фазы покачивания хвоста (если хвост не выносится слоем).

### Эмоции
7. `happy.svg` — прищур и улыбка.
8. `laugh.svg` — рот открыт, глаза закрыты, лёгкий наклон назад.
9. `surprised.svg` — широкие глаза, рот «о».
10. `thinking.svg` — рука у подбородка, взгляд вверх.
11. `sad.svg` — брови домиком, уголки рта вниз.
12. `permission.svg` — рука поднята, ждёт разрешения.
13. `sleep-a.svg`, `sleep-b.svg` — глаза закрыты, голова опущена, две фазы дыхания.
14. `waking.svg` — потягивание, глаза полуоткрыты.
15. `yawn.svg` — зевота.
16. `celebrate.svg` — руки вверх, радость.
17. `dragged.svg` — «висит»: руки вверх, ноги вниз.
18. `listening.svg` — внимательный взгляд, лёгкий наклон вперёд.

### Работа агента
19. `read.svg` — держит лист или планшет.
20. `type.svg` — руки на клавиатуре.
21. `search.svg` — лупа в руке.
22. `look-screen.svg` — наклон к экрану, глаза широко.
23. `pilot.svg` — решительная поза, рука на невидимой мыши.
24. `tab-pressed.svg` — настороженность/испуг.
25. `relieved.svg` — облегчение, выдох.
26. `low-limit.svg` — грустная, смотрит на кошелёк.

### Эффекты (прозрачные, поверх персонажа)
27. `effects/zzz.svg` — «zZz».
28. `effects/sparkles.svg` — искры.
29. `effects/exclamation.svg` — «!».
30. `effects/sweat.svg` — капля пота.
31. `effects/thought.svg` — облачко мыслей.
32. `effects/motion.svg` — штрихи движения.

### Слои для плавной анимации (альтернатива покадровой)
33. `layers/pupils.svg` — только зрачки (для взгляда за курсором).
34. `layers/eyes-closed.svg`, `eyes-happy.svg`, `eyes-wide.svg`.
35. `layers/mouth-smile.svg`, `mouth-open.svg`, `mouth-o.svg`, `mouth-flat.svg`.
36. `layers/brows-neutral.svg`, `brows-up.svg`, `brows-sad.svg`, `brows-angry.svg`.
37. `layers/arm-left-down.svg`, `arm-left-up.svg`, `arm-left-wave.svg`, `arm-left-chin.svg`,
    `arm-right-down.svg`, `arm-right-up.svg`, `arm-right-type.svg`.
38. `layers/tail-1.svg`, `tail-2.svg`, `tail-3.svg`.
39. `layers/hair-front-1.svg`, `hair-front-2.svg`, `hair-back-1.svg`, `hair-back-2.svg`.

## 4. Приоритет

1. `blink`, `sleep-a/b`, `happy`, `thinking`, `sad`, `permission`.
2. `wave-a/b`, `look-left/right`, `tail-1..3`, `idle-a/b`.
3. `read`, `type`, `search`, `look-screen`, `pilot`.
4. Эффекты и слои для плавных движений.

## 5. Чего делать не нужно

- Не менять размер холста и положение персонажа.
- Не встраивать свои CSS-анимации: анимацией управляет приложение.
- Не использовать фильтры/градиентные маски на анимируемых частях — это ломает производительность.
- Не переименовывать существующие слои: приложение ищет их по `id`.

## 6. Ходьба и бег (набор анимаций 0.15.0)

Приложение двигает окно, плеер играет `walk-right` / `walk-left` (ходьба) и `run-right` / `run-left` (бег).
Бег использует те же кадры: цикл в 1,75 раза чаще (`RUN_RATE` в `deepe-mascot.js`), корпус наклонён вперёд,
позади «штрихи» движения. Бег, `face(dir)`, `walkRate`, `zoom` и `DRAG_MAX_ROT` добавлены в плеер приложением:
при замене `deepe-mascot.js` их нужно перенести.

**Кадры:** по 8 на сторону (`poses/walk-r1…r8.webp`, `walk-l1…l8.webp`), у каждого кадра своя заплатка
моргания (`@blink-walk-*`). Старт и остановка через позу 3/4 (`turn-r`, `turn-l`), разворот: 3/4 → анфас → 3/4.
Остановка всегда на кадре, где ноги рядом.

**Цикл в `rig.json → walk`:** `frames`, `ms` (длительность каждого кадра), `stride` (598 px рига за цикл в 1 с),
`adv` и `comp` (опорная ступня стоит на месте), `turn`, `turnIn`, `turnOut`.

**Как окно идёт в такт шагу:** плеер каждый кадр считает `walkVelocity()` (px/с) и при изменении
отправляет её в main (`chibi:walk-speed`). `src/main/motion.ts` двигает окно ровно с этой скоростью,
поэтому ноги не скользят. Пока Дипи трогается с места или разворачивается, скорость 0 и окно стоит.
С кадрами набора 0.15.0 шаг 1× даёт 0,47 ширины рамки Дипи в секунду в обе стороны.
Настройки → Прогулки → Скорость (0,5–2×) ускоряет и кадры, и окно. Дальняя цель ускоряет шаг до 2,6×,
чтобы прогулка уложилась в 20 с. Без WebGL (запасная картинка) окно едет с расчётной скоростью.

**Замена кадров:** положить новые webp в `poses/`, прописать позы и риги в `rig.json`,
поправить `walk.*.ms` и `stride`. Код менять не нужно, если имена `walk.right` / `walk.left` остаются.

Проверка: `DEEPE_WALK=left-edge:walk` или `left-edge:run` (см. BUILD.md) запускает прогулку через 2,5 с после старта.
