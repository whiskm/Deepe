// Поддельное распознавание текста для проверок screen_text на Linux (настоящее: Windows.Media.Ocr, только Windows).
// Запуск: DEEPE_FAKE_OCR=scripts/fake-ocr.js, Deepe стартует его через ELECTRON_RUN_AS_NODE, как PowerShell:
// картинка в файле DEEPE_OCR_IMAGE, её размер в DEEPE_OCR_SIZE («1280x1024»), язык в DEEPE_OCR_LANG, ответ JSON в stdout.
// Надписи стоят в долях картинки, поэтому их место на снимке не зависит от размера картинки.
// FAKE_OCR_MAX=<px>: наибольшая сторона картинки, больше отвечает toolarge, как настоящий движок.
// FAKE_OCR_LOG=<файл>: сюда пишется размер и язык каждого вызова.
const { appendFileSync, statSync } = require('node:fs')

const AVAILABLE = ['ru-RU', 'en-US']
// [текст, x, y, ширина, высота] в долях картинки
const LINES = [
  [['Файл', 0.02, 0.01, 0.05, 0.03], ['Правка', 0.12, 0.01, 0.06, 0.03]],
  [['Сохранить', 0.4, 0.48, 0.09, 0.03], ['изменения?', 0.5, 0.48, 0.1, 0.03]],
  [['Ёлка', 0.05, 0.6, 0.05, 0.03]]
]

const out = (obj) => process.stdout.write(JSON.stringify(obj))

try {
  const image = process.env.DEEPE_OCR_IMAGE || ''
  if (!image || statSync(image).size === 0) throw new Error(`no image: ${image}`)
  const [width, height] = String(process.env.DEEPE_OCR_SIZE || '').split('x').map(Number)
  if (!(width > 0 && height > 0)) throw new Error(`bad size: ${process.env.DEEPE_OCR_SIZE}`)
  const want = String(process.env.DEEPE_OCR_LANG || '')
  if (process.env.FAKE_OCR_LOG) appendFileSync(process.env.FAKE_OCR_LOG, `${width}x${height} ${want || '-'}\n`)
  const lang = want ? AVAILABLE.find((tag) => tag.toLowerCase() === want.toLowerCase() || tag.toLowerCase().startsWith(`${want.toLowerCase()}-`)) : AVAILABLE[0]
  const max = Number(process.env.FAKE_OCR_MAX || 10000)
  if (!lang) out({ error: 'badlang', available: AVAILABLE })
  else if (width > max || height > max) out({ error: 'toolarge', max })
  else {
    out({
      lang,
      lines: LINES.map((line) => line.map(([text, x, y, w, h]) => [text, Math.round(x * width), Math.round(y * height), Math.round(w * width), Math.round(h * height)]))
    })
  }
} catch (err) {
  out({ error: 'exception', message: err instanceof Error ? err.message : String(err) })
}
