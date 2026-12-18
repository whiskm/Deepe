// Живая проверка: переименование чатов и папки проектов (папка → папка → чаты) в окне приложения.
// Запуск после electron-vite build: node_modules\.bin\electron scripts/check-chat-folders-live.cjs
const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, writeFileSync, mkdirSync, realpathSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const root = process.env.DEEPE_ROOT || resolve(__dirname, '..')
const LOG = join(root, 'folders-live.log')
try { require('node:fs').writeFileSync(LOG, '') } catch {}
for (const level of ['log', 'error']) {
  const orig = console[level].bind(console)
  console[level] = (...a) => { orig(...a); try { require('node:fs').appendFileSync(LOG, a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ') + '\n') } catch {} }
}
// профиль на том же диске, что и проект: в AppData на некоторых ПК Electron не может писать
const dir = realpathSync.native(mkdtempSync(join(root, '.tmp-folders-')))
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
// три чата в истории: свежие, чтобы приложение не создавало своих
const now = Date.now()
const sessions = [
  { id: 'seeda', title: 'Альфа', createdAt: now - 5000, updatedAt: now - 1000, count: 1 },
  { id: 'seedb', title: 'Бета', createdAt: now - 9000, updatedAt: now - 2000, count: 1 },
  { id: 'seedc', title: 'Гамма', createdAt: now - 90000, updatedAt: now - 80000, count: 1 }
]
mkdirSync(join(dir, 'chat'), { recursive: true })
writeFileSync(join(dir, 'chat', 'index.json'), JSON.stringify(sessions, null, 2), 'utf8')
for (const s of sessions) {
  writeFileSync(join(dir, 'chat', `${s.id}.jsonl`), JSON.stringify({ role: 'user', content: 'Привет', ts: s.createdAt }) + '\n', 'utf8')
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
const js = (win, script) => win.webContents.executeJavaScript(script)
const pet = () => page('chibi')
/** Большое окно в оболочке приложения (адрес ?shell=app): там колонка истории с папками. */
const panel = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('/panel/index.html') && w.webContents.getURL().includes('shell=app'))

/** Снимок дерева чатов и папок в колонке истории. */
const tree = (p) => js(p, `(() => {
  const list = document.querySelector('.history-col .history-list')
  if (!list) return null
  const one = (e) => {
    if (e.classList.contains('history-folder-wrap')) {
      const row = e.querySelector(':scope > .history-folder')
      const kids = e.querySelector(':scope > .history-children')
      return { folder: row.querySelector('.history-folder-name')?.textContent ?? '', count: row.querySelector('.history-folder-count')?.textContent ?? '', children: kids ? walk(kids) : null }
    }
    if (e.classList.contains('history-item')) return { chat: e.querySelector('.history-title')?.textContent ?? '' }
    return null
  }
  const walk = (box) => [...box.children]
    .filter((e) => !e.classList.contains('history-folder-empty') && !e.classList.contains('history-group'))
    .map(one)
    .filter(Boolean)
  return { projects: [...list.querySelectorAll(':scope > .history-projects-list > .history-folder-wrap')].map(one), loose: walk(list).filter((x) => x.chat) }
})()`)
const list = async (p) => js(p, 'window.deepe.chatList()')
const folders = async (p) => js(p, 'window.deepe.chatFolders()')

/** Нажать кнопку в окне по тексту или селектору (первая видимая). */
const press = (p, selector, text) => js(p, `(() => {
  const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})]
  const el = ${text === undefined ? 'nodes[0]' : `nodes.find((n) => n.textContent.trim().includes(${JSON.stringify(text)}))`}
  if (!el) return false
  el.click()
  return true
})()`)
/** Ввести текст в поле-редактор названия и нажать Enter. */
const typeName = (p, value) => js(p, `(() => {
  const input = document.querySelector('.history-edit')
  if (!input) return false
  input.focus()
  input.value = ${JSON.stringify(value)}
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  return true
})()`)

async function main() {
  await app.whenReady()
  const petWin = await pet()
  // клик по Дипи открывает большое окно (ui.clickOpens = panel)
  await js(petWin, 'window.deepe.chibiClick()')
  const float = await until(() => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().includes('/panel/index.html')); return w && w.isVisible() && !w.webContents.isLoading() ? w : null }, 'Большое окно не открылось')
  // окно приложения (оболочка ?shell=app): в нём колонка истории с папками
  await js(float, `window.deepe.switchPanelShell('app', 'chat', null)`)
  const p = await until(async () => { const w = panel(); return w && !w.webContents.isLoading() ? w : null }, 'Окно приложения не открылось')
  p.setSize(1300, 820)
  await until(() => tree(p), 'Нет списка истории')
  await until(async () => (await tree(p)).loose.length === 3, 'Чаты из профиля не показались')
  assert.equal((await tree(p)).projects.length, 0)
  console.log('ok: список чатов на месте, папок нет')

  // 1. «Проекты» и кнопка создания: пустое имя отменяется, с именем — папка появляется
  assert.ok(await js(p, `!!document.querySelector('.history-projects-title')`), 'нет заголовка «Проекты»')
  assert.ok(await press(p, '.history-folder-add'), 'нет кнопки новой папки')
  await until(() => js(p, `!!document.querySelector('.history-edit')`), 'Поле имени папки не появилось')
  assert.ok(await typeName(p, '   '), 'поле имени пропало')
  await until(async () => (await tree(p)).projects.length === 0, 'Пустая папка создалась')
  await press(p, '.history-folder-add')
  await until(() => js(p, `!!document.querySelector('.history-edit')`), 'Поле имени папки не появилось во второй раз')
  await typeName(p, 'Учёба')
  await until(async () => (await tree(p)).projects.some((x) => x.folder === 'Учёба'), 'Папка проекта не появилась')
  console.log('ok: папка проекта создаётся, пустое имя не принимается')

  // 2. Одноимённую папку не создать, а вложенную в проект — можно
  const errs = []
  const r = await js(p, `window.deepe.chatFolderCreate('учёба').then((x) => x)`).catch((e) => ({ ok: false, error: String(e) }))
  assert.equal(r.ok, false, JSON.stringify(r))
  assert.match(r.error, /уже есть/)
  void errs
  await press(p, '.history-folder .history-folder-more')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await press(p, '.popmenu-item', 'Создать папку внутри')
  await until(() => js(p, `!!document.querySelector('.history-children .history-edit')`), 'Поле папки внутри не появилось')
  await typeName(p, 'Диплом')
  await until(async () => { const t = await tree(p); return t.projects[0]?.children?.some((x) => x.folder === 'Диплом') }, 'Папка внутри проекта не появилась')
  console.log('ok: папка внутри папки проекта')

  // 3. Второй уровень вложенности не создаётся
  const deep = await js(p, `window.deepe.chatFolders().then((fs) => { const kid = fs.find((f) => f.parentId); return window.deepe.chatFolderCreate('Ещё', kid.id) })`)
  assert.equal(deep.ok, false, JSON.stringify(deep))
  assert.match(deep.error, /один уровень/)
  console.log('ok: третий уровень запрещён')

  // 4. Перетаскивание чата в папку внутри проекта
  await js(p, `(() => {
    const item = [...document.querySelectorAll('.history-item')].find((e) => e.querySelector('.history-title')?.textContent === 'Альфа')
    const row = [...document.querySelectorAll('.history-children .history-folder')].find((e) => e.querySelector('.history-folder-name')?.textContent === 'Диплом')
    const dt = new DataTransfer()
    item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    row.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    item.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }))
    return dt.getData('application/x-deepe-chat')
  })()`)
  await until(async () => (await list(p)).find((s) => s.id === 'seeda').folderId, 'Перетаскивание не перенесло чат')
  const t4 = await tree(p)
  const projectKids = t4.projects[0].children
  const diploma = projectKids.find((x) => x.folder === 'Диплом')
  assert.equal(diploma.children[0].chat, 'Альфа', JSON.stringify(t4))
  assert.equal(t4.loose.some((x) => x.chat === 'Альфа'), false)
  const projectCount = t4.projects[0].count
  assert.equal(projectCount, '1', 'счётчик папки проекта не считает вложенные чаты')
  console.log('ok: чат перетащен в папку внутри проекта, счётчик учёл')

  // 5. Сворачивание папки помнится
  await press(p, '.history-projects-list > .history-folder-wrap > .history-folder .history-folder-toggle')
  await until(async () => { const t = await tree(p); return t.projects[0].children === null }, 'Папка не свернулась')
  assert.equal((await folders(p)).find((f) => f.parentId === null)?.collapsed, true)
  await press(p, '.history-projects-list > .history-folder-wrap > .history-folder .history-folder-toggle')
  await until(async () => (await tree(p)).projects[0].children !== null, 'Папка не развернулась')
  console.log('ok: сворачивание папки сохраняется')

  // 6. Переименование чата карандашом
  await js(p, `(() => {
    const item = [...document.querySelectorAll('.history-item')].find((e) => e.querySelector('.history-title')?.textContent === 'Бета')
    item.querySelector('.history-rename').click()
  })()`)
  await until(() => js(p, `!!document.querySelector('.history-edit-title')`), 'Поле имени чата не появилось')
  await typeName(p, 'Бета и точка')
  await until(async () => (await list(p)).find((s) => s.id === 'seedb').title === 'Бета и точка', 'Чат не переименовался')
  await until(async () => (await tree(p)).loose.some((x) => x.chat === 'Бета и точка'), 'Новое имя не в списке')
  console.log('ok: чат переименован')

  // 7. Переименование папки из меню «⋯»
  await press(p, '.history-projects-list > .history-folder-wrap > .history-folder .history-folder-more')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await press(p, '.popmenu-item', 'Переименовать')
  await until(() => js(p, `!!document.querySelector('.history-edit-folder')`), 'Поле имени папки не появилось')
  // пробел — обычный символ названия: поле не должно стоять внутри кнопки папки, иначе пробел нажимает её
  assert.equal(await js(p, `!!document.querySelector('.history-edit-folder').closest('button')`), false, 'поле имени папки внутри кнопки')
  await js(p, `(() => { const i = document.querySelector('.history-edit-folder'); i.focus(); i.setSelectionRange(i.value.length, i.value.length) })()`)
  p.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' })
  p.webContents.sendInputEvent({ type: 'char', keyCode: ' ' })
  p.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
  await wait(200)
  const afterSpace = await js(p, `(() => { const i = document.querySelector('.history-edit-folder'); return { field: !!i, value: i?.value ?? '' } })()`)
  assert.ok(afterSpace.field, 'пробел закрыл поле имени папки')
  assert.equal(afterSpace.value, 'Учёба ', 'пробел не вставился в название папки')
  await until(async () => (await tree(p)).projects.some((x) => x.folder === 'Учёба'), 'папка пропала после пробела')
  console.log('ok: пробел в поле имени папки не нажимает кнопку')
  await typeName(p, 'Учёба 2026')
  await until(async () => (await tree(p)).projects[0].folder === 'Учёба 2026', 'Папка не переименовалась')
  console.log('ok: папка переименована')

  // 8. Перенос чата из контекстного меню «Переместить в папку…»
  await js(p, `(() => {
    const item = [...document.querySelectorAll('.history-item')].find((e) => e.querySelector('.history-title')?.textContent === 'Гамма')
    item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })()`)
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню чата не открылось')
  assert.ok(await press(p, '.popmenu-item', 'Переместить в папку'), 'нет пункта «Переместить в папку»')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню выбора папки не открылось')
  const hint = await js(p, `[...document.querySelectorAll('.popmenu-item')].map((e) => e.textContent).join(' | ')`)
  assert.match(hint, /Учёба 2026/, `нет папки проекта в меню: ${hint}`)
  assert.match(hint, /Диплом/, `нет папки внутри в меню: ${hint}`)
  await press(p, '.popmenu-item', 'Диплом')
  await until(async () => { const t = await tree(p); return t.projects[0].children.find((x) => x.folder === 'Диплом').children.length === 2 }, 'Чат не перенесся через меню')
  console.log('ok: перенос чата через меню (вложенная папка)')

  // 9. Удаление папки проекта с флажком «Удалить чаты внутри»
  await press(p, '.history-projects-list > .history-folder-wrap > .history-folder .history-folder-more')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await press(p, '.popmenu-item', 'Удалить папку')
  const dlg = await until(() => js(p, `(() => {
    const d = document.querySelector('.dlg')
    if (!d) return null
    return { title: d.querySelector('.dlg-title')?.textContent, check: d.querySelector('.dlg-check')?.textContent ?? '', text: d.querySelector('.dlg-text')?.textContent ?? '' }
  })()`), 'Окно подтверждения не открылось')
  assert.equal(dlg.title, 'Удалить папку?')
  assert.match(dlg.check, /Удалить чаты внутри \(2\)/, JSON.stringify(dlg))
  // отмена — ничего не меняется
  await press(p, '.dlg-btn', 'Отмена')
  await until(async () => !(await js(p, `!!document.querySelector('.dlg')`)), 'Окно подтверждения не закрылось')
  assert.ok((await list(p)).length === 3, 'после отмены чаты пропали')
  // теперь с флажком
  await press(p, '.history-projects-list > .history-folder-wrap > .history-folder .history-folder-more')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await press(p, '.popmenu-item', 'Удалить папку')
  await until(() => js(p, `!!document.querySelector('.dlg')`), 'Окно подтверждения не открылось')
  await press(p, '.dlg-check input')
  await press(p, '.dlg-btn.danger')
  await until(async () => (await folders(p)).length === 0, 'Папки не удалились')
  await until(async () => (await list(p)).length === 1, 'Чаты внутри папки не удалились')
  assert.equal((await list(p))[0].title, 'Бета и точка', 'удалён не тот чат')
  console.log('ok: удаление папки: отмена безопасна, с флажком чаты удалены')

  // 10. Удаление папки без флажка: чаты остаются в общем списке
  await press(p, '.history-folder-add')
  await until(() => js(p, `!!document.querySelector('.history-edit')`), 'Поле имени папки не появилось')
  await typeName(p, 'Работа')
  await until(async () => (await tree(p)).projects.some((x) => x.folder === 'Работа'), 'Папка «Работа» не появилась')
  await js(p, `(() => {
    const item = [...document.querySelectorAll('.history-item')].find((e) => e.querySelector('.history-title')?.textContent === 'Бета и точка')
    item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })()`)
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню чата не открылось')
  await press(p, '.popmenu-item', 'Переместить в папку')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню выбора папки не открылось')
  await press(p, '.popmenu-item', 'Работа')
  await until(async () => (await tree(p)).projects[0]?.children[0]?.chat === 'Бета и точка', 'Чат не переехал в «Работу»')
  await press(p, '.history-projects-list > .history-folder-wrap > .history-folder .history-folder-more')
  await until(() => js(p, `!!document.querySelector('.popmenu')`), 'Меню папки не открылось')
  await press(p, '.popmenu-item', 'Удалить папку')
  await until(() => js(p, `!!document.querySelector('.dlg')`), 'Окно подтверждения не открылось')
  const label = await js(p, `document.querySelector('.dlg-check')?.textContent ?? ''`)
  assert.match(label, /Удалить чаты внутри \(1\)/, label)
  await press(p, '.dlg-btn.danger')
  await until(async () => (await folders(p)).length === 0, 'Папка не удалилась')
  await until(async () => (await tree(p)).loose.some((x) => x.chat === 'Бета и точка'), 'Чат не вернулся в общий список')
  assert.equal((await list(p)).find((s) => s.id === 'seedb').folderId ?? null, null)
  console.log('ok: без флажка чат остаётся и возвращается в общий список')

  console.log('ВСЕ ПРОВЕРКИ ПРОШЛИ')
  app.exit(0)
}

main().catch(fail)
