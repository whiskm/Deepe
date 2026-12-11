// Сборка плагинов Deepe из исходников на TypeScript или JavaScript.
//
//   node scripts/build-plugins.cjs              все плагины каталога (plugins/src/*): архивы в plugins/packages,
//                                               записи в plugins/catalog.json (версия, sha256, адрес)
//   node scripts/build-plugins.cjs <папка>…     свой плагин или пример: архив в plugins/dist/<id>-<версия>.zip,
//                                               его ставят через «Плагины» → «Установить из файла»
//
// Что делает с папкой плагина:
//   index.ts (или index.js)  → index.js: один файл CommonJS со всеми импортами (SDK, свои модули)
//   *.ts рядом с HTML-окнами → *.js: скрипт окна (IIFE, без импортов наружу)
//   остальные файлы (manifest.json, html, css, картинки, rig.json) копируются как есть
//   build.mjs (если есть) запускается первым: его build() готовит файлы (например server/worker.js),
//                            EXTERNAL: модули, которые index.js берёт у главного процесса ('electron', 'node:*'),
//                            EXCLUDE: файлы и папки (с «/» на конце), которые нужны только при сборке
// Архив детерминированный: те же исходники дают тот же sha256.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const esbuild = require('esbuild')
const JSZip = require('jszip')

const root = path.join(__dirname, '..')
const pluginsRoot = path.join(root, 'plugins')
const ZIP_DATE = new Date('2000-01-01T00:00:00Z')
const RAW_BASE = 'https://raw.githubusercontent.com/whiskm/deepe/main/plugins/packages/'
/** не попадают в архив: исходники TS, настройки редактора, служебные файлы */
const SKIP = /(^|\/)(tsconfig\.json|\.DS_Store|Thumbs\.db|node_modules)$|\.d\.ts$|\.jsonc$|^build\.mjs$|^\./

async function walk(dir, prefix = '') {
  const out = []
  for (const name of (await fs.readdir(dir)).sort()) {
    const rel = prefix + name
    if (SKIP.test(rel) || name.startsWith('.')) continue
    const file = path.join(dir, name)
    const stat = await fs.lstat(file)
    if (stat.isDirectory()) out.push(...(await walk(file, rel + '/')))
    else if (stat.isFile()) out.push(rel)
    else throw new Error('Неподдерживаемый тип файла: ' + file)
  }
  return out
}

/** текстовые файлы архива с LF: Git на Windows выдаёт их с CRLF, и архив получал другой sha256 */
const TEXT = /\.(html|css|js|mjs|cjs|json|webmanifest|svg|md|txt)$/i

function lf(rel, bytes) {
  return TEXT.test(rel) ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n')) : bytes
}

async function exists(file) {
  return fs.access(file).then(() => true, () => false)
}

/** Собрать плагин из папки: { manifest, files: Map<путь в архиве, Buffer> }. */
async function buildPlugin(dir) {
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'))
  if (!/^[a-z0-9][a-z0-9._-]+$/i.test(manifest.id ?? '') || !/^[0-9][0-9a-z.+-]*$/i.test(manifest.version ?? '')) {
    throw new Error(`${dir}: некорректный id или версия в manifest.json`)
  }
  // своя сборка плагина: файлы, которых нет в исходниках, и внешние модули главного процесса
  let external = []
  let exclude = []
  const custom = path.join(dir, 'build.mjs')
  if (await exists(custom)) {
    const mod = await import(pathToFileURL(custom).href)
    if (typeof mod.build === 'function') await mod.build()
    if (Array.isArray(mod.EXTERNAL)) external = mod.EXTERNAL.map(String)
    if (Array.isArray(mod.EXCLUDE)) exclude = mod.EXCLUDE.map(String)
  }
  const files = new Map()
  const main = manifest.main ?? 'index.js'
  const mainTs = path.join(dir, main.replace(/\.js$/, '.ts'))
  const views = new Set((manifest.contributes?.views ?? []).map(v => path.posix.dirname(v.html)))

  for (const rel of await walk(dir)) {
    // EXCLUDE из build.mjs: пути и папки (с «/» на конце), которые нужны только при сборке
    if (exclude.some(x => (x.endsWith('/') ? rel.startsWith(x) : rel === x))) continue
    const abs = path.join(dir, rel)
    if (rel.endsWith('.ts')) {
      if (abs === mainTs) continue
      // скрипт HTML-окна: в папке, где лежит окно из manifest.contributes.views
      if (!views.has(path.posix.dirname(rel))) continue
      const out = await esbuild.build({
        entryPoints: [abs], absWorkingDir: root, bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
        charset: 'utf8', legalComments: 'none', logLevel: 'silent'
      })
      files.set(rel.replace(/\.ts$/, '.js'), Buffer.from(out.outputFiles[0].contents))
      continue
    }
    if (rel === main && (await exists(mainTs))) throw new Error(`${dir}: есть и ${main}, и ${path.basename(mainTs)}, оставьте один`)
    files.set(rel, lf(rel, await fs.readFile(abs)))
  }

  if (await exists(mainTs)) {
    const out = await esbuild.build({
      entryPoints: [mainTs], absWorkingDir: root, bundle: true, write: false, format: 'cjs', platform: 'neutral', target: 'es2022',
      // плагин не тянет модули Node: официальный работает в главном процессе, локальный: в песочнице без Node.
      // Исключение: EXTERNAL из build.mjs официального плагина, их даёт require главного процесса
      mainFields: ['module', 'main'], external, charset: 'utf8', legalComments: 'none', logLevel: 'silent',
      banner: { js: `// ${manifest.id} ${manifest.version}: собрано scripts/build-plugins.cjs из ${path.basename(mainTs)}` }
    })
    files.set(main, Buffer.from(out.outputFiles[0].contents))
  }
  return { manifest, files }
}

async function zip(files) {
  const archive = new JSZip()
  for (const name of [...files.keys()].sort()) archive.file(name, files.get(name), { date: ZIP_DATE, createFolders: false })
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'UNIX' })
}

async function writeAtomic(file, bytes) {
  await fs.writeFile(file + '.tmp', bytes)
  await fs.rename(file + '.tmp', file)
}

/** Плагины каталога: пересобрать все из plugins/src и обновить plugins/catalog.json. */
async function buildCatalog() {
  const catalogFile = path.join(pluginsRoot, 'catalog.json')
  const catalog = JSON.parse(await fs.readFile(catalogFile, 'utf8'))
  const packages = path.join(pluginsRoot, 'packages')
  await fs.mkdir(packages, { recursive: true })
  const keep = new Set()
  for (const entry of catalog.plugins) {
    if (entry.builtin) continue
    const { manifest, files } = await buildPlugin(path.join(pluginsRoot, 'src', entry.id))
    if (manifest.id !== entry.id) throw new Error(`plugins/src/${entry.id}: id в манифесте ${manifest.id}`)
    const bytes = await zip(files)
    const name = `${manifest.id}-${manifest.version}.zip`
    await writeAtomic(path.join(packages, name), bytes)
    keep.add(name)
    // запись каталога повторяет манифест: версия, описания и разрешения меняются в одном месте
    for (const key of ['name', 'version', 'description', 'aiDescription', 'author', 'homepage', 'minApp', 'permissions']) {
      if (manifest[key] !== undefined) entry[key] = manifest[key]
      else delete entry[key]
    }
    entry.url = RAW_BASE + name
    entry.sha256 = createHash('sha256').update(bytes).digest('base64')
    console.log(`${entry.id} ${entry.version} ${entry.sha256}`)
  }
  // старые версии каталогу не нужны: приложение скачивает только ту, что в записи
  for (const name of await fs.readdir(packages)) {
    if (name.endsWith('.zip') && !keep.has(name)) {
      await fs.rm(path.join(packages, name))
      console.log(`удалён старый архив ${name}`)
    }
  }
  await writeAtomic(catalogFile, JSON.stringify(catalog, null, 2) + '\n')
}

/** Свой плагин или пример: архив в plugins/dist. */
async function buildOne(dir) {
  const { manifest, files } = await buildPlugin(path.resolve(dir))
  const out = path.join(pluginsRoot, 'dist')
  await fs.mkdir(out, { recursive: true })
  const file = path.join(out, `${manifest.id}-${manifest.version}.zip`)
  await writeAtomic(file, await zip(files))
  console.log(path.relative(root, file))
}

async function run() {
  const dirs = process.argv.slice(2)
  if (dirs.length === 0) await buildCatalog()
  else for (const dir of dirs) await buildOne(dir)
}

module.exports = { buildPlugin, zip }

if (require.main === module) {
  run().catch(err => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
}
