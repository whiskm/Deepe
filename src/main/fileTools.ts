import { produced, movedOutput } from './deliverables'
import { shell } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, parse } from 'node:path'
import type { ToolDef } from './tools'
import type { ToolContext } from './deepseekWeb'
import { inWorkspaces, isAllowed, isReadable, realPath, samePath, userDirs } from './access'
import { beforeChange, beforeMove, checkpointsText, listCheckpoints, restoreCheckpoint, restoreText } from './checkpoints'
import { archiveKind, collectPackItems, entriesText, extractArchive, extractSummary, listArchive, readArchiveEntry, writeZip, type ArchiveKind } from './archives'
import { treeText, workspacesRoot } from './workspace'
import { projectDir, projectNotes, setProjectDir } from './project'
import { decodeText, looksBinary } from './fileEdit'
import { formatBytes } from './outFiles'
import { plural } from '../shared/plural'

/**
 * Файловые инструменты агента: file_manage (копировать, переместить, переименовать, удалить в Корзину,
 * создать папку), archive (zip, tar, tar.gz: список, чтение, распаковка, упаковка) и undo (точки
 * отката). Каждая правка сначала записывается в точку отката (src/main/checkpoints.ts).
 * Подтверждения решает src/shared/risk.ts: в рабочей папке чата без вопросов.
 */

/* ------------------------------ общее ------------------------------ */

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => str(x)).filter(Boolean)
  const one = str(v)
  return one ? [one] : []
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch {
    return false
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function sizeOf(path: string): Promise<number> {
  const st = await fs.lstat(path).catch(() => null)
  if (!st) return 0
  if (!st.isDirectory()) return st.size
  let total = 0
  for (const entry of await fs.readdir(path, { withFileTypes: true }).catch(() => [])) total += await sizeOf(join(path, entry.name))
  return total
}

function denied(path: string, write: boolean): string {
  return `Доступ${write ? ' на запись' : ''} запрещён: ${path}. Можно в «Разрешённых папках» (Настройки → Агент) и в рабочей папке чата.`
}

/** Корни, которые удалять и перемещать нельзя: разрешённые папки целиком, рабочие папки чатов, корень диска. */
async function isRoot(path: string): Promise<boolean> {
  const real = await realPath(path)
  if (parse(real).root === real) return true
  const spaces = await realPath(workspacesRoot())
  if (samePath(real, spaces) || samePath(dirname(real), spaces)) return true
  return (await userDirs()).some((r) => samePath(r, real))
}

/** Куда класть: to это папка (есть или заканчивается на \ или /) или полный путь. */
async function targetFor(src: string, to: string, many: boolean): Promise<string> {
  const folder = many || /[\\/]$/.test(to) || (await isDir(to))
  return folder ? join(to, basename(src)) : to
}

/** Ссылки (symlink, junction) не копируются: через них песочница run_code вышла бы из рабочей папки. */
async function noLinks(src: string): Promise<boolean> {
  const st = await fs.lstat(src).catch(() => null)
  return !st?.isSymbolicLink()
}

/** Тот же путь или путь внутри src: так переместить или скопировать нельзя. */
function insideOf(src: string, target: string): boolean {
  const a = normalize(src).toLowerCase()
  const b = normalize(target).toLowerCase()
  return a === b || b.startsWith(a.endsWith('\\') || a.endsWith('/') ? a : `${a}${process.platform === 'win32' ? '\\' : '/'}`)
}

/* ------------------------------ file_manage ------------------------------ */

async function copyOne(ctx: ToolContext | undefined, src: string, target: string, overwrite: boolean): Promise<string> {
  if (insideOf(src, target)) return `«${src}»: нельзя скопировать папку внутрь себя.`
  if (await exists(target)) {
    if (!overwrite) return `«${target}» уже есть: укажи другое имя или overwrite: true.`
    await beforeChange(ctx?.sessionId, target)
    await fs.rm(target, { recursive: true, force: true })
  } else await beforeChange(ctx?.sessionId, target)
  await fs.mkdir(dirname(target), { recursive: true })
  await fs.cp(src, target, { recursive: true, preserveTimestamps: true, errorOnExist: false, force: true, filter: noLinks })
  produced(target)
  return `Скопировано: ${src} → ${target}`
}

async function moveOne(ctx: ToolContext | undefined, src: string, target: string, overwrite: boolean): Promise<string> {
  const from = normalize(src), to = normalize(target)
  // Смена регистра последнего компонента не переносит объект внутрь себя.
  const caseOnly = dirname(from) === dirname(to) && from !== to && from.toLowerCase() === to.toLowerCase()
  if (!caseOnly && samePath(from, to)) return `«${src}»: новое место совпадает со старым.`
  if (!caseOnly && insideOf(src, target)) return `«${src}»: нельзя переместить папку внутрь себя.`
  if (await isRoot(src)) return `«${src}»: это разрешённая или рабочая папка целиком, её не перемещаю.`
  if (caseOnly && await exists(target)) {
    // На Windows оба имени могут указывать на один файл. Удалять его перед rename нельзя.
    // В папке с учётом регистра второе имя может быть занято другим файлом.
    const a = await fs.lstat(src, { bigint: true })
    const b = await fs.lstat(target, { bigint: true })
    if (a.dev !== b.dev || a.ino !== b.ino || (await fs.readdir(dirname(to))).includes(basename(to))) {
      return `«${target}» уже есть: укажи другое имя.`
    }
  } else if (!caseOnly && await exists(target)) {
    if (!overwrite) return `«${target}» уже есть: укажи другое имя или overwrite: true.`
    await beforeChange(ctx?.sessionId, target)
    await fs.rm(target, { recursive: true, force: true })
  }
  await beforeMove(ctx?.sessionId, src, target)
  await fs.mkdir(dirname(target), { recursive: true })
  try {
    await fs.rename(src, target)
  } catch (err) {
    // другой диск: копия и удаление
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await fs.cp(src, target, { recursive: true, preserveTimestamps: true, filter: noLinks })
    await fs.rm(src, { recursive: true, force: true })
  }
  movedOutput(src, target)
  return `Перемещено: ${src} → ${target}`
}

async function deleteOne(ctx: ToolContext | undefined, path: string): Promise<string> {
  if (!(await exists(path))) return `«${path}»: нет такого файла или папки.`
  if (await isRoot(path)) return `«${path}»: это разрешённая или рабочая папка целиком, её не удаляю.`
  const size = await sizeOf(path)
  const warn = await beforeChange(ctx?.sessionId, path)
  try {
    await shell.trashItem(path)
    return `В Корзине: ${path} (${formatBytes(size)})${warn ? `. ${warn} Вернуть можно из Корзины.` : ''}`
  } catch (err) {
    // в рабочей папке Корзина не нужна: там копии, откат вернёт их из точки
    if (await inWorkspaces(path)) {
      await fs.rm(path, { recursive: true, force: true })
      return `Удалено: ${path} (${formatBytes(size)})`
    }
    return `«${path}»: не удалось убрать в Корзину (${err instanceof Error ? err.message : String(err)}). Файл на месте.`
  }
}

const fileManage: ToolDef = {
  name: 'file_manage',
  description:
    'Файлы и папки: copy (копировать), move (переместить), rename (переименовать: to это новое имя), delete (в Корзину), mkdir (создать папку). ' +
    'Несколько файлов сразу: paths. Для copy и move to это папка назначения или полный новый путь. Существующий файл не заменяется без overwrite: true. ' +
    'Каждое действие можно откатить инструментом undo. В рабочей папке чата действия идут без вопросов.',
  dangerous: true,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['copy', 'move', 'rename', 'delete', 'mkdir'] },
      path: { type: 'string', description: 'Абсолютный путь к файлу или папке' },
      paths: { type: 'array', items: { type: 'string' }, maxItems: 500, description: 'Несколько абсолютных путей вместо path' },
      to: { type: 'string', description: 'copy и move: папка назначения или новый путь. rename: новое имя без папки' },
      overwrite: { type: 'boolean', description: 'Заменить существующий файл на месте назначения' }
    },
    required: ['action'],
    additionalProperties: false
  },
  run: async (args, signal, ctx) => {
    const action = str(args.action)
    const paths = [...list(args.paths), ...list(args.path)]
    if (paths.length === 0) return 'Укажи path (или paths): абсолютный путь.'
    const bad = paths.find((p) => !isAbsolute(p))
    if (bad) return `Нужен абсолютный путь: ${bad}`
    const overwrite = args.overwrite === true
    const to = str(args.to)
    const out: string[] = []
    if (action === 'mkdir') {
      for (const p of paths) {
        if (!(await isAllowed(p))) return denied(p, true)
        if (await isDir(p)) out.push(`Папка уже есть: ${p}`)
        else {
          await beforeChange(ctx?.sessionId, p)
          await fs.mkdir(p, { recursive: true })
          out.push(`Создана папка: ${p}`)
        }
      }
      return out.join('\n')
    }
    if (action === 'delete') {
      for (const p of paths) {
        if (signal?.aborted) break
        if (!(await isAllowed(p))) return denied(p, true)
        out.push(await deleteOne(ctx, p))
      }
      return out.join('\n')
    }
    if (!['copy', 'move', 'rename'].includes(action)) return 'Действие: copy, move, rename, delete или mkdir.'
    if (!to) return action === 'rename' ? 'Укажи to: новое имя.' : 'Укажи to: папку назначения или новый путь.'
    if (action === 'rename') {
      if (paths.length > 1) return 'rename меняет имя одного файла; для нескольких move в папку.'
      if (/[\\/]/.test(to)) return 'Для rename to это только новое имя, без папки. Переместить в другую папку: move.'
      if (/[<>:"|?*]/.test(to) || /[. ]$/.test(to)) return `Имя «${to}» нельзя использовать в Windows: без <>:"|?* и без точки или пробела в конце.`
    } else if (!isAbsolute(to)) return `Нужен абсолютный путь назначения: ${to}`
    for (const src of paths) {
      if (signal?.aborted) break
      if (!(await exists(src))) {
        out.push(`«${src}»: нет такого файла или папки.`)
        continue
      }
      const target = action === 'rename' ? join(dirname(src), to) : await targetFor(src, to, paths.length > 1)
      if (action === 'copy' ? !(await isReadable(src)) : !(await isAllowed(src))) return denied(src, action !== 'copy')
      if (!(await isAllowed(target))) return denied(target, true)
      try {
        out.push(action === 'copy' ? await copyOne(ctx, src, target, overwrite) : await moveOne(ctx, src, target, overwrite))
      } catch (err) {
        out.push(`«${src}»: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return out.join('\n')
  }
}

/* ------------------------------ archive ------------------------------ */

const READ_MAX = 8 * 1024 * 1024

function stem(path: string): string {
  const name = basename(path)
  const lower = name.toLowerCase()
  for (const ext of ['.tar.gz', '.tgz', '.tar', '.zip']) if (lower.endsWith(ext)) return name.slice(0, name.length - ext.length) || 'archive'
  return name.replace(/\.[^.]+$/, '') || name
}

async function kindOf(path: string): Promise<ArchiveKind | string> {
  if (!isAbsolute(path)) return 'Нужен абсолютный путь к архиву.'
  if (!(await isReadable(path))) return denied(path, false)
  if (!(await exists(path))) return `Нет файла: ${path}`
  const kind = await archiveKind(path)
  if (kind) return kind
  if (/\.(7z|rar|iso|cab|bz2|xz)$/i.test(path)) {
    return `${basename(path)}: такой архив Дипи сама не открывает (умею zip, tar, tar.gz). Если установлен 7-Zip: shell_run «"C:\\Program Files\\7-Zip\\7z.exe" x "${path}" -o"папка"».`
  }
  return `${basename(path)}: это не zip, tar или tar.gz.`
}

/** Куда распаковать по умолчанию: рядом с архивом в папку с его именем. */
async function defaultDest(path: string): Promise<string> {
  return join(dirname(path), stem(path))
}

const archive: ToolDef = {
  name: 'archive',
  description:
    'Архивы zip, tar и tar.gz. list: что внутри. read: прочитать один файл из архива (name) без распаковки. ' +
    'extract: распаковать (dest: папка, по умолчанию рядом с архивом в папку с его именем; files: только эти файлы или папки). ' +
    'create: упаковать files (файлы и папки) в новый zip path. add: дописать files в существующий zip path (inside: папка внутри архива). ' +
    'Существующие файлы не заменяются без overwrite: true. Распаковку и упаковку можно откатить через undo.',
  dangerous: true,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'read', 'extract', 'create', 'add'] },
      path: { type: 'string', description: 'Абсолютный путь к архиву (для create: какой zip создать)' },
      name: { type: 'string', description: 'read: путь файла внутри архива, как в list' },
      dest: { type: 'string', description: 'extract: абсолютный путь к папке распаковки' },
      files: { type: 'array', items: { type: 'string' }, maxItems: 1000, description: 'extract: пути внутри архива. create и add: абсолютные пути файлов и папок' },
      inside: { type: 'string', description: 'add: в какую папку внутри архива положить' },
      overwrite: { type: 'boolean', description: 'Заменять существующие файлы' },
      level: { type: 'number', description: 'create и add: сжатие 0-9 (0 без сжатия, по умолчанию 6)' }
    },
    required: ['action', 'path'],
    additionalProperties: false
  },
  run: async (args, signal, ctx) => {
    const action = str(args.action)
    let path = str(args.path)
    const overwrite = args.overwrite === true
    if (action === 'list' || action === 'read' || action === 'extract') {
      const kind = await kindOf(path)
      if (kind !== 'zip' && kind !== 'tar' && kind !== 'tgz') return kind
      if (action === 'list') {
        const entries = await listArchive(path, kind, 20000)
        const skipped = entries.filter((e) => e.skip && !e.dir).length
        return `${path}\n${entriesText(entries, 400)}${skipped > 0 ? `\nПри распаковке будет пропущено: ${skipped} (причина в скобках).` : ''}`
      }
      if (action === 'read') {
        const name = str(args.name)
        if (!name) return 'Укажи name: путь файла внутри архива (из list).'
        const buf = await readArchiveEntry(path, kind, name, READ_MAX)
        if (typeof buf === 'string') return buf
        if (looksBinary(buf)) return `«${name}» в архиве: двоичный файл, ${formatBytes(buf.length)}. Распакуй его (extract с files: ["${name}"]) и открой нужным инструментом (convert, read_file).`
        return decodeText(buf).text
      }
      const dest = str(args.dest) || (await defaultDest(path))
      if (!isAbsolute(dest)) return `Нужен абсолютный путь папки распаковки: ${dest}`
      if (!(await isAllowed(dest))) return denied(dest, true)
      const fresh = !(await exists(dest))
      // новая папка: откат удалит её целиком; иначе по файлу
      if (fresh) await beforeChange(ctx?.sessionId, dest)
      const sid = ctx?.sessionId
      const result = await extractArchive(path, kind, dest, {
        only: list(args.files),
        overwrite,
        signal,
        beforeOverwrite: async (p) => {
          await beforeChange(sid, p)
        },
        beforeCreate: fresh ? undefined : async (p) => {
          await beforeChange(sid, p)
        }
      })
      return `${extractSummary(dest, result)}\n\n${await treeText(dest, 150)}`
    }
    if (action === 'create' || action === 'add') {
      if (!isAbsolute(path)) return 'Нужен абсолютный путь архива.'
      if (action === 'create' && !/\.zip$/i.test(path)) path = `${path.replace(/[\\/]+$/, '')}.zip`
      const sources = list(args.files)
      if (sources.length === 0) return 'Укажи files: абсолютные пути файлов и папок, которые положить в архив.'
      for (const s of sources) {
        if (!isAbsolute(s)) return `Нужен абсолютный путь: ${s}`
        if (!(await isReadable(s))) return denied(s, false)
        if (!(await exists(s))) return `Нет файла или папки: ${s}`
        if (insideOf(s, path)) return `Архив ${path} нельзя создать внутри папки, которую он упаковывает (${s}).`
      }
      if (!(await isAllowed(path))) return denied(path, true)
      const there = await exists(path)
      if (action === 'add') {
        if (!there) return `Нет архива ${path}: создать новый можно action create.`
        if ((await archiveKind(path)) !== 'zip') return 'Дописывать можно только в zip.'
      } else if (there && !overwrite) return `«${path}» уже есть: укажи другое имя или overwrite: true.`
      const packed = await collectPackItems(sources)
      const inside = str(args.inside).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const items = inside ? packed.items.map((i) => ({ ...i, rel: `${inside}/${i.rel}` })) : packed.items
      await beforeChange(ctx?.sessionId, path)
      await fs.mkdir(dirname(path), { recursive: true })
      const level = Number.isFinite(Number(args.level)) ? Number(args.level) : 6
      const made = await writeZip(path, items, { append: action === 'add', level, signal })
      produced(path)
      const size = (await fs.stat(path)).size
      const skipped = packed.skipped.length > 0 ? `\nНе вошло: ${packed.skipped.slice(0, 10).join(', ')}${packed.skipped.length > 10 ? ' …' : ''}` : ''
      const verb = action === 'add' ? 'Дописано в' : 'Создан'
      return `${verb} ${path}: ${plural(made.count, 'файл', 'файла', 'файлов')} (${formatBytes(packed.bytes)} → ${formatBytes(size)}).${skipped}\nОтдать пользователю: send_file.`
    }
    return 'Действие: list, read, extract, create или add.'
  }
}

/* ------------------------------ undo ------------------------------ */

const undo: ToolDef = {
  name: 'undo',
  description:
    'Откат правок файлов этого чата. Перед каждой правкой (write_file, edit_file, file_manage, archive, convert) Дипи сохраняет прежнюю версию: одна точка на сообщение пользователя. ' +
    'list: точки с файлами. restore: вернуть файлы как было до точки id (и до всех более поздних); без id последняя точка. После отката его можно отменить: в ответе id точки «до отката».',
  dangerous: true,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'restore'] },
      id: { type: 'string', description: 'restore: id точки из list' }
    },
    required: ['action'],
    additionalProperties: false
  },
  run: async (args, _signal, ctx) => {
    const sessionId = ctx?.sessionId
    if (!sessionId) return 'Откат работает в чате: здесь нет чата.'
    if (str(args.action) === 'list') return checkpointsText(sessionId, 12)
    if (str(args.action) !== 'restore') return 'Действие: list или restore.'
    let id = str(args.id)
    if (!id) {
      const last = [...listCheckpoints(sessionId)].reverse().find((p) => !p.restoredAt && p.files > 0)
      if (!last) return 'Откатывать нечего: нет точек с правками.'
      id = last.id
    }
    return restoreText(await restoreCheckpoint(sessionId, id))
  }
}

/* ------------------------------ project ------------------------------ */

const project: ToolDef = {
  name: 'project',
  description:
    'Папка проекта этого чата: в ней по умолчанию идут команды и код, её заметки (DEEPE.md, AGENTS.md или CLAUDE.md) всегда в твоей инструкции. ' +
    'show: какая папка и заметки. set: сделать папкой проекта path (папка должна быть разрешена; любую папку пользователь выбирает кнопкой «Папка проекта» в окне чата). clear: убрать.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['show', 'set', 'clear'] },
      path: { type: 'string', description: 'set: абсолютный путь к папке' }
    },
    required: ['action'],
    additionalProperties: false
  },
  run: async (args, _signal, ctx) => {
    const sessionId = ctx?.sessionId
    if (!sessionId) return 'Папка проекта бывает только у чата.'
    const action = str(args.action)
    if (action === 'clear') {
      setProjectDir(sessionId, null, false)
      return 'Папка проекта убрана. Команды и код по умолчанию снова в рабочей папке чата.'
    }
    if (action === 'set') {
      const path = str(args.path)
      if (!isAbsolute(path)) return 'Нужен абсолютный путь к папке.'
      if (!(await isDir(path))) return `Нет такой папки: ${path}`
      if (!(await isAllowed(path))) return `Папка вне разрешённых: ${path}. Пусть пользователь выберет её кнопкой «Папка проекта» в окне чата: так он даст доступ.`
      setProjectDir(sessionId, await realPath(path), false)
    }
    const dir = projectDir(sessionId)
    if (!dir) return 'Папка проекта не выбрана. Пользователь выбирает её кнопкой «Папка проекта» в окне чата, или set с разрешённой папкой.'
    const notes = projectNotes(dir)
    const about = notes ? `Заметки: ${notes.path} (${notes.text.length} символов${notes.truncated ? ', в инструкцию вошло не всё' : ''}).` : `Заметок нет: их можно завести в ${join(dir, 'DEEPE.md')}.`
    return `Папка проекта: ${dir}
${about}`
  }
}

export const FILE_TOOLS: ToolDef[] = [fileManage, archive, undo, project]
