// Оболочка сайта без DOM: имя устройства, строка состояния, мост в панели, адрес окна плагина.
// Запуск: pnpm test:remote
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PcStatus } from '../../plugins/src/deepe.remote/shared/protocol.ts'
import { pluginFrameUrl } from '../../plugins/src/deepe.remote/web/src/frames.ts'
import { injectBridge } from '../../plugins/src/deepe.remote/web/src/panel.ts'
import { deviceName, isIos, statusLine } from '../../plugins/src/deepe.remote/web/src/text.ts'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const PIXEL = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'
const ANDROID_K = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'
const FIREFOX = 'Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0'
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36'
const CHROME_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1'

test('имя устройства из User-Agent', () => {
  assert.equal(deviceName(IPHONE), 'iPhone, Safari')
  assert.equal(deviceName(CHROME_IOS), 'iPhone, Chrome')
  assert.equal(deviceName(IPAD_DESKTOP), 'iPad, Safari')
  assert.equal(deviceName(PIXEL), 'Pixel 8, Chrome')
  assert.equal(deviceName(ANDROID_K), 'Android, Chrome', 'модель K скрыта браузером')
  assert.equal(deviceName(FIREFOX), 'Android, Firefox')
  assert.equal(deviceName(SAMSUNG), 'SM-S918B, Samsung Internet')
  assert.equal(deviceName(''), 'Телефон, браузер')
})

test('iOS: iPhone и iPad в режиме компьютера', () => {
  assert.equal(isIos(IPHONE), true)
  assert.equal(isIos(IPAD_DESKTOP), true)
  assert.equal(isIos(PIXEL), false)
  assert.equal(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'), false)
})

test('строка состояния по связи с сервером и ПК', () => {
  const now = new Date(2026, 11, 7, 15, 0).getTime()
  const at = new Date(2026, 11, 7, 14, 32).getTime()
  const pc = (status: Partial<PcStatus>): PcStatus => ({ online: true, state: 'online', since: at, ...status })
  const online = (p: PcStatus, secure = true, error = '') => statusLine({ kind: 'online', pc: p, secure, error }, now)

  assert.deepEqual(online(pc({})), { text: 'ПК в сети', tone: 'ok', retry: false })
  assert.equal(online(pc({ state: 'locked' })).text, 'ПК заблокирован, Дипи не видит экран')
  assert.deepEqual(online(pc({ online: false, state: 'sleep' })), { text: 'ПК уснул в 14:32', tone: 'off', retry: true })
  assert.equal(online(pc({ online: false, state: 'online' })).text, 'ПК не в сети с 14:32')
  assert.equal(online(pc({ online: false, state: 'online', since: 0 })).text, 'ПК ещё не подключался к серверу')
  assert.match(online(pc({ online: false, state: 'online', since: new Date(2026, 11, 5, 9, 5).getTime() })).text, /^ПК не в сети с 5 дек\.?, 09:05$/)
  assert.deepEqual(online(pc({}), false), { text: 'Подключаюсь к ПК…', tone: 'warn', retry: false })
  assert.deepEqual(online(pc({}), false, 'ПК не ответил'), { text: 'Подключаюсь к ПК: ПК не ответил', tone: 'warn', retry: true })

  assert.equal(statusLine({ kind: 'connecting' }, now).retry, false)
  assert.deepEqual(statusLine({ kind: 'offline', error: 'Повтор через 5 с', retryAt: now + 5000 }, now), { text: 'Нет связи с сервером. Повтор через 5 с', tone: 'off', retry: true })
  assert.equal(statusLine({ kind: 'replaced' }, now).text, 'Сайт открыт в другой вкладке или окне')
  assert.equal(statusLine({ kind: 'revoked' }, now).retry, false)
})

test('мост встаёт перед модулем панели, без модуля: перед </head>', () => {
  const bridge = '<script src="../web-bridge/bridge.js"></script>'
  const html = '<head>\n    <link rel="stylesheet" href="./a.css">\n    <script type="module" src="./index.js"></script>\n  </head>'
  const out = injectBridge(html)
  assert.ok(out.indexOf(bridge) >= 0 && out.indexOf(bridge) < out.indexOf('type="module"'))
  assert.equal(out.split(bridge).length, 2, 'один мост')
  assert.equal(injectBridge('<head></head>'), `<head>${bridge}</head>`)
  assert.equal(injectBridge('<p>x</p>'), `${bridge}<p>x</p>`)
})

test('адрес окна плагина: загрузчик и путь в части после #', () => {
  assert.equal(pluginFrameUrl('test.views', 'views/tab.html'), '/plugin-frame.html#test.views/views/tab.html')
  assert.equal(pluginFrameUrl('a.b', 'окно/главное окно.html'), `/plugin-frame.html#a.b/${encodeURIComponent('окно')}/${encodeURIComponent('главное окно.html')}`)
})
