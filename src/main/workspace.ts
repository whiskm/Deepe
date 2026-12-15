import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, extname, join, relative } from 'node:path'
import { sanitizeName } from './outFiles'

/**
 * Рабочая папка чата: userData/workspaces/<id чата>.
 *
 * Сюда ложатся копии приложенных файлов, распакованные zip и скопированные папки. Здесь по умолчанию
 * работают run_code, convert и archive, сюда Дипи складывает свои результаты. Дипи читает и пишет
 * в рабочих папках всегда, без «Разрешённых папок». Папка удаляется вместе с чатом.
 */

export function workspacesRoot(): string {
  return join(app.getPath('userData'), 'workspaces')
}

function safeId(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '') || 'chat'
}

export function workspacePath(sessionId: string): string {
  return join(workspacesRoot(), safeId(sessionId))
}

export async function ensureWorkspace(sessionId: string): Promise<string> {
  const dir = workspacePath(sessionId)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

export async function removeWorkspace(sessionId: string): Promise<void> {
  await fs.rm(workspacePath(sessionId), { recursive: true, force: true }).catch((err) => console.error('[workspace] remove failed', err))
}

/** Свободное имя в папке: «отчёт.pdf», затем «отчёт (2).pdf». */
export async function freePath(dir: string, name: string): Promise<string> {
  const clean = sanitizeName(name)
  const ext = extname(clean)
  const stem = clean.slice(0, clean.length - ext.length)
  for (let i = 1; i < 1000; i++) {
    const candidate = join(dir, i === 1 ? clean : `${stem} (${i})${ext}`)
    try {
      await fs.lstat(candidate)
    } catch {
      return candidate
    }
  }
  return join(dir, `${stem}-${Date.now()}${ext}`)
}

export interface CopyReport {
  files: number
  bytes: number
  skipped: string[]
}

/** Пределы копирования папки во вложения. */
export const FOLDER_LIMITS = { files: 5000, bytes: 500 * 1024 * 1024 }

/** Служебные папки, которые не копируются: их содержимое огромно и восстанавливается командой. */
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.idea', '.vs', 'bin', 'obj'])

/** Подсчёт без копирования: влезет ли папка в пределы. */
export async function measureFolder(src: string, limits = FOLDER_LIMITS): Promise<CopyReport & { tooBig?: string }> {
  const report: CopyReport & { tooBig?: string } = { files: 0, bytes: 0, skipped: [] }
  const walk = async (dir: string): Promise<void> => {
    if (report.tooBig) return
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          report.skipped.push(`${relative(src, abs)}/`)
          continue
        }
        await walk(abs)
      } else if (entry.isFile()) {
        report.files += 1
        report.bytes += (await fs.stat(abs)).size
        if (report.files > limits.files) report.tooBig = `больше ${limits.files} файлов`
        else if (report.bytes > limits.bytes) report.tooBig = `больше ${Math.round(limits.bytes / 1024 / 1024)} МБ`
        if (report.tooBig) return
      }
    }
  }
  await walk(src)
  return report
}

/** Копия папки без служебных подпапок и ссылок. */
export async function copyFolder(src: string, dest: string): Promise<CopyReport> {
  const report: CopyReport = { files: 0, bytes: 0, skipped: [] }
  const walk = async (from: string, to: string): Promise<void> => {
    await fs.mkdir(to, { recursive: true })
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      const a = join(from, entry.name)
      const b = join(to, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          report.skipped.push(`${relative(src, a)}/`)
          continue
        }
        await walk(a, b)
      } else if (entry.isFile()) {
        await fs.copyFile(a, b)
        report.files += 1
        report.bytes += (await fs.stat(b)).size
      }
    }
  }
  await walk(src, dest)
  return report
}

function sizeText(n: number): string {
  if (n < 1024) return `${n} Б`
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} КБ`
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

/** Дерево папки для модели: пути от корня с размерами, сначала папки, не больше limit строк. */
export async function treeText(root: string, limit = 200): Promise<string> {
  const rows: string[] = []
  let total = 0
  let files = 0
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    for (const entry of entries) {
      const abs = join(dir, entry.name)
      const rel = relative(root, abs).split('\\').join('/')
      if (entry.isDirectory()) {
        if (rows.length < limit) rows.push(`${rel}/`)
        await walk(abs)
      } else if (entry.isFile()) {
        const size = (await fs.stat(abs).catch(() => null))?.size ?? 0
        files += 1
        total += size
        if (rows.length < limit) rows.push(`${rel} · ${sizeText(size)}`)
      }
    }
  }
  await walk(root)
  const more = files + rows.length > limit && rows.length >= limit ? '\n… дальше не показано: list_dir или file_search' : ''
  return `${basename(root)}: ${files} файлов, ${sizeText(total)}\n${rows.join('\n')}${more}`
}
