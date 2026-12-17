// Run after building: pnpm exec electron scripts/check-agent-files.cjs (под Linux через xvfb-run).
// Файловые инструменты Дипи в настоящем Electron с заглушкой модели (scripts/mock-deepseek.js):
// - write_file помечает ответ «Изменено: 1 файл», кнопка «Откатить» в большом окне возвращает файл,
//   «Вернуть» ставит правку обратно, модель узнаёт об откате следующим сообщением;
// - file_manage переименовывает, инструмент undo откатывает, пометка под ответом обновляется сама;
// - archive создаёт zip из папки, показывает список, читает файл внутри и распаковывает;
// - run_code: JavaScript в песочнице пишет в рабочую папку чата, а в чужую папку и запуск программ нет;
// - delegate: помощники читают параллельно с чистым контекстом, писать не могут, расход записан;
// - project: папка проекта и её DEEPE.md в системной инструкции, кнопка «Папка проекта» в окне,
//   выбор папки диалогом даёт доступ, корень диска не принимается;
// - кнопка «Откатить» сверяет файлы с видом после правки Дипи: без ручной правки откат проходит,
//   с ручной правкой останавливается до записи и называет файл; так же для папки после распаковки,
//   в которую добавлен свой файл.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } = require('node:fs')
const { join, resolve, parse } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-files-'))
const work = join(profile, 'work')
const extra = join(profile, 'extra')
const MOCK_PORT = 8812
const journal = join(profile, 'mock.jsonl')
app.setAppPath(root)
app.setPath('userData', profile)
mkdirSync(work, { recursive: true })
mkdirSync(extra, { recursive: true })
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'ui.clickOpens': 'popup', 'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.confirmations': 'never', 'agent.allowedDirs': work, 'agent.runCode': 'sandbox'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = journal
process.env.MOCK_LOG_FULL = '1'
process.env.MOCK_TOOL_SLICE = '4000'
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)
const read = (p) => readFileSync(p, 'utf8')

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

let popup
async function send(text) {
  const before = requests().length
  await js(popup, `(() => {
    const input = document.getElementById('input')
    input.value = ${JSON.stringify(text)}
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })()`)
  await waitFor(() => requests().length > before, `сообщение не ушло модели: ${text.slice(0, 60)}`)
  await waitFor(async () => !(await js(popup, 'window.deepe.chatCurrent()')).busy, `Дипи не закончила ход: ${text.slice(0, 60)}`)
}

/** Вызвать инструмент через заглушку и вернуть ответ инструмента из истории чата. */
async function tool(name, args) {
  await send(`инструмент ${name} ${JSON.stringify(args)}`)
  const view = await js(popup, 'window.deepe.chatCurrent()')
  const result = view.messages.filter((m) => m.role === 'tool').pop()
  assert.ok(result, `нет ответа инструмента ${name}`)
  return { text: String(result.content), view }
}

const lastAnswer = (view) => view.messages.filter((m) => m.role === 'assistant' && !m.notice && !m.tool_calls?.length).pop()
const lines = (panel) => js(panel, `[...document.querySelectorAll('.msg-changes')].map((l) => ({ text: l.textContent, buttons: [...l.querySelectorAll('button')].map((b) => b.textContent), restored: l.classList.contains('restored') }))`)
const clickIn = (panel, index, label) => js(panel, `(() => {
  const line = document.querySelectorAll('.msg-changes')[${index}]
  const button = [...line.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)})
  if (!button) return false
  button.click()
  return true
})()`)

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await wait(1200)
  await js(pet, 'window.deepe.chibiClick()')
  popup = await waitFor(() => byPage('popup'), 'нет маленького окна')
  await waitFor(() => popup.isVisible(), 'маленькое окно не открылось')
  await wait(400)

  /* ---------------- write_file и кнопка «Откатить» ---------------- */
  const notes = join(work, 'notes.txt')
  writeFileSync(notes, 'v0')
  const w = await tool('write_file', { path: notes, content: 'v1' })
  assert.equal(read(notes), 'v1', w.text)
  const answer = lastAnswer(w.view)
  assert.deepEqual(answer.out?.map(f => f.name), [require('node:path').basename(notes)])
  assert.equal(answer.changes?.files, 1, `нет пометки правок: ${JSON.stringify(answer)}`)
  assert.equal(w.view.changes?.[answer.changes.checkpoint]?.restored, false)
  console.log('ok: write_file пометил ответ точкой отката')

  await js(popup, "window.deepe.openPanel('chat')")
  const panel = await waitFor(() => byPage('panel'), 'нет большого окна')
  await waitFor(async () => (await lines(panel)).length === 1, 'в большом окне нет строки «Изменено»')
  let row = (await lines(panel))[0]
  assert.match(row.text, /Изменено: 1 файл/)
  assert.deepEqual(row.buttons, ['Откатить'])

  assert.equal(await clickIn(panel, 0, 'Откатить'), true)
  const question = await waitFor(() => js(panel, `document.querySelector('.msg-changes-question')?.textContent`), 'нет вопроса перед откатом')
  assert.match(question, /Откатить 1 файл к виду до этого ответа\?/)
  assert.equal(await clickIn(panel, 0, 'Отмена'), true)
  await waitFor(async () => (await lines(panel))[0].buttons.join() === 'Откатить', '«Отмена» не вернула кнопку')
  assert.equal(read(notes), 'v1', '«Отмена» не должна ничего менять')

  await clickIn(panel, 0, 'Откатить')
  await waitFor(() => js(panel, `!!document.querySelector('.msg-changes-btn.primary')`), 'нет кнопки подтверждения')
  await js(panel, `document.querySelector('.msg-changes-btn.primary').click()`)
  await waitFor(() => read(notes) === 'v0', 'файл не откатился')
  row = await waitFor(async () => {
    const r = (await lines(panel))[0]
    return r.restored ? r : null
  }, 'строка не показала откат')
  assert.match(row.text, /Правки откачены/)
  assert.deepEqual(row.buttons, ['Вернуть'])
  await waitFor(() => js(panel, `[...document.querySelectorAll('.bubble-notice')].some((b) => b.textContent.includes('Правки файлов откачены кнопкой «Откатить»: 1 путь'))`), 'нет заметки об откате в ленте')
  // маленькое окно получило то же событие
  await waitFor(() => js(popup, `document.querySelector('.msg-changes')?.classList.contains('restored')`), 'маленькое окно не обновило строку')
  console.log('ok: «Откатить» вернул файл, строка и заметка обновились в обоих окнах')

  await clickIn(panel, 0, 'Вернуть')
  await waitFor(() => js(panel, `!!document.querySelector('.msg-changes-btn.primary')`), 'нет подтверждения возврата')
  assert.match(await js(panel, `document.querySelector('.msg-changes-question').textContent`), /Вернуть правки этого ответа\?/)
  await js(panel, `document.querySelector('.msg-changes-btn.primary').click()`)
  await waitFor(() => read(notes) === 'v1', '«Вернуть» не поставил правку обратно')
  await waitFor(async () => (await lines(panel))[0].buttons.join() === 'Откатить', 'после возврата нет кнопки «Откатить»')
  console.log('ok: «Вернуть» поставил правку обратно')

  // модель узнаёт об откате и возврате со следующим сообщением
  await send('Что с файлами?')
  const asked = requests().filter((r) => r.messages.some((m) => m.role === 'user' && (m.full ?? '').includes('Что с файлами?')))
  assert.ok(asked.length > 0, 'нет запроса с вопросом')
  const sys = asked[0].messages.map((m) => m.full ?? '').join('\n')
  assert.match(sys, /Пользователь откатил твои правки файлов \(1 путь\)/)
  assert.match(sys, /Пользователь вернул откаченные правки файлов \(1 путь\)/)
  console.log('ok: модель видит заметки об откате и возврате')

  /* ---------------- file_manage и undo ---------------- */
  const a = join(work, 'a.txt')
  writeFileSync(a, 'A')
  const r = await tool('file_manage', { action: 'rename', path: a, to: 'b.txt' })
  assert.ok(existsSync(join(work, 'b.txt')) && !existsSync(a), r.text)
  await waitFor(async () => (await lines(panel)).length === 2, 'нет строки под переименованием')
  const u = await tool('undo', { action: 'restore' })
  assert.match(u.text, /Откачено: 1 путь/, u.text)
  assert.ok(existsSync(a) && !existsSync(join(work, 'b.txt')), 'undo не вернул имя')
  await waitFor(async () => (await lines(panel))[1].restored, 'строка переименования не показала откат после undo')
  console.log('ok: file_manage переименовал, undo вернул, строка обновилась')

  const photo = join(work, 'photo.JPG')
  writeFileSync(photo, 'image')
  const lower = await tool('file_manage', { action: 'rename', path: photo, to: 'photo.jpg' })
  assert.ok(readdirSync(work).includes('photo.jpg') && !readdirSync(work).includes('photo.JPG'), lower.text)
  assert.equal(readFileSync(join(work, 'photo.jpg'), 'utf8'), 'image')
  await tool('undo', { action: 'restore' })
  assert.ok(readdirSync(work).includes('photo.JPG') && !readdirSync(work).includes('photo.jpg'))
  assert.equal(readFileSync(photo, 'utf8'), 'image')
  if (!existsSync(join(work, 'photo.jpg'))) {
    writeFileSync(join(work, 'photo.jpg'), 'other')
    await tool('file_manage', { action: 'rename', path: photo, to: 'photo.jpg' })
    assert.equal(readFileSync(photo, 'utf8'), 'image')
    assert.equal(readFileSync(join(work, 'photo.jpg'), 'utf8'), 'other')
  }
  console.log('ok: смена регистра расширения и откат')

  /* ---------------- archive ---------------- */
  const docs = join(work, 'docs')
  mkdirSync(join(docs, 'sub'), { recursive: true })
  writeFileSync(join(docs, 'readme.md'), '# Привет')
  writeFileSync(join(docs, 'sub', 'data.csv'), 'a;b\n1;2\n')
  const pack = join(work, 'pack.zip')
  const c = await tool('archive', { action: 'create', path: pack, files: [docs] })
  assert.ok(existsSync(pack), c.text)
  const l = await tool('archive', { action: 'list', path: pack })
  assert.match(l.text, /docs\/readme\.md/, l.text)
  assert.match(l.text, /docs\/sub\/data\.csv/, l.text)
  const rd = await tool('archive', { action: 'read', path: pack, name: 'docs/readme.md' })
  assert.match(rd.text, /# Привет/, rd.text)
  const out = join(work, 'unpacked')
  const x = await tool('archive', { action: 'extract', path: pack, dest: out })
  assert.equal(read(join(out, 'docs', 'sub', 'data.csv')), 'a;b\n1;2\n', x.text)
  console.log('ok: archive создал zip, показал список, прочитал файл и распаковал')

  /* ---------------- run_code ---------------- */
  const ok = await tool('run_code', { code: "const fs = require('fs'); fs.writeFileSync('result.txt', String(6 * 7)); console.log('answer', 6 * 7)" })
  assert.match(ok.text, /answer 42/, ok.text)
  assert.match(ok.text, /result\.txt/, ok.text)
  const sessionId = ok.view.meta.id
  assert.equal(read(join(profile, 'workspaces', sessionId, 'result.txt')), '42')
  const evil = join(work, 'evil.txt')
  const denied = await tool('run_code', { code: `require('fs').writeFileSync(${JSON.stringify(evil)}, 'x')` })
  assert.match(denied.text, /ERR_ACCESS_DENIED/, denied.text)
  assert.equal(existsSync(evil), false, 'песочница пропустила запись в чужую папку')
  const spawn = await tool('run_code', { code: "require('child_process').execSync('echo hi')" })
  assert.match(spawn.text, /ERR_ACCESS_DENIED/, spawn.text)
  const py = await tool('run_code', { language: 'python', code: 'print(1)' })
  assert.match(py.text, /разрешён только JavaScript/, py.text)
  console.log('ok: run_code в песочнице: пишет в рабочую папку, чужие папки и программы закрыты')

  /* ---------------- delegate ---------------- */
  const brief = join(work, 'brief.txt')
  writeFileSync(brief, 'кодовое слово: малина-7')
  const sentBefore = requests().length
  const d = await tool('delegate', { tasks: [
    { title: 'Чтение', task: `инструмент read_file ${JSON.stringify({ path: brief })}` },
    { title: 'Запись', task: `инструмент write_file ${JSON.stringify({ path: join(work, 'evil.txt'), content: 'x' })}` }
  ] })
  assert.match(d.text, /2 отчёта помощников/, d.text)
  assert.match(d.text, /## 1\. Чтение\n[\s\S]*малина-7/, d.text)
  assert.match(d.text, /write_file помощнику недоступен/, d.text)
  assert.ok(!existsSync(join(work, 'evil.txt')), 'помощник записал файл')
  assert.match(d.text, /ВНЕШНИЙ ТЕКСТ · отчёты помощников/, 'отчёты не помечены чужим текстом')
  // помощник видит только свою подзадачу: системная инструкция помощника и одно сообщение пользователя
  const helperCalls = requests().slice(sentBefore).filter((r) => String(r.messages?.[0]?.full ?? '').startsWith('Ты помощник Дипи'))
  assert.equal(helperCalls.length, 4, `запросов помощников: ${helperCalls.length}`)
  assert.ok(helperCalls.every((r) => r.messages.filter((m) => m.role === 'user').length === 1), 'помощник видит историю чата')
  assert.ok(helperCalls.every((r) => !r.messages.some((m) => String(m.full ?? '').includes('Что с файлами?'))), 'в запросе помощника есть сообщения чата')
  const spent = readdirSync(join(profile, 'ledger')).flatMap((f) => readFileSync(join(profile, 'ledger', f), 'utf8').split('\n').filter(Boolean)).map((l) => JSON.parse(l)).filter((e) => e.label === 'delegate')
  assert.equal(spent.length, 4, 'расход помощников не записан')
  console.log('ok: delegate: два помощника параллельно, только чтение, чистый контекст, расход записан')

  /* ---------------- project и DEEPE.md ---------------- */
  writeFileSync(join(work, 'DEEPE.md'), 'ПРАВИЛО-123: отвечать списком.')
  const p = await tool('project', { action: 'set', path: work })
  assert.match(p.text, /Папка проекта: /, p.text)
  assert.match(p.text, /DEEPE\.md/, p.text)
  await waitFor(() => js(panel, `document.querySelector('.project-btn.set .project-name')?.textContent === 'work'`), 'кнопка не показала папку проекта')
  await send('Какие правила проекта?')
  const sys2 = requests().pop().system
  // Deepe хранит настоящий путь: временная папка Windows в CI записана коротким именем (RUNNER~1)
  const workReal = realpathSync.native(work)
  assert.ok(sys2.includes(`Папка проекта этого чата: ${workReal}`), `нет папки проекта в инструкции: ${workReal}`)
  assert.match(sys2, /ПРАВИЛО-123/)
  console.log('ok: папка проекта и DEEPE.md в системной инструкции, кнопка показала папку')

  const cleared = await js(panel, `window.deepe.chatProject('clear')`)
  assert.equal(cleared.project, null)
  await waitFor(() => js(panel, `!document.querySelector('.project-btn.set')`), 'кнопка не сбросилась')

  // выбор папки диалогом: папка становится разрешённой Дипи
  writeFileSync(join(extra, 'secret.txt'), 'доступ есть')
  const before = await tool('read_file', { path: join(extra, 'secret.txt') })
  assert.doesNotMatch(before.text, /доступ есть/, 'папка вне разрешённых читалась до выбора')
  let picked = extra
  electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] })
  const chosen = await js(panel, `window.deepe.chatProject('pick')`)
  assert.equal(chosen.ok, true, JSON.stringify(chosen))
  assert.equal(chosen.project.byUser, true)
  const after = await tool('read_file', { path: join(extra, 'secret.txt') })
  assert.match(after.text, /доступ есть/, after.text)
  picked = parse(profile).root
  const wide = await js(panel, `window.deepe.chatProject('pick')`)
  assert.equal(wide.ok, false)
  assert.match(wide.error, /слишком широкая/)
  assert.equal(wide.project.dir, chosen.project.dir, 'неудачный выбор не должен менять папку')
  console.log('ok: выбранная папка разрешена Дипи, корень диска не принимается')

  await send('Привет')
  const simple = requests().at(-1)
  assert.ok(simple.tools.includes('load_tools') && !simple.tools.includes('archive'))
  await send('инструмент load_tools {"groups":["archive"]}')
  assert.ok(requests().at(-1).tools.includes('archive'))
  const target = join(work, 'version.txt')
  await js(popup, `(() => {
    const feed = document.getElementById('messages')
    window.stepRows = new Set()
    window.stepPositions = []
    window.watchSteps = new MutationObserver(() => {
      const row = feed.querySelector('.thinking-row')
      if (!row) return
      window.stepRows.add(row)
      if (row.previousElementSibling?.classList.contains('steps')) {
        window.stepPositions.push(feed.scrollTop)
      }
    })
    window.watchSteps.observe(feed, { childList:true, subtree:true, attributes:true })
  })()`)
  await send('цепочка write_file '+JSON.stringify([
    {path:target,content:'draft'},
    {$tool:'edit_file',path:target,old_text:'draft',new_text:'final'},
    {$tool:'send_file',path:target}
  ]))
  const files = lastAnswer(await js(popup, 'window.deepe.chatCurrent()')).out
  assert.equal(files?.length,1)
  assert.equal(read(join(profile,'chat-files','out',files[0].id+'-'+files[0].name)),'final')
  assert.equal(await js(popup,'window.watchSteps.disconnect(); window.stepRows.size'),1,'между шагами заменён индикатор')
  const positions = await js(popup, 'window.stepPositions')
  assert.ok(positions.length >= 3, 'не получены замеры прокрутки')
  assert.ok(Math.max(...positions) - Math.min(...positions) <= 1, 'лента сдвинулась между шагами: ' + positions)
  console.log('ok: схемы по запросу, стабильный индикатор, одна карточка последней версии')
  /* ---------------- откат сверяет файлы с видом после правки Дипи ---------------- */
  await js(popup, "window.deepe.openPanel('chat')")
  const chatPanel = await waitFor(() => byPage('panel'), 'нет большого окна для отката')
  const confirmRestore = async (index) => {
    assert.equal(await clickIn(chatPanel, index, 'Откатить'), true, 'нет кнопки «Откатить»')
    await waitFor(() => js(chatPanel, `!!document.querySelectorAll('.msg-changes')[${index}].querySelector('.msg-changes-btn.primary')`), 'нет подтверждения отката')
    await js(chatPanel, `document.querySelectorAll('.msg-changes')[${index}].querySelector('.msg-changes-btn.primary').click()`)
  }
  const writeTurn = async (path, content) => {
    const count = (await lines(chatPanel)).length
    await tool('write_file', { path, content })
    await waitFor(async () => (await lines(chatPanel)).length === count + 1, `нет строки «Изменено» для ${path}`)
    return count
  }
  // без ручной правки: кнопка откатывает файл
  const plain = join(work, 'plain.txt')
  writeFileSync(plain, 'до')
  const plainRow = await writeTurn(plain, 'после')
  await confirmRestore(plainRow)
  await waitFor(() => read(plain) === 'до', 'откат без ручной правки не вернул файл')
  await waitFor(async () => (await lines(chatPanel))[plainRow].restored, 'строка не показала откат')
  console.log('ok: без ручной правки кнопка «Откатить» вернула файл')

  // ручная правка второго файла: откат первой точки (с ней и второй) не пишет ничего
  const first = join(work, 'first.txt')
  const second = join(work, 'second.txt')
  writeFileSync(first, 'f0')
  writeFileSync(second, 's0')
  const firstRow = await writeTurn(first, 'f1')
  await writeTurn(second, 's1')
  writeFileSync(second, 's1 и ручная правка')
  const notices = (await js(popup, 'window.deepe.chatCurrent()')).messages.filter((m) => m.notice).length
  await confirmRestore(firstRow)
  const refused = await waitFor(() => js(chatPanel, `document.querySelectorAll('.msg-changes')[${firstRow}].textContent.includes('Откат остановлен') && document.querySelectorAll('.msg-changes')[${firstRow}].textContent`), 'нет сообщения об остановке отката')
  assert.ok(refused.includes(second), `в сообщении нет имени файла: ${refused}`)
  assert.equal(read(first), 'f1', 'остановленный откат переписал первый файл')
  assert.equal(read(second), 's1 и ручная правка', 'остановленный откат переписал ручную правку')
  const view2 = await js(popup, 'window.deepe.chatCurrent()')
  assert.equal(view2.messages.filter((m) => m.notice).length, notices, 'остановленный откат добавил заметку об откате')
  assert.equal((await lines(chatPanel))[firstRow].restored, false, 'точка помечена откаченной')
  console.log('ok: ручная правка: откат остановлен до записи, назван файл', second)

  // папка: распаковка в новую папку, откат без правок удаляет её целиком
  const writeRow = async (run) => {
    const count = (await lines(chatPanel)).length
    await run()
    await waitFor(async () => (await lines(chatPanel)).length === count + 1, 'нет строки «Изменено» после распаковки')
    return count
  }
  const clean = join(work, 'clean-unpack')
  const cleanRow = await writeRow(() => tool('archive', { action: 'extract', path: pack, dest: clean }))
  assert.equal(read(join(clean, 'docs', 'readme.md')), '# Привет')
  await confirmRestore(cleanRow)
  await waitFor(() => !existsSync(clean), 'откат без ручной правки не убрал распакованную папку')
  console.log('ok: папка без ручной правки откатилась целиком')

  // в папку Дипи добавлен свой файл: откат остановлен, папка и файл на месте
  const kept = join(work, 'kept-unpack')
  const keptRow = await writeRow(() => tool('archive', { action: 'extract', path: pack, dest: kept }))
  const mine = join(kept, 'docs', 'мой файл.txt')
  writeFileSync(mine, 'моё')
  const keptNotices = (await js(popup, 'window.deepe.chatCurrent()')).messages.filter((m) => m.notice).length
  await confirmRestore(keptRow)
  const stopped = await waitFor(() => js(chatPanel, `document.querySelectorAll('.msg-changes')[${keptRow}].textContent.includes('Откат остановлен') && document.querySelectorAll('.msg-changes')[${keptRow}].textContent`), 'нет сообщения об остановке отката папки')
  assert.ok(stopped.includes(mine), `в сообщении нет имени файла: ${stopped}`)
  assert.equal(read(mine), 'моё')
  assert.equal(read(join(kept, 'docs', 'readme.md')), '# Привет')
  const keptView = await js(popup, 'window.deepe.chatCurrent()')
  assert.equal(keptView.messages.filter((m) => m.notice).length, keptNotices, 'остановленный откат добавил заметку')
  assert.equal((await lines(chatPanel))[keptRow].restored, false)
  console.log('ok: свой файл в папке Дипи: откат остановлен, назван', mine)

  console.log('PASS check-agent-files')
}

main().then(() => app.exit(0), (err) => {
  console.error('FAIL', err)
  app.exit(1)
})
