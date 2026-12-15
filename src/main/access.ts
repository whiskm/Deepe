import { app } from 'electron'
import { promises as fs, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { get } from './settings'
import { workspacesRoot } from './workspace'
import { userProjectDirs } from './project'

/**
 * Куда Дипи может смотреть и писать: «Разрешённые папки», папка исходников, рабочие папки чатов
 * (всегда) и папка установки (только чтение). Пути сравниваются после раскрытия ссылок и junction.
 */

const IS_WIN = process.platform === 'win32'

export function samePath(a: string, b: string): boolean {
  return IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b
}

export function startsWithPath(path: string, dir: string): boolean {
  const p = IS_WIN ? path.toLowerCase() : path
  const d = IS_WIN ? dir.toLowerCase() : dir
  return p === d || p.startsWith(d.endsWith(sep) ? d : d + sep)
}

/** Реальный путь: раскрывает ссылки и junction, даже если сам файл ещё не создан. */
export async function realPath(target: string): Promise<string> {
  const absolute = normalize(resolve(target))
  let current = absolute
  const rest: string[] = []
  for (let i = 0; i < 64; i++) {
    try {
      const real = await fs.realpath(current)
      return rest.length > 0 ? join(real, ...rest.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (samePath(parent, current)) break
      rest.push(basename(current))
      current = parent
    }
  }
  return absolute
}

/** Папки пользователя из настроек: «Разрешённые папки» и папка исходников (копия репозитория Дипи на ПК). */
export async function userDirs(): Promise<string[]> {
  // папки проектов, выбранные пользователем кнопкой «Папка проекта», разрешены так же
  const raw = [String(get<string>('agent.allowedDirs') ?? ''), String(get<string>('agent.sourceDir') ?? ''), ...userProjectDirs()].join('\n')
  const dirs = raw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  return Promise.all(dirs.map((dir) => realPath(dir)))
}

/** Где Дипи может читать и писать: папки пользователя и рабочие папки чатов (вложения и результаты). */
export async function allowedDirs(): Promise<string[]> {
  return [...(await userDirs()), await realPath(workspacesRoot())]
}

export async function isAllowed(target: string): Promise<boolean> {
  const real = await realPath(target)
  const dirs = await allowedDirs()
  return dirs.some((dir) => startsWithPath(real, dir))
}

/** Папка, куда установлена Дипи (в ней resources/app.asar с собранным кодом): её можно читать всегда. */
export function installDir(): string {
  // из исходников (pnpm dev) это папка проекта
  return app.isPackaged ? dirname(dirname(app.getAppPath())) : app.getAppPath()
}

/** Читать можно в разрешённых папках и в папке установки Дипи (писать там нельзя). */
export async function isReadable(target: string): Promise<boolean> {
  if (await isAllowed(target)) return true
  return startsWithPath(await realPath(target), await realPath(installDir()))
}

/** Путь внутри рабочих папок чатов: там лежат копии, правки и удаления там без вопросов. */
export async function inWorkspaces(target: string): Promise<boolean> {
  return startsWithPath(await realPath(target), await realPath(workspacesRoot()))
}

/** То же для решения о вопросе (синхронно): реальный путь ближайшей существующей папки. */
export function inWorkspacesSync(target: string): boolean {
  if (!target || !isAbsolute(target)) return false
  const real = (p: string): string => {
    let current = normalize(resolve(p))
    const rest: string[] = []
    for (let i = 0; i < 64; i++) {
      try {
        const found = realpathSync.native(current)
        return rest.length > 0 ? join(found, ...rest.reverse()) : found
      } catch {
        const parent = dirname(current)
        if (parent === current) break
        rest.push(basename(current))
        current = parent
      }
    }
    return normalize(resolve(p))
  }
  return startsWithPath(real(target), real(workspacesRoot()))
}
