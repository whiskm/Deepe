/**
 * Раздел «Экономия»: карточка «Сколько сэкономила» под настройками.
 * Данные из userData/economy/stats.json (main/economyStats.ts): сегодня, этот месяц и всего,
 * по мерам, плюс оценка в $ по цене входа модели.
 */
import type { EconomyBucketStat, EconomyStats } from '../../shared/api'

const api = window.deepe

export const ECONOMY_SETTINGS_CSS = `
.economy-card { display:grid; gap:10px; margin-top:12px }
.economy-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px }
.economy-cell { border:1px solid var(--pl-line, rgba(255,255,255,.12)); border-radius:10px; padding:8px 10px; display:grid; gap:2px; min-width:0 }
.economy-cell .k { font-size:11px; opacity:.65 }
.economy-cell .v { font-size:15px; font-weight:600 }
.economy-cell .s { font-size:11px; opacity:.65; overflow-wrap:anywhere }
.economy-break { display:grid; gap:4px; font-size:12px }
.economy-break-row { display:flex; gap:8px; align-items:baseline }
.economy-break-row .name { flex:1; min-width:0 }
.economy-break-row .val { opacity:.8; white-space:nowrap }
.economy-note { font-size:11px; opacity:.6; line-height:1.35 }
.economy-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap }
.economy-msg { font-size:11px; opacity:.7 }
.economy-card[hidden] { display:none }
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}

const num = new Intl.NumberFormat('ru-RU')

function tokensOf(chars: number): number {
  return Math.max(0, Math.round(chars / 4))
}

function usd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0'
  return v >= 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(6)}`
}

function charsText(chars: number): string {
  if (chars >= 1_000_000) return `${(chars / 1_000_000).toFixed(2)} млн`
  if (chars >= 10_000) return `${Math.round(chars / 1000)} тыс.`
  return num.format(chars)
}

function measureRows(b: EconomyBucketStat): Array<[string, number]> {
  return [
    ['Не повторяю одинаковые ответы инструментов', b.by.dedupe],
    ['Сворачиваю шаги длинной задачи', b.by.compress],
    ['Обрезаю ответы инструментов по смыслу', b.by.truncate],
    ['Правила плагинов — только когда нужны', b.by.lazy],
    ['Старые снимки не повторяю', b.by.shots]
  ]
}

function cell(label: string, bucket: EconomyBucketStat): HTMLElement {
  const box = el('div', 'economy-cell')
  box.append(el('div', 'k', label), el('div', 'v', usd(bucket.savedUsd)))
  const chars = bucket.savedChars
  box.append(el('div', 's', chars > 0 ? `${charsText(chars)} симв. ≈ ${charsText(tokensOf(chars))} токенов` : 'пока пусто'))
  box.title = `Сэкономлено ${num.format(chars)} символов за ${num.format(bucket.requests)} запросов к модели. Оценка $ — сэкономленные токены по цене входа модели.`
  return box
}

/** Карточка «Сколько сэкономила»: статистика «Экономии» и сброс счётчика. */
export function buildEconomySettings(): { root: HTMLElement; update: () => Promise<void> } {
  const root = el('div', 'section page-card economy-card')
  root.dataset.section = 'economy-stats'
  const head = el('div', 'section-head')
  head.append(el('div', 'section-title', 'Сколько сэкономила'))
  root.append(head, el('div', 'economy-note', 'Загружаю…'))
  let resetArmed = false

  const update = async (): Promise<void> => {
    let stats: EconomyStats | null = null
    try {
      stats = await api.economyStats()
    } catch {
      stats = null
    }
    root.replaceChildren(head)
    if (!stats) {
      root.append(el('div', 'economy-note', 'Статистика недоступна.'))
      return
    }
    const grid = el('div', 'economy-grid')
    grid.append(cell('Сегодня', stats.today), cell('За этот месяц', stats.thisMonth), cell('За всё время', stats.total))
    root.append(grid)
    const breakBox = el('div', 'economy-break')
    for (const [name, value] of measureRows(stats.today)) {
      if (value <= 0) continue
      const row = el('div', 'economy-break-row')
      row.append(el('span', 'name', name), el('span', 'val', `${charsText(value)} симв.`))
      breakBox.append(row)
    }
    if (breakBox.childElementCount > 0) root.append(el('div', 'economy-note', 'Сегодня по мерам:'), breakBox)
    root.append(
      el(
        'div',
        'economy-note',
        'Оценка в $: сэкономленные символы ÷ 4 = токены, по цене входа модели (как новые токены запроса). Считается, пока включены «Экономия» и «Считать сэкономленное». Траты и лимиты не меняются.'
      )
    )
    const actions = el('div', 'economy-actions')
    const reset = el('button', 'tool-btn', 'Сбросить счётчик')
    reset.type = 'button'
    const msg = el('span', 'economy-msg')
    reset.addEventListener('click', () => {
      if (!resetArmed) {
        resetArmed = true
        reset.textContent = 'Точно сбросить?'
        window.setTimeout(() => {
          resetArmed = false
          reset.textContent = 'Сбросить счётчик'
        }, 4000)
        return
      }
      resetArmed = false
      void api
        .economyReset()
        .then(() => {
          msg.textContent = 'Счётчик сброшен'
          return update()
        })
        .catch((err) => {
          msg.textContent = String(err)
        })
    })
    actions.append(reset, msg)
    root.append(actions)
  }

  void update()
  return { root, update }
}
