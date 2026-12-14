/**
 * Графики в ответах Дипи: блок ```chart с JSON внутри markdown (mdToHtml в ./ui.ts).
 *
 * Формат, который знает модель (подсказка в systemPrompt, src/main/chat.ts):
 *   {"type":"bar|line|parts","title":"…","unit":"…","labels":[…],"series":[{"name":"…","values":[…]}]}
 * Нестрогие варианты тоже читаются: "pie" и "donut" как parts, "data" объектом {подпись: число},
 * "values" без series, числа строками. Неверный JSON остаётся блоком кода.
 *
 * Разметка строится строкой и без DOM (проверяется в node, scripts/check-chat.cjs). Подписи и числа
 * в HTML, линии в SVG без масштабирования толщины: текст одного размера в узком и широком окне.
 * Цвета серий: --series-1…8 в chat.css, порядок проверен на дальтонизм для обеих тем.
 * Под каждым графиком таблица с теми же числами: цвет не единственный способ прочитать данные.
 */

export type ChartKind = 'bar' | 'line' | 'parts'

export interface ChartSeries {
  name: string
  values: Array<number | null>
}

export interface ChartSpec {
  type: ChartKind
  title: string
  unit: string
  labels: string[]
  series: ChartSeries[]
}

/** Больше восьми цветов не различить: лишние серии не рисуются, доли сверх восьми идут в «Другое». */
const MAX_SERIES = 8
const MAX_POINTS = 120
const MAX_BARS = 40
/** Столбцы с подписями длиннее этого (или больше 12 столбцов) рисуются строками: подписи не налезают. */
const LONG_LABEL = 9

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max)
}

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[\s  ]/g, '').replace(',', '.').replace(/[^\d.eE+-]/g, '')
  if (!cleaned) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

function kindOf(value: unknown): ChartKind {
  const t = String(value ?? 'bar').toLowerCase()
  if (/^(line|lines|area|trend|spline)/.test(t)) return 'line'
  if (/^(pie|donut|doughnut|parts?|share|shares|segment)/.test(t)) return 'parts'
  return 'bar'
}

/** JSON блока ```chart в описание графика. null: данных нет или формат не понять. */
export function parseChart(source: string): ChartSpec | null {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const type = kindOf(o.type ?? o.kind ?? o.chart)
  const title = text(o.title, 120)
  const unit = text(o.unit, 12)

  let labels: string[] = []
  let series: ChartSeries[] = []
  const labelSource = o.labels ?? o.x ?? o.categories
  if (Array.isArray(labelSource)) labels = labelSource.map((l) => text(l, 60))

  const data = o.data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    // {"Пн": 3, "Вт": 5}
    const entries = Object.entries(data as Record<string, unknown>)
    labels = entries.map(([k]) => text(k, 60))
    series = [{ name: title, values: entries.map(([, v]) => num(v)) }]
  } else if (Array.isArray(o.series)) {
    series = o.series
      .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object' && !Array.isArray(s))
      .map((s, i) => {
        const values = Array.isArray(s.values) ? s.values : Array.isArray(s.data) ? s.data : []
        return { name: text(s.name ?? s.label, 60) || `Ряд ${i + 1}`, values: values.map(num) }
      })
  } else {
    const values = Array.isArray(o.values) ? o.values : Array.isArray(data) ? data : null
    if (values) series = [{ name: title, values: values.map(num) }]
  }

  series = series.filter((s) => s.values.some((v) => v !== null)).slice(0, MAX_SERIES)
  if (series.length === 0) return null
  const longest = Math.max(...series.map((s) => s.values.length))
  if (labels.length === 0) labels = Array.from({ length: longest }, (_v, i) => String(i + 1))
  const cap = type === 'line' ? MAX_POINTS : MAX_BARS
  const n = Math.min(labels.length, cap)
  labels = labels.slice(0, n).map((l, i) => l || String(i + 1))
  series = series.map((s) => ({ name: s.name, values: Array.from({ length: n }, (_v, i) => s.values[i] ?? null) }))

  if (type === 'parts') {
    // доли одного целого: одна серия, без отрицательных, восемь частей и «Другое»
    const values = series[0].values.map((v) => (v !== null && v > 0 ? v : 0))
    let parts = labels.map((label, i) => ({ label, value: values[i] })).filter((p) => p.value > 0)
    if (parts.length === 0) return null
    if (parts.length > MAX_SERIES) {
      const sorted = [...parts].sort((a, b) => b.value - a.value)
      const keep = new Set(sorted.slice(0, MAX_SERIES - 1))
      const rest = parts.filter((p) => !keep.has(p)).reduce((sum, p) => sum + p.value, 0)
      parts = [...parts.filter((p) => keep.has(p)), { label: 'Другое', value: rest }]
    }
    return { type, title, unit, labels: parts.map((p) => p.label), series: [{ name: series[0].name, values: parts.map((p) => p.value) }] }
  }
  return { type, title, unit, labels, series }
}

/* ----------------------------- числа ----------------------------- */

/**
 * Число полностью, как пишут по-русски: 12 345,5. Данные модели не округляются до целых: до двух знаков
 * после запятой, а меньше единицы три значащие цифры (цена запроса 0,00015 не превращается в 0).
 */
export function formatValue(v: number, unit = ''): string {
  const a = Math.abs(v)
  const opts: Intl.NumberFormatOptions = a > 0 && a < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }
  const s = new Intl.NumberFormat('ru-RU', opts).format(v)
  if (!unit) return s
  return unit === '%' ? `${s}%` : `${s} ${unit}`
}

/** Подпись оси: от 10 000 коротко (10 тыс., 1,5 млн), одна запись на всю ось. */
function formatTick(v: number, compact: boolean): string {
  if (!compact) return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(v)
  const a = Math.abs(v)
  const [d, word] = a >= 1e9 ? [1e9, 'млрд'] : a >= 1e6 ? [1e6, 'млн'] : a >= 1e3 ? [1e3, 'тыс.'] : [1, '']
  const s = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(v / d)
  return word ? `${s} ${word}` : s
}

function niceStep(range: number, count: number): number {
  const raw = range / count
  if (!(raw > 0)) return 1
  const p = 10 ** Math.floor(Math.log10(raw))
  const m = raw / p
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p
}

interface Scale {
  lo: number
  hi: number
  ticks: number[]
  compact: boolean
  /** положение значения по высоте, от 0 до 100 % */
  at: (v: number) => number
}

/** Ось с круглыми делениями. Столбцы всегда от нуля; линия от нуля, если данные не сжаты у вершины. */
function scaleFor(values: number[], fromZero: boolean): Scale {
  let min = Math.min(...values)
  let max = Math.max(...values)
  // линия у вершины (95…100) без нуля: иначе её изгибы не видны; всё остальное от нуля
  if (fromZero || min <= 0 || min <= max - min) {
    min = Math.min(0, min)
    max = Math.max(0, max)
  }
  if (min === max) {
    const d = Math.abs(max) * 0.1
    if (d === 0) max = 1
    else {
      min -= d
      max += d
    }
  }
  const step = niceStep(max - min, 4)
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t / step) * step)
  const compact = Math.max(Math.abs(lo), Math.abs(hi)) >= 10000
  return { lo, hi, ticks, compact, at: (v) => ((v - lo) / (hi - lo || 1)) * 100 }
}

const pct = (v: number): string => `${Math.round(v * 100) / 100}%`

/** Доля целого с одним знаком: 52%, 33,3%. */
function shareText(share: number): string {
  return formatValue(Math.round(share * 1000) / 10, '%')
}

/* ----------------------------- части разметки ----------------------------- */

/** Число у конца столбца без единицы, если она уже в заголовке («Расход, ₽»): короче и не налезает на соседей. */
function barUnit(spec: ChartSpec): string {
  return spec.title && spec.unit !== '%' ? '' : spec.unit
}

interface TipRow {
  slot: number
  value: string
  name: string
}

/** Подсказка при наведении: заголовок и строки «значение · ряд». Читает её wireChartTips (текстом, не HTML). */
function tipAttr(head: string, rows: TipRow[]): string {
  return ` data-tip="${esc(JSON.stringify({ t: head, r: rows.map((r) => [r.slot, r.value, r.name]) }))}"`
}

function legendHtml(spec: ChartSpec, mark: 'rect' | 'line', names?: string[]): string {
  const list = names ?? spec.series.map((s) => s.name)
  return `<div class="viz-legend">${list
    .map((name, i) => `<span class="viz-key"><i class="key-${mark} s${(i % MAX_SERIES) + 1}"></i>${esc(name)}</span>`)
    .join('')}</div>`
}

function tableHtml(spec: ChartSpec): string {
  const parts = spec.type === 'parts'
  const total = parts ? spec.series[0].values.reduce<number>((sum, v) => sum + (v ?? 0), 0) : 0
  const head = parts ? ['', 'Значение', 'Доля'] : ['', ...spec.series.map((s) => s.name || 'Значение')]
  const rows = spec.labels.map((label, i) => {
    const cells = parts
      ? [formatValue(spec.series[0].values[i] ?? 0, spec.unit), shareText((spec.series[0].values[i] ?? 0) / total)]
      : spec.series.map((s) => (s.values[i] === null ? '' : formatValue(s.values[i] as number, spec.unit)))
    return `<tr><td>${esc(label)}</td>${cells.map((c) => `<td class="num">${esc(c)}</td>`).join('')}</tr>`
  })
  return (
    `<details class="viz-table"><summary>Таблица</summary><div class="md-table"><table>` +
    `<thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div></details>`
  )
}

function yAxisHtml(scale: Scale): string {
  const labels = scale.ticks.map((t) => `<span style="bottom:${pct(scale.at(t))}">${esc(formatTick(t, scale.compact))}</span>`)
  return `<div class="viz-y" aria-hidden="true">${labels.join('')}</div>`
}

/** Ширина колонки подписей оси Y в ch: по самой длинной подписи, ось и графики не наезжают. */
function yWidth(scale: Scale): string {
  return `${Math.max(...scale.ticks.map((t) => formatTick(t, scale.compact).length)) + 1}ch`
}

function gridHtml(scale: Scale): string {
  return scale.ticks
    .map((t) => `<i class="${t === 0 ? 'viz-zero' : 'viz-grid'}" style="bottom:${pct(scale.at(t))}"></i>`)
    .join('')
}

/**
 * Подписи оси X у линии: не больше 7, первая и последняя прижаты к краям. В узком окне каждая вторая
 * прячется (alt, container query в chat.css), последняя остаётся.
 */
function xAxisHtml(labels: string[], at: (i: number) => number): string {
  const n = labels.length
  const every = Math.max(1, Math.ceil(n / 7))
  const picked: number[] = []
  for (let i = 0; i < n; i += every) picked.push(i)
  if (n > 1 && picked[picked.length - 1] !== n - 1) {
    // последняя подпись важнее предпоследней: та уступает место, если стоит вплотную
    if (n - 1 - picked[picked.length - 1] < every) picked.pop()
    picked.push(n - 1)
  }
  const out = picked.map((i, k) => {
    const cls = [n > 1 && i === 0 ? 'first' : '', n > 1 && i === n - 1 ? 'last' : '', k % 2 === 1 && i !== n - 1 ? 'alt' : ''].filter(Boolean).join(' ')
    return `<span${cls ? ` class="${cls}"` : ''} style="left:${pct(at(i))}">${esc(labels[i])}</span>`
  })
  return `<div class="viz-x" aria-hidden="true">${out.join('')}</div>`
}

/* ----------------------------- виды графиков ----------------------------- */

function columnsHtml(spec: ChartSpec, values: number[]): string {
  const scale = scaleFor(values, true)
  const zero = scale.at(0)
  const n = spec.labels.length
  const single = spec.series.length === 1
  const labelled = single && n <= 12
  const cols = spec.labels.map((label, i) => {
    const bars = spec.series.map((s, k) => {
      const v = s.values[i]
      if (v === null) return '<span class="viz-slot"></span>'
      const pos = scale.at(v)
      const neg = v < 0
      const bottom = Math.min(zero, pos)
      const height = Math.abs(pos - zero)
      const tip = labelled
        ? `<em class="viz-val${neg ? ' neg' : ''}" style="${neg ? `top:calc(${pct(100 - pos)} + 3px)` : `bottom:calc(${pct(pos)} + 3px)`}">${esc(formatValue(v, barUnit(spec)))}</em>`
        : ''
      return `<span class="viz-slot"><b class="viz-col s${k + 1}${neg ? ' neg' : ''}" style="bottom:${pct(bottom)};height:${pct(height)}"></b>${tip}</span>`
    })
    const rows = spec.series.map((s, k) => ({ slot: k + 1, value: s.values[i] === null ? 'нет данных' : formatValue(s.values[i] as number, spec.unit), name: s.name }))
    return `<div class="viz-band"${tipAttr(label, rows)}>${bars.join('')}</div>`
  })
  // подписи столбцов короткие (длинные идут строками, rowsHtml): каждая под своим столбцом
  const xs = spec.labels.map((label) => `<span title="${esc(label)}">${esc(label)}</span>`).join('')
  const yw = yWidth(scale)
  return (
    `<div class="viz-body${labelled && n > 8 ? ' many' : ''}" style="--yw:${yw}">${yAxisHtml(scale)}<div class="viz-plot">${gridHtml(scale)}<div class="viz-bands">${cols.join('')}</div></div></div>` +
    `<div class="viz-xwrap" style="--yw:${yw}"><div class="viz-xbands" aria-hidden="true">${xs}</div></div>`
  )
}

function rowsHtml(spec: ChartSpec, values: number[]): string {
  const scale = scaleFor(values, true)
  const zero = scale.at(0)
  const single = spec.series.length === 1
  const rows = spec.labels.map((label, i) => {
    const bars = spec.series.map((s, k) => {
      const v = s.values[i]
      if (v === null) return '<span class="viz-hslot"></span>'
      const pos = scale.at(v)
      const neg = v < 0
      const val = single
        ? `<em class="viz-hval${neg ? ' neg' : ''}" style="${neg ? `right:calc(${pct(100 - pos)} + 6px)` : `left:calc(${pct(pos)} + 6px)`}">${esc(formatValue(v, barUnit(spec)))}</em>`
        : ''
      return `<span class="viz-hslot"><b class="viz-hbar s${k + 1}${neg ? ' neg' : ''}" style="left:${pct(Math.min(zero, pos))};width:${pct(Math.abs(pos - zero))}"></b>${val}</span>`
    })
    const tips = spec.series.map((s, k) => ({ slot: k + 1, value: s.values[i] === null ? 'нет данных' : formatValue(s.values[i] as number, spec.unit), name: s.name }))
    return `<div class="viz-row"${tipAttr(label, tips)}><span class="viz-row-label" title="${esc(label)}">${esc(label)}</span><span class="viz-track${single ? ' single' : ''}">${
      zero > 0 ? `<i class="viz-hzero" style="left:${pct(zero)}"></i>` : ''
    }${bars.join('')}</span></div>`
  })
  const vw = single ? Math.max(...values.map((v) => formatValue(v, barUnit(spec)).length)) + 1 : 0
  return `<div class="viz-rows" style="--vw:${vw}ch">${rows.join('')}</div>`
}

function lineHtml(spec: ChartSpec, values: number[]): string {
  const scale = scaleFor(values, false)
  const n = spec.labels.length
  const x = (i: number): number => (n > 1 ? (i / (n - 1)) * 100 : 50)
  const paths = spec.series.map((s, k) => {
    let d = ''
    let pen = false
    s.values.forEach((v, i) => {
      if (v === null) {
        pen = false
        return
      }
      const px = Math.round(x(i) * 10)
      const py = Math.round((100 - scale.at(v)) * 10)
      d += `${pen ? 'L' : 'M'}${px} ${py}`
      pen = true
    })
    return `<path class="viz-line s${k + 1}" d="${d}" vector-effect="non-scaling-stroke"/>`
  })
  // точка на конце каждой линии и значение у неё, если концы не налезают друг на друга (до 4 рядов)
  const ends = spec.series.map((s, k) => {
    let i = s.values.length - 1
    while (i >= 0 && s.values[i] === null) i -= 1
    return { k, i, v: i >= 0 ? (s.values[i] as number) : null }
  })
  const dots = ends
    .filter((e) => e.v !== null)
    .map((e) => `<i class="viz-dot s${e.k + 1}" style="left:${pct(x(e.i))};bottom:${pct(scale.at(e.v as number))}"></i>`)
  const tops = ends.filter((e) => e.v !== null).map((e) => scale.at(e.v as number)).sort((a, b) => a - b)
  const apart = tops.every((t, i) => i === 0 || t - tops[i - 1] >= 11)
  const labelEnds = spec.series.length <= 4 && apart && ends.every((e) => e.i === n - 1 || e.v === null)
  const endLabels = labelEnds
    ? ends
        .filter((e) => e.v !== null)
        .map((e) => `<em class="viz-end" style="bottom:${pct(scale.at(e.v as number))}">${esc(formatValue(e.v as number, spec.unit))}</em>`)
        .join('')
    : ''
  // полосы наведения: перекрестие встаёт на ближайшую точку, подсказка со всеми рядами
  const bands = spec.labels.map((label, i) => {
    const left = n > 1 ? x(Math.max(0, i - 0.5)) : 0
    const right = n > 1 ? x(Math.min(n - 1, i + 0.5)) : 100
    const rows = spec.series.map((s, k) => ({ slot: k + 1, value: s.values[i] === null ? 'нет данных' : formatValue(s.values[i] as number, spec.unit), name: s.name }))
    return `<i class="viz-hit" data-x="${pct(x(i))}" style="left:${pct(left)};width:${pct(right - left)}"${tipAttr(label, rows)}></i>`
  })
  const yw = yWidth(scale)
  const ew = labelEnds ? Math.max(...ends.filter((e) => e.v !== null).map((e) => formatValue(e.v as number, spec.unit).length)) + 1 : 0
  const vars = `--yw:${yw};--ew:${ew}ch`
  return (
    `<div class="viz-body${labelEnds ? ' has-ends' : ''}" style="${vars}">${yAxisHtml(scale)}<div class="viz-plot">${gridHtml(scale)}` +
    `<svg class="viz-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${paths.join('')}</svg>` +
    `${dots.join('')}${endLabels}<i class="viz-cross"></i>${bands.join('')}</div></div>` +
    `<div class="viz-xwrap${labelEnds ? ' has-ends' : ''}" style="${vars}">${xAxisHtml(spec.labels, x)}</div>`
  )
}

function partsHtml(spec: ChartSpec): string {
  const values = spec.series[0].values.map((v) => v ?? 0)
  const total = values.reduce((sum, v) => sum + v, 0)
  const blocks = spec.labels.map((label, i) => {
    const share = values[i] / total
    const sharePct = shareText(share)
    // доля в блоке, только если она там помещается; иначе в подсказке и таблице
    const inside = share >= 0.12 ? `<span>${esc(sharePct)}</span>` : ''
    return `<div class="viz-part s${i + 1}" style="flex:${Math.round(share * 10000)} 1 0"${tipAttr(label, [{ slot: i + 1, value: `${formatValue(values[i], spec.unit)} · ${sharePct}`, name: label }])}>${inside}</div>`
  })
  return `<div class="viz-parts">${blocks.join('')}</div>${legendHtml(spec, 'rect', spec.labels)}`
}

/** HTML графика. Пишется в пузырь ответа как есть: все подписи экранированы. */
export function chartHtml(spec: ChartSpec): string {
  const values = spec.series.flatMap((s) => s.values).filter((v): v is number => v !== null)
  const named = spec.series.length >= 2
  const long = spec.labels.some((l) => l.length > LONG_LABEL) || spec.labels.length > 12
  let body: string
  let kind: string = spec.type
  if (spec.type === 'parts') body = partsHtml(spec)
  else if (spec.type === 'line') body = (named ? legendHtml(spec, 'line') : '') + lineHtml(spec, values)
  else if (long) {
    kind = 'rows'
    body = (named ? legendHtml(spec, 'rect') : '') + rowsHtml(spec, values)
  } else body = (named ? legendHtml(spec, 'rect') : '') + columnsHtml(spec, values)
  // единица после заголовка, если модель не вписала её в сам заголовок («Выручка, тыс. ₽»)
  const unitInTitle = spec.title.toLowerCase().includes(spec.unit.toLowerCase())
  const unit = spec.unit && spec.unit !== '%' && !unitInTitle ? `<span class="viz-unit">, ${esc(spec.unit)}</span>` : ''
  const title = spec.title ? `<figcaption class="viz-title">${esc(spec.title)}${unit}</figcaption>` : ''
  const label = `График${spec.title ? `: ${spec.title}` : ''}. Числа в таблице под ним.`
  return `<figure class="viz viz-is-${kind}" aria-label="${esc(label)}">${title}${body}${tableHtml(spec)}</figure>`
}

/** Блок ```chart ещё печатается: место под график, без мигания недописанного JSON. */
export function chartPendingHtml(): string {
  return '<figure class="viz viz-pending" aria-label="График строится"><span class="viz-pending-bar"></span><span class="viz-pending-text">Строю график…</span></figure>'
}

/* ----------------------------- подсказки ----------------------------- */

let tip: HTMLDivElement | null = null

function tipBox(): HTMLDivElement {
  if (tip && tip.isConnected) return tip
  tip = document.createElement('div')
  tip.className = 'viz-tip'
  tip.setAttribute('role', 'tooltip')
  tip.hidden = true
  document.body.append(tip)
  return tip
}

function fillTip(box: HTMLDivElement, raw: string): boolean {
  let data: { t?: unknown; r?: unknown }
  try {
    data = JSON.parse(raw) as { t?: unknown; r?: unknown }
  } catch {
    return false
  }
  box.replaceChildren()
  const head = document.createElement('div')
  head.className = 'viz-tip-head'
  head.textContent = String(data.t ?? '')
  box.append(head)
  for (const row of Array.isArray(data.r) ? data.r : []) {
    if (!Array.isArray(row)) continue
    const line = document.createElement('div')
    line.className = 'viz-tip-row'
    const key = document.createElement('i')
    key.className = `key-line s${Number(row[0]) || 1}`
    const value = document.createElement('b')
    value.textContent = String(row[1] ?? '')
    line.append(key, value)
    if (row[2]) {
      const name = document.createElement('span')
      name.textContent = String(row[2])
      line.append(name)
    }
    box.append(line)
  }
  return true
}

/**
 * Подсказки и перекрестие у графиков ленты: один обработчик на контейнер, графики приходят и уходят
 * вместе с сообщениями. Значения подсказки есть и в таблице под графиком.
 */
export function wireChartTips(container: HTMLElement): void {
  let current: HTMLElement | null = null
  let plot: HTMLElement | null = null
  const hide = (): void => {
    current?.classList.remove('hover')
    plot?.classList.remove('crossing')
    current = null
    plot = null
    if (tip) tip.hidden = true
  }
  container.addEventListener('pointermove', (e) => {
    const target = e.target instanceof Element ? e.target.closest<HTMLElement>('.viz [data-tip]') : null
    if (!target || !container.contains(target)) {
      if (current) hide()
      return
    }
    const box = tipBox()
    if (target !== current) {
      hide()
      if (!fillTip(box, target.dataset['tip'] ?? '')) return
      current = target
      // подсказка висит в body: размер букв берёт у графика (чат или «Статистика»)
      box.style.setProperty('--font-scale', getComputedStyle(target).getPropertyValue('--font-scale').trim() || '1')
      target.classList.add('hover')
      if (target.classList.contains('viz-hit')) {
        plot = target.closest<HTMLElement>('.viz-plot')
        plot?.style.setProperty('--cross', target.dataset['x'] ?? '0%')
        plot?.classList.add('crossing')
      }
      box.hidden = false
    }
    // у курсора, но не за краем окна
    const pad = 12
    const w = box.offsetWidth
    const h = box.offsetHeight
    let left = e.clientX + pad
    let top = e.clientY + pad
    if (left + w > window.innerWidth - 4) left = e.clientX - pad - w
    if (top + h > window.innerHeight - 4) top = e.clientY - pad - h
    box.style.left = `${Math.max(4, left)}px`
    box.style.top = `${Math.max(4, top)}px`
  })
  container.addEventListener('pointerleave', hide)
  container.addEventListener('scroll', hide, { passive: true })
}
