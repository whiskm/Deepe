/**
 * Команды в фоне (shell_run с background и инструмент shell_job): сервер разработки, долгая сборка,
 * установка пакетов. Команда работает дальше, а Дипи читает её новый вывод, ждёт нужную строку и останавливает.
 *
 * Правила:
 * - не больше MAX_RUNNING команд сразу; вывод хранится хвостом до OUTPUT_KEEP символов;
 * - «Остановить» в задаче завершает фоновые команды этой задачи; выход из Deepe завершает все;
 * - завершённые команды помнятся (последние KEEP_FINISHED), их вывод можно дочитать.
 *
 * Модуль без Electron: проверяется юнит-тестами (scripts/check-files.cjs).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { plural } from '../shared/plural'

const IS_WIN = process.platform === 'win32'

export type ShellKind = 'cmd' | 'powershell'

export const MAX_RUNNING = 5
const OUTPUT_KEEP = 1_000_000
const KEEP_FINISHED = 10
/** дольше команда ждёт в одном вызове shell_job, секунд */
export const MAX_WAIT_SEC = 120

/** Как запустить команду: cmd с UTF-8 (chcp 65001), PowerShell с UTF-8, на Linux и macOS обычная оболочка. */
export function spawnShell(command: string, kind: ShellKind, cwd: string): ChildProcess {
  // своя группа процессов (Linux, macOS): остановка завершает и то, что запустила команда.
  // spawn, а не exec: exec не передаёт detached
  const options = { cwd, windowsHide: true, detached: !IS_WIN }
  if (!IS_WIN) return spawn(command, { ...options, shell: true })
  if (kind === 'powershell') {
    const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`
    return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], options)
  }
  // chcp 65001: иначе cmd отдаёт вывод в CP866 и русские имена превращаются в «кракозябры»
  return spawn(`chcp 65001>nul & ${command}`, { ...options, shell: true })
}

/** Завершить команду вместе с тем, что она запустила (сервер, сборка). */
export function killTree(pid: number | undefined, fallback: () => void): void {
  if (!pid) return fallback()
  if (IS_WIN) {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (err) => {
      if (err) fallback()
    })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    fallback()
  }
}

type StopReason = 'user' | 'deepe' | 'quit'

interface Job {
  id: number
  command: string
  cwd: string
  started: number
  ended: number | null
  /** код выхода; undefined, пока работает */
  code: number | null | undefined
  stopped: StopReason | null
  failure?: string
  child: ChildProcess
  /** хвост вывода stdout и stderr в порядке прихода */
  out: string
  /** сколько символов вывода пришло всего */
  total: number
  /** до какого символа вывод уже отдан модели */
  read: number
  /** кто ждёт новый вывод или завершение */
  waiters: Set<() => void>
}

const jobs = new Map<number, Job>()
let nextId = 1

function running(job: Job): boolean {
  return job.code === undefined
}

function wake(job: Job): void {
  for (const w of [...job.waiters]) w()
}

function append(job: Job, text: string): void {
  if (!text) return
  job.out += text
  job.total += text.length
  if (job.out.length > OUTPUT_KEEP) job.out = job.out.slice(job.out.length - OUTPUT_KEEP)
  wake(job)
}

function prune(): void {
  const finished = [...jobs.values()].filter((j) => !running(j)).sort((a, b) => (a.ended ?? 0) - (b.ended ?? 0))
  while (finished.length > KEEP_FINISHED) {
    const old = finished.shift()
    if (old) jobs.delete(old.id)
  }
}

export interface StartResult {
  id?: number
  error?: string
}

/**
 * Запустить команду в фоне. signal: «Остановить» этой задачи, по нему команда завершается
 * вместе со всем, что она запустила.
 */
export function startJob(command: string, kind: ShellKind, cwd: string, signal?: AbortSignal): StartResult {
  const active = [...jobs.values()].filter(running)
  if (active.length >= MAX_RUNNING) {
    return {
      error:
        `Уже работают ${plural(active.length, 'фоновая команда', 'фоновые команды', 'фоновых команд')} ` +
        `(${active.map((j) => `№${j.id}`).join(', ')}), больше ${MAX_RUNNING} нельзя. Останови ненужную: shell_job stop.`
    }
  }
  let child: ChildProcess
  try {
    child = spawnShell(command, kind, cwd)
  } catch (e) {
    return { error: `Не удалось запустить: ${e instanceof Error ? e.message : String(e)}` }
  }
  const job: Job = {
    id: nextId++,
    command,
    cwd,
    started: Date.now(),
    ended: null,
    code: undefined,
    stopped: null,
    child,
    out: '',
    total: 0,
    read: 0,
    waiters: new Set()
  }
  jobs.set(job.id, job)
  const outDecoder = new StringDecoder('utf8')
  const errDecoder = new StringDecoder('utf8')
  child.stdout?.on('data', (chunk: Buffer) => append(job, outDecoder.write(chunk)))
  child.stderr?.on('data', (chunk: Buffer) => append(job, errDecoder.write(chunk)))
  const onAbort = (): void => {
    stopJob(job.id, 'user')
  }
  const finish = (code: number | null, failure?: string): void => {
    if (!running(job)) return
    append(job, outDecoder.end() + errDecoder.end())
    job.code = code
    job.ended = Date.now()
    if (failure) job.failure = failure
    signal?.removeEventListener('abort', onAbort)
    wake(job)
    prune()
  }
  child.on('error', (e) => finish(null, e.message))
  // close: вывод дочитан; exit после остановки: фоновый процесс может держать вывод открытым
  child.on('close', (code) => finish(code))
  child.on('exit', (code) => {
    if (job.stopped) finish(code)
  })
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  return { id: job.id }
}

/** Остановить фоновую команду вместе с тем, что она запустила. false: нет такой или уже завершена. */
export function stopJob(id: number, why: StopReason = 'deepe'): boolean {
  const job = jobs.get(id)
  if (!job || !running(job)) return false
  job.stopped = why
  killTree(job.child.pid, () => job.child.kill())
  return true
}

/** Выход из Deepe: фоновые команды не остаются сиротами. */
export function stopAllJobs(): void {
  for (const job of jobs.values()) if (running(job)) stopJob(job.id, 'quit')
}

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} с`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} мин ${s % 60} с`
  return `${Math.floor(m / 60)} ч ${m % 60} мин`
}

function state(job: Job, now: number): string {
  if (running(job)) return job.stopped ? 'останавливается' : `работает ${duration(now - job.started)}`
  const took = duration((job.ended ?? now) - job.started)
  if (job.stopped === 'user') return `остановлена пользователем через ${took}`
  if (job.stopped === 'quit') return 'остановлена при выходе из Deepe'
  if (job.stopped === 'deepe') return `остановлена через ${took}`
  if (job.failure) return `не запустилась: ${job.failure}`
  return `завершена за ${took}, код выхода ${job.code ?? 'нет'}`
}

function title(job: Job): string {
  const cmd = job.command.length > 80 ? `${job.command.slice(0, 79)}…` : job.command
  return `№${job.id} «${cmd}»`
}

export interface OutputOptions {
  /** сколько секунд ждать завершения или строки until, 0..MAX_WAIT_SEC */
  wait?: number
  /** ждать, пока в новом выводе появится этот текст (без учёта регистра) */
  until?: string
  /** «Остановить» задачи: ожидание прерывается, команда работает дальше */
  signal?: AbortSignal
  /** сколько символов нового вывода показать: при большем показывается конец */
  maxChars?: number
}

/** Ждать завершения команды, текста until в новом выводе, конца времени или «Остановить». */
function waitFor(job: Job, seconds: number, until: string, signal?: AbortSignal): Promise<'exit' | 'until' | 'time' | 'abort'> {
  const want = until.toLowerCase()
  const fresh = (): string => job.out.slice(Math.max(0, job.out.length - (job.total - job.read))).toLowerCase()
  const check = (): 'exit' | 'until' | null => (want && fresh().includes(want) ? 'until' : !running(job) ? 'exit' : null)
  const now = check()
  if (now) return Promise.resolve(now)
  if (seconds <= 0) return Promise.resolve('time')
  if (signal?.aborted) return Promise.resolve('abort')
  return new Promise((resolve) => {
    const done = (why: 'exit' | 'until' | 'time' | 'abort'): void => {
      clearTimeout(timer)
      job.waiters.delete(onChange)
      signal?.removeEventListener('abort', onAbort)
      resolve(why)
    }
    const onChange = (): void => {
      const hit = check()
      if (hit) done(hit)
    }
    const onAbort = (): void => done('abort')
    const timer = setTimeout(() => done('time'), seconds * 1000)
    job.waiters.add(onChange)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Новый вывод команды с прошлого чтения: заголовок с состоянием и текст. */
export async function jobOutput(id: number, opts: OutputOptions = {}): Promise<string> {
  const job = jobs.get(id)
  if (!job) return noJob(id)
  const seconds = Math.min(MAX_WAIT_SEC, Math.max(0, Number(opts.wait ?? 0) || 0))
  const until = String(opts.until ?? '').trim()
  const why = await waitFor(job, seconds, until, opts.signal)
  const maxChars = Math.max(1000, opts.maxChars ?? 12000)
  const start = job.total - job.out.length
  const lost = Math.max(0, start - job.read)
  let text = job.out.slice(Math.max(0, job.read - start))
  job.read = job.total
  const lines: string[] = [`${title(job)} · ${state(job, Date.now())}`]
  if (why === 'until') lines.push(`В выводе появилось «${until}».`)
  else if (why === 'time' && until && running(job)) lines.push(`«${until}» за ${seconds} с не появилось, команда работает дальше.`)
  else if (why === 'abort') lines.push('Ожидание прервано кнопкой «Остановить», команда работает дальше.')
  if (lost > 0) lines.push(`Пропущено ${lost} символов старого вывода: он не хранится.`)
  let cut = 0
  if (text.length > maxChars) {
    cut = text.length - maxChars
    text = text.slice(cut)
  }
  const body = text.replace(/\s+$/, '')
  if (!body) lines.push('Нового вывода нет.')
  else lines.push(cut > 0 ? `Новый вывод, последние ${maxChars} из ${maxChars + cut} символов:\n${body}` : `Новый вывод:\n${body}`)
  if (running(job) && why !== 'until') lines.push(`Дальше: shell_job output id ${job.id} с wait, или stop.`)
  return lines.join('\n')
}

function noJob(id: number): string {
  const known = [...jobs.keys()]
  return known.length > 0 ? `Фоновой команды №${id} нет. Есть: ${known.map((k) => `№${k}`).join(', ')}.` : 'Фоновых команд нет.'
}

/** Список фоновых команд: работающие и недавно завершённые. */
export function listJobs(): string {
  if (jobs.size === 0) return 'Фоновых команд нет.'
  const now = Date.now()
  return [...jobs.values()]
    .map((j) => {
      const unread = j.total - j.read
      return `${title(j)} · ${state(j, now)} · ${j.cwd}${unread > 0 ? ` · непрочитанного вывода ${unread} символов` : ''}`
    })
    .join('\n')
}

/** Остановить и сказать, что вышло: для shell_job stop. */
export async function stopJobText(id: number): Promise<string> {
  const job = jobs.get(id)
  if (!job) return noJob(id)
  if (!running(job)) return `${title(job)} уже ${state(job, Date.now())}.`
  stopJob(id, 'deepe')
  // ответ после того, как процесс вышел: иначе модель запустит вторую копию сервера на занятый порт
  await waitFor(job, 5, '')
  return jobOutput(id)
}

/** Сколько фоновых команд работает: для подсказок. */
export function runningJobs(): number {
  return [...jobs.values()].filter(running).length
}
