// Pack catalog plugins from source on any platform. Fixed timestamps keep hashes reproducible.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const JSZip = require('jszip')

async function addFiles(zip, dir, prefix = '') {
  for (const name of (await fs.readdir(dir)).sort()) {
    const file = path.join(dir, name)
    const stat = await fs.lstat(file)
    if (stat.isDirectory()) await addFiles(zip, file, prefix + name + '/')
    else if (stat.isFile()) zip.file(prefix + name, await fs.readFile(file), {
      date: new Date('2000-01-01T00:00:00Z'), createFolders: false
    })
    else throw new Error('Неподдерживаемый тип файла: ' + file)
  }
}

async function pack() {
  const root = path.join(__dirname, '..', 'plugins')
  const catalogFile = path.join(root, 'catalog.json')
  const catalog = JSON.parse(await fs.readFile(catalogFile, 'utf8'))
  await fs.mkdir(path.join(root, 'packages'), { recursive: true })
  for (const entry of catalog.plugins) {
    if (entry.builtin) continue
    if (!/^[a-z0-9][a-z0-9._-]+$/i.test(entry.id) || !/^[0-9][0-9a-z.+-]*$/i.test(entry.version)) throw new Error('Некорректный id или версия')
    const source = path.join(root, 'src', entry.id)
    const manifest = JSON.parse(await fs.readFile(path.join(source, 'manifest.json'), 'utf8'))
    if (manifest.id !== entry.id || manifest.version !== entry.version) throw new Error('Манифест не совпадает с каталогом: ' + entry.id)
    const archive = new JSZip()
    await addFiles(archive, source)
    const bytes = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    const file = path.join(root, 'packages', entry.id + '-' + entry.version + '.zip')
    await fs.writeFile(file + '.tmp', bytes)
    await fs.rename(file + '.tmp', file)
    entry.sha256 = createHash('sha256').update(bytes).digest('base64')
    console.log(entry.id, entry.version, entry.sha256)
  }
  await fs.writeFile(catalogFile + '.tmp', JSON.stringify(catalog, null, 2) + '\n')
  await fs.rename(catalogFile + '.tmp', catalogFile)
}

pack().catch(err => { console.error(err); process.exitCode = 1 })
