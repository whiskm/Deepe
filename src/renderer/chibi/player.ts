/**
 * Команды плеера персонажа, которыми пользуется окно персонажа (main.ts).
 *
 * Их выполняют два плеера: моделька Дипи (public/mascot/deepe-mascot.js, WebGL) и сфера
 * (orb.ts, Canvas 2D, облик «Сфера» в Настройки → Персонаж). Окно персонажа не знает, какой
 * плеер работает: клики, файлы на модельку, прогулки и «Погружение» идут одним кодом.
 */

/** Описание состояния плеера: фоновое (loop) или реакция на dur мс. */
export interface MascotStateDef {
  loop?: boolean
  dur?: number
  /** ходьба в эту сторону */
  walk2?: 'left' | 'right'
  run?: boolean
  /** после реакции, если фоном покой или сон */
  next?: string
}

export interface MascotPlayer {
  ready: Promise<unknown>
  play(name: string): void
  effect(name: string): void
  blink(): void
  lookAt(x: number | null, y?: number): void
  dragStart(): void
  dragMove(dx: number): void
  dragEnd(): void
  face(dir: number): void
  /** «тык»: первые вздрагивает, частые: злится (angry). Возвращает сыгранную реакцию */
  poke(): string
  /** «Погружение»: помощники, пузырьки, позы этапов */
  immerse(o: { helpers: number; stage?: string }): void
  immerseStage(stage: string, o?: { helpers?: number[] }): void
  helperTalk(slot: number, o?: { ms?: number; check?: boolean }): void
  helperFail(slot: number): void
  immerseEnd(kind: string): void
  readonly immersed: boolean
  /** поза текущего этапа «Погружения»; null, если режим не идёт */
  readonly stagePose: string | null
  /** скорость ходьбы в CSS px/с со знаком; 0, если стоит или разворачивается */
  walkVelocity(): number
  /** сколько CSS px она ещё пройдёт, если начать тормозить сейчас (0, если не идёт) */
  brakeDistance(): number
  /** длина шага в CSS px: встать можно только через шаг */
  stepLength(): number
  /** остановить ходьбу сразу, без доигрывания шага */
  stopWalk(): void
  /** множитель скорости шага */
  walkRate: number
  rig?: { walk?: Record<string, unknown> }
  /** увеличение персонажа от земли (1 это обычный размер); плеер подводит к нему плавно */
  zoom: number
  pause(): void
  resume(): void
  destroy(): void
  // внутреннее состояние плеера: нужно, чтобы фоновые режимы не обрывали реакции
  state: string
  persist: string
  stateDef?: MascotStateDef
  speed: number
  /** предел кадров в секунду, 0: частота экрана */
  maxFps: number
  /** предел кадров во сне */
  sleepFps: number
  o: Record<string, unknown>
}

export interface MascotPlayerClass {
  new (el: HTMLElement, options: Record<string, unknown>): MascotPlayer
  STATES?: Record<string, MascotStateDef>
}
