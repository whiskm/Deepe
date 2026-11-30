/**
 * Адаптер «Погружение» → маскот: события задачи превращаются в вызовы плеера по таблице
 * «Анимации Дипи» (docs/pogruzhenie/TZ.md, раздел 4) и уходят тем же путём, что и состояния чата:
 * сообщением main → окно персонажа. Окна без маскота это сообщение не слушают.
 *
 *   immerse({ helpers, stage: 'prepare' })  — отправка в «Погружении»
 *   helperTalk(slot) / helperTalk(slot, { check: true }) — ответ участника, «Замечаний нет»
 *   helperFail(slot)                         — участник недоступен
 *   immerseStage(stage, { helpers })         — этапы review, think, consult, wait, answer
 *   immerseEnd('done' | 'fail' | 'stop')     — финал, ошибка, остановка
 */
import type { ImmerseEndKind, ImmerseOp, ImmerseStage } from '../shared/immersion'

type Sink = (op: ImmerseOp) => void

let sink: Sink = () => {}
let active = false
let stage: ImmerseStage | null = null
/** с последней позы этапа маскот показывал действие на ПК или разрешение */
let dirty = false
/** Журнал вызовов для проверки на заглушке (DEEPE_DEBUG_IMMERSE=1 печатает его в консоль). */
const journal: string[] = []

function send(op: ImmerseOp): void {
  const line = describe(op)
  journal.push(line)
  if (journal.length > 400) journal.splice(0, journal.length - 400)
  if (process.env['DEEPE_DEBUG_IMMERSE']) console.log('[immerse-mascot]', line)
  try {
    sink(op)
  } catch (err) {
    console.error('[immerse-mascot] send failed', err)
  }
}

function describe(op: ImmerseOp): string {
  switch (op.op) {
    case 'start':
      return `immerse({ helpers: ${op.helpers}, stage: '${op.stage}' })`
    case 'stage':
      return op.helpers ? `immerseStage('${op.stage}', { helpers: [${op.helpers.join(', ')}] })` : `immerseStage('${op.stage}')`
    case 'talk':
      return op.check ? `helperTalk(${op.slot}, { check: true })` : `helperTalk(${op.slot})`
    case 'fail':
      return `helperFail(${op.slot})`
    case 'end':
      return `immerseEnd('${op.kind}')`
  }
}

/** main подключает отправку в окна (broadcast). */
export function initImmerseMascot(send: Sink): void {
  sink = send
}

export function immerseActive(): boolean {
  return active
}

export function immerseJournal(): string[] {
  return [...journal]
}

export const immerseMascot = {
  /** Отправка в «Погружении»: киты подплывают. helpers — аналитики и проверяющие в снимке. */
  start(helpers: number): void {
    active = true
    dirty = false
    stage = 'prepare'
    send({ op: 'start', helpers: Math.max(1, helpers), stage: 'prepare' })
  },
  stage(next: ImmerseStage, helpers?: number[]): void {
    if (!active) return
    // повтор того же этапа не перезапускает позу (кроме консультации: там другой состав китов)
    if (next === stage && next !== 'consult' && !dirty) return
    dirty = false
    stage = next
    send(helpers && helpers.length > 0 ? { op: 'stage', stage: next, helpers } : { op: 'stage', stage: next })
  },
  /** Действие на ПК или запрос разрешения: маскот показывает существующие анимации, слой китов остаётся. */
  action(): void {
    if (active) dirty = true
  },
  /** После действия на ПК или карточки разрешения: снова поза этапа (один раз). */
  resume(): void {
    if (!active || !stage || !dirty) return
    dirty = false
    send({ op: 'stage', stage })
  },
  talk(slot: number, check = false): void {
    if (!active) return
    send(check ? { op: 'talk', slot, check: true } : { op: 'talk', slot })
  },
  fail(slot: number): void {
    if (!active) return
    send({ op: 'fail', slot })
  },
  end(kind: ImmerseEndKind): void {
    if (!active) return
    active = false
    stage = null
    send({ op: 'end', kind })
  }
}
