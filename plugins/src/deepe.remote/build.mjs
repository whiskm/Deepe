// Сборка сервера «Удалённого подключения»: server/index.ts → server/worker.js (ESM, es2022).
//
//   node plugins/src/deepe.remote/build.mjs
//
// Файлы оболочки сайта входят прямо в worker.js через модуль 'deepe-remote:assets'.
// Сайт появится на этапе 4 (web/, сборка vite в web/dist); до этого сервер отдаёт страницу-заглушку.
// Сборку вызывает и scripts/build-plugins.cjs перед упаковкой плагина (функция build, список EXTERNAL).
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, extname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
export const WORKER = join(here, 'server', 'worker.js')
/** index.js плагина работает в главном процессе Deepe: Electron и модули Node даёт его require. */
export const EXTERNAL = ['electron', 'node:*']

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
}

const PLACEHOLDER = `<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Deepe</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:32px 16px;max-width:480px}</style>
<h1>Deepe</h1>
<p>Сервер удалённого подключения работает. Сайт для телефона появится в следующей версии плагина.</p>
</html>
`

async function walk(dir) {
  const out = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(file)))
    else if (entry.isFile()) out.push(file)
  }
  return out.sort()
}

function entry(type, bytes) {
  return { type, body: Buffer.from(bytes).toString('base64'), etag: `"${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}"` }
}

/** Файлы оболочки: адрес → { type, body (base64), etag }. */
async function shellAssets() {
  const dist = join(here, 'web', 'dist')
  const files = await walk(dist).catch(() => [])
  if (files.length === 0) return { '/index.html': entry(MIME['.html'], Buffer.from(PLACEHOLDER)) }
  const assets = {}
  for (const file of files) {
    const type = MIME[extname(file)]
    if (!type) throw new Error(`Неизвестный тип файла оболочки: ${file}`)
    assets['/' + relative(dist, file).split(sep).join('/')] = entry(type, await fs.readFile(file))
  }
  return assets
}

/** Собрать server/worker.js. Ответ: путь и размер. */
export async function build() {
  const assets = await shellAssets()
  const virtual = {
    name: 'deepe-remote-assets',
    setup(b) {
      b.onResolve({ filter: /^deepe-remote:assets$/ }, (args) => ({ path: args.path, namespace: 'deepe-remote-assets' }))
      b.onLoad({ filter: /.*/, namespace: 'deepe-remote-assets' }, () => ({
        contents: `export const ASSETS = ${JSON.stringify(assets)}`,
        loader: 'js'
      }))
    }
  }
  await esbuild.build({
    entryPoints: [join(here, 'server', 'index.ts')],
    outfile: WORKER,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    external: ['cloudflare:*'],
    plugins: [virtual],
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'warning',
    banner: { js: '// deepe-remote: собрано plugins/src/deepe.remote/build.mjs из server/index.ts' }
  })
  const size = (await fs.stat(WORKER)).size
  return { file: WORKER, size }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  build().then(
    ({ file, size }) => console.log(`${relative(process.cwd(), file)} ${(size / 1024).toFixed(1)} КиБ`),
    (err) => {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  )
}
