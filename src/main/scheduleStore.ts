import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { draftFromUnknown, record, type ScheduleRun, type ScheduleTask } from '../shared/schedule'

const file = (): string => join(app.getPath('userData'), 'schedule.json')
const stamp = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 8640000000000000

function readRun(v: unknown): ScheduleRun {
  if (!record(v) || !stamp(v.at)) throw new Error('Неверная запись истории')
  const { at, status, note, sessionId } = v
  if (status !== 'ok' && status !== 'error' && status !== 'denied' && status !== 'skipped') throw new Error('Неизвестный статус')
  return { at, status, ...(typeof note === 'string' && { note: note.slice(0, 500) }), ...(typeof sessionId === 'string' && { sessionId }) }
}

function readTask(v: unknown): ScheduleTask {
  const draft = draftFromUnknown(v)
  if (!draft || !record(v) || typeof v.id !== 'string' || !v.id || !stamp(v.createdAt) ||
      (v.createdBy !== 'agent' && v.createdBy !== 'user') || !Array.isArray(v.history) ||
      typeof v.enabled !== 'boolean' || !v.catchUp || (v.checkedAt !== undefined && !stamp(v.checkedAt))) {
    throw new Error('Неверная запись задачи')
  }
  const history = v.history.slice(0, 20).map(readRun)
  // чат задачи: id сессии из chat/index.json; испорченный id просто не переносим
  const sessionId = typeof v.sessionId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v.sessionId) ? v.sessionId : undefined
  return { ...draft, id: v.id, createdAt: v.createdAt, createdBy: v.createdBy, checkedAt: v.checkedAt,
    ...(sessionId ? { sessionId } : {}),
    history, lastRun: v.lastRun === undefined ? history[0] : readRun(v.lastRun) }
}

/** Проверить файл расписания (JSON из schedule.json или блок полного экспорта настроек). */
export function parseScheduleData(data: unknown): ScheduleTask[] {
  let parsed = data
  if (typeof parsed === 'string') parsed = JSON.parse(parsed)
  if (!record(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tasks)) throw new Error('Неверный формат расписания')
  const tasks = parsed.tasks.map(readTask)
  if (new Set(tasks.map(t => t.id)).size !== tasks.length) throw new Error('Повторный идентификатор задачи')
  return tasks
}

export function loadSchedule(): ScheduleTask[] {
  const path = file()
  if (!existsSync(path)) return []
  try {
    return parseScheduleData(JSON.parse(readFileSync(path, 'utf8')))
  } catch (error) {
    console.error('[schedule] Не удалось прочитать расписание', error)
    try {
      renameSync(path, path + '.bad')
    } catch (err) {
      console.error('[schedule] Не удалось сохранить повреждённое расписание', err)
    }
    return []
  }
}

export function writeSchedule(tasks: ScheduleTask[]): void {
  const path = file()
  writeFileSync(path + '.tmp', JSON.stringify({ version: 1, tasks }, null, 2), 'utf8')
  renameSync(path + '.tmp', path)
}
