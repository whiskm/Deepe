/**
 * Этап 6: ограниченный построчный diff для просмотра изменений в копии песочницы.
 * Чистые функции без файловой системы. Проверяется scripts/check-sandbox.cjs.
 */

export interface DiffLimits {
  /** строк вывода на файл, включая заголовки */
  maxLines: number
  /** байт вывода на файл */
  maxBytes: number
  /** предел n*m для точного сравнения средней части; больше: средняя часть показывается как замена */
  maxCells: number
}

export const DEFAULT_DIFF_LIMITS: DiffLimits = { maxLines: 400, maxBytes: 64 * 1024, maxCells: 4_000_000 }

const CONTEXT = 3

/** Текст: валидный UTF-8 без нулевых байтов. Остальное считается двоичным. */
export function isText(data: Buffer): boolean {
  if (data.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data)
    return true
  } catch {
    return false
  }
}

function splitLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

type Op = { t: ' ' | '-' | '+', line: string, a: number, b: number }

/** Последовательность операций: общий префикс и суффикс, середина через LCS или как замена. */
function operations(a: string[], b: string[], maxCells: number): Op[] {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const ops: Op[] = []
  for (let i = 0; i < pre; i++) ops.push({ t: ' ', line: a[i], a: i, b: i })
  const am = a.slice(pre, a.length - suf)
  const bm = b.slice(pre, b.length - suf)
  const n = am.length
  const m = bm.length
  if (n * m > maxCells) {
    for (let i = 0; i < n; i++) ops.push({ t: '-', line: am[i], a: pre + i, b: pre })
    for (let j = 0; j < m; j++) ops.push({ t: '+', line: bm[j], a: pre + n, b: pre + j })
  } else {
    // lcs[i][j]: длина общей подпоследовательности am[i..] и bm[j..]
    const lcs: Uint32Array[] = []
    for (let i = 0; i <= n; i++) lcs.push(new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = am[i] === bm[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) { ops.push({ t: ' ', line: am[i], a: pre + i, b: pre + j }); i++; j++ }
      else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) { ops.push({ t: '-', line: am[i], a: pre + i, b: pre + j }); i++ }
      else { ops.push({ t: '+', line: bm[j], a: pre + i, b: pre + j }); j++ }
    }
  }
  for (let k = 0; k < suf; k++) {
    const ai = a.length - suf + k
    const bi = b.length - suf + k
    ops.push({ t: ' ', line: a[ai], a: ai, b: bi })
  }
  return ops
}

/**
 * Unified diff с тремя строками контекста. before или after равен null для созданного или удалённого файла.
 * Вывод обрезается по строкам и байтам, truncated сообщает об обрезке.
 */
export function unifiedDiff(path: string, before: string | null, after: string | null, limits: DiffLimits = DEFAULT_DIFF_LIMITS): { diff: string, truncated: boolean } {
  const a = splitLines(before ?? '')
  const b = splitLines(after ?? '')
  const ops = operations(a, b, limits.maxCells)
  const out = [before === null ? '--- /dev/null' : `--- a/${path}`, after === null ? '+++ /dev/null' : `+++ b/${path}`]
  let k = 0
  while (k < ops.length) {
    while (k < ops.length && ops[k].t === ' ') k++
    if (k >= ops.length) break
    const start = Math.max(0, k - CONTEXT)
    let end = k
    // расширяем блок, пока между изменениями не больше 2*CONTEXT общих строк
    while (end < ops.length) {
      if (ops[end].t !== ' ') { end++; continue }
      let run = end
      while (run < ops.length && ops[run].t === ' ') run++
      if (run >= ops.length || run - end > 2 * CONTEXT) { end = Math.min(run, end + CONTEXT); break }
      end = run
    }
    const hunk = ops.slice(start, end)
    const aLines = hunk.filter(o => o.t !== '+').length
    const bLines = hunk.filter(o => o.t !== '-').length
    const aStart = aLines ? hunk.find(o => o.t !== '+')!.a + 1 : hunk[0].a
    const bStart = bLines ? hunk.find(o => o.t !== '-')!.b + 1 : hunk[0].b
    out.push(`@@ -${aStart},${aLines} +${bStart},${bLines} @@`)
    for (const o of hunk) out.push(o.t + o.line)
    k = end
  }
  let bytes = 0
  let truncated = false
  const kept: string[] = []
  for (const line of out) {
    const size = Buffer.byteLength(line, 'utf8') + 1
    if (kept.length >= limits.maxLines || bytes + size > limits.maxBytes) { truncated = true; break }
    kept.push(line)
    bytes += size
  }
  return { diff: kept.join('\n') + (kept.length ? '\n' : ''), truncated }
}
