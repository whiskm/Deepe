// Сборка «Удалённого подключения»: сайт web/ → web/dist, затем server/index.ts → server/worker.js (ESM, es2022).
//
//   node plugins/src/deepe.remote/build.mjs
//
// Сайт: esbuild собирает web/src/main.ts, frame.ts и sw.ts, файлы web/static копируются как есть.
// Файлы web/dist входят прямо в worker.js через модуль 'deepe-remote:assets'.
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
/** не попадают в архив: оболочка сайта уже внутри server/worker.js, ПК читает только его */
export const EXCLUDE = ['web/']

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

async function walk(dir) {
  const out = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(file)))
    else if (entry.isFile()) out.push(file)
  }
  // порядок по пути с «/»: «\\» Windows сортируется иначе, а порядок файлов попадает в sw.js и worker.js
  const key = (file) => file.split(sep).join('/')
  return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

/** Текст оболочки с LF: Git на Windows может выдать CRLF, а байты файлов входят в worker.js и хэш sw.js. */
function lf(file, bytes) {
  const text = /^(text\/|application\/(json|manifest\+json)|image\/svg)/.test(MIME[extname(file)] ?? '')
  return text ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n')) : bytes
}

function entry(type, bytes) {
  return { type, body: Buffer.from(bytes).toString('base64'), etag: `"${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}"` }
}

const WEB = join(here, 'web')
const DIST = join(WEB, 'dist')
/** Браузеры сайта: Safari 16.4 на iPhone (уведомления с главного экрана), Chrome и Firefox. */
const BROWSERS = ['es2022', 'safari16', 'chrome109', 'firefox115']

/**
 * Сайт в web/dist. sw.js получает хэш остальных файлов и их список: кэш оболочки меняет имя
 * вместе с содержимым, и браузер ставит новый service worker.
 */
export async function buildWeb() {
  await fs.rm(DIST, { recursive: true, force: true })
  await fs.mkdir(DIST, { recursive: true })
  for (const file of await walk(join(WEB, 'static'))) {
    const out = join(DIST, relative(join(WEB, 'static'), file))
    await fs.mkdir(dirname(out), { recursive: true })
    await fs.writeFile(out, lf(file, await fs.readFile(file)))
  }
  const common = { bundle: true, minify: true, target: BROWSERS, charset: 'utf8', legalComments: 'none', logLevel: 'warning' }
  await esbuild.build({ ...common, entryPoints: [join(WEB, 'src', 'main.ts')], outfile: join(DIST, 'main.js'), format: 'esm' })
  await esbuild.build({ ...common, entryPoints: [join(WEB, 'src', 'frame.ts')], outfile: join(DIST, 'plugin-frame.js'), format: 'iife' })
  const hash = createHash('sha256')
  const shellFiles = []
  for (const file of await walk(DIST)) {
    const path = '/' + relative(DIST, file).split(sep).join('/')
    shellFiles.push(path)
    hash.update(path).update('\0').update(await fs.readFile(file))
  }
  await esbuild.build({
    ...common,
    entryPoints: [join(WEB, 'src', 'sw.ts')],
    outfile: join(DIST, 'sw.js'),
    format: 'iife',
    define: { SHELL_VERSION: JSON.stringify(hash.digest('hex').slice(0, 16)), SHELL_FILES: JSON.stringify(shellFiles) }
  })
}

/** Файлы оболочки из web/dist: адрес → { type, body (base64), etag }. */
async function shellAssets() {
  const files = await walk(DIST)
  if (!files.includes(join(DIST, 'index.html'))) throw new Error('Сайт не собран: нет web/dist/index.html')
  const assets = {}
  for (const file of files) {
    const type = MIME[extname(file)]
    if (!type) throw new Error(`Неизвестный тип файла оболочки: ${file}`)
    assets['/' + relative(DIST, file).split(sep).join('/')] = entry(type, await fs.readFile(file))
  }
  return assets
}

/** Собрать сайт и server/worker.js. Ответ: путь и размер worker.js. */
export async function build() {
  await buildWeb()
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
