// Run after building, with: pnpm exec electron scripts/check-plugin-settings.cjs
// Диалоги настроек официальных плагинов в настоящем Electron: настоящие клавиши и мышь (sendInputEvent).
// Сохранение поля не перестраивает диалог: фокус, Tab, клик сразу после правки, стрелки в числах и ползунках,
// сохранение во время набора, закрытие кликом мимо и клавишами, лимит и профили «Погружения», серые поля «Расширенных», окно «Удалённого подключения».
// Диалог закрывает всё окно (и в окне приложения): колесо не листает вкладку, вкладки под ним не нажимаются,
// уход с вкладки снаружи сохраняет набранное.
// В конце замер: время от клика по флажку до кадра с результатом и число узлов окна, созданных за клик.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-plugin-settings-'))
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 4,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'model.baseUrl': 'http://127.0.0.1:9', 'character.reactToMessages': false
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true }))

// все официальные плагины из plugins/packages, включены. Распаковка JSZip в Electron как Node: синхронно,
// до подключения главного процесса (unzip есть не на каждом Windows)
const UNPACK = `const JSZip = require(process.argv[1]); const fs = require('fs'); const path = require('path')
JSZip.loadAsync(fs.readFileSync(process.argv[2])).then(async (zip) => {
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue
    const out = path.join(process.argv[3], ...f.name.split('/'))
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, await f.async('nodebuffer'))
  }
})`
const ids = ['deepe.curiosity', 'deepe.immersion', 'deepe.extended', 'deepe.remote', 'pilot.plus']
const entries = {}
for (const id of ids) {
  const zip = readdirSync(join(root, 'plugins', 'packages')).find((f) => f.startsWith(`${id}-`))
  execFileSync(process.execPath, ['-e', UNPACK, require.resolve('jszip'), join(root, 'plugins', 'packages', zip), join(profile, 'plugins', id)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  entries[id] = { enabled: true, settings: {}, source: 'catalog', trust: 'official', installedAt: 1, updatedAt: 1 }
}
writeFileSync(join(profile, 'plugins', 'state.json'), JSON.stringify({ version: 1, entries }))
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, message, ms = 20000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const value = await Promise.resolve().then(fn).catch(() => null)
    if (value) return value
    await wait(50)
  }
  throw new Error(message)
}
const windowOf = (part) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes(part))

/** Ошибки собираются все: один прогон показывает каждую поломку. */
const failures = []
async function check(name, fn) {
  try {
    await fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : error}`)
  }
}

async function main() {
  await waitFor(() => windowOf('popup') || windowOf('chibi'), 'no app window')
  await wait(800)
  const opener = await waitFor(() => windowOf('popup'), 'popup window did not load')
  await opener.webContents.executeJavaScript("window.deepe.openPanel('plugins')")
  const panel = await waitFor(() => windowOf('panel'), 'panel did not open')
  panel.setContentSize(900, 1000)
  panel.show()
  panel.focus()
  panel.webContents.focus()
  const page = (code) => panel.webContents.executeJavaScript(code)
  await waitFor(() => page("document.querySelectorAll('.pl-card').length === 5"), 'plugin cards did not render')
  // помощники на странице: поле по подписи, центр элемента, значения плагина
  await page(`(() => {
    window.__field = (label) => {
      const box = [...document.querySelectorAll('.pl-dialog .pl-field')].find((b) => b.querySelector('label')?.textContent.trim() === label)
      return box?.querySelector('input, select, textarea') ?? null
    }
    window.__center = (node) => { const r = node.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } }
    window.__values = async (id) => (await window.deepe.pluginsList()).installed.find((p) => p.id === id).settings.values
    window.__open = (name) => {
      document.querySelector('.pl-overlay:not(.pl-confirm)') && document.querySelector('.pl-dialog-head .icon-btn').click()
      const card = [...document.querySelectorAll('.pl-card')].find((c) => c.querySelector('.pl-name')?.textContent === name)
      ;[...card.querySelectorAll('.pl-actions button')].find((b) => b.textContent === 'Настройки').click()
      window.__dialog = document.querySelector('.pl-overlay:not(.pl-confirm)')
      return Boolean(window.__dialog)
    }
    window.__same = () => document.querySelector('.pl-overlay:not(.pl-confirm)') === window.__dialog
    window.__active = () => { const a = document.activeElement; return a ? (a.closest('.pl-field')?.querySelector('label')?.textContent.trim() ?? a.tagName) : '' }
  })()`)
  const values = (id) => page(`window.__values(${JSON.stringify(id)})`)
  const key = async (keyCode, times = 1, gap = 80) => {
    for (let i = 0; i < times; i++) {
      panel.webContents.sendInputEvent({ type: 'keyDown', keyCode })
      panel.webContents.sendInputEvent({ type: 'keyUp', keyCode })
      await wait(gap)
    }
  }
  /** Настоящий клик: нажатие и отпускание с паузой, как у человека. */
  const click = async (point, hold = 70) => {
    panel.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
    panel.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
    await wait(hold)
    panel.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  }
  /** Ввести текст в поле с подписью: фокус, выделить всё, напечатать. */
  const type = async (label, text) => {
    await page(`(() => { const f = window.__field(${JSON.stringify(label)}); f.scrollIntoView({ block: 'center' }); f.focus(); f.select?.() })()`)
    panel.webContents.insertText(text)
    await wait(50)
  }
  const pointOf = (label) => page(`(() => { const f = window.__field(${JSON.stringify(label)}); f.scrollIntoView({ block: 'center' }); return window.__center(f) })()`)

  await waitFor(() => page("window.__open('Любопытство')"), 'curiosity dialog did not open')

  await check('Любопытство: Tab после числа ведёт в следующее поле, диалог тот же', async () => {
    await type('Пауза без общения: от, мин', '25')
    await key('Tab')
    await wait(400)
    assert.equal((await values('deepe.curiosity')).afterMin, 25)
    assert.equal(await page('window.__active()'), 'Пауза без общения: до, мин')
    assert.equal(await page('window.__same()'), true, 'диалог открыт заново')
  })

  await check('Любопытство: клик по флажку сразу после правки текста срабатывает', async () => {
    await type('Тихие часы', '22:00-08:00')
    await click(await pointOf('Сочинять свои вопросы'))
    await wait(400)
    const v = await values('deepe.curiosity')
    assert.equal(v.quietHours, '22:00-08:00')
    assert.equal(v.compose, true, 'флажок не сохранился')
    assert.equal(await page("window.__field('Сочинять свои вопросы').checked"), true, 'флажок на экране снят')
  })

  await check('Любопытство: набранный текст сохраняется без ухода из поля', async () => {
    await type('Тихие часы', '23:30-07:30')
    await wait(800)
    assert.equal((await values('deepe.curiosity')).quietHours, '23:30-07:30')
    assert.equal(await page('window.__active()'), 'Тихие часы', 'фокус ушёл из поля')
    assert.equal(await page("window.__field('Тихие часы').value"), '23:30-07:30')
  })

  await check('Любопытство: стрелки в числе и ползунке, фокус остаётся', async () => {
    await page("(() => { const f = window.__field('Не больше раз в день'); f.scrollIntoView({ block: 'center' }); f.focus() })()")
    await key('Up', 3)
    await key('Tab')
    await wait(300)
    assert.equal((await values('deepe.curiosity')).perDay, 8)
    await page("(() => { const f = window.__field('Как часто смотреть на экран'); f.scrollIntoView({ block: 'center' }); f.focus() })()")
    await key('Right', 3)
    await wait(400)
    assert.equal((await values('deepe.curiosity')).screenShare, 45)
    assert.equal(await page('window.__active()'), 'Как часто смотреть на экран', 'фокус ушёл с ползунка')
    assert.equal(await page("window.__field('Как часто смотреть на экран').closest('.pl-field').querySelector('.pl-help').textContent"), '45 %')
  })

  await check('Любопытство: закрытие кликом мимо диалога сохраняет набранное', async () => {
    await type('Только если за ПК, мин', '7')
    await click({ x: 6, y: 300 })
    await wait(400)
    assert.equal(await page("Boolean(document.querySelector('.pl-overlay'))"), false, 'диалог не закрылся')
    assert.equal((await values('deepe.curiosity')).activeMin, 7)
  })

  await check('Любопытство: «Сбросить всё» возвращает поля открытого диалога', async () => {
    await page("window.__open('Любопытство')")
    await page("[...document.querySelectorAll('.pl-dialog-actions button')].find((b) => b.textContent === 'Сбросить всё').click()")
    await page("[...document.querySelectorAll('.pl-confirm button')].find((b) => b.textContent === 'Сбросить').click()")
    await wait(400)
    assert.equal(await page("window.__field('Пауза без общения: от, мин').value"), '20')
    assert.equal(await page("window.__field('Сочинять свои вопросы').checked"), false)
    assert.equal(await page("window.__field('Как часто смотреть на экран').value"), '30')
  })

  await check('Погружение: флажок лимита и поля лимита не откатываются', async () => {
    await page("window.__open('Погружение')")
    await waitFor(() => page("Boolean(document.querySelector('.immersion-limit-card .lim-switch input'))"), 'limit card did not render')
    const box = await page("(() => { const c = document.querySelector('.immersion-limit-card .lim-switch input'); c.scrollIntoView({ block: 'center' }); return window.__center(c) })()")
    await click(box)
    await wait(500)
    assert.equal(await page("document.querySelector('.immersion-limit-card .lim-switch input').checked"), true, 'флажок лимита откатился')
    assert.equal(await page("Boolean(document.querySelector('.immersion-limit-card .lim-fields'))"), true, 'поля лимита не показались')
    const unit = "document.querySelector('.immersion-limit-card .lim-unit')"
    await page(`(() => { const s = ${unit}; s.value = 'days'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await wait(500)
    assert.equal(await page(`${unit}.value`), 'days', 'единица окна откатилась')
  })

  await check('Погружение: переключатель режима не перестраивает редактор профилей', async () => {
    await page("window.__imm = document.querySelector('.imm-settings')")
    const before = (await values('deepe.immersion')).enabled
    await click(await pointOf('Погружение включено'))
    await wait(400)
    assert.equal((await values('deepe.immersion')).enabled, !before, 'режим не переключился')
    await click(await pointOf('Погружение включено'))
    await wait(400)
    assert.equal((await values('deepe.immersion')).enabled, before)
    assert.equal(await page("document.querySelector('.imm-settings') === window.__imm"), true, 'редактор профилей нарисован заново')
    assert.equal(await page('window.__same()'), true, 'диалог открыт заново')
  })

  await check('Расширенные: выключение памяти делает предел серым на месте', async () => {
    await page("window.__open('Расширенные возможности')")
    await waitFor(() => page("Boolean(document.querySelector('.xs-wrap'))"), 'extended settings did not render')
    await click(await pointOf('Память чата'))
    await wait(400)
    assert.equal((await values('deepe.extended')).memory, false)
    assert.equal(await page("window.__field('Предел памяти чата, символов').closest('.pl-field').classList.contains('xs-off')"), true, 'предел не посерел')
    assert.equal(await page('window.__same()'), true, 'диалог открыт заново')
    assert.equal(await page('window.__active()'), 'Память чата', 'фокус ушёл с флажка')
    await click(await pointOf('Память чата'))
    await wait(400)
    assert.equal(await page("window.__field('Предел памяти чата, символов').closest('.pl-field').classList.contains('xs-off')"), false)
  })

  await check('Удалённое подключение: окно в настройках не перезагружается при смене флажка', async () => {
    await page("window.__open('Удалённое подключение')")
    await waitFor(() => page("Boolean(document.querySelector('.pl-dialog .plugin-frames iframe'))"), 'remote settings frame did not render')
    await page("window.__frame = document.querySelector('.pl-dialog .plugin-frames iframe')")
    // окно плагина после загрузки подгоняет свою высоту: ждём, пока вёрстка устоится
    let height = -1
    await waitFor(async () => {
      const now = await page("document.querySelector('.pl-dialog .plugin-frames iframe').getBoundingClientRect().height")
      const stable = now === height
      height = now
      await wait(300)
      return stable
    }, 'remote settings frame did not settle')
    await click(await pointOf('Текст ответа в уведомлении'))
    await wait(500)
    assert.equal((await values('deepe.remote')).pushText, false)
    assert.equal(await page("document.querySelector('.pl-dialog .plugin-frames iframe') === window.__frame"), true, 'окно плагина перезагрузилось')
  })

  await check('Пилот+: число сохраняется по Enter и по Escape, диалог закрывается', async () => {
    await page("window.__open('Пилот+')")
    await type('Глубина чтения элементов', '10')
    await key('Return')
    await wait(400)
    assert.equal((await values('pilot.plus')).maxDepth, 10)
    assert.equal(await page("Boolean(document.querySelector('.pl-overlay'))"), false)
    await page("window.__open('Пилот+')")
    await type('Элементов в ответе', '40')
    await key('Escape')
    await wait(400)
    assert.equal((await values('pilot.plus')).maxElements, 40)
    assert.equal(await page("Boolean(document.querySelector('.pl-overlay'))"), false)
  })

  // диалог живёт в body и закрывает всё окно (mountOverlay в plugins-view.ts), окно под ним inert
  const overlayState = (run) => run(`(() => {
    const o = document.querySelector('.pl-overlay.pl-settings')
    if (!o) return null
    const r = o.getBoundingClientRect()
    const tab = document.querySelector('.tab[data-view="chat"]').getBoundingClientRect()
    const hit = document.elementFromPoint(tab.left + tab.width / 2, tab.top + tab.height / 2)
    return { inBody: o.parentElement === document.body, full: r.left === 0 && r.top === 0 && r.width === innerWidth && r.height === innerHeight,
      inert: document.querySelector('.panel').inert, tabCovered: !hit || !hit.closest('.tab') }
  })()`)
  const wheelOver = async (win, run) => {
    const body = await run("window.__center(document.querySelector('.pl-dialog-body'))")
    for (const at of [body, { x: 6, y: 300 }]) {
      for (let i = 0; i < 25; i++) win.webContents.sendInputEvent({ type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -120, wheelTicksX: 0, wheelTicksY: -1, canScroll: true })
    }
    await wait(500)
  }
  const full = { inBody: true, full: true, inert: true, tabCovered: true }

  await check('Диалог на всё окно: фон не листается, вкладки под ним закрыты', async () => {
    await page("window.__open('Любопытство')")
    assert.deepEqual(await overlayState(page), full)
    const before = await page("[document.getElementById('content').scrollTop, document.querySelector('.pl-dialog').getBoundingClientRect().top]")
    await wheelOver(panel, page)
    assert.deepEqual(await page("[document.getElementById('content').scrollTop, document.querySelector('.pl-dialog').getBoundingClientRect().top]"), before, 'вкладка или диалог прокрутились')
  })

  await check('Уход с вкладки снаружи сохраняет набранное и закрывает диалог', async () => {
    await type('Тихие часы', '21:00-09:00')
    await opener.webContents.executeJavaScript("window.deepe.openPanel('chat')")
    await waitFor(() => page("document.querySelector('.tab.active')?.dataset.view === 'chat'"), 'вкладка не сменилась')
    assert.equal(await page("Boolean(document.querySelector('.pl-overlay'))"), false, 'диалог остался поверх чата')
    assert.equal(await page("document.querySelector('.panel').inert"), false, 'окно осталось неактивным')
    await waitFor(async () => (await values('deepe.curiosity')).quietHours === '21:00-09:00', 'набранное не сохранилось при уходе с вкладки')
    await opener.webContents.executeJavaScript("window.deepe.openPanel('plugins')")
    await waitFor(() => page("document.querySelectorAll('.pl-card').length === 5"), 'вкладка «Плагины» не вернулась')
  })

  // замер: от клика по флажку до кадра, в котором изменение уже применено, и сколько узлов окна
  // создано заново за один клик (старая вкладка перестраивалась целиком)
  await page("window.__open('Любопытство')")
  await page("window.deepe.onPluginsChanged(() => { const r = window.__waitChange; window.__waitChange = null; r?.() })")
  const runs = await page(`(async () => {
    const out = []
    let added = 0
    const observer = new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) added += n instanceof Element ? 1 + n.getElementsByTagName('*').length : 0
    })
    observer.observe(document.body, { childList: true, subtree: true })
    for (let i = 0; i < 20; i++) {
      const changed = new Promise((r) => { window.__waitChange = r; setTimeout(r, 2000) })
      added = 0
      const start = performance.now()
      window.__field('Сочинять свои вопросы').click()
      await changed
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
      out.push([performance.now() - start, added])
    }
    observer.disconnect()
    return out
  })()`)
  const median = (list) => list.slice().sort((x, y) => x - y)[Math.floor(list.length / 2)]
  const nodes = median(runs.map((r) => r[1]))
  console.log(`замер: клик → кадр с результатом, медиана ${median(runs.map((r) => r[0])).toFixed(1)} мс; узлов создано за клик: ${nodes} (20 кликов)`)
  await check('Сохранение настройки не пересоздаёт узлы окна', async () => assert.equal(nodes, 0))

  // окно приложения «На весь экран»: у карточки вкладки backdrop-filter, диалог раньше уезжал с прокруткой
  await check('Окно приложения: диалог на всё окно, вкладка под ним не листается', async () => {
    await page("document.querySelector('.pl-overlay.pl-settings .pl-dialog-head .icon-btn')?.click()")
    await page("window.deepe.switchPanelShell('app', 'plugins', null)")
    const appWin = await waitFor(() => {
      const w = windowOf('shell=app')
      return w && w.isVisible() ? w : null
    }, 'окно приложения не открылось')
    const run = (code) => appWin.webContents.executeJavaScript(code)
    await waitFor(() => run("document.querySelectorAll('.pl-card').length === 5"), 'карточки в окне приложения не появились')
    await run(`(() => {
      window.__center = (node) => { const r = node.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } }
      const card = [...document.querySelectorAll('.pl-card')].find((c) => c.querySelector('.pl-name')?.textContent === 'Любопытство')
      ;[...card.querySelectorAll('.pl-actions button')].find((b) => b.textContent === 'Настройки').click()
    })()`)
    assert.deepEqual(await overlayState(run), full)
    const at = () => run("[document.getElementById('content').scrollTop, Math.round(document.querySelector('.pl-dialog').getBoundingClientRect().top)]")
    // окно только что открылось: на Windows размер ещё меняется после показа и фокуса, диалог по центру едет вместе с ним
    appWin.focus()
    let before = await at()
    for (let i = 0; i < 20; i++) {
      await wait(150)
      const now = await at()
      if (now[0] === before[0] && now[1] === before[1]) break
      before = now
    }
    await wheelOver(appWin, run)
    const after = await at()
    assert.deepEqual(after, before, `вкладка или диалог прокрутились в окне приложения: ${before} → ${after}`)
  })
  assert.deepEqual(failures, [], 'настройки плагинов залипают')
}

main().then(() => {
  console.log('PASS: настройки плагинов отзываются сразу, диалог не перестраивается')
  app.quit()
}, (error) => {
  console.error(error)
  app.exit(1)
})
