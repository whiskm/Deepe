import { createWriteStream, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { openPromise } from 'yauzl'

export const MAX_ZIP_BYTES = 128 * 1024 * 1024
const MAX_EXPANDED_BYTES = 512 * 1024 * 1024

/** Extract regular files only, into a fresh directory owned by this operation. */
export async function extractPluginArchive(file: string, dest: string): Promise<void> {
  if ((await fs.stat(file)).size > MAX_ZIP_BYTES) throw new Error('Архив плагина больше 128 МиБ')
  const archive = await openPromise(file)
  let total = 0
  try {
    if (archive.entryCount > 20000) throw new Error('Слишком много файлов в архиве')
    for await (const entry of archive.eachEntry()) {
      const directory = entry.fileName.endsWith('/')
      const parts = entry.fileName.replace(/\/$/, '').split('/')
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000
      if (parts.some(p => !p || p === '.' || /[<>:"|?*\\\x00-\x1f]|[ .]$/.test(p) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p)) ||
          (kind !== 0 && kind !== (directory ? 0o040000 : 0o100000))) {
        throw new Error('Недопустимое имя или тип файла в архиве')
      }
      total += entry.uncompressedSize
      if (total > MAX_EXPANDED_BYTES) throw new Error('Распакованный плагин больше 512 МиБ')
      const path = join(dest, ...parts)
      await fs.mkdir(directory ? path : dirname(path), { recursive: true })
      if (!directory) await pipeline(await archive.openReadStreamPromise(entry), createWriteStream(path, { flags: 'wx' }))
    }
  } finally {
    archive.close()
  }
}
