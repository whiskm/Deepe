/**
 * Упаковка плагинов каталога: plugins/example/<id>/ → plugins/packages/<id>-<version>.zip
 * и запись sha256 в plugins/catalog.json (поле sha256 по id).
 *
 * Использование: node scripts/pack-plugin.js
 */
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const exampleDir = path.join(root, 'plugins', 'example')
const distDir = path.join(root, 'plugins', 'packages')
const catalogPath = path.join(root, 'plugins', 'catalog.json')

const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'))
fs.mkdirSync(distDir, { recursive: true })

for (const entry of catalog.plugins) {
  const source = path.join(exampleDir, entry.id.split('.').pop() ?? entry.id)
  const manifestPath = path.join(source, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    console.error(`нет исходника плагина: ${source}`)
    process.exit(1)
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.version !== entry.version) {
    console.error(`версии не совпадают: ${entry.id} каталог=${entry.version} манифест=${manifest.version}`)
    process.exit(1)
  }
  const zip = path.join(distDir, `${entry.id}-${entry.version}.zip`)
  if (fs.existsSync(zip)) fs.rmSync(zip)
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Compress-Archive -Path '${source.replace(/'/g, "''")}\\*' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`],
    { stdio: 'inherit' }
  )
  const sha = createHash('sha256').update(fs.readFileSync(zip)).digest('base64')
  entry.sha256 = sha
  console.log(`${entry.id} → ${path.relative(root, zip)} (${fs.statSync(zip).size} байт, sha256 ${sha.slice(0, 12)}…)`)
}

fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8')
console.log('каталог обновлён:', path.relative(root, catalogPath))
