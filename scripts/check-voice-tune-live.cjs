// Живая проверка раздела «Голосовой ввод»: настройки микрофона и обработки звука, блок «Проверка микрофона»
// и распознавание через voice:test на настоящем Whisper (движок и модель берутся из профиля этого ПК по ссылке).
// Запуск после electron-vite build: node_modules\.bin\electron --no-sandbox scripts/check-voice-tune-live.cjs
const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, writeFileSync, mkdirSync, realpathSync, rmSync, readFileSync, existsSync, cpSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { execFileSync } = require('node:child_process')
const { tmpdir } = require('node:os')
const root = process.env.DEEPE_ROOT || resolve(__dirname, '..')
const LOG = join(root, 'voice-tune-live.log')
try { writeFileSync(LOG, '') } catch {}
for (const level of ['log', 'error']) {
  const orig = console[level].bind(console)
  console[level] = (...a) => { orig(...a); try { writeFileSync(LOG, a.map(x => x instanceof Error ? x.stack : String(x)).join(' ') + '\n', { flag: 'a' }) } catch {} }
}
const dir = realpathSync.native(mkdtempSync(join(root, '.tmp-voicetune-')))
const project = join(dir, 'project')
mkdirSync(project)
// временная папка тоже на D: в AppData этому запуску писать нельзя (EPERM при mkdtemp)
const tmp = join(dir, 'tmp')
mkdirSync(tmp)
process.env.TEMP = tmp
process.env.TMP = tmp
// движок и модель Whisper из настоящего профиля Deepe (копируем: junction между дисками Windows не даёт)
const realVoice = process.env.DEEPE_REAL_VOICE || join(process.env.APPDATA || '', 'deepe', 'voice')
// junction между дисками Windows не даёт (EPERM), поэтому копируем: модель Base 148 МБ
if (existsSync(realVoice) && !existsSync(join(dir, 'voice'))) cpSync(realVoice, join(dir, 'voice'), { recursive: true })
app.setAppPath(root)
app.setPath('userData', dir)
const put = (name, value) => writeFileSync(join(dir, name + '.json'), JSON.stringify(value))
const port = 8842
put('state', { keyGreeted: true, onboarded: true })
put('secrets', { apiKey: 'plain:' + Buffer.from('mock-only').toString('base64') })
put('settings', {
  version: 6,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '', 'voice.hotkey': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false, 'character.reactToClicks': false,
    'model.baseUrl': `http://127.0.0.1:${port}`, 'agent.confirmations': 'never', 'agent.allowedDirs': project,
    'ui.clickOpens': 'panel', 'ui.toasts': false, 'ui.sound': false,
    'limits.chat.enabled': false, 'limits.week.enabled': false
  }
})
process.env.PORT = String(port)
require(join(root, 'scripts', 'mock-deepseek.js'))
process.on('uncaughtException', fail)
require(join(root, 'out/main/index.js'))

function fail(err) { console.error('FAIL', err); app.exit(1) }
const wait = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, what, timeout = 20000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try { const r = await fn(); if (r) return r } catch (e) { last = e }
    await wait(60)
  }
  throw new Error(what + (last ? ' (' + last.message + ')' : ''))
}
const page = id => until(() => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${id}/index.html`) && !w.webContents.isLoading()), `Нет окна ${id}`)
const js = async (win, script) => {
  try { return await win.webContents.executeJavaScript(script) } catch (e) { throw new Error('скрипт «' + script.replace(/\s+/g, ' ').slice(0, 140) + '» упал: ' + e.message) }
}
const pet = () => page('chibi')
const panel = () => BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().endsWith('/panel/index.html'))
const panelVisible = () => until(() => { const p = panel(); return p && p.isVisible() ? p : null }, 'Большое окно не открылось')

/** Речь 16 кГц моно 16 бит через системный синтезатор Windows, затем в стандартный 44-байтный WAV. */
function speechWav(file, text) {
  // голос берём первый русский из установленных: имя в разных Windows разное
  const ps = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ` +
    `$ru = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'ru' } | Select-Object -First 1; ` +
    `if ($ru) { $s.SelectVoice($ru.VoiceInfo.Name) }; $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, ` +
    `[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); ` +
    `$s.SetOutputToWaveFile('${file}', $fmt); $s.Speak('${text}'); $s.Dispose()`
  try { execFileSync('powershell', ['-NoProfile', '-Command', ps], { timeout: 60000, stdio: 'pipe' }) } catch (e) { throw new Error('синтез речи: ' + String(e.stderr || e.message).slice(0, 300)) }
  if (!existsSync(file)) throw new Error('синтез речи не создал файл')
  const raw = readFileSync(file)
  let pos = 12, data = null
  while (pos + 8 <= raw.length) {
    const id = raw.toString('ascii', pos, pos + 4)
    const size = raw.readUInt32LE(pos + 4)
    if (id === 'data') { data = raw.subarray(pos + 8, pos + 8 + size); break }
    pos += 8 + size + (size % 2)
  }
  if (!data) throw new Error('В синтезированном WAV нет данных')
  const out = Buffer.alloc(44 + data.length)
  out.write('RIFF', 0); out.writeUInt32LE(36 + data.length, 4); out.write('WAVE', 8)
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34)
  out.write('data', 36); out.writeUInt32LE(data.length, 40); data.copy(out, 44)
  writeFileSync(file, out)
  return out
}

/** Подменяет микрофон на тихий тон: проверяем всю цепочку (монитор, пробная запись), не шумя в колонки. */
const fakeMic = `(() => { try {
  if (window.__fakeMic) return 'уже'
  const md = navigator.mediaDevices
  if (!md) return 'нет navigator.mediaDevices'
  const fake = async () => {
    const ctx = new AudioContext()
    const dst = ctx.createMediaStreamDestination()
    const osc = ctx.createOscillator()
    osc.frequency.value = 220
    const g = ctx.createGain()
    g.gain.value = 0.02
    osc.connect(g); g.connect(dst); osc.start()
    window.__fakeCtx = ctx
    return dst.stream
  }
  try { md.getUserMedia = fake } catch (e) { return 'не подменилось: ' + e.message }
  if (md.getUserMedia !== fake) return 'не подменилось'
  window.__fakeMic = true
  return 'ок'
} catch (e) { return 'ошибка: ' + (e && e.message || e) } })()`

async function main() {
  await until(() => app.isReady(), 'приложение не запустилось')
  const petWin = await pet()
  await js(petWin, `window.deepe.openSettings('voice')`)
  const p = await panelVisible()
  p.webContents.on('console-message', (...a) => {
    const text = a.map(x => (x && typeof x === 'object' && 'message' in x) ? x.message : String(x)).join(' | ')
    if (/Uncaught|TypeError|ReferenceError/.test(text)) console.log('renderer>', text.slice(0, 400))
  })
  await js(p, `window.addEventListener('error', (e) => { window.__lastErr = (e.error && e.error.stack) || e.message }); window.addEventListener('unhandledrejection', (e) => { window.__lastErr = String(e.reason && e.reason.stack || e.reason) }); true`)
  await until(() => js(p, `!!document.querySelector('.voice-tune')`), 'нет блока «Проверка микрофона»')

  // 1. Раздел и поля настроек
  const ui = await js(p, `(() => ({
    title: document.querySelector('.page-title')?.textContent,
    tune: document.querySelector('.voice-tune-title')?.textContent,
    keys: [...document.querySelectorAll('.voice-tune')].map(() => 1).length,
    gain: document.querySelector('[data-key="voice.gain"]')?.type,
    noise: !!document.querySelector('[data-key="voice.noiseSuppression"]'),
    echo: !!document.querySelector('[data-key="voice.echoCancellation"]'),
    hp: !!document.querySelector('[data-key="voice.highpass"]'),
    auto: !!document.querySelector('[data-key="voice.autoLevel"]'),
    accurate: !!document.querySelector('[data-key="voice.accurate"]'),
    plainMic: document.querySelectorAll('[data-key="voice.micId"]').length,
    select: document.querySelector('.voice-tune-select')?.options.length,
    monitor: document.querySelector('.voice-tune-monitor')?.textContent.trim(),
    trial: document.querySelector('.voice-tune-trial')?.textContent.trim(),
    meter: !!document.querySelector('.voice-tune-meter')
  }))()`)
  console.log('ui', JSON.stringify(ui))
  assert.equal(ui.title, 'Голосовой ввод')
  assert.equal(ui.tune, 'Проверка микрофона')
  assert.equal(ui.gain, 'range')
  assert.ok(ui.noise && ui.echo && ui.hp && ui.auto && ui.accurate, 'не все переключатели обработки звука на месте')
  assert.equal(ui.plainMic, 0, 'выбор микрофона продублирован обычным полем')
  await until(() => js(p, `document.querySelector('.voice-tune-select').options.length >= 1`), 'в списке микрофонов нет даже «по умолчанию»')
  assert.match(ui.monitor, /Слышать себя/)
  assert.match(ui.trial, /Проверить распознавание/)
  assert.ok(ui.meter, 'нет шкалы уровня')
  console.log('ok: раздел «Голосовой ввод» с блоком проверки микрофона')

  // 2. Настройки сохраняются и приходят в окно
  const saved = await js(p, `(async () => {
    const b = await window.deepe.setSetting('voice.gain', 170)
    const b2 = await window.deepe.setSetting('voice.noiseSuppression', false)
    return { gain: b.values['voice.gain'], noise: b2.values['voice.noiseSuppression'], input: document.querySelector('[data-key="voice.gain"]').value }
  })()`)
  assert.equal(saved.gain, 170)
  assert.equal(saved.noise, false)
  await until(() => js(p, `document.querySelector('[data-key="voice.gain"]').value === '170'`), 'ползунок усиления не обновился')
  console.log('ok: усиление и шумодав сохраняются, ползунок следует за значением')

  // 3. Микрофон подменён на тихий тон: «Слышать себя» включается и выключается, настройки применяются на лету
  const fake = await js(p, fakeMic)
  assert.equal(fake, 'ок', 'не удалось подменить микрофон: ' + fake)
  await js(p, `document.querySelector('.voice-tune-monitor').click()`)
  await until(() => js(p, `document.querySelector('.voice-tune-monitor').classList.contains('active')`), 'мониторинг не включился')
  assert.match(await js(p, `document.querySelector('.voice-tune-monitor').textContent`), /Слышу себя/)
  await js(p, `(async () => { await window.deepe.setSetting('voice.gain', 130) })()`)
  await wait(300)
  assert.ok(await js(p, `document.querySelector('.voice-tune-monitor').classList.contains('active')`), 'смена усиления на лету выключила монитор')
  await js(p, `document.querySelector('.voice-tune-monitor').click()`)
  await until(() => js(p, `!document.querySelector('.voice-tune-monitor').classList.contains('active')`), 'мониторинг не выключился')
  const outAfter = await js(p, `({ hidden: document.querySelector('.voice-tune-out').hidden, text: document.querySelector('.voice-tune-text').textContent })`)
  console.log('ok: «Слышать себя» работает, усиление меняется на лету', JSON.stringify(outAfter))

  // 4. Пробное распознавание: кнопка пишет, вторая нажать — распознаёт и показывает текст с моделью
  if (!existsSync(join(dir, 'voice', 'ggml-base.bin'))) {
    console.log('skip: в профиле Артёма нет модели Whisper — распознавание не проверить')
  } else {
    await js(p, `(async () => { await window.deepe.setSetting('voice.gain', 100); await window.deepe.setSetting('voice.noiseSuppression', true) })()`)
    await js(p, `document.querySelector('.voice-tune-trial').click()`)
    await until(() => js(p, `document.querySelector('.voice-tune-trial').classList.contains('active')`), 'пробная запись не началась')
    await wait(1200)
    await js(p, `document.querySelector('.voice-tune-trial').click()`)
    const state = await until(() => js(p, `(() => { const o = document.querySelector('.voice-tune-out'); return o.dataset.state === 'ok' || o.dataset.state === 'error' ? { state: o.dataset.state, text: document.querySelector('.voice-tune-text').textContent, meta: document.querySelector('.voice-tune-meta').textContent } : null })()`), 'пробное распознавание не ответило', 30000)
    console.log('trial', JSON.stringify(state))
    assert.equal(state.state, 'ok', 'пробное распознавание вернуло ошибку: ' + state.text)
    assert.match(state.meta, /Base · \d+,\d с/)
    console.log('ok: пробная запись распознана через voice:test')

    // 5. То же на синтезированной речи: текст узнаётся, чат не тронут
    let wav = null
    if (process.env.DEEPE_VOICE_WAV && existsSync(process.env.DEEPE_VOICE_WAV)) wav = readFileSync(process.env.DEEPE_VOICE_WAV)
    else try { wav = speechWav(join(tmp, 'speech.wav'), 'Привет, Дипи. Открой папку с документами.') } catch (e) { console.log('skip: ' + e.message) }
    if (wav) {
    const b64 = wav.toString('base64')
    const res = await js(p, `(async () => {
      const bin = atob(${JSON.stringify(b64)})
      const u = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i)
      return await window.deepe.voiceTest(u.buffer)
    })()`)
    console.log('voiceTest', JSON.stringify(res))
    assert.match(res.text.toLowerCase(), /документ/, 'речь не распознана: ' + res.text)
    assert.equal(res.model, 'base')
    const view = await js(p, `window.deepe.chatCurrent()`)
    assert.ok(!("" + JSON.stringify(view)).includes('[голосом]'), 'проверка попала в чат')
    console.log('ok: синтезированная фраза распознана, чат не изменён')
    }
  }
  console.log('ВСЕ ПРОВЕРКИ ПРОШЛИ')
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
  app.exit(0)
}

app.whenReady().then(() => setTimeout(() => main().catch(async (err) => {
  try { const p = panel(); if (p) console.log('ошибка в окне:', await js(p, 'window.__lastErr || ""')) } catch {}
  fail(err)
}), 600))
