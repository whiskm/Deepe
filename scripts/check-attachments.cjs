// Run after building: pnpm exec electron scripts/check-attachments.cjs (под Linux через xvfb-run).
// Вложения чата в настоящем Electron с заглушкой модели (scripts/mock-deepseek.js):
// - zip распаковывается, папка копируется без node_modules, Excel, PowerPoint и текст читаются,
//   видео приходит путём и размером, картинка картинкой;
// - до отправки копии лежат в приёмной (workspaces/_pending), крестик на миниатюре убирает копию;
// - при отправке копии переезжают в рабочую папку чата, модель видит пути, дерево архива и текст таблицы;
// - в системной инструкции есть рабочая папка этого чата;
// - удаление чата удаляет его рабочую папку, приёмная пустеет при запуске.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')
const JSZip = require('jszip')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-attach-'))
const MOCK_PORT = 8811
const journal = join(profile, 'mock.jsonl')
app.setAppPath(root)
app.setPath('userData', profile)
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'ui.clickOpens': 'popup', 'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))
// остаток прошлого запуска в приёмной: при старте он удаляется
mkdirSync(join(profile, 'workspaces', '_pending', 'old'), { recursive: true })
writeFileSync(join(profile, 'workspaces', '_pending', 'old', 'забытое.txt'), 'x')
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = journal
process.env.MOCK_LOG_FULL = '1'
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)

async function waitFor(fn, message, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(60)
  }
}

function requests() {
  if (!existsSync(journal)) return []
  return readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.role === 'chat')
}

async function send(popup, text) {
  await js(popup, `(() => {
    const input = document.getElementById('input')
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })()`)
}

const chips = (popup) => js(popup, `[...document.querySelectorAll('.att-tray:not([hidden]) .att-chip')].map((c) => c.textContent.trim())`)
const pending = () => (existsSync(join(profile, 'workspaces', '_pending')) ? readdirSync(join(profile, 'workspaces', '_pending')) : [])

async function fixtures() {
  const src = join(profile, 'src')
  mkdirSync(join(src, 'Проект', 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(join(src, 'Проект', 'src'), { recursive: true })
  writeFileSync(join(src, 'Проект', 'src', 'main.ts'), 'export const x = 1\n')
  writeFileSync(join(src, 'Проект', 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
  const zip = new JSZip()
  zip.file('отчёт/итоги.md', '# Итоги квартала\nВыручка выросла.')
  zip.file('отчёт/данные.csv', 'месяц;сумма\nянварь;100\n')
  zip.file('../злой.txt', 'не должен распаковаться')
  writeFileSync(join(src, 'архив.zip'), await zip.generateAsync({ type: 'nodebuffer' }))
  const xlsx = new JSZip()
  xlsx.file('[Content_Types].xml', '<Types/>')
  xlsx.file('xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Продажи" sheetId="1" r:id="rId1"/></sheets></workbook>')
  xlsx.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
  xlsx.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Товар</t></is></c><c r="B1" t="inlineStr"><is><t>Штук</t></is></c></row>' +
    '<row r="2"><c r="A2" t="inlineStr"><is><t>Чай</t></is></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>')
  writeFileSync(join(src, 'продажи.xlsx'), await xlsx.generateAsync({ type: 'nodebuffer' }))
  writeFileSync(join(src, 'ролик.mp4'), Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(4000)]))
  writeFileSync(join(src, 'заметка.txt'), 'Купить молоко')
  writeFileSync(join(src, 'лишний.txt'), 'убрать до отправки')
  return src
}

async function main() {
  await app.whenReady()
  const src = await fixtures()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await wait(1200)
  assert.deepEqual(pending(), [], 'приёмная не очищена при запуске')
  await js(pet, 'window.deepe.chibiClick()')
  const popup = await waitFor(() => byPage('popup'), 'нет маленького окна')
  await waitFor(() => popup.isVisible(), 'маленькое окно не открылось')
  await wait(400)

  const paths = ['архив.zip', 'Проект', 'продажи.xlsx', 'ролик.mp4', 'заметка.txt', 'лишний.txt'].map((n) => join(src, n))
  await js(popup, `window.deepe.chatAttachPaths(${JSON.stringify(paths)})`)
  const list = await waitFor(async () => {
    const c = await chips(popup)
    return c.length === 6 ? c : null
  }, 'не все вложения приложились')
  assert.ok(list.some((c) => c.includes('архив.zip') && c.includes('zip')), `архив: ${list}`)
  assert.ok(list.some((c) => c.includes('Проект') && c.includes('папка')), `папка: ${list}`)
  assert.ok(list.some((c) => c.includes('продажи.xlsx') && c.includes('Excel')), `Excel: ${list}`)
  assert.ok(list.some((c) => c.includes('ролик.mp4') && c.includes('видео')), `видео: ${list}`)
  assert.equal(pending().length, 6, 'у каждого вложения своя копия в приёмной')
  console.log('ok: zip, папка, Excel, видео и текст приложились, копии в приёмной')

  // крестик на последнем вложении убирает и его копию
  await js(popup, `window.deepe.chatRemoveAttachment(5)`)
  await waitFor(async () => (await chips(popup)).length === 5, 'вложение не убралось')
  await waitFor(() => pending().length === 5, 'копия убранного вложения осталась в приёмной')
  console.log('ok: убранное вложение удалено из приёмной')

  await send(popup, 'Что в этих файлах?')
  await waitFor(() => requests().length > 0, 'сообщение не ушло модели')
  await waitFor(async () => !(await js(popup, 'window.deepe.chatCurrent()')).busy, 'Дипи не закончила ход')
  const req = requests()[0]
  assert.equal(req.error, null, `заглушка отклонила запрос: ${req.error}`)
  const sessionId = (await js(popup, 'window.deepe.chatCurrent()')).meta.id
  const workspace = join(profile, 'workspaces', sessionId)
  assert.ok(req.system.includes(`Рабочая папка этого чата: ${workspace}`), 'в системной инструкции нет рабочей папки чата')
  const user = req.messages.filter((m) => m.role === 'user').pop().full
  assert.match(user, /Что в этих файлах\?/)
  assert.match(user, /Приложенные файлы\. Это копии в рабочей папке чата/)
  assert.ok(user.includes(`архив.zip (zip, 2 файла): ${join(workspace, 'архив.zip')}. Распакован в ${join(workspace, 'архив')}`), `строка архива:\n${user}`)
  assert.match(user, /отчёт\/итоги\.md/, 'нет дерева архива')
  assert.match(user, /Пропущено \(1\): \.\.\/злой\.txt \(опасный путь\)/)
  assert.ok(user.includes(`папка Проект (папка, 1 файл`), `строка папки:\n${user}`)
  assert.match(user, /без node_modules\//)
  assert.match(user, /\[лист «Продажи», 2 строк\]\nТовар;Штук\nЧай;42/, 'нет таблицы Excel')
  assert.ok(user.includes(`ролик.mp4 (видео, 4 КБ): ${join(workspace, 'ролик.mp4')}. Текста нет`), `строка видео:\n${user}`)
  assert.match(user, /Купить молоко/)
  assert.ok(!user.includes('лишний.txt'), 'убранное вложение ушло модели')
  assert.match(user, /\[ВНЕШНИЙ ТЕКСТ/, 'текст файлов не помечен как внешний')

  assert.equal(readFileSync(join(workspace, 'архив', 'отчёт', 'итоги.md'), 'utf8'), '# Итоги квартала\nВыручка выросла.')
  assert.ok(existsSync(join(workspace, 'архив.zip')))
  assert.ok(existsSync(join(workspace, 'Проект', 'src', 'main.ts')))
  assert.ok(!existsSync(join(workspace, 'Проект', 'node_modules')))
  assert.ok(!existsSync(join(profile, 'workspaces', 'злой.txt')) && !existsSync(join(workspace, 'злой.txt')))
  assert.ok(existsSync(join(workspace, 'продажи.xlsx')) && existsSync(join(workspace, 'ролик.mp4')))
  assert.deepEqual(pending(), [], 'приёмная не опустела после отправки')
  console.log('ok: копии в рабочей папке чата, модель видит пути, дерево архива, таблицу и текст')

  const view = await js(popup, 'window.deepe.chatCurrent()')
  const stored = view.messages.filter((m) => m.role === 'user').pop()
  assert.equal((stored.files || []).length, 5, 'в истории не 5 вложений')
  assert.ok(stored.files.some((f) => f.kind === 'archive') && stored.files.some((f) => f.kind === 'folder'), 'вид вложений в истории')
  const bubble = await js(popup, `[...document.querySelectorAll('.bubble-user')].pop().textContent`)
  assert.match(bubble, /архив\.zip/)

  // второй вопрос: старые вложения видны списком с путями, текст не повторяется дважды
  await send(popup, 'А сколько там штук чая?')
  await waitFor(() => requests().length > 1, 'второй вопрос не ушёл')
  await waitFor(async () => !(await js(popup, 'window.deepe.chatCurrent()')).busy, 'второй ход не закончился')
  const again = requests()[1].messages.filter((m) => m.role === 'user').map((m) => m.full).join('\n')
  assert.ok(again.includes(join(workspace, 'продажи.xlsx')), 'во втором запросе пропали пути вложений')
  console.log('ok: вложения видны и в следующих ходах')

  await js(popup, 'window.deepe.chatNew()')
  await waitFor(async () => (await js(popup, 'window.deepe.chatCurrent()')).meta.id !== sessionId, 'новый чат не открылся')
  await js(popup, `window.deepe.chatDelete(${JSON.stringify(sessionId)})`)
  await waitFor(() => !existsSync(workspace), 'рабочая папка удалённого чата осталась')
  console.log('ok: удаление чата удаляет его рабочую папку')
  process.env.DEEPE_FAKE_OCR = join(root,'scripts','fake-ocr.js')
  const shot = await popup.webContents.capturePage()
  const photo = join(src,'photo.png'), scan = join(src,'scan.pdf')
  writeFileSync(photo,shot.toPNG())
  const canvas = new BrowserWindow({show:false, webPreferences:{sandbox:true}})
  await canvas.loadURL('data:text/html,<body style="background:black;height:200px"></body>')
  writeFileSync(scan,await canvas.webContents.printToPDF({printBackground:true}))
  canvas.destroy()
  await js(popup, 'window.deepe.chatAttachPaths('+JSON.stringify([photo,scan])+')')
  await waitFor(async () => (await chips(popup)).length===2,'фото и PDF не приложились')
  await send(popup,'Что написано на сканах?')
  await waitFor(async () => !(await js(popup,'window.deepe.chatCurrent()')).busy,'ответ по сканам')
  const input = (await js(popup,'window.deepe.chatCurrent()')).messages.find(m=>m.role==='user' && m.files?.length===2)
  for (const file of input.files) assert.match(file.text ?? '', /Ёлка/,file.name)
  console.log('ok: OCR фото и PDF без текстового слоя')
  console.log('PASS check-attachments')
}

main()
  .then(() => app.exit(0))
  .catch((err) => {
    console.error('FAIL', err)
    app.exit(1)
  })
