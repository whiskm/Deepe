// Поддельный helper ввода для проверки pilot-режима на Linux (настоящий helper — только Windows).
// Запуск: DEEPE_FAKE_HELPER=scripts/fake-input-helper.js, Deepe стартует его через ELECTRON_RUN_AS_NODE.
// FAKE_TAB_AFTER=<мс> — через столько после «block 1» прислать событие TAB, как будто пользователь нажал его.
// FAKE_HELPER_LOG=<файл> — сюда пишется каждая полученная команда.
// FAKE_CLICK_CHANGED=1 — click/key/type отвечают changed:true (по умолчанию false — «видимой реакции нет»).
// FAKE_CLICK_SCREEN_CHANGED=1: changed:false, но changedScreen:true (экран изменился где-то ещё).
// FAKE_RECT_SHIFT=1 — второй и последующие rect/focus отвечают сдвинутым окном (+20,+20): проверка «координаты устарели».
// FAKE_UIA_COVERED=1: uia_click отвечает, что элемент закрыт другим окном (reason covered).
// uia по заголовку: «Electron» отвечает деревом из безымянных Pane (UIA бесполезен), «Many» 150 кнопками.
// FAKE_TAB_ON=2,5: пользователь нажимает TAB посреди 2-го и 5-го действия ввода (move/click/drag/key/type/scroll).
// drag: отвечает, что кнопка отпущена в целевой точке; changed и changedFrom как у click (FAKE_CLICK_CHANGED).
// FAKE_TAB_LATE=5: ответ на 5-е действие, прерванное TAB, приходит через 1,5 с после события TAB (настоящий helper
// ещё проверяет реакцию экрана), и пользователь успевает ответить на карточку паузы раньше.
const { appendFileSync } = require('node:fs')
const readline = require('node:readline')

const log = process.env.FAKE_HELPER_LOG
const tabAfter = Number(process.env.FAKE_TAB_AFTER || 0)
const clickChanged = process.env.FAKE_CLICK_CHANGED === '1'
const clickScreenChanged = process.env.FAKE_CLICK_SCREEN_CHANGED === '1'
const rectShift = process.env.FAKE_RECT_SHIFT === '1'
const uiaCovered = process.env.FAKE_UIA_COVERED === '1'
const tabOn = new Set(String(process.env.FAKE_TAB_ON || '').split(',').filter(Boolean).map(Number))
let inputCalls = 0
let rectCalls = 0
// окно «Shifty»: при каждом чтении UIA кнопка «Плывущая» уезжает на 30 px, «Исчезающая» есть только в нечётных чтениях
let shiftyReads = 0
let blocking = false
// как в настоящем helper: после TAB ввод от Deepe отклоняется до следующего «block 1»
let reclaimed = false
const tabLate = new Set(String(process.env.FAKE_TAB_LATE || '').split(',').filter(Boolean).map(Number))
let delayReply = 0
const emit = (obj) => {
  const line = `${JSON.stringify(obj)}\n`
  if (obj.event === 'result' && delayReply > 0) {
    setTimeout(() => process.stdout.write(line), delayReply)
    delayReply = 0
  } else process.stdout.write(line)
}
const window = { cls: 'FakeWindow', rootCls: 'FakeWindow', title: 'Fake window', pid: 1, exe: 'fake', il: 'medium' }
const winRect = () => (rectShift && rectCalls > 1 ? [30, 60, 400, 270] : [10, 40, 400, 270])

emit({ event: 'ready', version: 7, keyboard: true, mouse: true, pid: process.pid, dpiMode: 'fake', il: 'medium' })

const b64d = (s) => {
  try {
    return Buffer.from(s ?? '', 'base64').toString('utf8')
  } catch {
    return ''
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (log) appendFileSync(log, `${line}\n`)
  const parts = line.trim().split(/\s+/)
  let id = 0
  if (parts[0] && parts[0].startsWith('@')) id = Number(parts.shift().slice(1))
  const [cmd, ...args] = parts
  const result = { event: 'result', id, cmd, ok: true, desktop: 'Default', selfIl: 'medium', fg: window }
  if (['move', 'click', 'drag', 'key', 'type', 'scroll'].includes(cmd) && tabOn.has(++inputCalls) && blocking) {
    // TAB посреди действия: как настоящий helper, блокировка снята, действие прервано
    blocking = false
    reclaimed = true
    emit({ event: 'tab' })
    if (tabLate.has(inputCalls)) delayReply = 1500
  }
  switch (cmd) {
    case 'block':
      blocking = args[0] === '1'
      if (blocking) reclaimed = false
      emit({ ...result, blocking, hookKeyboard: true, hookMouse: true })
      if (blocking && tabAfter > 0) {
        setTimeout(() => {
          if (!blocking) return
          blocking = false
          reclaimed = true
          emit({ event: 'tab' })
        }, tabAfter)
      }
      break
    case 'move':
      if (reclaimed) emit({ event: 'result', id, cmd, ok: false, reason: 'reclaimed' })
      else emit({ ...result, sent: 2, expected: 2, method: 'sendinput', under: window, blocking })
      break
    case 'click':
    case 'key':
    case 'type':
    case 'scroll':
      if (reclaimed) emit({ event: 'result', id, cmd, ok: false, reason: 'reclaimed' })
      else {
        // v4: имитация хэша области до/после действия
        const changed = cmd === 'scroll' ? undefined : clickChanged
        const extra = cmd === 'scroll' ? {} : { hashBefore: 'aaaaaaaaaaaaaaaa', hashAfter: clickChanged ? 'bbbbbbbbbbbbbbbb' : 'aaaaaaaaaaaaaaaa', changed, changedScreen: clickChanged || clickScreenChanged }
        emit({ ...result, sent: 2, expected: 2, method: 'sendinput', under: window, blocking, ...extra })
      }
      break
    case 'drag': {
      if (reclaimed) {
        emit({ event: 'result', id, cmd, ok: false, reason: 'reclaimed' })
        break
      }
      const [x1, y1, x2, y2] = args.slice(0, 4).map(Number)
      emit({
        ...result,
        from: [x1, y1],
        target: [x2, y2],
        after: [x1, y1],
        reached: true,
        end: [x2, y2],
        endMiss: 0,
        button: args[4] === 'right' ? 'right' : 'left',
        under: window,
        drop: window,
        steps: 12,
        sent: 2,
        expected: 2,
        method: 'sendinput',
        blocking,
        hashBefore: 'aaaaaaaaaaaaaaaa',
        hashAfter: clickChanged ? 'bbbbbbbbbbbbbbbb' : 'aaaaaaaaaaaaaaaa',
        changed: clickChanged,
        changedFrom: clickChanged
      })
      break
    }
    case 'focus': {
      const query = b64d(args[0])
      const client = winRect()
      emit({ ...result, cmd: 'focus', query, ok: true, window, rect: [client[0], client[1] - 30, 400, 300], client, focused: true })
      break
    }
    case 'rect': {
      const query = b64d(args[0])
      rectCalls += 1
      const client = winRect()
      emit({ ...result, cmd: 'rect', query, ok: true, window, rect: [client[0], client[1] - 30, 400, 300], client })
      break
    }
    case 'uia': {
      const query = b64d(args[0])
      if (/electron/i.test(query)) {
        const panes = Array.from({ length: 11 }, (_, i) => ({ type: i % 3 ? 'ControlType.Pane' : 'ControlType.Group', name: '', x: 20 + i, y: 60 + i, w: 300, h: 200 }))
        emit({ ...result, cmd: 'uia', ok: true, count: 12, elements: [{ type: 'ControlType.Window', name: 'Electron app', x: 10, y: 10, w: 400, h: 300 }, ...panes] })
        break
      }
      if (/dupes/i.test(query)) {
        // два элемента «Сохранить»: клик по имени отказывает, клик по номеру попадает в нужный
        const box = (type, name, x, y, w) => ({ type: `ControlType.${type}`, name, x, y, w, h: 24 })
        const elements = [
          box('Window', 'Dupes dialog', 10, 10, 400), box('Button', 'Сохранить', 20, 60, 80), box('MenuItem', 'Сохранить', 20, 200, 120),
          box('Button', 'Отмена', 110, 100, 80), box('Edit', '', 20, 150, 200)
        ]
        emit({ ...result, cmd: 'uia', ok: true, count: elements.length, elements })
        break
      }
      if (/shifty/i.test(query)) {
        shiftyReads += 1
        const elements = [
          { type: 'ControlType.Window', name: 'Shifty', x: 10, y: 10, w: 400, h: 300 },
          { type: 'ControlType.Button', name: 'Плывущая', x: 20 + 30 * (shiftyReads - 1), y: 60, w: 80, h: 24 },
          ...(shiftyReads % 2 === 1 ? [{ type: 'ControlType.Button', name: 'Исчезающая', x: 20, y: 120, w: 80, h: 24 }] : [])
        ]
        emit({ ...result, cmd: 'uia', ok: true, count: elements.length, elements })
        break
      }
      if (/mixed/i.test(query)) {
        // диалог с безымянными контейнерами: они скрываются, именованные кнопки идут первыми
        const box = (type, name, y) => ({ type: `ControlType.${type}`, name, x: 20, y, w: 120, h: 24 })
        const elements = [
          box('Window', 'Mixed dialog', 10), box('Pane', '', 30), box('Text', 'Подпись', 40), box('Group', '', 50), box('Pane', '', 60),
          box('Edit', '', 70), box('Custom', '', 80), box('Button', 'ОК', 90), box('CheckBox', 'Запомнить', 120)
        ]
        emit({ ...result, cmd: 'uia', ok: true, count: elements.length, elements })
        break
      }
      if (/many/i.test(query)) {
        const buttons = Array.from({ length: 150 }, (_, i) => ({ type: 'ControlType.Button', name: `Кнопка ${i + 1}`, x: 20, y: 60 + i * 2, w: 80, h: 20 }))
        emit({ ...result, cmd: 'uia', ok: true, count: 151, elements: [{ type: 'ControlType.Window', name: 'Many buttons', x: 10, y: 10, w: 400, h: 300 }, ...buttons] })
        break
      }
      emit({
        ...result,
        cmd: 'uia',
        ok: true,
        count: 4,
        calibDx: 3,
        calibDy: -2,
        elements: [
          { type: 'ControlType.Window', name: 'Fake window', x: 10, y: 10, w: 400, h: 300 },
          { type: 'ControlType.Button', name: 'Сохранить', x: 110, y: 100, w: 80, h: 24 },
          { type: 'ControlType.Edit', name: '', x: 20, y: 60, w: 360, h: 30 },
          { type: 'ControlType.MenuItem', name: 'Невидимая', x: 0, y: 0, w: 0, h: 0, p: 'invoke' }
        ]
      })
      break
    }
    case 'uia_click': {
      const kind = b64d(args[1])
      const needle = b64d(args[2])
      if (uiaCovered) {
        emit({ ...result, cmd: 'uia_click', kind, needle, ok: false, reason: 'covered', element: needle, elementType: 'ControlType.Button', coveredBy: { ...window, title: 'Всплывающее окно', pid: 2 } })
        break
      }
      if (needle === 'Невидимая') {
        emit({ ...result, cmd: 'uia_click', kind, needle, ok: true, invoked: true, method: 'invoke', element: 'Невидимая', elementType: 'ControlType.MenuItem' })
        break
      }
      emit({
        ...result,
        cmd: 'uia_click',
        kind,
        needle,
        ok: true,
        element: needle || 'Сохранить',
        elementType: 'ControlType.Button',
        elementRect: [110, 100, 80, 24],
        sent: 2,
        expected: 2,
        method: 'sendinput',
        under: window,
        fgAfter: window,
        hashBefore: 'aaaaaaaaaaaaaaaa',
        hashAfter: clickChanged ? 'bbbbbbbbbbbbbbbb' : 'aaaaaaaaaaaaaaaa',
        changed: clickChanged
      })
      break
    }
    case 'where':
      emit({ event: 'pos', id, x: 10, y: 10 })
      break
    case 'quit':
      process.exit(0)
      break
    default:
      emit({ ...result, ok: cmd === 'panic' || cmd === 'diag' })
  }
})
