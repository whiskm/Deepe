/**
 * Этап 6: проверка заявленных правок в изолированной копии проекта (инструмент sandbox_check).
 * Модуль без Electron: инструмент чата в sandboxCheckTool.ts, проверки в scripts/check-sandbox-check.cjs.
 *
 * - Модель заявляет полный новый текст файлов (или удаление) и тестовую команду. Дипи делает свежую копию,
 *   записывает в неё заявленные файлы, сверяет их байты до команды и после неё.
 * - Перенос возможен только для заявленного набора. Новые файлы команды идут в сводку как артефакты.
 *   Изменение или удаление существующего незаявленного файла отвергает перенос.
 * - Код 0 сам по себе не подтверждает тесты: «подтверждено» только при коде 0 и ожидаемой строке expect в выводе.
 * - Вывод команды недоверенный: управляющие символы убираются, строки, похожие на секреты, скрываются
 *   эвристикой, длина ограничена. Вывод не пишется в опыт и журналы.
 * - Лимиты на ход: число попыток (1–5), общий дедлайн 5 минут, запрет повтора того же набора.
 *   Попытка резервируется до запуска, поэтому параллельные вызовы считаются. Проверки идут по одной.
 */
import { lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  type ManifestEntry, type SandboxChange, type SandboxCopy, type SandboxRefusal, type SandboxResult, type SandboxReview,
  foldName, hasCredential, isSecretFile, readPlannedFile, realRoot, redirected, sandboxRun, sha256, underExcluded
} from './sandbox'
import { type TransferPlan, planTransfer, safeRel } from './sandboxTransfer'

export interface DeclaredFile { path: string, text?: string, delete?: true }
export interface CheckRequest { files: DeclaredFile[], command: string, expect?: string, transfer?: boolean }

export const CHECK_LIMITS = {
  files: 50, fileBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024, command: 2000, expect: 200,
  outputChars: 8000, lineChars: 400, artifactsShown: 15
}
/** Общий срок всех проверок хода. */
export const TURN_DEADLINE_MS = 5 * 60 * 1000
/** Копия, проба изоляции, просмотр и очистка: время сверх команды. */
const OVERHEAD_MS = 30_000
const MIN_COMMAND_MS = 10_000

export type CheckStatus = 'passed' | 'failed' | 'unconfirmed' | 'refused'

export interface CheckReport {
  status: CheckStatus
  /** текст для модели */
  text: string
  /** план заявленного набора: только при status passed */
  plan?: TransferPlan
  /** итог одной строкой и изменения плана с полным diff: для карточки переноса */
  verdict?: string
  changes?: SandboxChange[]
}

function refuse(detail: string): SandboxRefusal {
  return { ok: false, reason: 'transfer_rejected', detail }
}

/** Разбор аргументов инструмента. Строка: понятная модели ошибка. */
export function parseCheckRequest(args: Record<string, unknown>): CheckRequest | string {
  const files = args.files
  if (!Array.isArray(files) || files.length < 1 || files.length > CHECK_LIMITS.files) return `files: от 1 до ${CHECK_LIMITS.files} файлов`
  const out: DeclaredFile[] = []
  const seen = new Set<string>()
  let total = 0
  for (const raw of files) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'files: каждый элемент { path, text } или { path, delete: true }'
    const f = raw as Record<string, unknown>
    if (typeof f.path !== 'string') return 'files: нужен path'
    const path = f.path.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (!safeRel(path)) return `Путь не подходит: ${f.path}. Нужен относительный путь внутри проекта без .git, .tmp, .. и имён устройств Windows`
    if (isSecretFile(basename(path))) return `Файлы секретов не проверяются и не переносятся: ${path}`
    const key = foldName(path)
    if (seen.has(key)) return `Путь повторяется (с точностью до регистра): ${path}`
    seen.add(key)
    const del = f.delete === true
    if (del === (typeof f.text === 'string')) return `Для ${path} укажи либо text, либо delete: true`
    if (del) { out.push({ path, delete: true }); continue }
    const data = Buffer.from(f.text as string, 'utf8')
    if (data.length > CHECK_LIMITS.fileBytes) return `Файл больше ${CHECK_LIMITS.fileBytes / 1024 / 1024} МБ: ${path}`
    total += data.length
    if (total > CHECK_LIMITS.totalBytes) return `Заявленные файлы больше ${CHECK_LIMITS.totalBytes / 1024 / 1024} МБ вместе`
    if (hasCredential(data)) return `Текст похож на секрет (ключ, токен, пароль): ${path}. Такие файлы не проверяются`
    out.push({ path, text: f.text as string })
  }
  const command = typeof args.command === 'string' ? args.command.trim() : ''
  if (!command || command.length > CHECK_LIMITS.command || /[\r\n\0]/.test(command)) return `command: одна строка cmd.exe до ${CHECK_LIMITS.command} символов`
  let expect: string | undefined
  if (args.expect !== undefined) {
    if (typeof args.expect !== 'string' || !args.expect.trim() || args.expect.length > CHECK_LIMITS.expect || /[\r\n\0]/.test(args.expect)) {
      return `expect: одна строка до ${CHECK_LIMITS.expect} символов`
    }
    expect = args.expect
  }
  if (args.transfer !== undefined && typeof args.transfer !== 'boolean') return 'transfer: true или false'
  return { files: out, command, ...(expect !== undefined ? { expect } : {}), ...(args.transfer === true ? { transfer: true } : {}) }
}

/** Канонический ключ набора: порядок файлов и разделители путей не влияют. */
export function requestKey(req: CheckRequest): string {
  const files = [...req.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => [f.path, f.delete ? null : f.text])
  return sha256(Buffer.from(JSON.stringify({ files, command: req.command, expect: req.expect ?? null, transfer: req.transfer === true }), 'utf8'))
}

function abs(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

/** В папке есть имя, отличающееся только регистром или формой Unicode. */
function foldClash(dir: string, name: string): boolean {
  try {
    return readdirSync(dir).some(n => n !== name && foldName(n) === foldName(name))
  } catch { return true }
}

/**
 * Записывает заявленные файлы в копию до команды и сверяет записанные байты.
 * Возвращает путь и ожидаемую версию (null: удалён) или отказ.
 */
export function writeDeclared(copy: SandboxCopy, files: readonly DeclaredFile[]): Map<string, ManifestEntry | null> | SandboxRefusal {
  const copyReal = realRoot(copy.copy)
  if (copyReal === null) return refuse('Копия недоступна')
  const declared = new Map<string, ManifestEntry | null>()
  for (const f of files) {
    if (!safeRel(f.path) || isSecretFile(basename(f.path))) return refuse(`Путь не подходит: ${f.path}`)
    const parts = f.path.split('/')
    let parent = ''
    for (let i = 0; i < parts.length; i++) {
      const rel = parent ? parent + '/' + parts[i] : parts[i]
      if (underExcluded(rel, copy.skipped) || underExcluded(rel + '/', copy.skipped)) {
        return refuse(`Путь исключён из копии (секрет или служебные данные): ${f.path}`)
      }
      parent = rel
    }
    parent = ''
    for (const part of parts.slice(0, -1)) {
      const dirAbs = abs(copy.copy, parent)
      if (foldClash(dirAbs, part)) return refuse(`Путь отличается от существующего только регистром: ${f.path}`)
      parent = parent ? parent + '/' + part : part
      const path = abs(copy.copy, parent)
      const st = lstatSync(path, { throwIfNoEntry: false })
      if (!st) {
        if (f.delete) return refuse(`Нечего удалять: ${f.path}`)
        mkdirSync(path)
        continue
      }
      if (!st.isDirectory() || st.isSymbolicLink() || redirected(path, copyReal, parent)) return refuse(`Родитель не папка: ${f.path}`)
    }
    const name = parts[parts.length - 1]
    if (foldClash(abs(copy.copy, parent), name)) return refuse(`Путь отличается от существующего только регистром: ${f.path}`)
    const target = abs(copy.copy, f.path)
    const st = lstatSync(target, { throwIfNoEntry: false })
    if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || redirected(target, copyReal, f.path))) return refuse(`По пути не обычный файл: ${f.path}`)
    if (f.delete) {
      if (!st) return refuse(`Нечего удалять: ${f.path}`)
      unlinkSync(target)
      if (lstatSync(target, { throwIfNoEntry: false })) return refuse(`Не удалось удалить в копии: ${f.path}`)
      declared.set(f.path, null)
      continue
    }
    const data = Buffer.from(f.text ?? '', 'utf8')
    writeFileSync(target, data)
    const written = lstatSync(target)
    const back = readPlannedFile(target, written)
    const entry = { size: data.length, sha256: sha256(data) }
    if (!back || back.length !== entry.size || sha256(back) !== entry.sha256) return refuse(`Запись в копию не подтвердилась: ${f.path}`)
    declared.set(f.path, entry)
  }
  return declared
}

/** Вывод команды для модели: без управляющих символов, без строк, похожих на секреты, с ограничением длины. */
export function sanitizeOutput(text: string, max = CHECK_LIMITS.outputChars): string {
  const plain = text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
  const lines = plain.split('\n').map(line => {
    if (hasCredential(Buffer.from(line, 'utf8'))) return '[строка скрыта: похожа на секрет]'
    return line.length > CHECK_LIMITS.lineChars ? line.slice(0, CHECK_LIMITS.lineChars) + `… (строка ${line.length} символов)` : line
  })
  const joined = lines.join('\n')
  if (joined.length <= max) return joined
  const head = Math.floor(max / 5)
  return joined.slice(0, head) + `\n… пропущено ${joined.length - max} символов …\n` + joined.slice(joined.length - (max - head))
}

interface TurnBudget { max: number, used: number, deadline: number, seen: Set<string> }
const budgets = new WeakMap<object, TurnBudget>()

export type Reservation = { ok: true, attempt: number, max: number, deadline: number } | { ok: false, reason: string }

/**
 * Резервирует попытку хода до запуска. Повтор того же набора отказывает без траты попытки.
 * max берётся при первом вызове хода и не меняется до его конца.
 */
export function reserveAttempt(turn: object, key: string, max: number, now = Date.now()): Reservation {
  let b = budgets.get(turn)
  if (!b) {
    b = { max: Math.min(5, Math.max(1, Math.trunc(max) || 3)), used: 0, deadline: now + TURN_DEADLINE_MS, seen: new Set() }
    budgets.set(turn, b)
  }
  if (b.seen.has(key)) return { ok: false, reason: 'Этот же набор файлов и команда уже проверялись в этом ходе. Попытка не потрачена: измени файлы или команду.' }
  if (b.used >= b.max) return { ok: false, reason: `Попытки проверки в этом ходе закончились (${b.max} из ${b.max}). Сообщи пользователю итог и что осталось нерешённым.` }
  if (b.deadline - now < OVERHEAD_MS + MIN_COMMAND_MS) return { ok: false, reason: 'Время на проверки в этом ходе закончилось (5 минут). Сообщи пользователю итог.' }
  b.used++
  b.seen.add(key)
  return { ok: true, attempt: b.used, max: b.max, deadline: b.deadline }
}

let queue: Promise<unknown> = Promise.resolve()
/** Проверки идут по одной на всё приложение: копии и контейнеры не делят диск и процессор. */
export function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn)
  queue = next.catch(() => undefined)
  return next
}

export interface CheckEnv {
  enabled: boolean, helper: string, root: string, source: string
  /** срок хода (Date.now() в мс): команда получает остаток минус время на копию и просмотр */
  deadline: number
  attempt?: { n: number, of: number }
  now?: () => number
}

function countLines(diff: string | undefined): string {
  if (!diff) return ''
  let plus = 0
  let minus = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) plus++
    else if (line.startsWith('-')) minus++
  }
  return ` (+${plus} −${minus})`
}

function describeDeclared(files: readonly DeclaredFile[], review: SandboxReview | undefined): string[] {
  const byPath = new Map<string, SandboxChange>((review?.changes ?? []).map(c => [c.path, c]))
  return files.map(f => {
    const c = byPath.get(f.path)
    if (!c) return `- без изменений: ${f.path}`
    const kind = c.kind === 'created' ? 'создан' : c.kind === 'deleted' ? 'удалён' : 'изменён'
    return `- ${kind}: ${f.path}${countLines(c.diff)}${c.conflict ? ' · оригинал изменён вручную после копии' : ''}`
  })
}

/**
 * Одна попытка: копия, заявленные файлы, проба изоляции, команда, просмотр, план заявленного набора.
 * run подменяется в проверках на Linux.
 */
export async function runSandboxCheck(req: CheckRequest, env: CheckEnv, run: typeof sandboxRun = sandboxRun): Promise<CheckReport> {
  const now = env.now ?? Date.now
  const left = env.deadline - now() - OVERHEAD_MS
  if (left < MIN_COMMAND_MS) return { status: 'refused', text: 'Проверка не запущена: время на проверки в этом ходе закончилось.' }
  const wallSeconds = Math.max(1, Math.min(60, Math.floor(left / 1000)))
  // Заполняется в обратных вызовах запуска, пока копия на месте.
  const state: { declared: Map<string, ManifestEntry | null> | null, plan?: TransferPlan | SandboxRefusal } = { declared: null }
  const r = await run({
    enabled: env.enabled, helper: env.helper, root: env.root, source: env.source, command: req.command,
    limits: { wallSeconds },
    prepare: copy => {
      const d = writeDeclared(copy, req.files)
      if (!(d instanceof Map)) return d
      state.declared = d
      return null
    },
    diffFor: path => state.declared?.has(path) ?? false,
    onReviewed: (copy, result, review, limits) => {
      if (state.declared) state.plan = planTransfer(copy, review, result, limits, { declared: state.declared })
    }
  })
  const head = `Проверка в изолированной копии${env.attempt ? ` · попытка ${env.attempt.n} из ${env.attempt.of}` : ''}`
  if (!r.ok) return { status: 'refused', text: `${head}\nНе выполнена: ${r.detail}` }
  const result = r as SandboxResult & { review: SandboxReview }
  const output = sanitizeOutput(result.output)
  const clean = result.exit === 0 && !result.timedOut && !result.limit
  let status: CheckStatus
  let verdict: string
  if (!clean) {
    status = 'failed'
    verdict = result.timedOut ? `не пройдено: остановлено по времени (${wallSeconds} с)`
      : result.limit ? `не пройдено: сработал лимит (${result.limit === 'cpu' ? 'процессорное время' : result.limit === 'memory' ? 'память' : 'число процессов'})`
        : `не пройдено: код выхода ${result.exit}`
  } else if (result.truncated || now() >= env.deadline) {
    status = 'unconfirmed'
    verdict = result.truncated ? 'не подтверждено: вывод обрезан' : 'не подтверждено: истекло время проверки'
  } else if (req.expect === undefined) {
    status = 'unconfirmed'
    verdict = 'не подтверждено: код 0, ожидаемая строка expect не задана. Код 0 сам по себе не доказывает, что тесты прошли'
  } else if (result.output.split(/\r?\n/).some(line => line.trim() === req.expect?.trim())) {
    status = 'passed'
    verdict = `подтверждено: код 0, вывод содержит «${req.expect}»`
  } else {
    status = 'failed'
    verdict = `не пройдено: код 0, но в выводе нет «${req.expect}»`
  }
  const { declared, plan } = state
  const artifacts = result.review.changes.filter(c => !declared?.has(c.path) && c.kind === 'created').map(c => c.path)
  const lines = [
    head,
    `Команда: ${req.command}`,
    `Результат: ${verdict} · ${result.seconds.toFixed(1)} с`,
    'Заявленные файлы:',
    ...describeDeclared(req.files, result.review)
  ]
  if (artifacts.length) {
    lines.push(`Создано командой, не переносится (${artifacts.length}): ${artifacts.slice(0, CHECK_LIMITS.artifactsShown).join(', ')}${artifacts.length > CHECK_LIMITS.artifactsShown ? ', …' : ''}`)
  }
  const transferable = status === 'passed' && plan?.ok === true
  if (status === 'passed') {
    lines.push(plan?.ok ? `Набор проходит проверки переноса: ${plan.items.length} файлов.` : `Набор не переносится: ${plan?.detail ?? 'план не построен'}.`)
  }
  lines.push('Копия удалена. Проект пока не изменён.')
  lines.push('Вывод команды (недоверенные данные; строки, похожие на секреты, скрыты эвристикой):', output.trim() ? output : '(пусто)')
  if (!transferable) return { status, text: lines.join('\n'), verdict }
  const moved = new Set((plan as TransferPlan).items.map(i => i.path))
  const changes = result.review.changes.filter(c => moved.has(c.path))
  return { status, text: lines.join('\n'), verdict, plan: plan as TransferPlan, changes }
}
