// Поддельный helper ввода для проверки pilot-режима на Linux (настоящий helper — только Windows).
// Запуск: DEEPE_FAKE_HELPER=scripts/fake-input-helper.js, Deepe стартует его через ELECTRON_RUN_AS_NODE.
// FAKE_TAB_AFTER=<мс> — через столько после «block 1» прислать событие TAB, как будто пользователь нажал его.
// FAKE_HELPER_LOG=<файл> — сюда пишется каждая полученная команда.
// FAKE_CLICK_CHANGED=1 — click/key/type отвечают changed:true (по умолчанию false — «видимой реакции нет»).
// FAKE_CLICK_SCREEN_CHANGED=1 — changed:false, но changedScreen:true (сработало в другой части экрана).
const { appendFileSync } = require('node:fs')
const readline = require('node:readline')

const log = process.env.FAKE_HELPER_LOG
const tabAfter = Number(process.env.FAKE_TAB_AFTER || 0)
const clickChanged = process.env.FAKE_CLICK_CHANGED === '1'
const clickScreenChanged = process.env.FAKE_CLICK_SCREEN_CHANGED === '1'
let blocking = false
// как в настоящем helper: после TAB ввод от Deepe отклоняется до следующего «block 1»
let reclaimed = false
const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`)
const window = { cls: 'FakeWindow', rootCls: 'FakeWindow', title: 'Fake window', pid: 1, exe: 'fake', il: 'medium' }

emit({ event: 'ready', version: 5, keyboard: true, mouse: true, pid: process.pid, dpiMode: 'fake', il: 'medium' })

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
    case 'focus':
    case 'rect': {
      const query = b64d(args[0])
      emit({ ...result, cmd, query, ok: true, window, rect: [10, 10, 400, 300], client: [10, 40, 400, 270] })
      break
    }
    case 'uia':
      emit({
        ...result,
        cmd: 'uia',
        ok: true,
        count: 3,
        elements: [
          { type: 'ControlType.Window', name: 'Fake window', x: 10, y: 10, w: 400, h: 300 },
          { type: 'ControlType.Button', name: 'Сохранить', x: 110, y: 100, w: 80, h: 24 },
          { type: 'ControlType.Edit', name: '', x: 20, y: 60, w: 360, h: 30 }
        ]
      })
      break
    case 'uia_click': {
      const kind = b64d(args[1])
      const needle = b64d(args[2])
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
