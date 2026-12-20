import type { Experience, ExperienceDraft, ExperienceVersionEntry } from '../../shared/experience'
import type { ExperienceProposal, ExperienceReviewReport, ProposalStatus } from '../../shared/experienceReview'
import {
  buildDraftDiff,
  type ExperienceCardDetail,
  type ExperienceCardSummary,
  type ExperienceDailyBucket,
  type ExperienceImportPreview,
  type ExperienceImportStrategy,
  type ExperienceListPage,
  type ExperienceListQuery,
  type ExperienceOverview,
  type ExperienceProposalView,
  type ExperienceReportsView,
  type ExperienceReviewProgress
} from '../../shared/experienceUi'
import { icon } from '../shared/icons'

export type ExperienceTabId = 'overview' | 'knowledge' | 'proposals' | 'reports' | 'archive'

export interface ExperienceSettingsHandle {
  root: HTMLElement
  refresh: () => void
  openCard: (cardId: string) => void
  openTab: (tab: ExperienceTabId) => void
  updateProgress: (progress: ExperienceReviewProgress) => void
  destroy: () => void
}

const FIELD_LABELS: Record<string, string> = {
  kind: 'Тип знания',
  title: 'Название',
  situation: 'Описание задачи',
  error: 'Ошибка',
  cause: 'Причина ошибки',
  attempts: 'Неудачные попытки',
  fix: 'Рабочее решение',
  check: 'Способ проверки',
  tags: 'Теги'
}

const PROPOSAL_KIND_LABELS: Record<ExperienceProposal['kind'], string> = {
  merge: 'Объединение дубликатов',
  improve: 'Улучшение решения',
  contradiction: 'Противоречие',
  review: 'Требуется пересмотр',
  archive: 'Архивация'
}

const REPORT_STATUS_LABELS: Record<ExperienceReviewReport['status'], string> = {
  completed: 'Завершена',
  partial: 'Завершена частично',
  aborted: 'Прервана',
  error: 'Ошибка'
}

const STALENESS_LABELS: Record<string, string> = {
  repeated_failures: 'Повторяющиеся неудачи',
  environment_changed: 'Изменилось окружение',
  better_alternative: 'Есть более надёжная альтернатива',
  contradiction: 'Противоречит другой записи',
  version_mismatch: 'Несовпадение версии или контекста'
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function fmtDate(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return '—'
  }
}

function fmtShortDate(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })
  } catch {
    return '—'
  }
}

function fmtUsd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0.00'
  if (v < 0.01) return `$${v.toFixed(4)}`
  return `$${v.toFixed(2)}`
}

function fmtDuration(start: number, end: number): string {
  const sec = Math.max(0, Math.round((end - start) / 1000))
  if (sec < 60) return `${sec} с`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem ? `${min} мин ${rem} с` : `${min} мин`
}

function fmtConfidence(c: number): string {
  return `${Math.round(Math.max(0, Math.min(1, c)) * 100)}%`
}

function cardDraftOf(c: Experience): ExperienceDraft {
  return {
    kind: c.kind,
    title: c.title,
    situation: c.situation,
    error: c.error,
    cause: c.cause,
    attempts: [...c.attempts],
    fix: c.fix,
    check: c.check,
    tags: [...c.tags]
  }
}

function proposalConsequence(view: ExperienceProposalView): string {
  const { proposal } = view
  if (proposal.kind === 'merge') {
    return 'Основная карточка будет обновлена объединённым текстом, вторая перейдёт в архив со ссылкой на основную.'
  }
  if (proposal.kind === 'improve') {
    return 'Решение в карточке будет обновлено. При существенном изменении способа статистика применений обновится заново.'
  }
  if (proposal.kind === 'archive') {
    return 'Карточка будет перемещена в архив и перестанет подбираться в чатах. Её можно восстановить в любой момент.'
  }
  if (proposal.kind === 'contradiction') {
    return 'Автоматическое слияние отключено: откройте обе карточки, уточните условия применения или отправьте лишнюю в архив.'
  }
  return 'Откройте карточку, проверьте актуальность решения и при необходимости отредактируйте или отправьте в архив.'
}

export const EXPERIENCE_SETTINGS_CSS = `
.exp-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  overflow-x: hidden;
}
.exp-root.page-card {
  padding: 12px 14px;
}
.exp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.exp-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.exp-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--line);
  padding-bottom: 8px;
}
.exp-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}
.exp-tab:hover {
  background: var(--surface-2);
  color: var(--text);
}
.exp-tab[aria-selected="true"] {
  background: rgba(var(--tint-strong), 0.24);
  color: var(--text-hi);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
}
:root[data-theme='light'] .exp-tab[aria-selected="true"] {
  background: var(--surface-active);
}
.exp-tab:focus-visible,
.exp-btn:focus-visible,
.exp-input:focus-visible,
.exp-select:focus-visible,
.exp-textarea:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.exp-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  background: var(--surface-2);
  color: var(--muted);
  white-space: nowrap;
}
.exp-badge.accent {
  background: rgba(var(--tint-strong), 0.24);
  color: var(--accent-text);
}
.exp-badge.ok {
  background: color-mix(in srgb, var(--ok) 16%, transparent);
  color: var(--ok);
}
.exp-badge.warn {
  background: color-mix(in srgb, #e5a00d 18%, transparent);
  color: #c98300;
}
[data-theme="dark"] .exp-badge.warn {
  color: #f3c15b;
}
.exp-badge.danger {
  background: color-mix(in srgb, var(--danger) 16%, transparent);
  color: var(--danger);
}
.exp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
.exp-btn:hover:not(:disabled) {
  background: var(--surface-2);
}
.exp-btn:disabled {
  opacity: 0.52;
  cursor: default;
}
.exp-btn.primary {
  background: var(--accent-grad);
  border-color: transparent;
  color: var(--on-accent);
}
.exp-btn.primary:hover:not(:disabled) {
  filter: brightness(1.06);
}
.exp-btn.danger {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 40%, var(--line));
}
.exp-btn.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
}
.exp-btn.ghost {
  background: transparent;
  border-color: transparent;
  color: var(--muted);
}
.exp-btn.ghost:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}
.exp-btn.sm {
  padding: 4px 9px;
  font-size: 12px;
}
.exp-banner {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 13px;
  line-height: 1.45;
  flex-wrap: wrap;
}
.exp-banner.warn {
  border-color: color-mix(in srgb, #e5a00d 45%, var(--line));
  background: color-mix(in srgb, #e5a00d 10%, var(--surface));
}
.exp-banner.danger {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--line));
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
}
.exp-banner.accent {
  border-color: color-mix(in srgb, var(--accent) 40%, var(--line));
  background: rgba(var(--tint-strong), 0.16);
  color: var(--text);
}
.exp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}
.exp-stat {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.exp-stat-label {
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.3;
}
.exp-stat-val {
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.exp-stat-sub {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.3;
}
.exp-panel {
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.exp-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.exp-panel-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.exp-chart-wrap {
  width: 100%;
  overflow: hidden;
}
.exp-chart-svg {
  width: 100%;
  height: 132px;
  display: block;
}
.exp-chart-legend {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--muted);
}
.exp-legend-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-right: 4px;
}
.exp-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.exp-input,
.exp-select,
.exp-textarea {
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  min-width: 0;
}
.exp-input.grow {
  flex: 1 1 180px;
}
.exp-textarea {
  width: 100%;
  min-height: 68px;
  resize: vertical;
  box-sizing: border-box;
  line-height: 1.4;
}
.exp-check-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface);
  font-size: 12.5px;
  color: var(--text);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  flex: 0 0 auto;
}
.exp-check-pill input {
  margin: 0;
  flex: 0 0 auto;
  accent-color: var(--accent);
}
.exp-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.exp-card {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  padding: 11px 13px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  transition: border-color 140ms ease;
}
.exp-card.open {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
}
.exp-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
}
.exp-card-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.exp-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}
.exp-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.exp-tag {
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.exp-detail {
  border-top: 1px solid var(--line);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: 13px;
  line-height: 1.45;
}
.exp-field-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.exp-field-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--muted);
}
.exp-field-value {
  color: var(--text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.exp-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding-top: 4px;
}
.exp-diff {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--surface-2);
  font-size: 12.5px;
}
.exp-diff-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.exp-diff-before {
  color: var(--danger);
  text-decoration: line-through;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.exp-diff-after {
  color: var(--ok);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.exp-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  color: var(--muted);
  flex-wrap: wrap;
}
.exp-empty {
  padding: 24px 16px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
  border: 1px dashed var(--line);
  border-radius: 10px;
}
.exp-progress-bar {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: var(--surface-2);
  overflow: hidden;
}
.exp-progress-bar::after {
  content: '';
  position: absolute;
  inset: 0;
  width: 38%;
  background: var(--accent);
  border-radius: 999px;
  animation: exp-indeterminate 1.2s ease-in-out infinite;
}
@keyframes exp-indeterminate {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}
.exp-settings-drawer {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.exp-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.exp-setting-row > input[type='checkbox'] {
  margin: 0;
  flex: 0 0 auto;
}
.exp-setting-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 200px;
  min-width: 0;
}
.exp-setting-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}
.exp-setting-help {
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.35;
}
.exp-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface-2);
}
.exp-form > label:not(.exp-check-pill) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.exp-link-btn {
  background: none;
  border: none;
  padding: 0;
  color: var(--accent);
  font: inherit;
  font-size: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
  text-align: left;
  overflow-wrap: anywhere;
}
.exp-link-btn:hover {
  opacity: 0.85;
}
`

export function buildExperienceSettings(
  getValues: () => Record<string, string | number | boolean>,
  onSet: (key: string, value: string | number | boolean) => void,
  withHead: boolean
): ExperienceSettingsHandle {
  const root = el('div', withHead ? 'section exp-root' : 'section page-card exp-root')
  root.dataset.section = 'experience'

  let activeTab: ExperienceTabId = 'overview'
  let settingsOpen = false
  let chartRange: '7d' | '30d' | 'all' = '30d'
  let proposalFilter: ProposalStatus | 'all' = 'pending'
  let pendingProposalsCount = 0
  let reviewProgress: ExperienceReviewProgress = { running: false, phase: 'idle', detail: '', startedAt: null }
  let destroyed = false

  // Состояние вкладки «База знаний»
  const knowledgeQuery: ExperienceListQuery = {
    archived: false,
    query: '',
    kind: 'all',
    tag: '',
    status: 'all',
    pinnedOnly: false,
    userEditedOnly: false,
    sort: 'updated',
    page: 1,
    pageSize: 25
  }

  // Состояние вкладки «Архив»
  const archiveQuery: ExperienceListQuery = {
    archived: true,
    query: '',
    kind: 'all',
    tag: '',
    sort: 'updated',
    page: 1,
    pageSize: 25
  }

  let openCardId: string | null = null
  let openDetail: ExperienceCardDetail | null = null
  let editingCardId: string | null = null
  let editDraft: Partial<ExperienceDraft> | null = null
  let editConflictLatest: Experience | null = null
  let versionsOpenFor: string | null = null
  let confirmDeleteFor: string | null = null
  let confirmClearOpen = false
  let importPreview: ExperienceImportPreview | null = null
  let importStrategy: ExperienceImportStrategy = 'skip'
  let statusNotice: { text: string; kind: 'ok' | 'danger' | 'accent' } | null = null
  let busyProposalId: string | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let transferPassword = ''
  let openDetailSeq = 0
  let tabLoadSeq = 0

  // Шапка
  const header = el('div', 'exp-header')
  const titleWrap = el('div')
  if (withHead) {
    titleWrap.append(el('div', 'section-title', 'Опыт'))
  }
  const subtitle = el('div', 'exp-setting-help', 'Накопленный практический опыт Дипи, проверка качества, предложения и архив.')
  titleWrap.append(subtitle)
  header.append(titleWrap)

  const headerActions = el('div', 'exp-header-actions')
  const settingsToggleBtn = el('button', 'exp-btn')
  settingsToggleBtn.type = 'button'
  settingsToggleBtn.append(icon('settings', 14), document.createTextNode('Настройки обучения'))
  settingsToggleBtn.addEventListener('click', () => {
    settingsOpen = !settingsOpen
    renderSettingsDrawer()
  })
  headerActions.append(settingsToggleBtn)
  header.append(headerActions)
  root.append(header)

  // Вкладки с клавиатурной навигацией
  const tabsBar = el('div', 'exp-tabs')
  tabsBar.setAttribute('role', 'tablist')
  tabsBar.setAttribute('aria-label', 'Разделы опыта')

  const TAB_DEFS: Array<{ id: ExperienceTabId; label: string }> = [
    { id: 'overview', label: 'Обзор' },
    { id: 'knowledge', label: 'База знаний' },
    { id: 'proposals', label: 'Предложения' },
    { id: 'reports', label: 'Отчёты' },
    { id: 'archive', label: 'Архив' }
  ]

  const tabButtons = new Map<ExperienceTabId, HTMLButtonElement>()
  let proposalsBadgeEl: HTMLSpanElement | null = null

  for (let i = 0; i < TAB_DEFS.length; i++) {
    const def = TAB_DEFS[i]
    const btn = el('button', 'exp-tab')
    btn.type = 'button'
    btn.setAttribute('role', 'tab')
    btn.dataset.tab = def.id
    btn.append(document.createTextNode(def.label))
    if (def.id === 'proposals') {
      proposalsBadgeEl = el('span', 'exp-badge accent')
      proposalsBadgeEl.style.display = 'none'
      btn.append(proposalsBadgeEl)
    }
    btn.addEventListener('click', () => switchTab(def.id))
    btn.addEventListener('keydown', (e) => {
      let nextIdx = -1
      if (e.key === 'ArrowRight') nextIdx = (i + 1) % TAB_DEFS.length
      else if (e.key === 'ArrowLeft') nextIdx = (i - 1 + TAB_DEFS.length) % TAB_DEFS.length
      else if (e.key === 'Home') nextIdx = 0
      else if (e.key === 'End') nextIdx = TAB_DEFS.length - 1
      if (nextIdx >= 0) {
        e.preventDefault()
        const target = TAB_DEFS[nextIdx]
        switchTab(target.id)
        tabButtons.get(target.id)?.focus()
      }
    })
    tabButtons.set(def.id, btn)
    tabsBar.append(btn)
  }
  root.append(tabsBar)

  const noticeHost = el('div')
  root.append(noticeHost)

  const settingsHost = el('div')
  root.append(settingsHost)

  const contentHost = el('div')
  contentHost.setAttribute('role', 'tabpanel')
  root.append(contentHost)

  function updateProposalsBadge(count: number): void {
    pendingProposalsCount = count
    if (!proposalsBadgeEl) return
    if (count > 0) {
      proposalsBadgeEl.textContent = String(count)
      proposalsBadgeEl.style.display = 'inline-flex'
    } else {
      proposalsBadgeEl.style.display = 'none'
    }
  }

  function setNotice(text: string, kind: 'ok' | 'danger' | 'accent' = 'accent'): void {
    statusNotice = { text, kind }
    renderNotice()
  }

  function clearNotice(): void {
    statusNotice = null
    renderNotice()
  }

  function renderNotice(): void {
    noticeHost.replaceChildren()
    if (!statusNotice) return
    const box = el('div', `exp-banner ${statusNotice.kind === 'danger' ? 'danger' : 'accent'}`)
    box.append(el('span', undefined, statusNotice.text))
    const closeBtn = el('button', 'exp-btn ghost sm', 'Скрыть')
    closeBtn.type = 'button'
    closeBtn.addEventListener('click', clearNotice)
    box.append(closeBtn)
    noticeHost.append(box)
  }

  function syncTabSelection(): void {
    for (const [id, btn] of tabButtons) {
      const selected = id === activeTab
      btn.setAttribute('aria-selected', selected ? 'true' : 'false')
      btn.tabIndex = selected ? 0 : -1
    }
  }

  function switchTab(tab: ExperienceTabId): void {
    openDetailSeq++
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    activeTab = tab
    syncTabSelection()
    void renderActiveTab()
  }

  /* ------------------- Настройки обучения, экспорт, импорт, очистка ------------------- */

  function renderSettingsDrawer(): void {
    settingsHost.replaceChildren()
    settingsToggleBtn.classList.toggle('primary', settingsOpen)
    if (!settingsOpen) return

    const vals = getValues()
    const memOn = vals['memory.enabled'] !== false
    const learnOn = memOn && vals['memory.learn'] !== false
    // Сам флажок показывает сохранённое значение, а не выключенное состояние: при выключенном
    // обучении он не должен врать галочкой, показываем значение как есть и гасим (disabled)
    const autoOn = vals['memory.autoLearn'] === true
    const weeklyOn = vals['memory.weeklyReview'] !== false
    const indicatorOn = vals['memory.showExperienceIndicator'] !== false
    const dailyUsd = Number(vals['memory.learnDailyUsd'] ?? 0.05)

    const drawer = el('div', 'exp-settings-drawer')
    const head = el('div', 'exp-panel-head')
    head.append(el('div', 'exp-panel-title', 'Настройки обучения и перенос базы'))
    const closeBtn = el('button', 'exp-btn ghost sm', 'Свернуть')
    closeBtn.type = 'button'
    closeBtn.addEventListener('click', () => {
      settingsOpen = false
      renderSettingsDrawer()
    })
    head.append(closeBtn)
    drawer.append(head)

    if (!memOn) {
      const warn = el('div', 'exp-banner warn')
      warn.append(el('span', undefined, 'Память между чатами выключена. Включите её, чтобы пользоваться опытом.'))
      const enableMem = el('button', 'exp-btn primary sm', 'Включить память')
      enableMem.type = 'button'
      enableMem.addEventListener('click', () => {
        onSet('memory.enabled', true)
        setTimeout(() => {
          if (destroyed) return
          renderSettingsDrawer(); void renderActiveTab()
        }, 60)
      })
      warn.append(enableMem)
      drawer.append(warn)
    }

    const addToggle = (title: string, help: string, checked: boolean, disabled: boolean, key: string): void => {
      const row = el('div', 'exp-setting-row')
      const txt = el('div', 'exp-setting-text')
      txt.append(el('div', 'exp-setting-title', title), el('div', 'exp-setting-help', help))
      const chk = document.createElement('input')
      chk.type = 'checkbox'
      chk.checked = checked
      chk.disabled = disabled
      chk.addEventListener('change', () => {
        onSet(key, chk.checked)
        setTimeout(() => {
          if (destroyed) return
          renderSettingsDrawer(); void renderActiveTab()
        }, 60)
      })
      row.append(txt, chk)
      drawer.append(row)
    }

    addToggle(
      'Использовать накопленный опыт',
      'Подбирать подходящие записи опыта при ответах. Работает независимо от фонового автообучения.',
      vals['memory.learn'] !== false,
      !memOn,
      'memory.learn'
    )
    addToggle(
      'Автоматически разбирать задачи в фоне',
      'Отправляет выжимку завершённой задачи на платный разбор через API DeepSeek в рамках дневного бюджета.',
      autoOn,
      !learnOn,
      'memory.autoLearn'
    )
    addToggle(
      'Еженедельная ревизия опыта',
      'Раз в неделю ищет дубликаты, противоречия и устаревшие решения. Без автообучения работает полностью локально.',
      weeklyOn,
      !learnOn,
      'memory.weeklyReview'
    )
    addToggle(
      'Индикатор опыта под ответами в чате',
      'Показывать компактную пометку под ответом Дипи, когда к нему подбирались записи опыта.',
      indicatorOn,
      !learnOn,
      'memory.showExperienceIndicator'
    )

    // Дневной бюджет
    const budgetRow = el('div', 'exp-setting-row')
    const budgetTxt = el('div', 'exp-setting-text')
    budgetTxt.append(
      el('div', 'exp-setting-title', 'Дневной бюджет обучения ($)'),
      el('div', 'exp-setting-help', 'Дополнительное ограничение расходов API на обучение и ревизию. 0 — только общие лимиты.')
    )
    const budgetInput = el('input', 'exp-input')
    budgetInput.type = 'number'
    budgetInput.min = '0'
    budgetInput.max = '50'
    budgetInput.step = '0.01'
    budgetInput.style.width = '92px'
    budgetInput.value = String(Number.isFinite(dailyUsd) ? dailyUsd : 0.05)
    budgetInput.disabled = !learnOn
    budgetInput.addEventListener('change', () => {
      const next = Math.max(0, Math.min(50, Number(budgetInput.value) || 0))
      budgetInput.value = String(next)
      onSet('memory.learnDailyUsd', next)
    })
    budgetRow.append(budgetTxt, budgetInput)
    drawer.append(budgetRow)

    // Экспорт и импорт (зашифрованный)
    const transferBox = el('div', 'exp-form')
    transferBox.append(el('div', 'exp-panel-title', 'Зашифрованный экспорт и импорт'))
    transferBox.append(el('div', 'exp-setting-help', 'Файл шифруется вашим паролем (минимум 6 символов). Секреты, чаты и ключи API в экспорт не попадают. Импортированные записи начинаются с нейтрального доверия.'))

    const pwRow = el('div', 'exp-toolbar')
    const pwInput = el('input', 'exp-input grow')
    pwInput.type = 'password'
    pwInput.placeholder = 'Пароль (от 6 символов)'
    pwInput.autocomplete = 'new-password'
    pwInput.value = transferPassword
    pwInput.addEventListener('input', () => { transferPassword = pwInput.value })

    const archCheck = el('label', 'exp-check-pill')
    const archBox = document.createElement('input')
    archBox.type = 'checkbox'
    archCheck.append(archBox, document.createTextNode('Включая архив'))

    const exportBtn = el('button', 'exp-btn', 'Экспортировать')
    exportBtn.type = 'button'
    exportBtn.disabled = !learnOn
    exportBtn.addEventListener('click', async () => {
      if (transferPassword.length < 6) {
        setNotice('Пароль должен содержать не менее 6 символов.', 'danger')
        return
      }
      exportBtn.disabled = true
      try {
        const res = await window.deepe.experienceExport(transferPassword, archBox.checked)
        if (res.canceled) return
        if (res.ok) setNotice(`Экспортировано записей: ${res.count ?? 0}.`, 'ok')
        else setNotice(res.error || 'Не удалось экспортировать опыт.', 'danger')
      } catch {
        setNotice('Не удалось экспортировать опыт.', 'danger')
      } finally {
        exportBtn.disabled = !learnOn
      }
    })

    const importBtn = el('button', 'exp-btn', 'Импортировать…')
    importBtn.type = 'button'
    importBtn.disabled = !learnOn
    importBtn.addEventListener('click', async () => {
      if (transferPassword.length < 6) {
        setNotice('Пароль должен содержать не менее 6 символов.', 'danger')
        return
      }
      importBtn.disabled = true
      try {
        const prev = await window.deepe.experienceImportPreview(transferPassword)
        if (prev.canceled) return
        if (!prev.ok) {
          importPreview = null
          setNotice(prev.error || 'Не удалось прочитать файл экспорта.', 'danger')
          renderSettingsDrawer()
          return
        }
        importPreview = prev
        renderSettingsDrawer()
      } catch {
        setNotice('Не удалось прочитать файл экспорта.', 'danger')
      } finally {
        importBtn.disabled = !learnOn
      }
    })

    pwRow.append(pwInput, archCheck, exportBtn, importBtn)
    transferBox.append(pwRow)

    if (importPreview && importPreview.ok && importPreview.token) {
      const prevBox = el('div', 'exp-panel')
      prevBox.append(el('div', 'exp-panel-title', 'Предпросмотр импорта'))
      const summary = el(
        'div',
        'exp-card-meta',
        `В файле: ${importPreview.total ?? 0} · Новых: ${importPreview.toAdd ?? 0} · Дубликатов: ${importPreview.duplicates ?? 0} · Защищённых конфликтов: ${importPreview.conflicts ?? 0} · Отклонено: ${importPreview.invalid ?? 0}`
      )
      prevBox.append(summary)
      for (const w of importPreview.warnings ?? []) {
        prevBox.append(el('div', 'exp-setting-help', `• ${w}`))
      }
      const stratRow = el('div', 'exp-toolbar')
      const stratSel = el('select', 'exp-select')
      for (const [val, label] of [
        ['skip', 'Пропустить дубликаты'],
        ['keep_both', 'Добавить дубликаты как отдельные записи'],
        ['replace_unpinned', 'Обновить незащищённые дубликаты']
      ] as const) {
        const opt = document.createElement('option')
        opt.value = val
        opt.textContent = label
        if (importStrategy === val) opt.selected = true
        stratSel.append(opt)
      }
      stratSel.addEventListener('change', () => {
        importStrategy = stratSel.value as ExperienceImportStrategy
      })

      const confirmImpBtn = el('button', 'exp-btn primary', 'Подтвердить импорт')
      confirmImpBtn.type = 'button'
      confirmImpBtn.addEventListener('click', async () => {
        if (!importPreview?.token) return
        confirmImpBtn.disabled = true
        const token = importPreview.token
        try {
          const res = await window.deepe.experienceImportConfirm(token, importStrategy)
          importPreview = null
          if (res.ok) {
            setNotice(`Импорт завершён: добавлено ${res.added ?? 0}, обновлено ${res.replaced ?? 0}, пропущено ${res.skipped ?? 0}.`, 'ok')
          } else {
            setNotice(res.error || 'Не удалось выполнить импорт.', 'danger')
          }
        } catch {
          importPreview = null
          setNotice('Не удалось выполнить импорт.', 'danger')
        }
        if (!destroyed) renderSettingsDrawer()
        void renderActiveTab()
      })

      const cancelImpBtn = el('button', 'exp-btn ghost', 'Отмена')
      cancelImpBtn.type = 'button'
      cancelImpBtn.addEventListener('click', () => {
        importPreview = null
        renderSettingsDrawer()
      })

      stratRow.append(stratSel, confirmImpBtn, cancelImpBtn)
      prevBox.append(stratRow)
      transferBox.append(prevBox)
    }

    drawer.append(transferBox)

    // Очистка базы опыта (с явным подтверждением)
    const clearRow = el('div', 'exp-setting-row')
    const clearTxt = el('div', 'exp-setting-text')
    clearTxt.append(
      el('div', 'exp-setting-title', 'Очистить всю базу опыта'),
      el('div', 'exp-setting-help', 'Удалит активные и архивные карточки, ожидающие переноса уроки, историю версий, предложения и отчёты. Факты памяти в разделе «Память» останутся.')
    )
    const clearActions = el('div', 'exp-actions')
    if (!confirmClearOpen) {
      const clearBtn = el('button', 'exp-btn danger', 'Очистить опыт')
      clearBtn.type = 'button'
      clearBtn.addEventListener('click', () => {
        confirmClearOpen = true
        renderSettingsDrawer()
      })
      clearActions.append(clearBtn)
    } else {
      const yesBtn = el('button', 'exp-btn danger', 'Да, удалить весь опыт')
      yesBtn.type = 'button'
      yesBtn.addEventListener('click', async () => {
        yesBtn.disabled = true
        try {
          const res = await window.deepe.experienceClear()
          confirmClearOpen = false
          openCardId = null
          openDetail = null
          editingCardId = null
          if (res.ok) setNotice(`База опыта очищена (удалено записей: ${res.removed}).`, 'ok')
          else setNotice(res.error || 'Не удалось очистить базу опыта.', 'danger')
        } catch {
          confirmClearOpen = false
          setNotice('Не удалось очистить базу опыта.', 'danger')
        }
        if (!destroyed) renderSettingsDrawer()
        void renderActiveTab()
      })
      const noBtn = el('button', 'exp-btn', 'Отмена')
      noBtn.type = 'button'
      noBtn.addEventListener('click', () => {
        confirmClearOpen = false
        renderSettingsDrawer()
      })
      clearActions.append(yesBtn, noBtn)
    }
    clearRow.append(clearTxt, clearActions)
    drawer.append(clearRow)

    settingsHost.append(drawer)
  }

  /* ------------------- Вкладка 1: «Обзор» ------------------- */

  function renderActivityChart(daily: ExperienceDailyBucket[]): HTMLElement {
    const panel = el('div', 'exp-panel')
    const head = el('div', 'exp-panel-head')
    head.append(el('div', 'exp-panel-title', 'Активность обучения'))

    const rangeWrap = el('div', 'exp-actions')
    for (const [id, label] of [
      ['7d', '7 дней'],
      ['30d', '30 дней'],
      ['all', 'Всё время']
    ] as const) {
      const btn = el('button', `exp-btn sm${chartRange === id ? ' primary' : ''}`, label)
      btn.type = 'button'
      btn.addEventListener('click', () => {
        chartRange = id
        void renderOverviewTab()
      })
      rangeWrap.append(btn)
    }
    head.append(rangeWrap)
    panel.append(head)

    const now = new Date()
    let buckets = daily
    if (chartRange !== 'all') {
      const days = chartRange === '7d' ? 7 : 30
      const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
      const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`
      buckets = daily.filter(b => b.date >= cutoffKey)
    }

    const activeBuckets = buckets.filter(b => b.created + b.helped + b.failed + b.uncertain + b.reviews > 0)
    if (activeBuckets.length === 0) {
      panel.append(el('div', 'exp-empty', 'За выбранный период данных об активности пока нет. Они появятся после реальных применений, обучений и ревизий.'))
      return panel
    }

    const maxVal = Math.max(1, ...activeBuckets.map(b => b.created + b.helped + b.failed + b.uncertain + b.reviews))
    const width = 560
    const height = 132
    const padL = 8
    const padR = 8
    const padT = 10
    const padB = 22
    const plotW = width - padL - padR
    const plotH = height - padT - padB
    const step = plotW / activeBuckets.length
    const barW = Math.max(4, Math.min(26, step * 0.68))

    const svgNS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(svgNS, 'svg')
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    svg.setAttribute('class', 'exp-chart-svg')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'График активности обучения по дням')

    activeBuckets.forEach((b, idx) => {
      const x = padL + idx * step + (step - barW) / 2
      let y = padT + plotH
      const segments: Array<{ val: number; color: string }> = [
        { val: b.helped, color: 'var(--ok)' },
        { val: b.created, color: 'var(--accent)' },
        { val: b.failed, color: 'var(--danger)' },
        { val: b.uncertain, color: 'var(--muted)' },
        { val: b.reviews, color: '#8b5cf6' }
      ]
      for (const seg of segments) {
        if (seg.val <= 0) continue
        const h = Math.max(2, (seg.val / maxVal) * plotH)
        y -= h
        const rect = document.createElementNS(svgNS, 'rect')
        rect.setAttribute('x', x.toFixed(1))
        rect.setAttribute('y', y.toFixed(1))
        rect.setAttribute('width', barW.toFixed(1))
        rect.setAttribute('height', h.toFixed(1))
        rect.setAttribute('rx', '2')
        rect.setAttribute('fill', seg.color)
        const title = document.createElementNS(svgNS, 'title')
        title.textContent = `${b.date}: помогло ${b.helped}, новых ${b.created}, неудач ${b.failed}, неопределённых ${b.uncertain}, ревизий ${b.reviews}`
        rect.append(title)
        svg.append(rect)
      }
      if (activeBuckets.length <= 10 || idx === 0 || idx === activeBuckets.length - 1 || idx === Math.floor(activeBuckets.length / 2)) {
        const lbl = document.createElementNS(svgNS, 'text')
        lbl.setAttribute('x', (x + barW / 2).toFixed(1))
        lbl.setAttribute('y', String(height - 5))
        lbl.setAttribute('text-anchor', 'middle')
        lbl.setAttribute('fill', 'var(--muted)')
        lbl.setAttribute('font-size', '10')
        lbl.textContent = b.date.slice(5)
        svg.append(lbl)
      }
    })

    const wrap = el('div', 'exp-chart-wrap')
    wrap.append(svg)
    panel.append(wrap)

    const legend = el('div', 'exp-chart-legend')
    for (const [color, label] of [
      ['var(--ok)', 'Успешные применения'],
      ['var(--accent)', 'Новые знания'],
      ['var(--danger)', 'Неудачи'],
      ['var(--muted)', 'Неопределённые'],
      ['#8b5cf6', 'Ревизии']
    ]) {
      const item = el('span')
      const dot = el('span', 'exp-legend-dot')
      dot.style.background = color
      item.append(dot, document.createTextNode(label))
      legend.append(item)
    }
    panel.append(legend)
    return panel
  }

  async function renderOverviewTab(): Promise<void> {
    const token = ++tabLoadSeq
    contentHost.replaceChildren(el('div', 'exp-empty', 'Загрузка сводки…'))
    let data: ExperienceOverview
    try {
      data = await window.deepe.experienceOverview()
    } catch {
      if (destroyed || activeTab !== 'overview' || token !== tabLoadSeq) return
      contentHost.replaceChildren(el('div', 'exp-banner danger', 'Не удалось загрузить показатели опыта.'))
      return
    }
    if (destroyed || activeTab !== 'overview' || token !== tabLoadSeq) return
    updateProposalsBadge(data.pendingProposalsCount)

    const frag = document.createDocumentFragment()

    if (data.pendingLegacyCount > 0) {
      frag.append(el('div', 'exp-banner warn',
        `Осталось перенести из уроков: ${data.pendingLegacyCount}. Исходные строки сохранены в настройках на этом ПК. ` +
        'Перенос повторится при запуске с включённым опытом. Слишком длинные и небезопасные строки не используются.'))
    }
    if (!data.memoryEnabled || !data.learnEnabled) {
      const off = el('div', 'exp-banner warn')
      off.append(el('span', undefined, !data.memoryEnabled
        ? 'Память между чатами выключена — накопленный опыт не подбирается и не обновляется.'
        : 'Использование опыта выключено в настройках обучения.'))
      const btn = el('button', 'exp-btn primary sm', 'Включить')
      btn.type = 'button'
      btn.addEventListener('click', () => {
        if (!data.memoryEnabled) onSet('memory.enabled', true)
        onSet('memory.learn', true)
        setTimeout(() => { if (!destroyed) void renderActiveTab() }, 80)
      })
      off.append(btn)
      frag.append(off)
    } else if (data.error) {
      frag.append(el('div', 'exp-banner danger', data.error))
    }

    const grid = el('div', 'exp-grid')
    const addStat = (label: string, value: string, sub?: string): void => {
      const box = el('div', 'exp-stat')
      box.append(el('div', 'exp-stat-label', label), el('div', 'exp-stat-val', value))
      if (sub) box.append(el('div', 'exp-stat-sub', sub))
      grid.append(box)
    }

    addStat('Активные знания', String(data.activeCount))
    addStat('В архиве', String(data.archivedCount))
    addStat('Успешные применения', String(data.totalSuccesses))
    addStat('Неудачные применения', String(data.totalFailures), 'Неопределённые не считаются неудачами')
    addStat(
      'Доля подтверждённых успехов',
      data.confirmedSuccessRate !== null ? `${data.confirmedSuccessRate}%` : '—',
      'Полезность карточек, не оценка интеллекта'
    )
    addStat('Требуют пересмотра', String(data.needsReviewCount))
    addStat('Ожидают решения', String(data.pendingProposalsCount), 'Предложения ревизии')
    addStat(
      'Расходы API на обучение',
      fmtUsd(data.apiCostAllUsd),
      `Сегодня: ${fmtUsd(data.apiCostTodayUsd)} · лимит ${data.learnDailyUsd > 0 ? fmtUsd(data.learnDailyUsd) : 'общий'}`
    )
    addStat('Последняя ревизия', fmtShortDate(data.lastReviewAt))
    addStat(
      'Следующая ревизия',
      data.weeklyReviewEnabled
        ? (data.nextReviewAt ? fmtShortDate(data.nextReviewAt) : (data.activeCount > 0 ? 'При следующем запуске' : 'Нет записей'))
        : 'Выключена'
    )
    frag.append(grid)

    frag.append(renderActivityChart(data.daily))

    // Наиболее полезные знания
    const topPanel = el('div', 'exp-panel')
    topPanel.append(el('div', 'exp-panel-title', 'Наиболее полезные знания'))
    if (data.topUseful.length === 0) {
      topPanel.append(el('div', 'exp-setting-help', 'Пока нет карточек с подтверждёнными успешными применениями.'))
    } else {
      const list = el('div', 'exp-list')
      for (const c of data.topUseful) {
        const row = el('div', 'exp-card')
        const head = el('div', 'exp-card-head')
        const titleBtn = el('button', 'exp-link-btn exp-card-title', c.title)
        titleBtn.type = 'button'
        titleBtn.addEventListener('click', () => openSpecificCard(c.id))
        const stats = el('span', 'exp-badge ok', `Успехов: ${c.successes} · Доверие ${fmtConfidence(c.confidence)}`)
        head.append(titleBtn, stats)
        row.append(head)
        list.append(row)
      }
      topPanel.append(list)
    }
    frag.append(topPanel)

    contentHost.replaceChildren(frag)
  }

  /* ------------------- Общий рендер карточек («База знаний» и «Архив») ------------------- */

  function renderCardDetailBody(detail: ExperienceCardDetail, archivedMode: boolean): HTMLElement {
    const c = detail.card
    const box = el('div', 'exp-detail')

    if (editingCardId === c.id && editDraft) {
      box.append(renderEditForm(c))
      return box
    }

    const addField = (label: string, value: string | null | undefined): void => {
      if (!value || !value.trim()) return
      const row = el('div', 'exp-field-row')
      row.append(el('div', 'exp-field-label', label), el('div', 'exp-field-value', value))
      box.append(row)
    }

    addField('Описание задачи', c.situation)
    addField('Ошибка', c.error)
    addField('Причина ошибки', c.cause)
    if (c.attempts.length > 0) {
      addField('Неудачные попытки', c.attempts.map((a, i) => `${i + 1}. ${a}`).join('\n'))
    }
    addField('Рабочее решение', c.fix)
    addField('Способ проверки', c.check)

    if (c.reviewReason) {
      const warn = el('div', 'exp-banner warn')
      warn.append(el('span', undefined, `Причина пересмотра: ${c.reviewReason}`))
      box.append(warn)
    }

    if (c.stalenessSignals.length > 0) {
      const list = c.stalenessSignals.map(s => `${STALENESS_LABELS[s.kind] ?? s.kind}${s.detail ? `: ${s.detail}` : ''}`).join('\n')
      addField('Признаки устаревания', list)
    }

    if (c.archivedAt !== null) {
      const archMeta = el('div', 'exp-field-row')
      archMeta.append(el('div', 'exp-field-label', 'Архивация'))
      const val = el('div', 'exp-field-value', `${fmtDate(c.archivedAt)}${c.archiveReason ? ` — ${c.archiveReason}` : ''}`)
      archMeta.append(val)
      if (c.replacedById) {
        const repBtn = el('button', 'exp-link-btn', `Заменено на: ${detail.replacedByTitle || c.replacedById}`)
        repBtn.type = 'button'
        repBtn.addEventListener('click', () => openSpecificCard(c.replacedById!))
        archMeta.append(repBtn)
      }
      box.append(archMeta)
    }

    // Статистика и история результатов
    const statsParts = [
      `Применений: ${c.appliedCount}`,
      `Успехов: ${c.successes}`,
      `Неудач: ${c.failures}`,
      `Доверие: ${fmtConfidence(c.confidence)}`
    ]
    if (c.userFeedback && (c.userFeedback.helped + c.userFeedback.notHelped + c.userFeedback.irrelevant > 0)) {
      statsParts.push(`Отзывы: +${c.userFeedback.helped} / −${c.userFeedback.notHelped}${c.userFeedback.irrelevant ? ` / не по теме: ${c.userFeedback.irrelevant}` : ''}`)
    }
    addField('Статистика', statsParts.join(' · '))

    if (c.previousStats) {
      addField(
        'Статистика до ручного изменения способа',
        `Применений: ${c.previousStats.appliedCount} · Успехов: ${c.previousStats.successes} · Неудач: ${c.previousStats.failures} (сброшено ${fmtShortDate(c.previousStats.resetAt)})`
      )
    }

    if (c.recentOutcomes.length > 0) {
      const hist = c.recentOutcomes
        .slice(-8)
        .reverse()
        .map(o => `${fmtShortDate(o.at)} — ${o.outcome === 'success' ? 'помогло' : 'не помогло'}${o.condition ? ` (${o.condition})` : ''}`)
        .join('\n')
      addField('Последние результаты применения', hist)
    }

    if (detail.feedback.length > 0) {
      const labels: Record<string, string> = {
        helped: 'Помогло',
        not_helped: 'Не помогло',
        irrelevant: 'Не относится'
      }
      const fbText = detail.feedback
        .slice(0, 5)
        .map(f => `${fmtShortDate(f.updatedAt)}${f.cardRevision < (c.feedbackSinceRevision ?? 1) ? ' (прежний способ)' : ''} — ${labels[f.rating] ?? f.rating}${f.comment ? `: ${f.comment}` : ''}`)
        .join('\n')
      addField('Отзывы пользователя', fbText)
    }

    if (c.userEdited && c.userEditedFields.length > 0) {
      addField('Изменённые пользователем поля', c.userEditedFields.map(f => FIELD_LABELS[f] ?? f).join(', '))
    }

    const datesText = `Создано: ${fmtDate(c.createdAt)} · Изменено: ${fmtDate(c.updatedAt)}${c.userEdited && c.userEditedAt ? ` · Правка пользователя: ${fmtDate(c.userEditedAt)}` : ''}`
    addField('Даты', datesText)

    // Действия карточки (без кнопки создания новой карточки!)
    const actions = el('div', 'exp-actions')
    if (!archivedMode) {
      const editBtn = el('button', 'exp-btn sm', 'Редактировать')
      editBtn.type = 'button'
      editBtn.addEventListener('click', () => {
        editingCardId = c.id
        editDraft = cardDraftOf(c)
        editConflictLatest = null
        void renderCardsList(false)
      })
      actions.append(editBtn)

      const pinBtn = el('button', 'exp-btn sm', c.pinned ? 'Открепить' : 'Закрепить')
      pinBtn.type = 'button'
      pinBtn.addEventListener('click', async () => {
        pinBtn.disabled = true
        try {
          const res = await window.deepe.experiencePin(c.id, c.revision, !c.pinned)
          if (!res.ok) {
            pinBtn.disabled = false
            setNotice(res.error || 'Не удалось изменить закрепление.', 'danger')
          } else {
            openDetail = await window.deepe.experienceGet(c.id)
            void renderCardsList(false)
          }
        } catch {
          pinBtn.disabled = false
          setNotice('Не удалось изменить закрепление.', 'danger')
        }
      })
      actions.append(pinBtn)

      const archBtn = el('button', 'exp-btn sm', 'В архив')
      archBtn.type = 'button'
      archBtn.disabled = c.pinned
      if (c.pinned) archBtn.title = 'Сначала открепите запись'
      archBtn.addEventListener('click', async () => {
        archBtn.disabled = true
        try {
          const res = await window.deepe.experienceArchive(c.id, c.revision, true)
          if (!res.ok) {
            archBtn.disabled = false
            setNotice(res.error || 'Не удалось отправить в архив.', 'danger')
          } else {
            openCardId = null
            openDetail = null
            setNotice('Запись перемещена в архив.', 'ok')
            void renderCardsList(false)
          }
        } catch {
          archBtn.disabled = false
          setNotice('Не удалось отправить в архив.', 'danger')
        }
      })
      actions.append(archBtn)
    } else {
      const restoreBtn = el('button', 'exp-btn primary sm', 'Восстановить')
      restoreBtn.type = 'button'
      restoreBtn.addEventListener('click', async () => {
        restoreBtn.disabled = true
        try {
          const res = await window.deepe.experienceArchive(c.id, c.revision, false)
          if (!res.ok) {
            restoreBtn.disabled = false
            setNotice(res.error || 'Не удалось восстановить запись.', 'danger')
          } else {
            openCardId = null
            openDetail = null
            setNotice('Запись восстановлена в «Базу знаний».', 'ok')
            void renderCardsList(true)
          }
        } catch {
          restoreBtn.disabled = false
          setNotice('Не удалось восстановить запись.', 'danger')
        }
      })
      actions.append(restoreBtn)
    }

    if (detail.versions.length > 0) {
      const verBtn = el('button', 'exp-btn sm', `История версий (${detail.versions.length})`)
      verBtn.type = 'button'
      verBtn.addEventListener('click', () => {
        versionsOpenFor = versionsOpenFor === c.id ? null : c.id
        void renderCardsList(archivedMode)
      })
      actions.append(verBtn)
    }

    // Удаление с подтверждением
    if (confirmDeleteFor !== c.id) {
      const delBtn = el('button', 'exp-btn danger sm', archivedMode ? 'Удалить навсегда' : 'Удалить')
      delBtn.type = 'button'
      delBtn.disabled = c.pinned
      if (c.pinned) delBtn.title = 'Сначала открепите запись'
      delBtn.addEventListener('click', () => {
        confirmDeleteFor = c.id
        void renderCardsList(archivedMode)
      })
      actions.append(delBtn)
    } else {
      const confirmDel = el('button', 'exp-btn danger sm', 'Подтвердить удаление (безвозвратно)')
      confirmDel.type = 'button'
      confirmDel.addEventListener('click', async () => {
        confirmDel.disabled = true
        try {
          const res = await window.deepe.experienceDelete(c.id, c.revision)
          if (!res.ok) setNotice(res.error || 'Не удалось удалить запись.', 'danger')
          else {
            openCardId = null
            openDetail = null
            setNotice('Запись и её история версий удалены.', 'ok')
          }
        } catch {
          setNotice('Не удалось удалить запись.', 'danger')
        }
        confirmDeleteFor = null
        if (!destroyed) void renderCardsList(archivedMode)
      })
      const cancelDel = el('button', 'exp-btn sm', 'Отмена')
      cancelDel.type = 'button'
      cancelDel.addEventListener('click', () => {
        confirmDeleteFor = null
        void renderCardsList(archivedMode)
      })
      actions.append(confirmDel, cancelDel)
    }

    box.append(actions)

    // История версий + сравнение + восстановление
    if (versionsOpenFor === c.id && detail.versions.length > 0) {
      box.append(renderVersionsBlock(c, detail.versions, archivedMode))
    }

    return box
  }

  function renderVersionsBlock(card: Experience, versions: ExperienceVersionEntry[], archivedMode: boolean): HTMLElement {
    const wrap = el('div', 'exp-panel')
    wrap.append(el('div', 'exp-panel-title', 'Сохранённые версии и сравнение с текущей'))
    const currentDraft = cardDraftOf(card)

    for (const v of versions) {
      const item = el('div', 'exp-diff')
      const top = el('div', 'exp-panel-head')
      const label = `${fmtDate(v.savedAt)} · ревизия ${v.revision}${v.changedFields.length ? ` · изменены: ${v.changedFields.map(f => FIELD_LABELS[f] ?? f).join(', ')}` : ''}`
      top.append(el('span', 'exp-field-label', label))
      const restBtn = el('button', 'exp-btn sm', 'Восстановить эту версию')
      restBtn.type = 'button'
      restBtn.addEventListener('click', async () => {
        restBtn.disabled = true
        try {
          const res = await window.deepe.experienceRestoreVersion(card.id, card.revision, v.versionId)
          if (!res.ok) setNotice(res.error || 'Не удалось восстановить версию.', 'danger')
          else {
            openDetail = await window.deepe.experienceGet(card.id)
            setNotice('Предыдущая версия восстановлена.', 'ok')
          }
        } catch {
          setNotice('Не удалось восстановить версию.', 'danger')
        }
        if (!destroyed) void renderCardsList(archivedMode)
      })
      top.append(restBtn)
      item.append(top)

      const diff = buildDraftDiff(v.draft, currentDraft)
      if (diff.length === 0) {
        item.append(el('div', 'exp-setting-help', 'Совпадает с текущей версией.'))
      } else {
        for (const row of diff) {
          const r = el('div', 'exp-diff-row')
          r.append(el('div', 'exp-field-label', FIELD_LABELS[row.field] ?? row.field))
          if (row.before) r.append(el('div', 'exp-diff-before', `Было: ${row.before}`))
          if (row.after) r.append(el('div', 'exp-diff-after', `Сейчас: ${row.after}`))
          item.append(r)
        }
      }
      wrap.append(item)
    }
    return wrap
  }

  function renderEditForm(card: Experience): HTMLElement {
    const form = el('div', 'exp-form')
    form.append(el('div', 'exp-panel-title', 'Редактирование записи'))
    form.append(el('div', 'exp-setting-help', 'При изменении названия или тегов статистика сохраняется. При существенном изменении способа или условий статистика применений сбрасывается (старая сохраняется в истории).'))

    if (editConflictLatest) {
      const conf = el('div', 'exp-banner danger')
      conf.append(el('span', undefined, 'Запись была изменена параллельно, пока вы редактировали. Ваш черновик сохранён ниже.'))
      const confBtns = el('div', 'exp-actions')
      const loadLatestBtn = el('button', 'exp-btn sm', 'Загрузить актуальную версию')
      loadLatestBtn.type = 'button'
      loadLatestBtn.addEventListener('click', async () => {
        if (!editConflictLatest) return
        loadLatestBtn.disabled = true
        try {
          const fresh = await window.deepe.experienceGet(card.id)
          if (fresh) {
            openDetail = fresh
            editDraft = cardDraftOf(fresh.card)
          } else if (editConflictLatest) {
            openDetail = openDetail ? { ...openDetail, card: editConflictLatest } : null
            editDraft = cardDraftOf(editConflictLatest)
          }
          editConflictLatest = null
        } catch {
          setNotice('Не удалось загрузить актуальную версию.', 'danger')
          loadLatestBtn.disabled = false
          return
        }
        if (!destroyed) void renderCardsList(false)
      })
      const saveOverBtn = el('button', 'exp-btn primary sm', 'Сохранить мой черновик поверх актуальной')
      saveOverBtn.type = 'button'
      saveOverBtn.addEventListener('click', async () => {
        if (!editConflictLatest || !editDraft) return
        saveOverBtn.disabled = true
        try {
          const res = await window.deepe.experienceEdit(card.id, editConflictLatest.revision, editDraft)
          if (res.ok && res.card) {
            editingCardId = null
            editDraft = null
            editConflictLatest = null
            openDetail = await window.deepe.experienceGet(card.id)
            setNotice('Изменения сохранены.', 'ok')
          } else if (res.conflict && res.latest) {
            editConflictLatest = res.latest
          } else {
            setNotice(res.error || 'Не удалось сохранить правки.', 'danger')
          }
        } catch {
          setNotice('Не удалось сохранить правки.', 'danger')
        }
        if (!destroyed) void renderCardsList(false)
      })
      confBtns.append(loadLatestBtn, saveOverBtn)
      conf.append(confBtns)
      form.append(conf)
    }

    const d = editDraft ?? cardDraftOf(card)

    const addInput = (label: string, val: string, onChange: (v: string) => void): void => {
      const lbl = el('label', undefined, label)
      const inp = el('input', 'exp-input')
      inp.value = val
      inp.addEventListener('input', () => onChange(inp.value))
      lbl.append(inp)
      form.append(lbl)
    }

    const addArea = (label: string, val: string, onChange: (v: string) => void): void => {
      const lbl = el('label', undefined, label)
      const ta = el('textarea', 'exp-textarea')
      ta.value = val
      ta.addEventListener('input', () => onChange(ta.value))
      lbl.append(ta)
      form.append(lbl)
    }

    addInput('Название', d.title ?? '', v => { d.title = v })
    addArea('Описание задачи и условия применения', d.situation ?? '', v => { d.situation = v })
    if (card.kind === 'repair') {
      addArea('Ошибка', d.error ?? '', v => { d.error = v })
      addArea('Причина ошибки', d.cause ?? '', v => { d.cause = v })
      addArea('Неудачные попытки (по одной на строку)', (d.attempts ?? []).join('\n'), v => {
        d.attempts = v.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      })
    }
    addArea('Рабочее решение', d.fix ?? '', v => { d.fix = v })
    addArea('Способ проверки', d.check ?? '', v => { d.check = v })
    addInput('Теги (через запятую)', (d.tags ?? []).join(', '), v => {
      d.tags = v.split(',').map(s => s.trim()).filter(Boolean)
    })

    const btns = el('div', 'exp-actions')
    const saveBtn = el('button', 'exp-btn primary sm', 'Сохранить')
    saveBtn.type = 'button'
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true
      try {
        const res = await window.deepe.experienceEdit(card.id, card.revision, d)
        if (res.ok && res.card) {
          editingCardId = null
          editDraft = null
          editConflictLatest = null
          openDetail = await window.deepe.experienceGet(card.id)
          setNotice('Изменения сохранены. Предыдущая версия добавлена в историю.', 'ok')
        } else if (res.conflict && res.latest) {
          editConflictLatest = res.latest
          setNotice(res.error || 'Конфликт версий: запись изменилась параллельно.', 'danger')
        } else {
          setNotice(res.error || 'Не удалось сохранить изменения.', 'danger')
        }
      } catch {
        setNotice('Не удалось сохранить изменения.', 'danger')
      }
      if (!destroyed) void renderCardsList(false)
    })

    const cancelBtn = el('button', 'exp-btn sm', 'Отмена')
    cancelBtn.type = 'button'
    cancelBtn.addEventListener('click', () => {
      editingCardId = null
      editDraft = null
      editConflictLatest = null
      void renderCardsList(false)
    })

    btns.append(saveBtn, cancelBtn)
    form.append(btns)
    return form
  }

  async function renderCardsList(archivedMode: boolean): Promise<void> {
    if (destroyed || activeTab !== (archivedMode ? 'archive' : 'knowledge')) return
    const queryObj = archivedMode ? archiveQuery : knowledgeQuery
    const focusId = queryObj.focusId
    const token = ++tabLoadSeq
    const focused = document.activeElement
    const prevSearch = focused instanceof HTMLInputElement && focused.type === 'search' ? focused : null
    const caret = prevSearch?.selectionStart ?? null
    let page: ExperienceListPage
    try {
      page = await window.deepe.experienceList(queryObj)
    } catch {
      if (destroyed || token !== tabLoadSeq) return
      contentHost.replaceChildren(el('div', 'exp-banner danger', 'Не удалось загрузить список записей.'))
      return
    }
    if (destroyed || activeTab !== (archivedMode ? 'archive' : 'knowledge') || token !== tabLoadSeq) return
    queryObj.page = page.page
    delete queryObj.focusId
    const restoreSearchFocus = (): void => {
      if (!prevSearch) return
      const next = contentHost.querySelector<HTMLInputElement>('input[type="search"]')
      if (!next) return
      next.focus()
      if (caret !== null) {
        const pos = Math.max(0, Math.min(caret, next.value.length))
        try { next.setSelectionRange(pos, pos) } catch { /* ignore */ }
      }
    }

    const frag = document.createDocumentFragment()

    // Панель поиска и фильтров (без кнопки создания новой карточки!)
    const toolbar = el('div', 'exp-toolbar')
    const searchInput = el('input', 'exp-input grow')
    searchInput.type = 'search'
    searchInput.placeholder = archivedMode ? 'Поиск в архиве…' : 'Поиск по задачам, ошибкам, решениям и тегам…'
    searchInput.value = queryObj.query ?? ''
    searchInput.addEventListener('input', () => {
      queryObj.query = searchInput.value
      queryObj.page = 1
      if (searchTimer) clearTimeout(searchTimer)
      searchTimer = setTimeout(() => {
        searchTimer = null
        void renderCardsList(archivedMode)
      }, 220)
    })
    toolbar.append(searchInput)

    const kindSel = el('select', 'exp-select')
    for (const [val, lbl] of [
      ['all', 'Все типы'],
      ['repair', 'Разбор ошибки'],
      ['success', 'Удачный способ']
    ] as const) {
      const opt = document.createElement('option')
      opt.value = val
      opt.textContent = lbl
      if ((queryObj.kind ?? 'all') === val) opt.selected = true
      kindSel.append(opt)
    }
    kindSel.addEventListener('change', () => {
      queryObj.kind = kindSel.value as ExperienceListQuery['kind']
      queryObj.page = 1
      void renderCardsList(archivedMode)
    })
    toolbar.append(kindSel)

    if (page.allTags.length > 0) {
      const tagSel = el('select', 'exp-select')
      const allOpt = document.createElement('option')
      allOpt.value = ''
      allOpt.textContent = 'Все теги'
      tagSel.append(allOpt)
      for (const t of page.allTags) {
        const opt = document.createElement('option')
        opt.value = t
        opt.textContent = `#${t}`
        if (queryObj.tag === t) opt.selected = true
        tagSel.append(opt)
      }
      tagSel.addEventListener('change', () => {
        queryObj.tag = tagSel.value
        queryObj.page = 1
        void renderCardsList(archivedMode)
      })
      toolbar.append(tagSel)
    }

    if (!archivedMode) {
      const statusSel = el('select', 'exp-select')
      for (const [val, lbl] of [
        ['all', 'Все статусы'],
        ['active', 'Актуальные'],
        ['needs_review', 'Требуют пересмотра'],
        ['stale', 'Признаки устаревания']
      ] as const) {
        const opt = document.createElement('option')
        opt.value = val
        opt.textContent = lbl
        if ((queryObj.status ?? 'all') === val) opt.selected = true
        statusSel.append(opt)
      }
      statusSel.addEventListener('change', () => {
        queryObj.status = statusSel.value as ExperienceListQuery['status']
        queryObj.page = 1
        void renderCardsList(false)
      })
      toolbar.append(statusSel)

      const sortSel = el('select', 'exp-select')
      for (const [val, lbl] of [
        ['updated', 'Сначала свежие'],
        ['successes', 'По эффективности'],
        ['confidence', 'По доверию'],
        ['applied', 'По применениям']
      ] as const) {
        const opt = document.createElement('option')
        opt.value = val
        opt.textContent = lbl
        if ((queryObj.sort ?? 'updated') === val) opt.selected = true
        sortSel.append(opt)
      }
      sortSel.addEventListener('change', () => {
        queryObj.sort = sortSel.value as ExperienceListQuery['sort']
        queryObj.page = 1
        void renderCardsList(false)
      })
      toolbar.append(sortSel)

      const pinPill = el('label', 'exp-check-pill')
      const pinChk = document.createElement('input')
      pinChk.type = 'checkbox'
      pinChk.checked = Boolean(queryObj.pinnedOnly)
      pinChk.addEventListener('change', () => {
        queryObj.pinnedOnly = pinChk.checked
        queryObj.page = 1
        void renderCardsList(false)
      })
      pinPill.append(pinChk, document.createTextNode('Закреплённые'))
      toolbar.append(pinPill)

      const editPill = el('label', 'exp-check-pill')
      const editChk = document.createElement('input')
      editChk.type = 'checkbox'
      editChk.checked = Boolean(queryObj.userEditedOnly)
      editChk.addEventListener('change', () => {
        queryObj.userEditedOnly = editChk.checked
        queryObj.page = 1
        void renderCardsList(false)
      })
      editPill.append(editChk, document.createTextNode('Правки пользователя'))
      toolbar.append(editPill)
    }

    frag.append(toolbar)

    if (page.items.length === 0) {
      const msg = (queryObj.query || queryObj.tag || queryObj.pinnedOnly || queryObj.userEditedOnly || (queryObj.status && queryObj.status !== 'all') || (queryObj.kind && queryObj.kind !== 'all'))
        ? 'По выбранным фильтрам записей не найдено.'
        : (archivedMode
            ? 'Архив пуст. Устаревшие или заменённые записи будут храниться здесь.'
            : 'База знаний пока пуста. Дипи накапливает проверенный опыт автоматически во время решения задач.')
      frag.append(el('div', 'exp-empty', msg))
      contentHost.replaceChildren(frag)
      restoreSearchFocus()
      return
    }

    const list = el('div', 'exp-list')
    for (const item of page.items) {
      const isOpen = openCardId === item.id
      const cardEl = el('div', `exp-card${isOpen ? ' open' : ''}`)

      const head = el('div', 'exp-card-head')
      const titleCol = el('div')
      titleCol.style.minWidth = '0'
      titleCol.append(el('div', 'exp-card-title', item.title))

      const badges = el('div', 'exp-card-meta')
      badges.style.marginTop = '4px'
      badges.append(el('span', 'exp-badge', item.kind === 'repair' ? 'Разбор ошибки' : 'Удачный способ'))
      if (item.fromLessons) badges.append(el('span', 'exp-badge', 'Импортировано из уроков'))
      if (item.pinned) badges.append(el('span', 'exp-badge accent', 'Закреплено'))
      if (item.userEdited) badges.append(el('span', 'exp-badge accent', 'Исправлено пользователем'))
      if (archivedMode) {
        badges.append(el('span', 'exp-badge', 'В архиве'))
      } else if (item.needsReview) {
        badges.append(el('span', 'exp-badge warn', 'Требует пересмотра'))
      } else if (item.stalenessCount > 0) {
        badges.append(el('span', 'exp-badge warn', 'Устаревает'))
      } else {
        badges.append(el('span', 'exp-badge ok', 'Активна'))
      }
      badges.append(
        el('span', undefined, `Доверие: ${fmtConfidence(item.confidence)}`),
        el('span', undefined, `Применений: ${item.appliedCount}`),
        el('span', undefined, archivedMode ? `В архиве с ${fmtShortDate(item.archivedAt)}` : `Последнее: ${fmtShortDate(item.lastUsedAt)}`)
      )
      titleCol.append(badges)

      if (item.tags.length > 0) {
        const tagsRow = el('div', 'exp-tags')
        tagsRow.style.marginTop = '5px'
        for (const t of item.tags) tagsRow.append(el('span', 'exp-tag', `#${t}`))
        titleCol.append(tagsRow)
      }

      const toggleBtn = el('button', 'exp-btn ghost sm', isOpen ? 'Свернуть' : 'Открыть')
      toggleBtn.type = 'button'
      const toggleOpen = async (): Promise<void> => {
        if (openCardId === item.id) {
          openCardId = null
          openDetail = null
          editingCardId = null
          versionsOpenFor = null
          confirmDeleteFor = null
          void renderCardsList(archivedMode)
          return
        }
        openCardId = item.id
        openDetail = null
        editingCardId = null
        versionsOpenFor = null
        confirmDeleteFor = null
        const seq = ++openDetailSeq
        try {
          const detail = await window.deepe.experienceGet(item.id)
          if (seq !== openDetailSeq || openCardId !== item.id) return
          if (!detail) {
            openCardId = null
            setNotice('Запись не найдена или была удалена.', 'danger')
          } else {
            openDetail = detail
          }
        } catch {
          if (seq !== openDetailSeq || openCardId !== item.id) return
          openCardId = null
          setNotice('Не удалось загрузить карточку.', 'danger')
        }
        if (!destroyed) void renderCardsList(archivedMode)
      }
      head.addEventListener('click', () => void toggleOpen())
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void toggleOpen()
      })

      head.append(titleCol, toggleBtn)
      cardEl.append(head)

      if (isOpen && openDetail && openDetail.card.id === item.id) {
        cardEl.append(renderCardDetailBody(openDetail, archivedMode))
      }

      list.append(cardEl)
    }
    frag.append(list)

    // Пагинация
    const totalPages = Math.max(1, Math.ceil(page.total / page.pageSize))
    if (totalPages > 1) {
      const pager = el('div', 'exp-pager')
      pager.append(el('span', undefined, `Показано ${page.items.length} из ${page.total} · стр. ${page.page} из ${totalPages}`))
      const btns = el('div', 'exp-actions')
      const prevBtn = el('button', 'exp-btn sm', 'Назад')
      prevBtn.type = 'button'
      prevBtn.disabled = page.page <= 1
      prevBtn.addEventListener('click', () => {
        queryObj.page = Math.max(1, page.page - 1)
        void renderCardsList(archivedMode)
      })
      const nextBtn = el('button', 'exp-btn sm', 'Вперёд')
      nextBtn.type = 'button'
      nextBtn.disabled = page.page >= totalPages
      nextBtn.addEventListener('click', () => {
        queryObj.page = Math.min(totalPages, page.page + 1)
        void renderCardsList(archivedMode)
      })
      btns.append(prevBtn, nextBtn)
      pager.append(btns)
      frag.append(pager)
    }

    contentHost.replaceChildren(frag)
    if (focusId && openCardId === focusId) {
      contentHost.querySelector('.exp-card.open')?.scrollIntoView({ block: 'start' })
    } else {
      restoreSearchFocus()
    }
  }

  /* ------------------- Вкладка 3: «Предложения» ------------------- */

  async function renderProposalsTab(): Promise<void> {
    const token = ++tabLoadSeq
    contentHost.replaceChildren(el('div', 'exp-empty', 'Загрузка предложений…'))
    let views: ExperienceProposalView[]
    try {
      views = await window.deepe.experienceProposals(proposalFilter === 'all' ? undefined : proposalFilter)
    } catch {
      if (destroyed || activeTab !== 'proposals' || token !== tabLoadSeq) return
      contentHost.replaceChildren(el('div', 'exp-banner danger', 'Не удалось загрузить предложения.'))
      return
    }
    if (destroyed || activeTab !== 'proposals' || token !== tabLoadSeq) return
    if (proposalFilter === 'pending') updateProposalsBadge(views.length)

    const frag = document.createDocumentFragment()
    const filterRow = el('div', 'exp-toolbar')
    for (const [val, lbl] of [
      ['pending', 'Ожидающие'],
      ['accepted', 'Принятые'],
      ['rejected', 'Отклонённые'],
      ['all', 'Все']
    ] as const) {
      const btn = el('button', `exp-btn sm${proposalFilter === val ? ' primary' : ''}`, lbl)
      btn.type = 'button'
      btn.addEventListener('click', () => {
        proposalFilter = val
        void renderProposalsTab()
      })
      filterRow.append(btn)
    }
    frag.append(filterRow)

    if (views.length === 0) {
      frag.append(el('div', 'exp-empty', proposalFilter === 'pending'
        ? 'Ожидающих предложений нет. Они появляются после еженедельной или ручной ревизии базы опыта.'
        : 'Предложений в этой категории пока нет.'))
      contentHost.replaceChildren(frag)
      return
    }

    const list = el('div', 'exp-list')
    for (const v of views) {
      const p = v.proposal
      const card = el('div', 'exp-card')

      const head = el('div', 'exp-panel-head')
      const badges = el('div', 'exp-card-meta')
      badges.append(el('span', 'exp-badge accent', PROPOSAL_KIND_LABELS[p.kind] ?? p.kind))
      if (p.status === 'accepted') badges.append(el('span', 'exp-badge ok', 'Принято'))
      else if (p.status === 'rejected') badges.append(el('span', 'exp-badge', 'Отклонено'))
      else if (v.stale) badges.append(el('span', 'exp-badge warn', 'Карточка изменилась'))
      badges.append(el('span', undefined, fmtDate(p.createdAt)))
      head.append(badges)
      card.append(head)

      card.append(el('div', 'exp-field-value', p.reason))
      card.append(el('div', 'exp-setting-help', proposalConsequence(v)))

      // Связанные карточки
      const linksRow = el('div', 'exp-card-meta')
      linksRow.append(el('span', 'exp-field-label', 'Затронутые записи:'))
      for (const id of p.cardIds) {
        const sum = v.cards[id]
        if (sum) {
          const link = el('button', 'exp-link-btn', sum.title)
          link.type = 'button'
          link.addEventListener('click', () => openSpecificCard(id))
          linksRow.append(link)
        } else {
          linksRow.append(el('span', undefined, `Запись удалена (${id.slice(0, 8)})`))
        }
      }
      card.append(linksRow)

      // Сравнение «Было → Станет»
      if (v.diff.length > 0) {
        const diffBox = el('div', 'exp-diff')
        for (const row of v.diff) {
          const r = el('div', 'exp-diff-row')
          r.append(el('div', 'exp-field-label', FIELD_LABELS[row.field] ?? row.field))
          if (row.before) r.append(el('div', 'exp-diff-before', `Было: ${row.before}`))
          if (row.after) r.append(el('div', 'exp-diff-after', `Станет: ${row.after}`))
          diffBox.append(r)
        }
        card.append(diffBox)
      }

      if (p.status === 'pending') {
        const actions = el('div', 'exp-actions')
        if (v.actionable) {
          const acceptBtn = el('button', 'exp-btn primary sm', 'Принять')
          acceptBtn.type = 'button'
          acceptBtn.disabled = busyProposalId === p.id
          acceptBtn.addEventListener('click', async () => {
            if (busyProposalId) return
            busyProposalId = p.id
            acceptBtn.disabled = true
            try {
              const res = await window.deepe.experienceAcceptProposal(p.id)
              if (res.status === 'applied') setNotice('Предложение применено.', 'ok')
              else if (res.status === 'conflict') setNotice('Карточка изменилась или закреплена — предложение нельзя применить автоматически.', 'danger')
              else setNotice('Не удалось применить предложение.', 'danger')
            } catch {
              setNotice('Не удалось применить предложение.', 'danger')
            } finally {
              busyProposalId = null
            }
            if (!destroyed) void renderProposalsTab()
          })
          actions.append(acceptBtn)
        } else {
          // Для review/contradiction/устаревших не показываем «Принять» — даём понятный отдельный сценарий.
          const firstId = p.cardIds[0]
          if (firstId && v.cards[firstId]) {
            const openBtn = el('button', 'exp-btn sm', 'Открыть карточку')
            openBtn.type = 'button'
            openBtn.addEventListener('click', () => void openSpecificCard(firstId))
            actions.append(openBtn)
          }
          const resolveBtn = el('button', 'exp-btn sm', 'Отметить решённым')
          resolveBtn.type = 'button'
          resolveBtn.disabled = busyProposalId === p.id
          resolveBtn.addEventListener('click', async () => {
            if (busyProposalId) return
            busyProposalId = p.id
            resolveBtn.disabled = true
            try {
              const res = await window.deepe.experienceResolveProposal(p.id)
              if (res.status === 'resolved') setNotice('Предложение отмечено как решённое.', 'ok')
              else setNotice('Предложение уже недоступно.', 'danger')
            } catch {
              setNotice('Не удалось отметить предложение.', 'danger')
            } finally {
              busyProposalId = null
            }
            if (!destroyed) void renderProposalsTab()
          })
          actions.append(resolveBtn)
        }

        const rejectBtn = el('button', 'exp-btn ghost sm', 'Отклонить')
        rejectBtn.type = 'button'
        rejectBtn.disabled = busyProposalId === p.id
        rejectBtn.addEventListener('click', async () => {
          if (busyProposalId) return
          busyProposalId = p.id
          rejectBtn.disabled = true
          try {
            const res = await window.deepe.experienceRejectProposal(p.id)
            if (res.status === 'rejected') setNotice('Предложение отклонено.', 'accent')
            else setNotice('Предложение уже недоступно.', 'danger')
          } catch {
            setNotice('Не удалось отклонить предложение.', 'danger')
          } finally {
            busyProposalId = null
          }
          if (!destroyed) void renderProposalsTab()
        })
        actions.append(rejectBtn)
        card.append(actions)
      }

      list.append(card)
    }
    frag.append(list)
    contentHost.replaceChildren(frag)
  }

  /* ------------------- Вкладка 4: «Отчёты» ------------------- */

  let progressBannerHost: HTMLElement | null = null

  function renderReviewProgressBanner(): void {
    if (!progressBannerHost) return
    progressBannerHost.replaceChildren()
    if (!reviewProgress.running) return
    const box = el('div', 'exp-panel')
    const head = el('div', 'exp-panel-head')
    head.append(el('div', 'exp-panel-title', reviewProgress.detail || 'Выполняется ревизия базы опыта…'))
    const cancelBtn = el('button', 'exp-btn danger sm', 'Отменить')
    cancelBtn.type = 'button'
    cancelBtn.addEventListener('click', () => {
      cancelBtn.disabled = true
      cancelBtn.textContent = 'Отмена…'
      window.deepe.experienceCancelReview()
    })
    head.append(cancelBtn)
    box.append(head, el('div', 'exp-progress-bar'))
    progressBannerHost.append(box)
  }

  async function renderReportsTab(): Promise<void> {
    const token = ++tabLoadSeq
    contentHost.replaceChildren(el('div', 'exp-empty', 'Загрузка отчётов ревизии…'))
    let view: ExperienceReportsView
    try {
      view = await window.deepe.experienceReports()
    } catch {
      if (destroyed || activeTab !== 'reports' || token !== tabLoadSeq) return
      contentHost.replaceChildren(el('div', 'exp-banner danger', 'Не удалось загрузить отчёты ревизий.'))
      return
    }
    if (destroyed || activeTab !== 'reports' || token !== tabLoadSeq) return
    reviewProgress = view.progress

    const frag = document.createDocumentFragment()

    // Панель ручного запуска ревизии с честным предупреждением о расходах API
    const runBox = el('div', 'exp-panel')
    const runHead = el('div', 'exp-panel-head')
    const runTxt = el('div', 'exp-setting-text')
    runTxt.append(
      el('div', 'exp-panel-title', 'Ревизия базы опыта'),
      el('div', 'exp-setting-help', 'Локальный поиск дубликатов и устаревших записей бесплатен. При включённом автообучении спорные пары могут уточняться через API DeepSeek в пределах вашего дневного бюджета.')
    )
    const runBtn = el('button', 'exp-btn primary', reviewProgress.running ? 'Ревизия выполняется…' : 'Запустить ревизию')
    runBtn.type = 'button'
    runBtn.disabled = reviewProgress.running
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true
      try {
        const res = await window.deepe.experienceRunReview()
        if (res.status === 'already_running') setNotice('Ревизия уже выполняется.', 'accent')
        else if (res.status === 'skipped' && res.reason === 'disabled') setNotice('Обучение выключено в настройках.', 'danger')
        else if (res.status === 'completed' || res.status === 'partial') setNotice('Ревизия завершена.', 'ok')
        else if (res.status === 'error' || res.status === 'aborted') setNotice('Ревизия не завершена. Подробности в журнале отчётов.', 'danger')
        else setNotice('Ревизия не запущена.', 'accent')
      } catch {
        setNotice('Не удалось запустить ревизию.', 'danger')
      }
      if (!destroyed) void renderReportsTab()
    })
    runHead.append(runTxt, runBtn)
    runBox.append(runHead)
    frag.append(runBox)

    progressBannerHost = el('div')
    renderReviewProgressBanner()
    frag.append(progressBannerHost)

    if (view.reports.length === 0) {
      frag.append(el('div', 'exp-empty', 'Отчётов ревизии пока нет. Нажмите «Запустить ревизию», чтобы проверить накопленные записи.'))
      contentHost.replaceChildren(frag)
      return
    }

    const list = el('div', 'exp-list')
    for (const r of view.reports) {
      const card = el('div', 'exp-card')
      const head = el('div', 'exp-panel-head')
      const meta = el('div', 'exp-card-meta')
      const statusCls = r.status === 'completed' ? 'ok' : r.status === 'partial' ? 'warn' : 'danger'
      meta.append(
        el('span', `exp-badge ${statusCls}`, REPORT_STATUS_LABELS[r.status] ?? r.status),
        el('span', undefined, fmtDate(r.startedAt)),
        el('span', undefined, `Длительность: ${fmtDuration(r.startedAt, r.finishedAt)}`)
      )
      head.append(meta)
      if (r.usedLlm || r.costUsd > 0) {
        head.append(el('span', 'exp-badge', `API: ${fmtUsd(r.costUsd)} (${r.tokensIn + r.tokensOut} ток.)`))
      } else {
        head.append(el('span', 'exp-badge', 'Локально ($0.00)'))
      }
      card.append(head)

      const nums = [
        `Проверено: ${r.checkedCount}`,
        `Дубликатов: ${r.duplicates.length}`,
        `Противоречий: ${r.contradictions.length}`,
        `Устаревающих: ${r.staleIds.length}`,
        `Повторных неудач: ${r.repeatedFailureIds.length}`,
        `Изменений приоритета: ${r.priorityChanges.length}`,
        `В архив: ${r.archived.length}`,
        `Предложений: ${r.proposalIds.length}`
      ].join(' · ')
      card.append(el('div', 'exp-card-meta', nums))

      const titleOf = (id: string): string => view.cardTitles[id] ?? `запись ${id.slice(0, 8)}…`
      const appendLinks = (label: string, ids: string[]): void => {
        if (ids.length === 0) return
        const row = el('div', 'exp-card-meta')
        row.append(el('span', 'exp-field-label', `${label}:`))
        for (const id of ids.slice(0, 8)) {
          const btn = el('button', 'exp-link-btn', titleOf(id))
          btn.type = 'button'
          btn.addEventListener('click', () => void openSpecificCard(id))
          row.append(btn)
        }
        if (ids.length > 8) row.append(el('span', undefined, `и ещё ${ids.length - 8}`))
        card.append(row)
      }
      appendLinks('Устаревающие записи', r.staleIds)
      appendLinks('Повторные неудачи', r.repeatedFailureIds)

      const pairs: Array<{ label: string; items: typeof r.duplicates }> = [
        { label: 'Дубликаты', items: r.duplicates },
        { label: 'Противоречия', items: r.contradictions },
        { label: 'Разные контексты', items: r.differentContexts ?? [] }
      ]
      for (const group of pairs) {
        if (group.items.length === 0) continue
        const box = el('div', 'exp-setting-help')
        box.style.whiteSpace = 'pre-line'
        box.textContent = `${group.label}:\n` + group.items
          .slice(0, 8)
          .map(p => `• ${p.cardIds.map(titleOf).join(' ↔ ')} — ${p.reason}`)
          .join('\n')
        card.append(box)
      }

      if (r.archived.length > 0) {
        const archRow = el('div', 'exp-card-meta')
        archRow.append(el('span', 'exp-field-label', 'Отправлено в архив:'))
        for (const a of r.archived.slice(0, 6)) {
          const btn = el('button', 'exp-link-btn', a.title)
          btn.type = 'button'
          btn.addEventListener('click', () => void openSpecificCard(a.id))
          archRow.append(btn)
        }
        card.append(archRow)
      }

      if (r.proposalIds.length > 0) {
        const propBtn = el('button', 'exp-link-btn', `Открыть созданные предложения (${r.proposalIds.length})`)
        propBtn.type = 'button'
        propBtn.addEventListener('click', () => {
          proposalFilter = 'pending'
          switchTab('proposals')
        })
        card.append(propBtn)
      }

      if (r.errors.length > 0) {
        card.append(el('div', 'exp-setting-help', `Замечания: ${r.errors.join(', ')}`))
      }

      list.append(card)
    }
    frag.append(list)
    contentHost.replaceChildren(frag)
  }

  /* ------------------- Навигация и обновление ------------------- */

  async function renderActiveTab(): Promise<void> {
    if (destroyed) return
    progressBannerHost = null
    if (activeTab === 'overview') {
      await renderOverviewTab()
      return
    }
    const vals = getValues()
    const memOn = vals['memory.enabled'] !== false
    const learnOn = memOn && vals['memory.learn'] !== false
    if (!learnOn) {
      const banner = el('div', 'exp-banner warn')
      banner.append(el('span', undefined, !memOn
        ? 'Память между чатами выключена — раздел «Опыт» недоступен.'
        : 'Использование опыта выключено в настройках обучения.'))
      const btn = el('button', 'exp-btn primary sm', 'Включить')
      btn.type = 'button'
      btn.addEventListener('click', () => {
        if (!memOn) onSet('memory.enabled', true)
        onSet('memory.learn', true)
        setTimeout(() => { if (!destroyed) void renderActiveTab() }, 80)
      })
      banner.append(btn)
      contentHost.replaceChildren(banner)
      return
    }
    if (activeTab === 'knowledge') await renderCardsList(false)
    else if (activeTab === 'proposals') await renderProposalsTab()
    else if (activeTab === 'reports') await renderReportsTab()
    else await renderCardsList(true)
  }

  async function openSpecificCard(cardId: string): Promise<void> {
    const seq = ++openDetailSeq
    let detail: ExperienceCardDetail | null
    try {
      detail = await window.deepe.experienceGet(cardId)
    } catch {
      if (destroyed || seq !== openDetailSeq) return
      setNotice('Не удалось открыть запись.', 'danger')
      return
    }
    if (destroyed || seq !== openDetailSeq) return
    if (!detail) {
      setNotice('Запись не найдена или была удалена.', 'danger')
      return
    }
    const isArch = detail.card.archivedAt !== null
    openCardId = cardId
    openDetail = detail
    editingCardId = null
    versionsOpenFor = null
    confirmDeleteFor = null
    if (searchTimer) clearTimeout(searchTimer)
    const query = isArch ? archiveQuery : knowledgeQuery
    query.focusId = cardId
    activeTab = isArch ? 'archive' : 'knowledge'
    if (activeTab === 'knowledge') {
      knowledgeQuery.query = ''
      knowledgeQuery.kind = 'all'
      knowledgeQuery.tag = ''
      knowledgeQuery.status = 'all'
      knowledgeQuery.pinnedOnly = false
      knowledgeQuery.userEditedOnly = false
      knowledgeQuery.page = 1
    } else {
      archiveQuery.query = ''
      archiveQuery.kind = 'all'
      archiveQuery.tag = ''
      archiveQuery.page = 1
    }
    syncTabSelection()
    await renderActiveTab()
  }

  syncTabSelection()
  void renderActiveTab()

  return {
    root,
    refresh: () => {
      if (destroyed) return
      if (settingsOpen) renderSettingsDrawer()
      // При обновлении данных сохраняем выбранную вкладку и не сбрасываем открытый черновик редактирования!
      if (!editingCardId) void renderActiveTab()
    },
    openCard: (cardId: string) => {
      void openSpecificCard(cardId)
    },
    openTab: (tab: ExperienceTabId) => {
      switchTab(tab)
    },
    updateProgress: (progress: ExperienceReviewProgress) => {
      reviewProgress = progress
      if (activeTab === 'reports') {
        if (progress.running) renderReviewProgressBanner()
        else void renderReportsTab()
      }
    },
    destroy: () => {
      destroyed = true
      tabLoadSeq += 1
      openDetailSeq += 1
      if (searchTimer) {
        clearTimeout(searchTimer)
        searchTimer = null
      }
    }
  }
}
