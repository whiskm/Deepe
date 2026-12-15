/**
 * Одновременные чтения: несколько вызовов чтения подряд в одном ответе модели идут одновременно.
 *
 * DeepSeek просит несколько инструментов одним ответом (три страницы, файл и поиск по папке). По очереди
 * Дипи ждёт сумму времени всех чтений, одновременно ждёт самое долгое. Ответы ложатся в историю в порядке вызовов.
 */
import { callSignature, sameCall, type CallSignature } from './loops'

/**
 * Инструменты, которые только читают файлы или сеть и ничего не меняют.
 * get_time отвечает мгновенно; снимки, текст экрана и окна смотрят на экран и идут после действий;
 * инструменты плагинов могут менять систему. Они остаются по очереди.
 */
export const PARALLEL_READS: ReadonlySet<string> = new Set(['read_file', 'list_dir', 'file_search', 'web_search', 'web_fetch'])

/** Сколько чтений идёт одновременно: file_search берёт поток на вызов, больше 4 только нагружает диск и сеть. */
export const PARALLEL_LIMIT = 4

export interface BatchCall {
  function: { name: string; arguments: string }
}

/**
 * Сколько вызовов подряд с позиции start выполняются одновременно (0 или 1: обычный порядок).
 * asks: вызов спросит разрешение. Карточки показываются по одной, такое чтение идёт по очереди.
 * isRead: только ли читает инструмент (свои чтения и инструменты MCP с пометкой «только чтение»).
 * Повтор того же вызова тоже идёт по очереди: защита от циклов должна увидеть первый ответ до второго вызова.
 */
export function readBatchSize(
  calls: readonly BatchCall[],
  start: number,
  asks: (call: BatchCall) => boolean,
  isRead: (name: string) => boolean = (name) => PARALLEL_READS.has(name)
): number {
  const seen: CallSignature[] = []
  let end = start
  while (end < calls.length) {
    const call = calls[end]
    const name = call.function.name
    if (!isRead(name) || asks(call)) break
    const signature = callSignature(name, call.function.arguments)
    if (seen.some((s) => sameCall(s, signature))) break
    seen.push(signature)
    end += 1
  }
  return end - start
}

/** work для каждого элемента, не больше limit одновременно; результаты в порядке items. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  return results
}
