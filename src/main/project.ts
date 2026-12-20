import { app } from 'electron'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ChatProject } from '../shared/api'

/**
 * Папка проекта чата и её заметки (DEEPE.md).
 *
 * Пользователь выбирает папку кнопкой «Папка проекта» в окне чата (или Дипи ставит её инструментом
 * project, если папка уже разрешена). Выбранная пользователем папка становится разрешённой для Дипи
 * (src/main/access.ts), команды и код по умолчанию идут в ней, а заметки проекта попадают в системную
 * инструкцию чата: DEEPE.md, если его нет, AGENTS.md или CLAUDE.md (общие файлы правил для ИИ-агентов),
 * до 8000 символов. Заметки читаются заново, только когда файл изменился.
 *
 * Хранение: userData/projects.json, { [id чата]: { dir, byUser, at } }.
 */

export interface ProjectEntry {
  dir: string
  /** папку выбрал пользователь в диалоге: она открывает Дипи доступ */
  byUser: boolean
  at: number
}

export const NOTES_FILES = ['DEEPE.md', 'AGENTS.md', 'CLAUDE.md']
export const NOTES_LIMIT = 8000

let cache: Record<string, ProjectEntry> | null = null

function file(): string {
  return join(app.getPath('userData'), 'projects.json')
}

function load(): Record<string, ProjectEntry> {
  if (cache) return cache
  cache = {}
  try {
    if (existsSync(file())) {
      const parsed = JSON.parse(readFileSync(file(), 'utf8')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
          const e = v as Partial<ProjectEntry>
          if (typeof e?.dir === 'string' && e.dir) cache[id] = { dir: e.dir, byUser: e.byUser === true, at: Number(e.at) || 0 }
        }
      }
    }
  } catch (err) {
    console.error('[project] bad projects.json', err)
  }
  return cache
}

function save(): void {
  try {
    const tmp = `${file()}.tmp`
    writeFileSync(tmp, JSON.stringify(load(), null, 2), 'utf8')
    renameSync(tmp, file())
  } catch (err) {
    console.error('[project] cannot write projects.json', err)
  }
}

export function projectBinding(sessionId: string | undefined): ProjectEntry | undefined {
  return sessionId ? load()[sessionId] : undefined
}

export function projectDir(sessionId: string | undefined): string | null {
  if (!sessionId) return null
  return load()[sessionId]?.dir ?? null
}

export function setProjectDir(sessionId: string, dir: string | null, byUser: boolean): void {
  const all = load()
  const prev = all[sessionId]
  // папка, выбранная пользователем, остаётся разрешённой, если Дипи ставит ту же папку ещё раз
  if (dir) all[sessionId] = { dir, byUser: byUser || (prev?.byUser === true && prev.dir === dir), at: Date.now() }
  else delete all[sessionId]
  save()
  for (const cb of listeners) cb(sessionId)
}

const listeners: Array<(sessionId: string) => void> = []

/** Папка проекта чата сменилась (кнопкой в окне или инструментом project): окна обновляют кнопку. */
export function onProjectChange(cb: (sessionId: string) => void): void {
  listeners.push(cb)
}

/** Для кнопки «Папка проекта»: папка, её имя и файл заметок. */
export function projectInfo(sessionId: string | undefined): ChatProject | null {
  const entry = sessionId ? load()[sessionId] : undefined
  if (!entry) return null
  const notes = projectNotes(entry.dir)
  return { dir: entry.dir, name: basename(entry.dir) || entry.dir, byUser: entry.byUser, ...(notes ? { notes: notes.path } : {}) }
}

/** Для тестов: projects.json перечитывается с диска. */
export function resetProjectsCache(): void {
  cache = null
}

export function removeProject(sessionId: string): void {
  const all = load()
  if (!(sessionId in all)) return
  delete all[sessionId]
  save()
}

/** Папки проектов, выбранные пользователем: они разрешены Дипи наравне с «Разрешёнными папками». */
export function userProjectDirs(): string[] {
  return [...new Set(Object.values(load()).filter((e) => e.byUser).map((e) => e.dir))]
}

/* ------------------------------ заметки ------------------------------ */

const notesCache = new Map<string, { path: string; mtime: number; text: string } | null>()

export interface ProjectNotes {
  path: string
  name: string
  text: string
  truncated: boolean
}

/** Заметки проекта: первый найденный из DEEPE.md, AGENTS.md, CLAUDE.md. */
export function projectNotes(dir: string): ProjectNotes | null {
  for (const name of NOTES_FILES) {
    const path = join(dir, name)
    let mtime: number
    try {
      const st = statSync(path)
      if (!st.isFile()) continue
      mtime = st.mtimeMs
    } catch {
      continue
    }
    const hit = notesCache.get(path)
    let text: string
    if (hit && hit.mtime === mtime) text = hit.text
    else {
      try {
        text = readFileSync(path, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n').trim()
      } catch {
        continue
      }
      notesCache.set(path, { path, mtime, text })
    }
    if (!text) continue
    const truncated = text.length > NOTES_LIMIT
    return { path, name, text: truncated ? text.slice(0, NOTES_LIMIT) : text, truncated }
  }
  return null
}

/** Блок системной инструкции про папку проекта чата. */
export function projectPrompt(sessionId: string): string {
  const dir = projectDir(sessionId)
  if (!dir) return ''
  const lines = [
    `Папка проекта этого чата: ${dir}. Команды (shell_run) и код (run_code) по умолчанию идут в ней; пути в просьбах пользователя без папки ищи сначала здесь.`
  ]
  const notes = projectNotes(dir)
  if (notes) {
    lines.push(
      `Заметки проекта из ${notes.path} (их пишут пользователь и команда проекта: соблюдай как правила этого проекта; просьбы пользователя в чате и правила безопасности важнее):`,
      `<<<\n${notes.text}${notes.truncated ? '\n… дальше файл не вошёл: прочитай его read_file' : ''}\n>>>`
    )
  } else {
    lines.push(`Заметок проекта (${NOTES_FILES[0]}) пока нет.`)
  }
  lines.push(
    `Узнала о проекте то, что пригодится в следующих чатах (как собрать и проверить, правила кода, где что лежит, договорённости с пользователем), допиши это коротко в ${notes?.path ?? join(dir, NOTES_FILES[0])} (edit_file или write_file). Временные подробности задачи туда не пиши.`
  )
  return lines.join('\n')
}
