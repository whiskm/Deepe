// Живая проверка: подтверждение удаления чата и папки в колонке истории большого окна.
// Запуск после electron-vite build: node_modules\.bin\electron --no-sandbox scripts/check-delete-confirm-live.cjs
const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, writeFileSync, mkdirSync, realpathSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const root = process.env.DEEPE_ROOT || resolve(__dirname, '..')
const dir = realpathSync.native(mkdtempSync(join(root, '.tmp-delconfirm-')))
const project = join(dir, 'project')
mkdirSync(project)
app.setAppPath(root)
app.setPath('userData', dir)
const put = (name, value) => writeFileSync(join(dir, name + '.json'), JSON.stringify(value))
put('state', { keyGreeted: true, onboarded: true })
put('secrets', { apiKey: 'plain:' + Buffer.from('mock-only').toString('base64') })
put('settings', {
  version: 6,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '', 'voice.hotkey': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false, 'character.reactToClicks': false,
    'model.baseUrl': 'http://127.0.0.1:1', 'agent.confirmations': 'never', 'agent.allowedDirs': project,
    'ui.clickOpens': 'panel', 'ui.toasts': false, 'ui.sound': false,
    'limits.chat.enabled': false, 'limits.week.enabled': false
  }
})
const now = Date.now()
const sessions = [
  { id: 'seeda', title: 'Альфа', createdAt: now - 5000, updatedAt: now - 1000, count: 3 },
  { id: 'seedb', title: 'Пустой', createdAt: now - 9000, updatedAt: now - 2000, count: 0 }
]
mkdirSync(join(dir, 'chat'), { recursive: true })
writeFileSync(join(dir, 'chat', 'index.json'), JSON.stringify(sessions, null, 2), 'utf8')
for (const s of sessions) {
  const rows = Array.from({ length: s.count }, (_, i) => JSON.stringify({ role: 'user', content: 'Привет ' + i, ts: s.createdAt + i }))
  writeFileSync(join(dir, 'chat', `${s.id}.jsonl`), rows.join('\n') + (rows.length ? '\n' : ''), 'utf8')
}
process.on('uncaughtException', fail)
require(join(root, 'out/main/index.js'))

function fail(err) { console.error('FAIL', err); app.exit(1) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, what, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await fn()
    if (result) return result
    await wait(50)
  }
  throw new Error(what)
}
const page = (id) => until(() => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${id}/index.html`) && !w.webContents.isLoading()), `Нет окна ${id}`)
const js = async (win, script) => {
  try { return await win.webContents.executeJavaScript(script) } catch (e) { throw new Error('скрипт «' + script.replace(/\s+/g, ' ').slice(0, 140) + '» упал: ' + e.message) }
}
const panel = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('/panel/index.html') && w.webContents.getURL().includes('shell=app'))
const list = async (p) => js(p, 'window.deepe.chatList()')
const folders = async (p) => js(p, 'window.deepe.chatFolders()')

const dlg = (p) => js(p, `(() => {
  const d = document.querySelector('.dlg')
  if (!d) return null
  return {
    title: d.querySelector('.dlg-title')?.textContent ?? '',
    text: d.querySelector('.dlg-text')?.textContent ?? '',
    check: d.querySelector('.dlg-check')?.textContent ?? '',
    focus: document.activeElement?.textContent?.trim() ?? '',
    buttons: [...d.querySelectorAll('.dlg-btn')].map((b) => b.textContent.trim())
  }
})()`)
const clickDel = (p, title) => js(p, `(() => {
  const item = [...document.querySelectorAll('.history-item')].find((e) => e.querySelector('.history-title')?.textContent === ${JSON.stringify(title)})
  const del = item?.querySelector('.history-del')
  if (!del) return false
  del.click()
  return true
})()`)
const pressKey = (p, key) => js(p, `(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))
  return true
})()`)
const pressBtn = (p, selector) => js(p, `(() => {
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) return false
  el.click()
  return true
})()`)
/** Нажать пункт меню по тексту. */
const menuPick = (p, text) => js(p, `(() => {
  const el = [...document.querySelectorAll('.popmenu-item')].find((n) => n.textContent.includes(${JSON.stringify(text)}))
  if (!el) return false
  el.click()
  return true
})()`)
/** Ввести имя в поле-редакторе папки и нажать Enter. */
const typeName = (p, value) => js(p, `(() => {
  const input = document.querySelector('.history-edit')
  if (!input) return false
  input.focus()
  input.value = ${JSON.stringify(value)}
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  return true
})()`)
const openFolderMenu = (p) => js(p, `(() => {
  const more = document.querySelector('.history-projects-list .history-folder .history-folder-more')
  if (!more) return false
  more.click()
  return true
})()`)

async function main() {
  await app.whenReady()
  const petWin = await page('chibi')
  await js(petWin, 'window.deepe.chibiClick()')
  const float = await until(() => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().includes('/panel/index.html')); return w && w.isVisible() && !w.webContents.isLoading() ? w : null }, 'Большое окно не открылось')
  await js(float, `window.deepe.switchPanelShell('app', 'chat', null)`)
  const p = await until(async () => { const w = panel(); return w && !w.webContents.isLoading() ? w : null }, 'Окно приложения не открылось')
  p.setSize(1300, 820)
  await until(async () => (await list(p)).length === 2, 'Чаты из профиля не показались')
  await until(() => js(p, `!!document.querySelector('.history-col .history-list')`), 'Нет колонки истории')
  await wait(200)

  // 1. Корзина у чата: окно с названием, числом сообщений и красной кнопкой; фокус на «Отмене»
  assert.ok(await clickDel(p, 'Альфа'), 'нет корзины у чата')
  const d = await until(() => dlg(p), 'Окно подтверждения не открылось')
  assert.equal(d.title, 'Удалить чат?')
  assert.equal(d.text, 'Чат «Альфа» и 3 сообщения будут удалены. Это нельзя отменить.')
  assert.deepEqual(d.buttons, ['Отмена', 'Удалить'])
  assert.equal(d.focus, 'Отмена', 'фокус не на «Отмене»')
  assert.equal((await list(p)).length, 2, 'чат удалился до подтверждения')
  console.log('ok: корзина чата спрашивает, фокус на «Отмене»')

  // 2. Esc — отмена, чат на месте
  await pressKey(p, 'Escape')
  await until(async () => (await dlg(p)) === null, 'Окно не закрылось по Esc')
  assert.equal((await list(p)).length, 2, 'после Esc чат пропал')
  console.log('ok: Esc отменяет удаление чата')

  // 3. Enter — тоже отмена (случайный Enter не удаляет)
  await clickDel(p, 'Альфа')
  await until(() => dlg(p), 'Окно подтверждения не открылось')
  await pressKey(p, 'Enter')
  await until(async () => (await dlg(p)) === null, 'Окно не закрылось по Enter')
  assert.equal((await list(p)).length, 2, 'Enter удалил чат')
  console.log('ok: Enter в окне удаления чата отменяет')

  // 4. Клик по «Удалить» — чат исчезает
  await clickDel(p, 'Альфа')
  await until(() => dlg(p), 'Окно подтверждения не открылось')
  assert.ok(await pressBtn(p, '.dlg-btn.danger'), 'нет красной кнопки')
  await until(async () => (await list(p)).length === 1, 'Чат не удалился после подтверждения')
  assert.equal((await list(p))[0].id, 'seedb')
  console.log('ok: подтверждение удаляет чат')

  // 5. Пустой чат: текст без «и N сообщений»
  await clickDel(p, 'Пустой')
  const d2 = await until(() => dlg(p), 'Окно подтверждения не открылось')
  assert.equal(d2.text, 'Чат «Пустой» будет удалён. Это нельзя отменить.')
  await pressKey(p, 'Escape')
  await until(async () => (await dlg(p)) === null, 'Окно не закрылось по Esc')
  console.log('ok: пустой чат — текст без числа сообщений')

  // 6. Папка: вложенная папка и чат — в тексте «и папки внутри», Enter отменяет, флажок работает
  // папки создаём через интерфейс: колонка истории перерисовывается только после действий в окне
  assert.ok(await pressBtn(p, '.history-folder-add'), 'нет кнопки новой папки')
  await until(() => js(p, `!!document.querySelector('.history-edit')`), 'Поле имени папки не появилось')
  await typeName(p, 'Учёба')
  await until(async () => (await folders(p)).length === 1, 'папка «Учёба» не создалась')
  await until(() => js(p, `!!document.querySelector('.history-projects-list .history-folder .history-folder-more')`), 'папка не показалась в колонке')
  assert.ok(await openFolderMenu(p), 'нет кнопки меню у папки')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await menuPick(p, 'Создать папку внутри')
  await until(() => js(p, `!!document.querySelector('.history-edit')`), 'Поле имени вложенной папки не появилось')
  await typeName(p, 'Диплом')
  await until(async () => (await folders(p)).length === 2, 'вложенная папка не создалась')
  await wait(200)
  // чат — в вложенную папку через меню правого клика
  await js(p, `(() => {
    const item = [...document.querySelectorAll('.history-item')].find((e) => e.querySelector('.history-title')?.textContent === 'Пустой')
    item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })()`)
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню чата не открылось')
  await menuPick(p, 'Переместить в папку')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню выбора папки не открылось')
  await menuPick(p, 'Диплом')
  await until(async () => (await list(p)).find((s) => s.id === 'seedb').folderId != null, 'чат не переехал в «Диплом»')
  await until(() => js(p, `!!document.querySelector('.history-projects-list .history-folder .history-folder-more')`), 'папка пропала из колонки')
  assert.ok(await openFolderMenu(p), 'нет кнопки меню у папки')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await menuPick(p, 'Удалить папку')
  const d3 = await until(() => dlg(p), 'Окно удаления папки не открылось')
  assert.equal(d3.title, 'Удалить папку?')
  assert.equal(d3.text, 'Папка «Учёба» и папки внутри будет удалена. Чаты, которые не отмечены, останутся в общем списке.')
  assert.match(d3.check, /Удалить чаты внутри \(1\)/)
  assert.equal(d3.focus, 'Отмена')
  assert.equal((await folders(p)).length, 2, 'папка удалилась до подтверждения')
  await pressKey(p, 'Enter')
  await until(async () => (await dlg(p)) === null, 'Окно папки не закрылось по Enter')
  assert.equal((await folders(p)).length, 2, 'Enter удалил папку')
  console.log('ok: окно папки: новый текст, Enter отменяет')

  // 7. Подтверждение папки с флажком — папки и чат внутри удалены
  assert.ok(await openFolderMenu(p), 'нет кнопки меню у папки')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await menuPick(p, 'Удалить папку')
  await until(() => dlg(p), 'Окно удаления папки не открылось')
  await pressBtn(p, '.dlg-check input')
  await pressBtn(p, '.dlg-btn.danger')
  await until(async () => (await folders(p)).length === 0, 'Папки не удалились')
  // после удаления последнего чата приложение заводит новый пустой диалог — проверяем, что удалён именно seedb
  await until(async () => !(await list(p)).some((s) => s.id === 'seedb'), 'Чат внутри папки не удалился: ' + JSON.stringify(await list(p)))
  console.log('ok: подтверждение папки с флажком удаляет папки и чаты')

  console.log('ВСЕ ПРОВЕРКИ ПРОШЛИ')
  await wait(150)
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 4 }) } catch {}
  app.exit(0)
}

main().catch(fail)
