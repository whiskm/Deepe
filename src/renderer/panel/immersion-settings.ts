/**
 * Настройки → Погружение: состав участников (карточки с моделью и уровнем), раунды проверки,
 * ведущая Дипи, лимиты режима (шаги, консультации, расходы) и действие «Без лимитов приложения».
 */
import {
  PROFILE_LABELS,
  cardId,
  deepeCompatible,
  initialCalls,
  levelLabel,
  maxLevel,
  noAppLimits,
  paramsOf,
  participantsOf,
  profileById,
  type AdvisorCard,
  type EffortChoice,
  type ImmersionConfig,
  type ImmersionParams,
  type ImmersionProfile,
  type ModelInfo
} from '../../shared/immersion'

type Values = Record<string, string | number | boolean>

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function option(select: HTMLSelectElement, value: string, label: string, disabled = false): void {
  const o = el('option', undefined, label)
  o.value = value
  o.disabled = disabled
  select.append(o)
}

const ONE_CALL_NOTE = 'Может быть превышен не больше чем на один вызов'

export function buildImmersionSettings(getValues: () => Values): HTMLElement {
  const card = el('div', 'section imm-settings')
  card.dataset.section = 'immersion'
  /** редактируемый профиль погружения */
  let cfg: ImmersionProfile | null = null
  let models: ModelInfo[] = []

  const chatModel = (): string => String(getValues()['model.chatModel'] ?? 'deepseek-flash')
  const chatEffortLabel = (): string =>
    getValues()['model.thinking'] === false ? 'без размышления' : String(getValues()['model.reasoningEffort'] ?? 'high')
  const info = (id: string): ModelInfo | undefined => models.find((m) => m.id === id)

  const save = (next: ImmersionProfile, rerender = false): void => {
    cfg = next
    void window.deepe.immersionProfile({ op: 'update', id: next.id, params: paramsOf(next) }).then((res) => {
      if (!res.ok) return
      cfg = profileById(res.config, next.id)
      if (rerender) render()
      else refreshCounts()
    })
  }

  let countsEl: HTMLElement | null = null
  const refreshCounts = (): void => {
    if (!cfg || !countsEl) return
    const n = initialCalls(cfg)
    countsEl.textContent = cfg.consult.mode === 'off' ? `Вызовов на начальный ответ: ${n}` : `Вызовов: на старте — ${n}, дальше по задаче`
  }

  /** Поле «Модель» карточки советника. */
  const modelSelect = (current: string, onPick: (id: string) => void): HTMLSelectElement => {
    const select = el('select', 'imm-model')
    option(select, '', `Как в обычном чате (${chatModel()})`)
    for (const m of models) option(select, m.id, m.id)
    if (current && !models.some((m) => m.id === current)) option(select, current, `${current} (нет в списке API)`)
    select.value = current
    select.addEventListener('change', () => onPick(select.value))
    return select
  }

  /** Поле «Уровень размышления»: уровни выбранной модели из /models или документации. */
  const effortSelect = (model: string, current: EffortChoice, onPick: (e: EffortChoice) => void): { select: HTMLSelectElement; warn: HTMLElement } => {
    const m = info(model || chatModel())
    const select = el('select', 'imm-effort')
    const warn = el('div', 'imm-card-warn')
    warn.hidden = true
    if (m && m.levels.length === 0) {
      option(select, 'inherit', 'Уровень задаёт модель')
      select.value = 'inherit'
      select.disabled = true
      return { select, warn }
    }
    option(select, 'inherit', `Как в обычном чате (${chatEffortLabel()})`)
    if (!m || m.canDisable) option(select, 'none', levelLabel('none'))
    for (const level of m?.levels ?? ['low', 'high', 'max']) option(select, level, levelLabel(level))
    const available = Array.from(select.options).some((o) => o.value === current)
    if (!available) {
      // после смены модели прежний уровень недоступен: просим выбрать в этой карточке
      option(select, current, `${levelLabel(current)} — недоступен`, true)
      warn.textContent = `У модели ${model || chatModel()} нет уровня «${levelLabel(current)}». Выбери доступный.`
      warn.hidden = false
      select.classList.add('invalid')
    }
    select.value = current
    select.addEventListener('change', () => onPick(select.value as EffortChoice))
    return { select, warn }
  }

  const advisorCard = (label: string, c: AdvisorCard, onChange: (next: AdvisorCard | null) => void, canDelete: boolean): HTMLElement => {
    const row = el('div', 'imm-card')
    row.append(el('span', 'imm-num', label))
    const fields = el('div', 'imm-card-fields')
    const modelWrap = el('label', 'imm-field')
    modelWrap.append(el('span', 'imm-field-label', 'Модель'), modelSelect(c.model, (id) => onChange({ ...c, model: id })))
    const { select, warn } = effortSelect(c.model, c.effort, (e) => onChange({ ...c, effort: e }))
    const effortWrap = el('label', 'imm-field')
    effortWrap.append(el('span', 'imm-field-label', 'Уровень размышления'), select)
    fields.append(modelWrap, effortWrap)
    row.append(fields)
    const del = el('button', 'imm-icon', '✕')
    del.title = 'Удалить'
    del.disabled = !canDelete
    del.addEventListener('click', () => onChange(null))
    row.append(del, warn)
    return row
  }

  const render = (): void => {
    if (!cfg) return
    const c = cfg
    card.replaceChildren()
    const head = el('div', 'section-head')
    head.append(el('div', 'section-title', 'Погружение'), el('div', 'badge', 'эксперимент'))
    card.append(head)
    card.append(
      el(
        'div',
        'section-desc',
        'Аналитики готовят варианты, проверяющие ищут в них ошибки, Дипи сверяет и отвечает сама. Каждое обращение к участнику — отдельный запрос к модели, ключ API один на всех. Тумблер — под полем ввода в чате.'
      )
    )
    countsEl = el('div', 'imm-counts')
    card.append(countsEl)
    refreshCounts()
    const labels = participantsOf(c)
    const labelOf = (id: string): string => labels.find((p) => p.cardId === id)?.label ?? '?'

    // аналитики
    const analysts = el('div', 'imm-group')
    analysts.append(el('div', 'imm-group-title', 'Аналитики'))
    c.analysts.forEach((a, i) => {
      analysts.append(
        advisorCard(
          labelOf(a.id),
          a,
          (next) => {
            const list = [...c.analysts]
            if (next) list[i] = next
            else list.splice(i, 1)
            save({ ...c, analysts: list }, true)
          },
          c.analysts.length > 1
        )
      )
    })
    const addAnalyst = el('button', 'tool-btn', '＋ Аналитик')
    addAnalyst.addEventListener('click', () => save({ ...c, analysts: [...c.analysts, { id: cardId('a'), model: '', effort: 'inherit' }] }, true))
    analysts.append(addAnalyst)
    card.append(analysts)

    // раунды проверки
    const rounds = el('div', 'imm-group')
    rounds.append(el('div', 'imm-group-title', 'Раунды проверки'))
    if (c.rounds.length === 0) rounds.append(el('div', 'imm-empty', 'Раундов нет: Дипи получит варианты без проверки.'))
    c.rounds.forEach((round, r) => {
      const box = el('div', 'imm-round')
      const rh = el('div', 'imm-round-head')
      rh.append(el('span', 'imm-round-title', `Раунд ${r + 1}`))
      const dup = el('button', 'tool-btn', 'Дублировать')
      dup.title = 'Копия раунда с независимыми карточками'
      dup.addEventListener('click', () => {
        const copy = { id: cardId('r'), reviewers: round.reviewers.map((p) => ({ ...p, id: cardId('p') })) }
        const list = [...c.rounds]
        list.splice(r + 1, 0, copy)
        save({ ...c, rounds: list }, true)
      })
      const delRound = el('button', 'tool-btn', 'Удалить раунд')
      delRound.addEventListener('click', () => save({ ...c, rounds: c.rounds.filter((_, k) => k !== r) }, true))
      rh.append(dup, delRound)
      box.append(rh)
      round.reviewers.forEach((p, i) => {
        box.append(
          advisorCard(
            labelOf(p.id),
            p,
            (next) => {
              const reviewers = [...round.reviewers]
              if (next) reviewers[i] = next
              else reviewers.splice(i, 1)
              const list = c.rounds.map((x, k) => (k === r ? { ...x, reviewers } : x)).filter((x) => x.reviewers.length > 0)
              save({ ...c, rounds: list }, true)
            },
            true
          )
        )
      })
      const addReviewer = el('button', 'tool-btn', '＋ Проверяющий')
      addReviewer.addEventListener('click', () => {
        const list = c.rounds.map((x, k) => (k === r ? { ...x, reviewers: [...x.reviewers, { id: cardId('p'), model: '', effort: 'inherit' as EffortChoice }] } : x))
        save({ ...c, rounds: list }, true)
      })
      box.append(addReviewer)
      rounds.append(box)
    })
    const addRound = el('button', 'tool-btn', '＋ Раунд')
    addRound.addEventListener('click', () => save({ ...c, rounds: [...c.rounds, { id: cardId('r'), reviewers: [{ id: cardId('p'), model: '', effort: 'inherit' }] }] }, true))
    rounds.append(addRound)
    card.append(rounds)

    // ведущая Дипи
    const lead = el('div', 'imm-group')
    lead.append(el('div', 'imm-group-title', 'Дипи (ведущая)'))
    const dc = el('div', 'imm-card')
    dc.append(el('span', 'imm-num', 'Дипи'))
    const fields = el('div', 'imm-card-fields')
    const ms = el('select', 'imm-model')
    const chatInfo = info(chatModel())
    option(ms, '', `Как в обычном чате (${chatModel()})${deepeCompatible(chatInfo) ? '' : ' — несовместима'}`, !deepeCompatible(chatInfo))
    for (const m of models) option(ms, m.id, deepeCompatible(m) ? m.id : `${m.id} — несовместима`, !deepeCompatible(m))
    ms.value = c.deepe.model
    ms.addEventListener('change', () => save({ ...c, deepe: { ...c.deepe, model: ms.value } }, true))
    const mw = el('label', 'imm-field')
    mw.append(el('span', 'imm-field-label', 'Модель'), ms)
    const actual = maxLevel(info(c.deepe.model || chatModel()))
    const ew = el('label', 'imm-field')
    const effort = el('input', 'imm-readonly')
    effort.type = 'text'
    effort.readOnly = true
    effort.value = `Всегда максимум · ${actual ?? 'нет данных'}`
    effort.title = 'У ведущей Дипи размышление всегда включено на максимуме выбранной модели'
    ew.append(el('span', 'imm-field-label', 'Уровень размышления'), effort)
    const tw = el('label', 'imm-field')
    const tokens = el('select')
    option(tokens, 'auto', 'Авто для модели и уровня')
    for (const n of [16384, 32768, 65536, 131072]) option(tokens, String(n), `${n.toLocaleString('ru-RU')} токенов`)
    if (c.deepe.maxTokens && ![16384, 32768, 65536, 131072].includes(c.deepe.maxTokens)) option(tokens, String(c.deepe.maxTokens), `${c.deepe.maxTokens} токенов`)
    tokens.value = c.deepe.maxTokens ? String(c.deepe.maxTokens) : 'auto'
    tokens.addEventListener('change', () => save({ ...c, deepe: { ...c.deepe, maxTokens: tokens.value === 'auto' ? null : Number(tokens.value) } }))
    tw.append(el('span', 'imm-field-label', 'Лимит токенов ответа'), tokens)
    fields.append(mw, ew, tw)
    dc.append(fields)
    lead.append(dc)
    card.append(lead)

    // лимиты
    const limits = el('div', 'imm-group')
    limits.append(el('div', 'imm-group-title', 'Лимиты «Погружения»'))
    const line = (label: string, ...controls: HTMLElement[]): HTMLElement => {
      const row = el('div', 'field')
      const ctl = el('div', 'field-control')
      ctl.append(...controls)
      row.append(el('div', 'field-label', label), ctl)
      return row
    }
    const num = (value: number | null, step: number, onSet: (v: number | null) => void, placeholder = ''): HTMLInputElement => {
      const input = el('input')
      input.type = 'number'
      input.step = String(step)
      input.min = String(step)
      input.placeholder = placeholder
      input.value = value === null ? '' : String(value)
      input.addEventListener('change', () => onSet(input.value.trim() === '' ? null : Number(input.value)))
      return input
    }

    const stepsSel = el('select')
    option(stepsSel, 'unlimited', 'Без ограничения')
    option(stepsSel, 'limit', 'Свой предел')
    stepsSel.value = c.steps.unlimited ? 'unlimited' : 'limit'
    const stepsNum = num(c.steps.limit, 1, (v) => save({ ...c, steps: { ...c.steps, limit: v ?? c.steps.limit } }))
    stepsNum.hidden = c.steps.unlimited
    stepsSel.addEventListener('change', () => save({ ...c, steps: { ...c.steps, unlimited: stepsSel.value === 'unlimited' } }, true))
    const stepsRow = line('Шаги Дипи', stepsSel, stepsNum)
    stepsRow.append(el('div', 'help', 'Шаг — одно решение Дипи о следующем действии или итоговом ответе. Запросы советникам и сетевые повторы считаются отдельно.'))
    limits.append(stepsRow)

    const consultSel = el('select')
    option(consultSel, 'auto', 'По решению Дипи, без ограничения')
    option(consultSel, 'limit', 'Не больше N на задачу')
    option(consultSel, 'off', 'Выключены')
    consultSel.value = c.consult.mode
    const consultNum = num(c.consult.limit, 1, (v) => save({ ...c, consult: { ...c.consult, limit: v ?? c.consult.limit } }))
    consultNum.hidden = c.consult.mode !== 'limit'
    consultSel.addEventListener('change', () => save({ ...c, consult: { ...c.consult, mode: consultSel.value as ImmersionParams['consult']['mode'] } }, true))
    const consultRow = line('Повторные консультации', consultSel, consultNum)
    consultRow.append(el('div', 'help', 'Одна консультация — один вопрос Дипи одному или нескольким участникам. Начальная подготовка не считается.'))
    limits.append(consultRow)

    const profSel = el('select')
    for (const p of ['shared', 'own', 'none'] as const) option(profSel, p, PROFILE_LABELS[p])
    profSel.value = c.spend.profile
    profSel.addEventListener('change', () => save({ ...c, spend: { ...c.spend, profile: profSel.value as ImmersionParams['spend']['profile'] } }, true))
    const profRow = line('Расходы API', profSel)
    const vals = getValues()
    if (c.spend.profile === 'shared') {
      const hard = vals['limits.enabled'] === true && vals['limits.mode'] === 'hard'
      profRow.append(
        el(
          'div',
          'help',
          vals['limits.enabled'] === true
            ? `Общие пределы из раздела «Лимиты трат»: $${Number(vals['limits.dailyUsd'] ?? 0).toFixed(2)} в сутки, $${Number(vals['limits.weeklyUsd'] ?? 0).toFixed(2)} в неделю.${hard ? ` ${ONE_CALL_NOTE}.` : ''}`
            : 'Общие лимиты выключены: только учёт расходов.'
        )
      )
    } else if (c.spend.profile === 'none') {
      profRow.append(el('div', 'help', 'Запуск продолжается при любом остатке бюджетов приложения. Токены и стоимость учитываются в статистике.'))
    }
    limits.append(profRow)

    if (c.spend.profile === 'own') {
      const own = c.spend.own
      const setOwn = (patch: Partial<typeof own>, rerender = false): void => save({ ...c, spend: { ...c.spend, own: { ...own, ...patch } } }, rerender)
      const money = (label: string, value: number | null, key: 'taskUsd' | 'dayUsd' | 'weekUsd'): void => {
        const row = line(label, num(value, 0.01, (v) => setOwn({ [key]: v } as Partial<typeof own>, true), 'не задан'))
        if (value !== null && own.mode === 'hard') row.append(el('div', 'help', ONE_CALL_NOTE))
        limits.append(row)
      }
      money('На одну задачу, $', own.taskUsd, 'taskUsd')
      money('В сутки, $', own.dayUsd, 'dayUsd')
      money('В неделю, $', own.weekUsd, 'weekUsd')
      const wk = el('select')
      option(wk, 'calendar', 'Календарное (с 00:00 / с понедельника)')
      option(wk, 'rolling', 'Скользящее (24 ч / 7 дней)')
      wk.value = own.windowKind
      wk.addEventListener('change', () => setOwn({ windowKind: wk.value as typeof own.windowKind }))
      limits.append(line('Периоды', wk))
      const mode = el('select')
      option(mode, 'hard', 'Останавливаться')
      option(mode, 'soft', 'Спрашивать разрешение')
      option(mode, 'warn', 'Только предупреждать')
      mode.value = own.mode
      mode.addEventListener('change', () => setOwn({ mode: mode.value as typeof own.mode }, true))
      limits.append(line('При достижении порога', mode))
    }

    const remindOn = el('input')
    remindOn.type = 'checkbox'
    remindOn.checked = c.remindEveryUsd !== null
    const remindNum = num(c.remindEveryUsd ?? 1, 0.01, (v) => save({ ...c, remindEveryUsd: v ?? 1 }))
    remindNum.hidden = c.remindEveryUsd === null
    remindOn.addEventListener('change', () => save({ ...c, remindEveryUsd: remindOn.checked ? 1 : null }, true))
    const remindRow = line('Напоминать о расходе каждые $X', remindOn, remindNum)
    remindRow.append(el('div', 'help', 'Мягкое напоминание в строке статуса, задачу не останавливает.'))
    limits.append(remindRow)

    const free = el('div', 'imm-free')
    const freeBtn = el('button', noAppLimits(c) ? 'tool-btn active' : 'tool-btn', noAppLimits(c) ? '✓ Без лимитов приложения' : 'Без лимитов приложения')
    freeBtn.addEventListener('click', () => {
      void window.deepe.immersionProfile({ op: 'noLimits', id: c.id }).then((res) => {
        if (!res.ok) return
        cfg = profileById(res.config, c.id)
        render()
      })
    })
    free.append(
      freeBtn,
      el(
        'div',
        'help',
        'Снимает предел шагов, включает консультации по решению Дипи без ограничения и выбирает «Без денежного лимита». Введённые числа сохраняются, к ним можно вернуться. «Остановить» работает всегда. Ошибки баланса и квоты провайдера показываются как ошибки API.'
      )
    )
    limits.append(free)
    card.append(limits)
  }

  void Promise.all([window.deepe.immersionGet(), window.deepe.immersionModels().catch(() => [] as ModelInfo[])]).then(([c, m]) => {
    cfg = profileById(c, null)
    models = m
    render()
  })
  window.deepe.onImmersion((all: ImmersionConfig) => {
    // тумблер в чате не перерисовывает настройки; параметры профиля — да
    const next = profileById(all, cfg?.id)
    const structural = !cfg || JSON.stringify(next) !== JSON.stringify(cfg)
    cfg = next
    if (structural && !card.contains(document.activeElement)) render()
  })
  card.append(el('div', 'section-desc', 'Загружаю…'))
  return card
}

export const IMMERSION_SETTINGS_CSS = `
.imm-settings .imm-counts { margin: 0 12px 6px; padding: 6px 9px; border-radius: 8px; background: rgba(91, 141, 239, 0.12); color: #c7d8ff; font-size: 11.5px; }
.imm-group { border-top: 1px solid rgba(139, 92, 246, 0.12); padding: 8px 12px 10px; display: flex; flex-direction: column; gap: 6px; }
.imm-group > .field { padding-left: 0; padding-right: 0; }
.imm-group-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #a59fc9; }
.imm-group > .tool-btn, .imm-round > .tool-btn { align-self: flex-start; }
.imm-card { display: grid; grid-template-columns: 46px 1fr auto; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 10px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(139, 92, 246, 0.16); }
.imm-num { font-weight: 800; color: #c4b5fd; font-size: 12px; text-align: center; }
.imm-card-fields { display: flex; flex-wrap: wrap; gap: 6px 10px; min-width: 0; }
.imm-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 170px; }
.imm-field-label { font-size: 10px; color: #8f89ad; }
.imm-field select, .imm-field input { width: 100%; max-width: none; }
.imm-group .field-control input[type='number'] { width: 84px; }
.imm-group .field-control select { max-width: 210px; }
.imm-readonly { opacity: 0.8; cursor: default; }
.imm-icon { width: 24px; height: 24px; border-radius: 7px; border: 1px solid rgba(139, 92, 246, 0.25); background: transparent; color: #a59fc9; cursor: pointer; }
.imm-icon:disabled { opacity: 0.3; cursor: not-allowed; }
.imm-card-warn { grid-column: 2 / -1; font-size: 10.5px; color: #fbbf24; }
.imm-card-warn[hidden] { display: none; }
select.invalid { border-color: rgba(251, 191, 36, 0.7); }
.imm-round { display: flex; flex-direction: column; gap: 6px; padding: 7px; border-radius: 10px; border: 1px dashed rgba(139, 92, 246, 0.25); }
.imm-round-head { display: flex; align-items: center; gap: 6px; }
.imm-round-title { font-weight: 700; font-size: 11.5px; margin-right: auto; }
.imm-empty { font-size: 11px; color: #8f89ad; }
.imm-free { display: flex; flex-direction: column; gap: 4px; padding-top: 4px; }
.imm-free .tool-btn { align-self: flex-start; }
.imm-free .tool-btn.active { border-color: rgba(52, 211, 153, 0.6); color: #6ee7b7; }
input[hidden] { display: none; }
:root[data-theme='light'] .imm-card { background: rgba(109, 74, 255, 0.04); }
:root[data-theme='light'] .imm-num { color: #5b3fd6; }
:root[data-theme='light'] .imm-settings .imm-counts { color: #2c4a8a; }
`
