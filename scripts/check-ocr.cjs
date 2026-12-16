// Настоящее распознавание текста (Windows.Media.Ocr через Windows PowerShell 5.1), только в Windows.
// Run: pnpm exec electron scripts/check-ocr.cjs
// Окно с известными надписями снимается capturePage, src/main/ocr.ts распознаёт картинку тем же скриптом, что
// screen_text. Проверяется: язык по умолчанию, en и ru (если установлены), рамки слов на своих местах, кириллица
// без порчи кодировки. В Windows без языков распознавания проверка пишет SKIP и выходит с кодом 0.
// Конвейер screen_text (снимок, пересчёт координат, клик) проверяет check-tools-live.cjs с поддельным движком.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')
const ts = require('typescript')

if (process.platform !== 'win32') {
  console.log('check-ocr: skip (Windows.Media.Ocr есть только в Windows)')
  process.exit(0)
}

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const ocr = require(join(__dirname, '..', 'src', 'main', 'ocr.ts'))
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff;color:#000;font:28px 'Segoe UI',Arial,sans-serif">
<div style="position:absolute;left:40px;top:40px"><span id="en">Deepe</span> reads the screen 2026</div>
<div style="position:absolute;left:40px;top:140px"><span id="ru">Сохранить</span> изменения</div>
<div style="position:absolute;left:40px;top:240px">Settings<span style="margin-left:160px">Cancel</span></div>
</body>`

async function recognize(image, size, lang) {
  const started = Date.now()
  const res = await ocr.recognizeText(image, size, lang)
  console.log(`check-ocr: lang «${lang || 'по умолчанию'}», ${Date.now() - started} мс, ${res.ok ? `${res.page.language}, строк ${res.page.lines.length}` : `${res.code} ${res.message}`}`)
  return res
}

/** Слово на картинке рядом с рамкой элемента страницы (в пикселях картинки), допуск 12 px. */
function assertNear(page, text, box) {
  const [hit] = ocr.findText(page, text)
  assert.ok(hit, `«${text}» не распознано: ${JSON.stringify(page.lines.map((l) => l.map((w) => w.text).join(' ')))}`)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  assert.ok(Math.abs(hit.x - cx) <= 12 && Math.abs(hit.y - cy) <= 12, `«${text}» в (${hit.x}, ${hit.y}), ждали около (${Math.round(cx)}, ${Math.round(cy)})`)
}

async function main() {
  const win = new BrowserWindow({ width: 800, height: 340, x: 40, y: 40, show: true, frame: false, webPreferences: { sandbox: true } })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`)
  await new Promise((r) => setTimeout(r, 500))
  const shot = await win.webContents.capturePage()
  const size = shot.getSize()
  const image = shot.toJPEG(90)
  // рамки надписей страницы в пикселях картинки: capturePage снимает в физических пикселях
  const k = size.width / win.getContentBounds().width
  const boxes = await win.webContents.executeJavaScript(`Object.fromEntries(['en', 'ru'].map((id) => {
    const r = document.getElementById(id).getBoundingClientRect()
    return [id, { x: r.x, y: r.y, width: r.width, height: r.height }]
  }))`)
  const scaled = (b) => ({ x: b.x * k, y: b.y * k, width: b.width * k, height: b.height * k })

  // несуществующий язык: ответ перечисляет установленные языки распознавания
  const probe = await recognize(image, size, 'zz')
  if (!probe.ok && probe.code === 'nolang') {
    console.log('check-ocr: SKIP, в этой Windows нет ни одного языка распознавания')
    return
  }
  assert.equal(probe.ok, false)
  assert.equal(probe.code, 'badlang', JSON.stringify(probe))
  const langs = probe.available
  console.log(`check-ocr: языки распознавания: ${langs.join(', ') || 'нет'}`)
  if (!langs.length) {
    console.log('check-ocr: SKIP, в этой Windows нет ни одного языка распознавания')
    return
  }

  const byDefault = await recognize(image, size, '')
  assert.equal(byDefault.ok, true, JSON.stringify(byDefault))
  assert.ok(byDefault.page.lines.length >= 3, JSON.stringify(byDefault.page))

  if (langs.some((l) => l.toLowerCase().startsWith('en'))) {
    const pdf = await win.webContents.printToPDF({printBackground:true})
    const scan = await ocr.recognizeText(pdf, size, 'en', undefined, 1)
    assert.ok(scan.ok && scan.page.lines.length, JSON.stringify(scan))
    console.log('ok: Windows.Data.Pdf и Windows.Media.Ocr')
    const en = await recognize(image, size, 'en')
    assert.equal(en.ok, true, JSON.stringify(en))
    assert.match(en.page.language, /^en/i)
    assertNear(en.page, 'Deepe', scaled(boxes.en))
    assert.ok(ocr.findText(en.page, '2026').length > 0, 'число 2026 не распознано')
    // большой промежуток: две отдельные надписи, как пункты меню. Движок Windows сам делит такую строку на две,
    // при меньшем промежутке её делит formatLine (« | »); склеенной «Settings Cancel» быть не должно
    const labels = en.page.lines.map((l) => ocr.formatLine(l)).join('\n')
    assert.doesNotMatch(labels, /Settings Cancel/, labels)
    const [settings] = ocr.findText(en.page, 'Settings')
    const [cancel] = ocr.findText(en.page, 'Cancel')
    assert.ok(settings && cancel, `Settings или Cancel не распознаны:\n${labels}`)
    assert.ok(cancel.x - settings.x > 150 * k && Math.abs(cancel.y - settings.y) <= 12, `Settings в (${settings.x}, ${settings.y}), Cancel в (${cancel.x}, ${cancel.y})`)
  }
  if (langs.some((l) => l.toLowerCase().startsWith('ru'))) {
    const ru = await recognize(image, size, 'ru')
    assert.equal(ru.ok, true, JSON.stringify(ru))
    assertNear(ru.page, 'Сохранить', scaled(boxes.ru))
    assert.ok(ocr.findText(ru.page, 'изменения').length > 0, 'кириллица не распознана или испорчена')
  }
  win.destroy()
}

app.whenReady().then(() => main()).then(() => {
  console.log('check-ocr: ok')
  app.exit(0)
}, (err) => {
  console.error(err)
  app.exit(1)
})
