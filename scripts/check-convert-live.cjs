// Run after building: pnpm exec electron scripts/check-convert-live.cjs (под Linux через xvfb-run).
// Инструмент convert в настоящем Electron с заглушкой модели (scripts/mock-deepseek.js):
// - картинки: png → jpg с уменьшением, webp, ico со всеми размерами, svg без размера, картинка в PDF;
// - документы: Markdown с таблицей и картинкой → Word (картинка внутри), PDF, HTML; Word → Markdown;
// - таблицы: csv с «;» → xlsx → json с числами, таблица из Markdown → csv, csv → PDF;
// - склейка картинки и документа в один PDF, пачка файлов в папку;
// - окно печати не ходит в сеть и не берёт файлы вне разрешённых папок;
// - отказы: неизвестный формат, занятое имя без overwrite, запись вне разрешённых папок;
// - аудио и видео через ffmpeg (если он есть): wav → mp3 с отрезком, mp4 → gif.
const assert = require('node:assert/strict')
const http = require('node:http')
const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow, nativeImage } = electron
const JSZip = require('jszip')

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-convert-'))
const work = join(profile, 'work')
const outside = join(profile, 'outside')
const MOCK_PORT = 8814
const journal = join(profile, 'mock.jsonl')
app.setAppPath(root)
app.setPath('userData', profile)
mkdirSync(work, { recursive: true })
mkdirSync(outside, { recursive: true })
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'ui.clickOpens': 'popup', 'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.confirmations': 'never', 'agent.allowedDirs': work
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('sk-test').toString('base64') }))
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = journal
process.env.MOCK_TOOL_SLICE = '6000'
require('./mock-deepseek.js')
require(join(root, 'out/main/index.js'))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const byPage = (page) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${page}/index.html`))
const js = (win, code) => win.webContents.executeJavaScript(code)

async function waitFor(fn, message, ms = 60000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error(message)
    await wait(80)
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
  await waitFor(async () => !(await js(popup, 'window.deepe.chatCurrent()')).busy, `Дипи не закончила ход: ${text.slice(0, 60)}`, 180000)
}

/** Вызвать convert через заглушку: текст ответа инструмента и пути результатов. */
async function convert(args) {
  await send(`инструмент convert ${JSON.stringify(args)}`)
  const view = await js(popup, 'window.deepe.chatCurrent()')
  const result = view.messages.filter((m) => m.role === 'tool').pop()
  assert.ok(result, 'нет ответа convert')
  const text = String(result.content)
  const outputs = [...text.matchAll(/ → (.+?) \(\d/g)].map((m) => m[1])
  return { text, outputs, out: outputs[0], view }
}

/** png 64×40: левая половина красная, правая прозрачная. */
function samplePng(w = 64, h = 40) {
  const bitmap = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4
    // BGRA
    if (x < w / 2) { bitmap[i] = 0; bitmap[i + 1] = 0; bitmap[i + 2] = 255; bitmap[i + 3] = 255 }
  }
  return nativeImage.createFromBitmap(bitmap, { width: w, height: h }).toPNG()
}

const head = (p, n = 8) => readFileSync(p).subarray(0, n)
const isPdf = (p) => head(p, 5).toString('latin1') === '%PDF-'

async function main() {
  await app.whenReady()
  const pet = await waitFor(() => byPage('chibi'), 'нет окна Дипи')
  await wait(1200)
  await js(pet, 'window.deepe.chibiClick()')
  popup = await waitFor(() => byPage('popup'), 'нет маленького окна')
  await waitFor(() => popup.isVisible(), 'маленькое окно не открылось')
  await wait(400)

  /* ---------------- картинки ---------------- */
  const png = join(work, 'flag.png')
  writeFileSync(png, samplePng())
  const jpg = await convert({ input: png, to: 'jpg', width: 32 })
  assert.ok(jpg.out, jpg.text)
  assert.equal(head(jpg.out, 2).toString('hex'), 'ffd8', jpg.text)
  assert.match(jpg.text, /64×40 → 32×20/)
  assert.match(jpg.text, /Прозрачный фон стал белым/)
  const jImg = nativeImage.createFromPath(jpg.out)
  assert.deepEqual(jImg.getSize(), { width: 32, height: 20 })
  // белый фон на месте прозрачной половины: пиксель справа светлый
  const px = jImg.toBitmap()
  const right = (10 * 32 + 28) * 4
  assert.ok(px[right] > 200 && px[right + 1] > 200 && px[right + 2] > 200, 'прозрачность в jpg не белая')
  assert.equal(lastAnswerChanges(jpg.view), 1, 'результат не попал в точку отката')
  console.log('ok: png → jpg 32×20, прозрачность белая, точка отката есть')

  const webp = await convert({ input: png, to: 'webp', quality: 80 })
  assert.equal(head(webp.out, 12).subarray(8, 12).toString('latin1'), 'WEBP', webp.text)
  const ico = await convert({ input: png, to: 'ico' })
  const icoBuf = readFileSync(ico.out)
  assert.equal(icoBuf.readUInt16LE(2), 1)
  assert.equal(icoBuf.readUInt16LE(4), 5, ico.text)
  assert.match(ico.text, /16, 24, 32, 48, 64 px/)
  // каждая запись ico это квадратный png нужного размера
  const entrySize = icoBuf.readUInt32LE(6 + 16 * 4 + 8)
  const entryAt = icoBuf.readUInt32LE(6 + 16 * 4 + 12)
  assert.deepEqual(nativeImage.createFromBuffer(icoBuf.subarray(entryAt, entryAt + entrySize)).getSize(), { width: 64, height: 64 })
  console.log('ok: webp и ico с пятью размерами')

  const svg = join(work, 'logo.svg')
  writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#3a6"/><circle cx="100" cy="50" r="40" fill="#fff"/></svg>')
  const svgPng = await convert({ input: svg, to: 'png' })
  assert.deepEqual(nativeImage.createFromPath(svgPng.out).getSize(), { width: 1024, height: 512 }, svgPng.text)
  const svgSmall = await convert({ input: svg, to: 'png', height: 50, output: join(work, 'logo-small.png') })
  assert.deepEqual(nativeImage.createFromPath(svgSmall.out).getSize(), { width: 100, height: 50 }, svgSmall.text)
  const picPdf = await convert({ input: png, to: 'pdf' })
  assert.ok(isPdf(picPdf.out), picPdf.text)
  console.log('ok: svg без размера в 1024×512, svg по высоте, картинка в PDF')

  /* ---------------- документы ---------------- */
  const md = join(work, 'report.md')
  writeFileSync(md, [
    '# Quarterly report', '', 'Intro with **bold** and a [link](https://example.com).', '',
    '1. first', '2. second', '   - nested', '', '| Name | Value |', '| --- | --- |', '| apples | 12 |', '| pears | 7.5 |', '',
    '![flag picture](flag.png)', '', '> quoted words', '', '```', 'code line', '```', ''
  ].join('\n'))
  const docx = await convert({ input: md, to: 'docx' })
  const zip = await JSZip.loadAsync(readFileSync(docx.out))
  assert.ok(zip.file('word/media/image1.png'), 'картинка не попала в Word: ' + Object.keys(zip.files).join(', '))
  const docXml = await zip.file('word/document.xml').async('string')
  assert.match(docXml, /Quarterly report/)
  assert.match(docXml, /<w:drawing>/)
  assert.match(docXml, /apples/)
  const mammoth = require('mammoth')
  const back = await mammoth.extractRawText({ buffer: readFileSync(docx.out) })
  assert.match(back.value, /quoted words/)
  console.log('ok: Markdown → Word: заголовок, таблица и картинка внутри')

  const docxMd = await convert({ input: docx.out, to: 'md', output: join(work, 'from-word.md') })
  const mdBack = readFileSync(docxMd.out, 'utf8')
  assert.match(mdBack, /^# Quarterly report/m, mdBack)
  assert.match(mdBack, /\| apples \| 12 \|/, mdBack)
  assert.match(mdBack, /\*\*bold\*\*/, mdBack)
  console.log('ok: Word → Markdown с заголовком, таблицей и жирным')

  const mdPdf = await convert({ input: md, to: 'pdf' })
  assert.ok(isPdf(mdPdf.out), mdPdf.text)
  const pdfBuf = readFileSync(mdPdf.out)
  assert.ok(pdfBuf.includes('/Subtype /Image') || pdfBuf.includes('/Subtype/Image'), 'в PDF нет картинки из Markdown')
  const html = await convert({ input: md, to: 'html' })
  const htmlText = readFileSync(html.out, 'utf8')
  assert.match(htmlText, /<h1>Quarterly report<\/h1>/)
  assert.match(htmlText, /<meta charset="utf-8">/)
  const txt = await convert({ input: md, to: 'txt' })
  assert.match(readFileSync(txt.out, 'utf8'), /1\. first\n2\. second\n  \u2013 nested/)
  console.log('ok: Markdown → PDF с картинкой, HTML и текст')

  /* ---------------- окно печати без сети и чужих файлов ---------------- */
  let hits = 0
  const server = http.createServer((_req, res) => { hits += 1; res.end('x') })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  writeFileSync(join(outside, 'secret.png'), samplePng(20, 20))
  const page = join(work, 'page.html')
  writeFileSync(page, `<html><head><title>Page</title><link rel="stylesheet" href="http://127.0.0.1:${port}/a.css"></head><body><h1>Hello</h1><img alt="" src="http://127.0.0.1:${port}/pixel.png"><img alt="" src="${require('node:url').pathToFileURL(join(outside, 'secret.png')).href}"><script>document.title='js'</script></body></html>`)
  const pagePdf = await convert({ input: page, to: 'pdf' })
  assert.ok(isPdf(pagePdf.out), pagePdf.text)
  assert.equal(hits, 0, 'окно печати сходило в сеть')
  const pageBuf = readFileSync(pagePdf.out)
  assert.ok(!pageBuf.includes('/Subtype /Image') && !pageBuf.includes('/Subtype/Image'), 'файл вне разрешённых папок попал в PDF')
  const allowedPage = join(work, 'ok.html')
  // alt="" у незагруженной картинки не рисует значок «битая картинка»: в PDF нет изображений вовсе
  writeFileSync(allowedPage, '<html><body><p>pic</p><img alt="" src="flag.png"></body></html>')
  const okPdf = await convert({ input: allowedPage, to: 'pdf' })
  const okBuf = readFileSync(okPdf.out)
  assert.ok(okBuf.includes('/Subtype /Image') || okBuf.includes('/Subtype/Image'), 'картинка рядом со страницей не попала в PDF')
  server.close()
  console.log('ok: печать без сети, файл вне разрешённых папок не грузится, соседний грузится')

  /* ---------------- таблицы ---------------- */
  const csv = join(work, 'prices.csv')
  writeFileSync(csv, 'Товар;Цена;Шт\nЯблоки;12,5;3\nГруши;7;10\n')
  const xlsx = await convert({ input: csv, to: 'xlsx' })
  assert.match(xlsx.text, /3 строки/)
  const json = await convert({ input: xlsx.out, to: 'json' })
  assert.deepEqual(JSON.parse(readFileSync(json.out, 'utf8')), [{ 'Товар': 'Яблоки', 'Цена': 12.5, 'Шт': 3 }, { 'Товар': 'Груши', 'Цена': 7, 'Шт': 10 }])
  const fromMd = await convert({ input: md, to: 'csv' })
  assert.equal(readFileSync(fromMd.out, 'utf8'), '﻿Name;Value\r\napples;12\r\npears;7.5\r\n')
  const csvPdf = await convert({ input: csv, to: 'pdf' })
  assert.ok(isPdf(csvPdf.out), csvPdf.text)
  console.log('ok: csv → xlsx → json с числами, таблица из Markdown → csv, csv → PDF')

  /* ---------------- склейка и пачка ---------------- */
  const merged = await convert({ input: [png, md, csv], to: 'pdf', merge: true })
  assert.match(merged.text, /Собран .+\.pdf .*3 файла/, merged.text)
  const mergedPath = /Собран (.+?\.pdf) \(/.exec(merged.text)[1]
  assert.ok(isPdf(mergedPath))
  const batchDir = join(work, 'batch')
  const batch = await convert({ input: [png, svg], to: 'jpg', output: batchDir })
  assert.match(batch.text, /Готово 2 из 2/, batch.text)
  assert.deepEqual(readdirSync(batchDir).sort(), ['flag.jpg', 'logo.jpg'])
  console.log('ok: склейка в один PDF и пачка в папку')

  /* ---------------- отказы ---------------- */
  const exe = join(work, 'tool.exe')
  writeFileSync(exe, 'MZ')
  assert.match((await convert({ input: exe, to: 'png' })).text, /Формат exe не поддерживается/)
  assert.match((await convert({ input: md, to: 'mp3' })).text, /md → mp3 не умею. Из md можно в: /)
  const taken = await convert({ input: png, to: 'jpg', output: join(batchDir, 'flag.jpg') })
  assert.match(taken.text, /уже есть: укажи другое имя или overwrite: true/)
  const denied = await convert({ input: png, to: 'jpg', output: join(outside, 'x.jpg') })
  assert.match(denied.text, /запись запрещена/)
  assert.ok(!existsSync(join(outside, 'x.jpg')))
  console.log('ok: отказы: формат, занятое имя, чужая папка')

  /* ---------------- ffmpeg ---------------- */
  let ffmpeg = null
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    ffmpeg = 'ffmpeg'
  } catch { /* нет ffmpeg: проверка пропускается */ }
  if (ffmpeg) {
    const wav = join(work, 'tone.wav')
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', wav])
    const mp3 = await convert({ input: wav, to: 'mp3', start: '1', end: '0:03' })
    assert.ok(mp3.out && statSync(mp3.out).size > 1000, mp3.text)
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp3.out]).toString().trim()
    assert.ok(Math.abs(Number(probe) - 2) < 0.2, `длина отрезка ${probe}`)
    const mp4 = join(work, 'clip.mp4')
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-pix_fmt', 'yuv420p', mp4])
    const gif = await convert({ input: mp4, to: 'gif', width: 80 })
    assert.equal(head(gif.out, 6).toString('latin1'), 'GIF89a', gif.text)
    console.log('ok: ffmpeg: wav → mp3 отрезок 2 с, mp4 → gif')
  } else console.log('skip: ffmpeg не установлен')

  console.log('PASS check-convert-live')
}

function lastAnswerChanges(view) {
  const answer = view.messages.filter((m) => m.role === 'assistant' && !m.notice && !m.tool_calls?.length).pop()
  return answer?.changes?.files ?? 0
}

main().then(() => app.exit(0), (err) => {
  console.error('FAIL', err)
  app.exit(1)
})
