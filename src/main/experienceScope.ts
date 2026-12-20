import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'

// Only bounded, known build inputs. Never scan the tree or send paths/config contents to the model.
const inputs = [
  'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock',
  'tsconfig.json', 'pyproject.toml', 'uv.lock', 'requirements.txt', 'Cargo.toml',
  'Cargo.lock', 'go.mod', 'go.sum', 'Makefile', 'CMakeLists.txt',
  'vite.config.ts', 'vite.config.js', 'webpack.config.js', 'build.gradle', 'pom.xml'
]
const maxBytes = 2 * 1024 * 1024

function hash(data: string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Equality only. An unidentified project is isolated to its chat, not guessed from prose. */
export async function resolveExperienceScope(sessionId: string, folder: string | null): Promise<string | undefined> {
  const sessionScope = hash(JSON.stringify(['session', sessionId]))
  if (!folder) return sessionScope
  try {
    const path = await realpath(folder)
    const root = await lstat(path)
    if (!root.isDirectory()) return undefined
    const versions = await Promise.all(inputs.map(async name => {
      const p = join(path, name)
      const stat = await lstat(p).catch(err => {
        if (err?.code === 'ENOENT') return null
        throw err
      })
      if (!stat) return ''
      if (!stat.isFile() || stat.size > maxBytes) throw new Error('unknown configuration')
      const handle = await open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      try {
        const current = await handle.stat()
        if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size) {
          throw new Error('configuration changed during read')
        }
        const data = Buffer.alloc(stat.size + 1)
        let length = 0
        while (length < data.length) {
          const { bytesRead } = await handle.read(data, length, data.length - length, length)
          if (!bytesRead) break
          length += bytesRead
        }
        const after = await handle.stat()
        if (length !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
          throw new Error('configuration changed during read')
        }
        return createHash('sha256').update(data.subarray(0, length)).digest('hex')
      } finally {
        await handle.close()
      }
    }))
    return hash(JSON.stringify(['project-v1', process.platform === 'win32' ? path.toLowerCase() : path, root.dev, root.ino, versions]))
  } catch {
    return undefined
  }
}
