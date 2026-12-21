/**
 * Этап 6: подтверждение переноса проверенного набора в проект. Модуль без Electron: окна и проекты
 * приходят зависимостями (sandboxCheckTool.ts), проверки в scripts/check-sandbox-gate.cjs.
 *
 * - Карточка уходит одному окну ПК: тому, из которого отправлено сообщение хода. Телефону и другим окнам
 *   она не показывается, их ответы не принимаются.
 * - Ответ принимается только явным нажатием в этом окне по каналу sandbox:transferAnswer, с planId и полным
 *   digest плана. Тестовое автоподтверждение карточек чата сюда не доходит.
 * - План одноразовый. Отмена хода, закрытие окна, смена папки проекта, таймаут и неверный digest аннулируют его.
 */
import type { ManifestEntry, SandboxChange } from './sandbox'
import { applyTransfer, type TransferPlan } from './sandboxTransfer'

export type GateOutcome = 'approved' | 'declined' | 'timeout' | 'aborted' | 'closed' | 'project_changed' | 'mismatch' | 'unavailable'

export interface TransferCardFile { path: string, kind: 'created' | 'modified' | 'deleted', diff: string, before?: ManifestEntry, after?: ManifestEntry }

export interface TransferCard {
  planId: string
  digest: string
  sessionId: string
  command: string
  verdict: string
  files: TransferCardFile[]
  artifacts: string[]
}

export interface GateBinding { windowId: number | null, sessionId: string, source: string }

export interface GateDeps {
  /** отправить событие одному окну; false: окна уже нет */
  send(windowId: number, channel: string, payload: unknown): boolean
  /** подписка на закрытие окна; возвращает отписку */
  onWindowClosed(windowId: number, fn: () => void): () => void
  projectDir(sessionId: string): string | null
  timeoutMs: number
}

interface Pending { card: TransferCard, binding: GateBinding & { windowId: number }, settle: (outcome: GateOutcome) => void }

const pending = new Map<string, Pending>()
let deps: GateDeps | null = null

export function setGateDeps(d: GateDeps | null): void {
  deps = d
}

/** Показать карточку и дождаться решения. Решение одно: повторные ответы игнорируются. */
export function requestTransfer(card: TransferCard, binding: GateBinding, signal: AbortSignal): Promise<GateOutcome> {
  const d = deps
  if (!d || binding.windowId === null || pending.has(card.planId)) return Promise.resolve('unavailable')
  const windowId = binding.windowId
  return new Promise(resolve => {
    let done = false
    let unsubscribe = (): void => {}
    const settle = (outcome: GateOutcome): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
      pending.delete(card.planId)
      d.send(windowId, 'sandbox:transferResolved', { planId: card.planId, sessionId: card.sessionId, outcome })
      resolve(outcome)
    }
    const timer = setTimeout(() => settle('timeout'), d.timeoutMs)
    const onAbort = (): void => settle('aborted')
    signal.addEventListener('abort', onAbort, { once: true })
    pending.set(card.planId, { card, binding: { ...binding, windowId }, settle })
    unsubscribe = d.onWindowClosed(windowId, () => settle('closed'))
    if (signal.aborted) { settle('aborted'); return }
    if (!d.send(windowId, 'sandbox:transfer', card)) settle('closed')
  })
}

/**
 * Ответ окна. phone: вызов пришёл с телефона. Чужое окно и неизвестный план игнорируются (false).
 * Неверный digest и сменённая папка проекта аннулируют план.
 */
export function answerTransfer(from: { windowId: number | null, phone: boolean }, planId: unknown, digest: unknown, approved: unknown): boolean {
  const p = typeof planId === 'string' ? pending.get(planId) : undefined
  if (!p || from.phone || from.windowId === null || from.windowId !== p.binding.windowId) return false
  if (approved !== true) { p.settle('declined'); return true }
  if (typeof digest !== 'string' || digest !== p.card.digest) { p.settle('mismatch'); return true }
  if (deps?.projectDir(p.binding.sessionId) !== p.binding.source) { p.settle('project_changed'); return true }
  p.settle('approved')
  return true
}

/** Папка проекта чата сменилась или чат удалён: ожидающие планы этого чата аннулируются. */
export function annulSession(sessionId: string, outcome: GateOutcome = 'project_changed'): void {
  for (const p of [...pending.values()]) if (p.binding.sessionId === sessionId) p.settle(outcome)
}

/** Ожидающие карточки (для окна, открытого заново, и проверок). */
export function pendingCards(windowId?: number): TransferCard[] {
  return [...pending.values()].filter(p => windowId === undefined || p.binding.windowId === windowId).map(p => p.card)
}

const applied = new WeakMap<object, Array<{ id: string, files: number }>>()

/** Перенос выполнен в этом ходе: строка «Откатить перенос» под итоговым ответом. */
export function noteApplied(turn: object, id: string, files: number): void {
  const list = applied.get(turn) ?? []
  list.push({ id, files })
  applied.set(turn, list)
}

export function appliedInTurn(turn: object): Array<{ id: string, files: number }> | undefined {
  const list = applied.get(turn)
  return list?.length ? list.map(x => ({ ...x })) : undefined
}

/** Окно, из которого отправлено сообщение, ждёт начала хода. */
let sendingWindow: number | null = null
export function noteSendingWindow(id: number | null): void {
  sendingWindow = id
}
export function takeSendingWindow(): number | null {
  const id = sendingWindow
  sendingWindow = null
  return id
}

export const OUTCOME_TEXT: Record<GateOutcome, string> = {
  approved: 'Пользователь подтвердил перенос.',
  declined: 'Пользователь отказался от переноса. Проект не изменён.',
  timeout: 'Пользователь не ответил на карточку переноса вовремя. Проект не изменён.',
  aborted: 'Ход остановлен. Перенос отменён, проект не изменён.',
  closed: 'Окно чата закрыто. Перенос отменён, проект не изменён.',
  project_changed: 'Папка проекта сменилась. Перенос отменён, проект не изменён.',
  mismatch: 'Подтверждение не совпало с планом. Перенос отменён, проект не изменён.',
  unavailable: 'Карточку переноса показать некуда: подтверждение только в окне чата на ПК, из которого отправлено сообщение. Проект не изменён.'
}

/**
 * Перенос проверенного набора: карточка, явное подтверждение, запись с журналом.
 * Карточка показывается, только если каждый изменённый или созданный файл виден полным diff: пользователь
 * подтверждает то, что видит. Удаление показывается путём и размером.
 */
export async function offerTransfer(
  report: { plan?: TransferPlan, changes?: SandboxChange[], verdict?: string },
  command: string,
  binding: GateBinding,
  signal: AbortSignal,
  opts: { journalRoot: string, turn: object, apply?: typeof applyTransfer }
): Promise<string> {
  const { plan, changes } = report
  if (!plan || !changes) return 'Перенос недоступен: проверка не подтвердила набор. Проект не изменён.'
  if (plan.source !== binding.source) return OUTCOME_TEXT.project_changed
  const byPath = new Map(changes.map(c => [c.path, c]))
  const files: TransferCardFile[] = []
  for (const item of plan.items) {
    const c = byPath.get(item.path)
    if (!c || c.withheld) return `Перенос недоступен: изменение ${item.path} не показано полностью. Проект не изменён.`
    if (item.kind !== 'deleted' && (c.binary || c.diffTruncated || !c.diff)) {
      return `Перенос недоступен: diff ${item.path} слишком большой для карточки подтверждения. Раздели набор. Проект не изменён.`
    }
    files.push({ path: item.path, kind: item.kind, diff: c.diff ?? '', ...(item.before ? { before: item.before } : {}), ...(item.after ? { after: item.after } : {}) })
  }
  const card: TransferCard = {
    planId: plan.id, digest: plan.digest, sessionId: binding.sessionId, command,
    verdict: report.verdict ?? '', files, artifacts: [...plan.artifacts]
  }
  const outcome = await requestTransfer(card, binding, signal)
  if (outcome !== 'approved') return OUTCOME_TEXT[outcome]
  if (signal.aborted) return OUTCOME_TEXT.aborted
  if (deps?.projectDir(binding.sessionId) !== plan.source) return OUTCOME_TEXT.project_changed
  const r = (opts.apply ?? applyTransfer)(plan, { digest: plan.digest }, { journalRoot: opts.journalRoot })
  if (r.ok) {
    noteApplied(opts.turn, r.id, r.applied)
    return `Перенесено в проект: ${r.applied} файлов (${plan.items.map(i => i.path).join(', ')}). Пользователь может откатить перенос кнопкой под ответом.`
  }
  const rb = r.rollback
  const tail = !rb ? ' Проект не изменён.'
    : rb.ok ? (rb.kept.length ? ` Откат частичный, оставлены как есть: ${rb.kept.join(', ')}.` : ' Записанное откатано.')
      : ` Откат не завершён: ${rb.detail}. Он повторится при следующем запуске.`
  return `Перенос не выполнен: ${r.detail}.${tail}`
}
