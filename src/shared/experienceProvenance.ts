import { hasUntrustedExperienceSources } from './experienceLearn'

/**
 * Происхождение текста, который модель видела в ходе. Нужен, чтобы фоновое обучение
 * не записало в опыт инструкцию со страницы или из файла, даже пересказанную.
 *
 * Метка пересказа у ответа ассистента:
 * - 2: в запросе был сам внешний текст (вывод чтения, вложение);
 * - 1: в запросе был ответ с меткой или сводка из внешнего текста;
 * - 0: ни того, ни другого.
 * Метка передаётся дальше без ослабления. Модель может пересказывать текст из ответа в ответ,
 * и число пересказов не доказывает, что текст исчез (проверка Codex на #84). Поэтому в чате,
 * где был внешний текст, обучение закрыто, пока ответы с меткой уходят в запрос.
 * Допуск возвращается только на изолированном контексте: новый чат без переноса через память.
 */
export type Taint = 0 | 1 | 2

/** Источник для фильтра обучения: ответ, написанный по внешнему тексту, в запросе хода. */
export const RETOLD_SOURCE = 'пересказ внешнего текста'
/**
 * Источник для фильтра обучения: в запросе факт памяти, записанный по внешнему тексту.
 * Границы защиты:
 * - факты, записанные до появления меток (memory-origin.json), считаются чистыми;
 * - поэтому нули версии 2, записанные при такой памяти, тоже остаются нулями: версию не поднимаем,
 *   пересчёт дал бы тот же ответ для фактов без меток;
 * - факт, который пользователь переписал в настройках, считается его словами;
 * - ответ memory forget с помеченным фактом помечается: забытые помеченные факты помнятся
 *   до перезапуска приложения, ответ получает метку в момент вызова и хранит её в истории;
 * - файл меток не читается: все факты считаются помеченными, новый помеченный факт не сохраняется;
 * - в «Погружении» метка памяти фиксируется при сборке каждого запроса ведущей и держится до конца задачи.
 */
export const MEMORY_SOURCE = 'память из внешнего текста'
/** Источник для фильтра обучения: сводка ранней части чата построена из внешнего текста. */
export const SUMMARY_SOURCE = 'сводка с внешним текстом'

/**
 * Версия расчёта метки. #84 записывал 0 у пересказов (метка ослабевала по шагам),
 * поэтому нулю без текущей версии не доверяем.
 */
export const PROVENANCE_VERSION = 2

export interface ProvenanceMessage {
  role: string
  notice?: boolean
  taint?: Taint
  taintVersion?: number
  immersion?: { kind: string }
}

type SourcesOf<M> = (messages: M[]) => string[]

/**
 * Метки всех сообщений за один проход. Новые ответы хранят метку и версию расчёта.
 * Ненулевой метке доверяем всегда: она может только завысить осторожность.
 * Для ответов без метки или с нулём старой версии оценка с запасом:
 * 2, если внешний текст был в его ходе или это ответ «Погружения» (цепочка шагов не хранится в истории);
 * 1, если раньше в чате был внешний текст или ответ с меткой; иначе 0. У остальных сообщений 0.
 */
export function answerTaints<M extends ProvenanceMessage>(all: M[], sourcesOf: SourcesOf<M>): Taint[] {
  const out: Taint[] = []
  let before = false
  let inTurn = false
  for (const m of all) {
    if (m.role === 'user' && !m.notice) {
      before ||= inTurn
      inTurn = false
    }
    const own = hasUntrustedExperienceSources(sourcesOf([m]))
    let t: Taint = 0
    if (m.role === 'assistant' && !m.notice) {
      if (m.taint === 1 || m.taint === 2) t = m.taint
      else if (m.taint === 0 && m.taintVersion === PROVENANCE_VERSION) t = 0
      else t = m.immersion || inTurn || own ? 2 : before ? 1 : 0
    }
    inTurn ||= own || t > 0
    out.push(t)
  }
  return out
}

export interface ContextProvenance {
  /** Источники для фильтра обучения, включая пересказ и сводку. */
  sources: string[]
  /** Метка ответа, который модель напишет по этому запросу. */
  taint: Taint
}

/**
 * Происхождение запроса к модели.
 * start: первое сообщение истории, попавшее в запрос в любом виде (полностью, сжато или в хронике).
 * also: отдельные сообщения вне окна, которые тоже уходят в запрос (например, первое сообщение чата).
 * summaryUpTo: граница сводки ранней части чата, если сводка в запросе. Сводка накопительная:
 * её метка не снимается, пока сводка уходит в запрос.
 */
export function contextProvenance<M extends ProvenanceMessage>(
  all: M[],
  start: number,
  sourcesOf: SourcesOf<M>,
  options: { also?: number[]; summaryUpTo?: number } = {}
): ContextProvenance {
  const from = Math.max(0, Math.min(start, all.length))
  const picked = new Set<number>()
  for (let i = from; i < all.length; i++) picked.add(i)
  for (const i of options.also ?? []) if (i >= 0 && i < all.length) picked.add(i)
  const indexes = [...picked].sort((a, b) => a - b).filter(i => !all[i].notice)

  const taints = answerTaints(all, sourcesOf)
  const direct = sourcesOf(indexes.map(i => all[i]))
  let retold: Taint = 0
  for (const i of indexes) if (taints[i] > retold) retold = taints[i]

  const upTo = Math.min(Math.max(0, Number(options.summaryUpTo) || 0), all.length)
  const summary = upTo > 0 &&
    (hasUntrustedExperienceSources(sourcesOf(all.slice(0, upTo))) || taints.slice(0, upTo).some(t => t > 0))

  const sources = [...direct]
  if (retold > 0) sources.push(RETOLD_SOURCE)
  if (summary) sources.push(SUMMARY_SOURCE)
  const taint: Taint = hasUntrustedExperienceSources(direct) ? 2 : retold > 0 || summary ? 1 : 0
  return { sources, taint }
}
