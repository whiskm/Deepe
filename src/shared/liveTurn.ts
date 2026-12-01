/**
 * Журнал текущей задачи: события чата с начала задачи (start) до её конца (done, error).
 *
 * Шаги задачи (ответ по мере набора, инструменты, карточки подтверждения, строка «Погружения») приходят в окна
 * событиями. Окно, открытое посреди задачи, получает историю до начала задачи и этот журнал, а потом живые события.
 * Так большое окно и маленький диалог строят ленту из одних и тех же событий и показывают одно и то же.
 *
 * Модуль без Electron: проверяется юнит-тестом.
 */

export interface LiveEvent {
  type: string
  payload: Record<string, unknown>
}

export interface LiveTurn {
  sessionId: string
  /** когда задача началась: сообщения истории позже этого момента окно получает из журнала */
  startedAt: number
  events: LiveEvent[]
}

/** События не о ленте чата: в журнал не попадают. */
const SKIP = new Set(['session', 'attachment', 'user'])
/** Больше событий журнал не держит: старые шаги к этому времени уже на диске. */
const MAX_EVENTS = 2000

/** Начать журнал задачи. */
export function openTurn(sessionId: string, startedAt: number, start: LiveEvent): LiveTurn {
  return { sessionId, startedAt, events: [start] }
}

/**
 * Добавить событие в журнал. Подряд идущие куски ответа склеиваются в один, строка «Погружения» хранится одна
 * (последняя): окну нужно её текущее состояние. Возвращает false, если событие не этой задачи.
 */
export function addToTurn(turn: LiveTurn, event: LiveEvent): boolean {
  if (SKIP.has(event.type)) return false
  const sid = typeof event.payload.sessionId === 'string' ? event.payload.sessionId : null
  if (sid !== null && sid !== turn.sessionId) return false
  const last = turn.events[turn.events.length - 1]
  if (event.type === 'delta' && last?.type === 'delta') {
    last.payload = { ...last.payload, text: `${String(last.payload.text ?? '')}${String(event.payload.text ?? '')}` }
    return true
  }
  // размышления только включают «думает…»: одного события хватает
  if (event.type === 'reasoning' && last?.type === 'reasoning') return true
  if (event.type === 'immersion') {
    const i = turn.events.findIndex((e) => e.type === 'immersion')
    if (i >= 0) turn.events.splice(i, 1)
  }
  turn.events.push({ type: event.type, payload: { ...event.payload } })
  if (turn.events.length > MAX_EVENTS) turn.events.splice(1, turn.events.length - MAX_EVENTS)
  return true
}

/** Задача закончилась этим событием. */
export function closesTurn(type: string): boolean {
  return type === 'done' || type === 'error'
}

/** История для окна посреди задачи: сообщения до начала задачи, остальное окно получит из журнала. */
export function beforeTurn<T extends { ts?: number }>(messages: readonly T[], turn: LiveTurn): T[] {
  return messages.filter((m) => (m.ts ?? 0) <= turn.startedAt)
}
