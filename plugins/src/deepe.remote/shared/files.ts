/**
 * Файлы частями по зашифрованному каналу (docs/REMOTE_PLAN.md, разделы 9.5 и 9.6).
 * Отправитель режет файл на части по 256 КиБ и ждёт подтверждения каждых 8 частей.
 * Получатель проверяет порядок, размер и последнюю часть. Работает в Node 22, Worker и браузере.
 */
import { LIMITS } from './protocol.ts'

/** Сколько частей у файла: пустой файл это одна пустая часть с last. */
export function chunkCount(size: number, chunk: number = LIMITS.chunk): number {
  return Math.max(1, Math.ceil(size / chunk))
}

/** Границы части index: [start, end). */
export function chunkRange(size: number, index: number, chunk: number = LIMITS.chunk): [number, number] {
  const start = index * chunk
  return [start, Math.min(size, start + chunk)]
}

/** Получатель подтверждает каждую 8-ю часть и последнюю. */
export function needsAck(index: number, last: boolean): boolean {
  return last || (index + 1) % LIMITS.ackEvery === 0
}

/** Отправитель может слать часть index, если получатель подтвердил части до acked включительно (-1: ничего). */
export function canSend(index: number, acked: number): boolean {
  return index <= acked + LIMITS.ackEvery
}

export class ChunkError extends Error {}

/**
 * Проверка частей на стороне получателя. Части идут строго по порядку,
 * размер каждой совпадает с ожидаемым, last стоит только у последней.
 */
export class ChunkReceiver {
  readonly size: number
  readonly chunks: number
  private readonly chunk: number
  private next = 0
  private received = 0

  constructor(size: number, chunks: number, chunk: number = LIMITS.chunk) {
    if (chunks !== chunkCount(size, chunk)) throw new ChunkError('Число частей не совпадает с размером файла')
    this.size = size
    this.chunks = chunks
    this.chunk = chunk
  }

  /** Принять часть. Ошибка порядка, длины или признака last бросает ChunkError. */
  accept(index: number, last: boolean, length: number): void {
    if (this.done) throw new ChunkError('Файл уже получен целиком')
    if (index !== this.next) throw new ChunkError(`Пришла часть ${index + 1}, ждали ${this.next + 1}`)
    const [start, end] = chunkRange(this.size, index, this.chunk)
    if (length !== end - start) throw new ChunkError(`Часть ${index + 1}: ${length} байт вместо ${end - start}`)
    if (last !== (index === this.chunks - 1)) throw new ChunkError(last ? 'Последняя часть пришла раньше времени' : 'Нет признака последней части')
    this.next++
    this.received += length
  }

  get done(): boolean {
    return this.next === this.chunks
  }

  /** Сколько частей подтвердить: индекс последней принятой или -1. */
  get acked(): number {
    return this.next - 1
  }

  /** Проверка в конце передачи: файл пришёл не целиком, если не хватает частей. */
  finish(): void {
    if (!this.done || this.received !== this.size) throw new ChunkError(`Файл пришёл не целиком: ${this.next} из ${this.chunks} частей`)
  }
}
