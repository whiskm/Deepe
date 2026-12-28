import { app, powerMonitor } from 'electron'
import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { isAllowed } from './access'
import { get } from './settings'
import { checkBudget } from './limits'
import { hasProfile } from './immersionStore'
import { loadSchedule, parseScheduleData, writeSchedule } from './scheduleStore'
import {
  draftFromUnknown, dueAction, nextRunAt, patchFromUnknown, record,
  type ScheduleDraft, type ScheduleResult, type ScheduleRun, type ScheduleTask
} from '../shared/schedule'

interface SchedulerHost {
  busy(): boolean
  run(task: ScheduleTask, at: number): Promise<ScheduleRun>
  changed(tasks: ScheduleTask[]): void
  notify(title: string, body: string, sessionId?: string): void
}

// Только входной скрипт проверки в распакованном Electron может подменить часы.
const testing = !app.isPackaged && process.argv.some(a => /(^|[\\/])check-schedule-live\.cjs$/.test(a))
export function scheduleNow(): number {
  return testing && process.env.DEEPE_SCHEDULE_TEST_NOW ? Number(process.env.DEEPE_SCHEDULE_TEST_NOW) : Date.now()
}
export function confirmationMs(): number {
  const minutes = Math.max(1, Math.min(120, Number(get('schedule.confirmTimeoutMin')) || 10))
  return minutes * (testing && process.env.DEEPE_SCHEDULE_TEST_NOW ? 500 : 60000)
}

let host: SchedulerHost | undefined
let tasks: ScheduleTask[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let lastCheck = 0
let enabled = false
let running: string | undefined
let draining = false
// Значение true означает явное «Запустить сейчас», даже для выключенной карточки.
const queue = new Map<string, boolean>()
export const scheduleList = (): ScheduleTask[] => tasks
export const scheduleTask = (id: string): ScheduleTask | undefined => tasks.find(t => t.id === id)
const message = (e: unknown): string => e instanceof Error ? e.message : String(e)
const fail = (error: string, field?: keyof ScheduleDraft): ScheduleResult => ({ ok: false, error, field })

function commit(next: ScheduleTask[]): void {
  writeSchedule(next)
  tasks = next
  host?.changed(tasks)
}

function replace(task: ScheduleTask): void {
  commit(tasks.map(t => t.id === task.id ? task : t))
}

export function scheduleDraft(raw: unknown): ScheduleDraft | null {
  return draftFromUnknown(raw, get('schedule.catchUp') === 'skip' ? 'skip' : 'once')
}

export function saveSchedule(raw: unknown, author: ScheduleTask['createdBy'] = 'user', session?: string): ScheduleResult {
  if (!record(raw) || (raw.id !== undefined && typeof raw.id !== 'string')) return fail('Неверные данные задачи')
  const old = typeof raw.id === 'string' ? scheduleTask(raw.id) : undefined
  if (raw.id !== undefined && !old) return fail('Задача не найдена')
  const draft = scheduleDraft(raw)
  if (!draft) return fail('Проверь название, текст и расписание', 'rule')
  if (draft.profileId && !hasProfile(draft.profileId)) return fail('Профиль не найден', 'profileId')
  if (draft.projectDir && !isAbsolute(draft.projectDir)) return fail('Укажи полный путь к папке', 'projectDir')
  const now = scheduleNow()
  if (draft.enabled && draft.rule.kind === 'once' && !nextRunAt({ ...draft, createdAt: now }, new Date(now))) {
    return fail('Укажи будущую дату и время', 'rule')
  }
  // задача работает в одном чате: в том, где её создали (у задачи из окна настроек чата ещё нет — его создаст первый запуск)
  const sessionId = old?.sessionId ?? (typeof session === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(session) ? session : undefined)
  const task: ScheduleTask = {
    ...draft, id: old?.id ?? randomUUID(), createdBy: old?.createdBy ?? author, createdAt: old?.createdAt ?? now,
    ...(sessionId ? { sessionId } : {}),
    history: old?.history ?? [], lastRun: old?.lastRun, checkedAt: now
  }
  try {
    if (old) replace(task)
    else commit([...tasks, task])
    queue.delete(task.id)
    arm()
    return { ok: true, id: task.id }
  } catch (err) {
    return fail(message(err))
  }
}

export function setSchedule(id: string, raw: unknown): ScheduleResult {
  const task = scheduleTask(id), patch = patchFromUnknown(raw)
  if (!task || !patch) return fail('Задача не найдена или нет изменений')
  return saveSchedule({ ...task, ...patch })
}

export function removeSchedule(id: string): ScheduleResult {
  if (!scheduleTask(id)) return fail('Задача не найдена')
  try {
    commit(tasks.filter(t => t.id !== id))
    queue.delete(id)
    arm()
    return { ok: true, id }
  } catch (err) {
    return fail(message(err))
  }
}

export function runSchedule(id: string): ScheduleResult {
  if (!scheduleTask(id)) return fail('Задача не найдена')
  if (!enabled) return fail('Задачи по расписанию на паузе')
  if (running === id) return fail('Задача уже выполняется')
  queue.set(id, true)
  void drain()
  return { ok: true, id }
}

function finish(task: ScheduleTask, run: ScheduleRun): void {
  const current = scheduleTask(task.id)
  if (current) {
    // чат задачи мог быть удалён — тогда run.sessionId это новый чат, он и запоминается для следующих запусков
    const sessionId = !task.newChat && run.sessionId ? run.sessionId : current.sessionId
    replace({ ...current, checkedAt: Math.max(current.checkedAt ?? 0, run.at),
      ...(sessionId ? { sessionId } : {}),
      enabled: current.enabled && !(current.rule.kind === 'once' && current.rule === task.rule),
      lastRun: run, history: [run, ...current.history].slice(0, 20) })
  }
  host?.notify(`⏰ ${task.title}`, (run.note || 'Задача выполнена').slice(0, 120), run.sessionId)
}

async function projectPath(dir: string): Promise<string> {
  const path = realpathSync.native(dir)
  if (!statSync(path).isDirectory() || !await isAllowed(path)) throw new Error('Проверь папку проекта в «Разрешённых папках»')
  return path
}

/** Сначала проверяем папку, затем повторно проверяем очередь и занятость.
 * Между проверкой бюджета и синхронным началом хода нет await. */
async function drain(): Promise<void> {
  if (draining) return
  draining = true
  try {
    while (host && enabled && !host.busy() && queue.size) {
      const id = queue.keys().next().value!
      const task = scheduleTask(id)
      if (!task || (!task.enabled && !queue.get(id))) { queue.delete(id); continue }
      let dir: string | undefined, problem: string | undefined
      try {
        if (task.projectDir) dir = await projectPath(task.projectDir)
        if (task.profileId && !hasProfile(task.profileId)) problem = 'Профиль задачи удалён'
      } catch (err) { problem = message(err) }
      if (!host || !enabled || host.busy()) return
      if (!queue.has(id) || scheduleTask(id) !== task) continue
      queue.delete(id)
      const at = scheduleNow()
      const budget = checkBudget('chat')
      if (!budget.allowed || budget.needsApproval || problem) {
        finish(task, { at, status: problem ? 'error' : 'skipped', note: problem || budget.warning || 'Лимит трат исчерпан' })
        continue
      }
      // Запоминаем старт до запроса к API, в том числе на случай перезапуска приложения.
      replace({ ...task, checkedAt: at, enabled: task.enabled && task.rule.kind !== 'once' })
      running = id
      let result: ScheduleRun
      try {
        result = await host.run({ ...task, projectDir: dir }, at)
      } catch (err) {
        result = { at, status: 'error', note: message(err) }
      } finally {
        running = undefined
      }
      finish(task, result)
    }
  } catch (err) {
    console.error('[schedule] Ошибка запуска', err)
    host?.notify('Расписание', message(err))
  } finally {
    draining = false
    arm()
  }
}

function arm(): void {
  clearTimeout(timer)
  if (!host || !enabled) return
  const now = scheduleNow()
  let delay = 60000
  for (const t of tasks) {
    if (queue.has(t.id)) continue
    const at = nextRunAt(t, new Date(Math.max(lastCheck, t.checkedAt ?? t.createdAt)))
    if (at) delay = Math.min(delay, Math.max(1, +at - now))
  }
  timer = setTimeout(tick, delay)
}

function tick(resumed = false): void {
  if (!host || !enabled) return
  const now = scheduleNow()
  try {
    for (const t of tasks) {
      const last = Math.max(lastCheck, t.checkedAt ?? t.lastRun?.at ?? t.createdAt)
      const action = dueAction(t, last, now, resumed || now - lastCheck > 65000)
      if (!action || queue.has(t.id)) continue
      if (action === 'run') queue.set(t.id, false)
      else finish(t, { at: now, status: 'skipped', note: action === 'old' ? 'С запуска прошло больше суток' : 'Пропущено во время сна или выключения ПК' })
    }
    lastCheck = now
    void drain()
  } catch (err) {
    console.error('[schedule] Ошибка сверки времени', err)
  } finally { arm() }
}

const resume = (): void => tick(true)
export function startScheduler(callbacks: SchedulerHost): void {
  tasks = loadSchedule()
  host = callbacks
  enabled = Boolean(get('schedule.enabled'))
  lastCheck = 0
  powerMonitor.on('resume', resume)
  powerMonitor.on('unlock-screen', resume)
  resume()
}

/** Импорт расписания из полного файла настроек: заменить все задачи, сохранить и переставить таймер. */
export function replaceSchedule(raw: unknown): number {
  const next = parseScheduleData(raw)
  if (host) {
    commit(next)
    queue.clear()
    lastCheck = scheduleNow()
    arm()
  } else {
    writeSchedule(next)
    tasks = next
  }
  return next.length
}

export function refreshScheduler(): void {
  if (!host || enabled === Boolean(get('schedule.enabled'))) return
  enabled = Boolean(get('schedule.enabled'))
  queue.clear()
  lastCheck = scheduleNow()
  // После снятия общей паузы пропуски за неё не должны вернуться при перезапуске.
  if (enabled && tasks.length) {
    try {
      commit(tasks.map(t => t.enabled ? { ...t, checkedAt: lastCheck } : t))
    } catch (err) {
      console.error('[schedule] Не удалось записать время снятия паузы', err)
    }
  }
  arm()
}

export function scheduleAfterTurn(): void {
  if (queue.size) queueMicrotask(() => void drain())
}

export function stopScheduler(): void {
  host = undefined
  enabled = false
  clearTimeout(timer)
  queue.clear()
  powerMonitor.off('resume', resume)
  powerMonitor.off('unlock-screen', resume)
}
