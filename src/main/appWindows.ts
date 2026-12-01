import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

/**
 * Окна других программ: список и закрытие (инструменты window_list и window_close).
 *
 * Список и закрытие идут через PowerShell (Get-Process, CloseMainWindow): это то же сообщение WM_CLOSE,
 * что и кнопка ✕, поэтому программа сама спросит про несохранённые данные. Новых зависимостей не нужно.
 *
 * «Открыла сама»: Дипи запоминает время своих действий (команды, клики, клавиши). Программа, которая
 * запустилась не раньше чем за 2 с до такого действия и не позже чем через OPENED_WINDOW_MS после него, считается
 * открытой ею: её Дипи закрывает без вопроса при «Подтверждения → Только для опасных действий».
 */

const IS_WIN = process.platform === 'win32'
/** Сколько ждать окно программы после действия Дипи. */
const OPENED_WINDOW_MS = 20_000
const MAX_ACTIONS = 200

export interface AppWindow {
  /** id процесса: им Дипи называет окно в window_close */
  id: number
  program: string
  title: string
  /** время запуска программы, мс; null — Windows не дала его узнать */
  started: number | null
}

const actions: number[] = []
/** последний список окон: по нему решается, спрашивать ли перед window_close (проверка синхронная) */
let lastList: AppWindow[] = []

/** Дипи что-то сделала на компьютере (команда, клик, клавиши): после этого могут появиться её окна. */
export function noteDeepeAction(at = Date.now()): void {
  actions.push(at)
  if (actions.length > MAX_ACTIONS) actions.splice(0, actions.length - MAX_ACTIONS)
}

/** Программу открыла Дипи: она запустилась рядом с её действием. Модуль без Electron, проверяется юнит-тестом. */
export function openedByDeepe(started: number | null, times: readonly number[] = actions): boolean {
  if (started === null) return false
  return times.some((t) => started >= t - 2000 && started <= t + OPENED_WINDOW_MS)
}

const LIST_SCRIPT =
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' +
  "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { " +
  '$s = $null; try { $s = $_.StartTime.ToUniversalTime().ToString("o") } catch {}; ' +
  '[pscustomobject]@{ id = $_.Id; program = $_.ProcessName; title = $_.MainWindowTitle; started = $s } ' +
  '} | ConvertTo-Json -Compress'

async function powershell(script: string, timeoutMs = 15_000): Promise<string> {
  const { stdout } = await promisify(execFile)(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }
  )
  return stdout.trim()
}

function asWindow(raw: unknown): AppWindow | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = Number(r.id)
  const title = typeof r.title === 'string' ? r.title : ''
  if (!Number.isInteger(id) || !title) return null
  const started = typeof r.started === 'string' ? Date.parse(r.started) : NaN
  return { id, program: typeof r.program === 'string' ? r.program : '?', title, started: Number.isFinite(started) ? started : null }
}

/** Окна других программ (главные окна процессов с заголовком), без окон самой Дипи. */
export async function listAppWindows(): Promise<AppWindow[]> {
  if (!IS_WIN) throw new Error('Список окон других программ есть только в Windows.')
  const out = await powershell(LIST_SCRIPT)
  if (!out) return []
  const parsed: unknown = JSON.parse(out)
  const list = Array.isArray(parsed) ? parsed : [parsed]
  lastList = list.map(asWindow).filter((w): w is AppWindow => w !== null && w.id !== process.pid)
  return lastList
}

/** Окно из последнего списка по аргументам window_close; null — не найдено или неоднозначно. */
export function knownWindow(args: Record<string, unknown>): AppWindow | null {
  const id = Number.isInteger(Number(args.id)) && args.id !== undefined ? Number(args.id) : null
  const picked = pickWindow(lastList, id, String(args.title ?? ''))
  return typeof picked === 'string' ? null : picked
}

/** Найти окно по id процесса или по части заголовка. Несколько совпадений по заголовку — ошибка со списком. */
export function pickWindow(list: AppWindow[], id: number | null, title: string): AppWindow | string {
  if (id !== null) return list.find((w) => w.id === id) ?? `Нет окна с id ${id}. Посмотри window_list.`
  const needle = title.trim().toLowerCase()
  if (!needle) return 'Укажи id из window_list или часть заголовка (title).'
  const found = list.filter((w) => w.title.toLowerCase().includes(needle))
  if (found.length === 1) return found[0]
  if (found.length === 0) return `Нет окна, в заголовке которого есть «${title}». Посмотри window_list.`
  return `Под «${title}» подходят ${found.length} окна: ${found.map((w) => `${w.id} «${w.title}»`).join('; ')}. Укажи id.`
}

/** Закрыть окно программы как кнопкой ✕. Возвращает ответ для модели. */
export async function closeAppWindow(w: AppWindow): Promise<string> {
  if (!IS_WIN) return 'Закрывать окна других программ можно только в Windows.'
  const script =
    `$p = Get-Process -Id ${w.id} -ErrorAction SilentlyContinue; ` +
    "if (-not $p) { 'gone' } elseif ($p.CloseMainWindow()) { " +
    "if ($p.WaitForExit(2500)) { 'closed' } else { $p.Refresh(); if ($p.MainWindowTitle) { 'asks:' + $p.MainWindowTitle } else { 'closing' } } " +
    "} else { 'refused' }"
  const out = await powershell(`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${script}`)
  if (out === 'gone' || out === 'closed') return `Окно «${w.title}» (${w.program}) закрыто.`
  if (out === 'closing') return `Окно «${w.title}» закрылось, программа ${w.program} ещё завершается.`
  if (out.startsWith('asks:')) {
    return `Окно «${w.title}» не закрылось: программа ${w.program} показывает «${out.slice(5)}». Скорее всего, она спрашивает про несохранённые данные: сделай снимок экрана и реши сама или спроси пользователя.`
  }
  return `Программа ${w.program} не приняла команду закрыть окно «${w.title}».`
}
