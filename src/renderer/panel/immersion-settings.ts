/**
 * Настройки → Погружение: профили погружения (создать, переименовать, дублировать, удалить) и параметры
 * выбранного профиля: состав участников (карточки с моделью и уровнем), раунды проверки, ведущая Дипи
 * (модель, уровень размышления, лимит токенов). Ниже — пределы режима, общие для всех профилей: шаги,
 * консультации, напоминание о расходе. Деньги — в разделе «Лимиты».
 */
import {
  DEEPE_EFFORTS,
  PROFILES_MAX,
  PROFILE_NAME_MAX,
  STANDARD_PROFILE_ID,
  apiLevel,
  cleanProfileName,
  cardId,
  deepeCompatible,
  initialCalls,
  levelLabel,
  noAppLimits,
  paramsOf,
  participantsOf,
  profileById,
  uniqueProfileName,
  validateProfileName,
  withoutAppLimits,
  type AdvisorCard,
  type DeepeEffort,
  type EffortChoice,
  type ImmersionConfig,
  type ImmersionLimits,
  type ImmersionProfile,
  type ModelInfo,
  type ProfileResult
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

const ONE_CALL_NOTE = 'Жёсткий порог может быть превышен не больше чем на один вызов'

/** «1 аналитик», «2 аналитика», «5 аналитиков». */
function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10
  const m100 = n % 100
  const word = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many
  return `${n} ${word}`
}

/** Короткая сводка профиля для строки списка. */
function profileSummary(p: ImmersionProfile): string {
  // защита от старых/битых профилей: профиль без участников или без deepe не должен ломать список
  const analysts = Array.isArray(p.analysts) ? p.analysts : []
  const rounds = Array.isArray(p.rounds) ? p.rounds : []
  const deepe = p.deepe ?? { model: '', effort: '—' }
  return [
    plural(analysts.length, 'аналитик', 'аналитика', 'аналитиков'),
    rounds.length > 0 ? plural(rounds.length, 'раунд проверки', 'раунда проверки', 'раундов проверки') : 'без проверки',
    `Дипи: ${deepe.model || 'как в чате'}, ${deepe.effort || '—'}`
  ].join(' · ')
}

/**
 * Карточка настроек пересоздаётся при каждом показе раздела, поэтому подписки на события main — одна на модуль:
 * они передают событие текущей карточке. Выбранный в списке профиль тоже живёт здесь и переживает поиск.
 */
interface CardHooks {
  onConfig(all: ImmersionConfig): void
  select(id: string): void
}
let currentCard: CardHooks | null = null
let rememberedId: string = STANDARD_PROFILE_ID
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  window.deepe.onImmersion((all) => currentCard?.onConfig(all))
  // «Управлять профилями…» у поля ввода: открыть на профиле текущего чата
  window.deepe.onPanelSection((id) => {
    if (id !== 'immersion-profiles') return
    void window.deepe.immersionChatProfile().then((profileId) => {
      rememberedId = profileId
      currentCard?.select(profileId)
    })
  })
}

export function buildImmersionSettings(getValues: () => Values): HTMLElement {
  const card = el('div', 'section imm-settings')
  card.dataset.section = 'immersion'
  /** все профили и редактируемый профиль погружения */
  let all: ImmersionConfig | null = null
  let cfg: ImmersionProfile | null = null
  let models: ModelInfo[] = []
  /** имя в строке списка: новый профиль или переименование */
  let editing: { mode: 'create' | 'rename'; id?: string; value: string; error: string | null } | null = null
  /** подтверждение удаления: сколько чатов перейдёт на «Стандартный» */
  let confirmDelete: { id: string; chats: number } | null = null
  /** итог последнего действия («Профиль удалён…») или ошибка от main */
  let opNote: { text: string; error: boolean } | null = null
  wire()

  const select = (id: string): void => {
    if (!all) return
    cfg = profileById(all, id)
    rememberedId = cfg.id
    editing = null
    confirmDelete = null
    render()
  }

  const applyResult = (res: ProfileResult, selectId?: string): boolean => {
    if (!res.ok) {
      opNote = { text: res.error, error: true }
      return false
    }
    all = res.config
    cfg = profileById(all, selectId ?? res.id)
    rememberedId = cfg.id
    return true
  }

  const chatModel = (): string => String(getValues()['model.chatModel'] ?? 'deepseek-flash')
  const chatEffortLabel = (): string =>
    getValues()['model.thinking'] === false ? 'без размышления' : String(getValues()['model.reasoningEffort'] ?? 'high')
  const info = (id: string): ModelInfo | undefined => models.find((m) => m.id === id)

  const save = (next: ImmersionProfile, rerender = false): void => {
    cfg = next
    void window.deepe.immersionProfile({ op: 'update', id: next.id, params: paramsOf(next) }).then((res) => {
      if (!applyResult(res, next.id)) return render()
      if (rerender) render()
      else refreshCounts()
    })
  }

  let countsEl: HTMLElement | null = null
  const refreshCounts = (): void => {
    if (!cfg || !countsEl) return
    const n = initialCalls(cfg)
    countsEl.textContent = all?.limits.consult.mode === 'off' ? `Вызовов на начальный ответ: ${n}` : `Вызовов: на старте — ${n}, дальше по задаче`
  }

  /** Общие пределы режима: сохраняются сразу, main рассылает новый config всем окнам. */
  const saveLimits = (next: ImmersionLimits, rerender = false): void => {
    if (all) all = { ...all, limits: next }
    void window.deepe.immersionLimits(next).then((res) => {
      all = res
      if (rerender) render()
      else refreshCounts()
    })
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

  /** Имя профиля прямо в строке списка: Enter — сохранить, Esc — отмена, ошибка под полем. */
  const nameEditor = (): HTMLElement => {
    const state = editing!
    const wrap = el('div', 'imm-prof-edit')
    const input = el('input', 'imm-prof-input')
    input.type = 'text'
    input.value = state.value
    input.maxLength = PROFILE_NAME_MAX + 20
    input.setAttribute('aria-label', state.mode === 'create' ? 'Имя нового профиля' : 'Новое имя профиля')
    const count = el('span', 'imm-prof-count')
    const ok = el('button', 'tool-btn primary', state.mode === 'create' ? 'Создать' : 'Сохранить')
    const cancel = el('button', 'tool-btn', 'Отмена')
    const error = el('div', 'imm-prof-error')
    error.setAttribute('role', 'alert')
    const check = (): void => {
      state.value = input.value
      state.error = validateProfileName(input.value, all?.profiles ?? [], state.id)
      const len = cleanProfileName(input.value).length
      count.textContent = `${len}/${PROFILE_NAME_MAX}`
      count.classList.toggle('over', len > PROFILE_NAME_MAX)
      // пустое поле не ругаем, пока пользователь не попробовал сохранить
      error.textContent = state.error && input.value !== '' ? state.error : ''
      input.classList.toggle('invalid', Boolean(error.textContent))
      input.setAttribute('aria-invalid', String(Boolean(error.textContent)))
      ok.disabled = state.error !== null
    }
    const commit = (): void => {
      check()
      if (state.error) {
        error.textContent = state.error
        input.classList.add('invalid')
        return
      }
      ok.disabled = true
      const name = cleanProfileName(input.value)
      const request = state.mode === 'create' ? window.deepe.immersionProfile({ op: 'create', name }) : window.deepe.immersionProfile({ op: 'rename', id: state.id!, name })
      void request.then((res) => {
        if (!res.ok) {
          // main проверяет имя ещё раз (окно могло не знать о профиле из другого окна)
          state.error = res.error
          error.textContent = res.error
          input.classList.add('invalid')
          ok.disabled = false
          return
        }
        applyResult(res)
        editing = null
        opNote = state.mode === 'create' ? { text: `Профиль «${cfg?.name}» создан. Выбрать его можно у поля ввода в любом чате.`, error: false } : null
        render()
      })
    }
    input.addEventListener('input', check)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        commit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        editing = null
        render()
      }
    })
    ok.addEventListener('click', commit)
    cancel.addEventListener('click', () => {
      editing = null
      render()
    })
    const row = el('div', 'imm-prof-edit-row')
    row.append(input, count, ok, cancel)
    wrap.append(row, error)
    check()
    window.requestAnimationFrame(() => {
      input.focus()
      input.select()
    })
    return wrap
  }

  const startCreate = (): void => {
    if (!all) return
    editing = { mode: 'create', value: uniqueProfileName('Профиль', all.profiles, true), error: null }
    confirmDelete = null
    opNote = null
    render()
  }

  const startRename = (p: ImmersionProfile): void => {
    if (p.id === STANDARD_PROFILE_ID) return
    cfg = p
    rememberedId = p.id
    editing = { mode: 'rename', id: p.id, value: p.name, error: null }
    confirmDelete = null
    opNote = null
    render()
  }

  const duplicate = (p: ImmersionProfile): void => {
    void window.deepe.immersionProfile({ op: 'duplicate', id: p.id }).then((res) => {
      if (applyResult(res)) opNote = { text: `Создана копия «${cfg?.name}». Её можно переименовать и настроить ниже.`, error: false }
      render()
    })
  }

  const move = (p: ImmersionProfile, by: -1 | 1): void => {
    void window.deepe.immersionProfile({ op: 'move', id: p.id, by }).then((res) => {
      opNote = null
      applyResult(res)
      render()
      // фокус остаётся на той же кнопке, чтобы двигать профиль несколько раз подряд
      window.requestAnimationFrame(() => {
        const label = by < 0 ? 'Выше' : 'Ниже'
        const btn = [...card.querySelectorAll<HTMLButtonElement>('.imm-prof-actions .tool-btn')].find((b) => b.textContent === label)
        if (btn && !btn.disabled) btn.focus()
      })
    })
  }

  const askDelete = (p: ImmersionProfile): void => {
    if (p.id === STANDARD_PROFILE_ID) return
    void window.deepe.immersionProfileUsage(p.id).then((chats) => {
      confirmDelete = { id: p.id, chats }
      editing = null
      opNote = null
      render()
    })
  }

  const doDelete = (p: ImmersionProfile): void => {
    void window.deepe.immersionProfile({ op: 'delete', id: p.id }).then((res) => {
      confirmDelete = null
      if (applyResult(res, STANDARD_PROFILE_ID)) {
        const moved = res.ok ? res.moved ?? 0 : 0
        opNote = {
          text: `Профиль «${p.name}» удалён.${moved > 0 ? ` ${plural(moved, 'чат перешёл', 'чата перешли', 'чатов перешли')} на «Стандартный».` : ''}`,
          error: false
        }
      }
      render()
    })
  }

  const profilesBlock = (): HTMLElement => {
    const box = el('div', 'imm-group imm-profiles')
    box.dataset.section = 'immersion-profiles'
    box.append(el('div', 'imm-group-title', 'Профили погружения'))
    box.append(
      el(
        'div',
        'help',
        'У каждого чата свой профиль: выбор — у поля ввода, когда «Погружение» включено. Новый чат получает профиль, выбранный последним. Ниже — параметры выбранного в списке профиля.'
      )
    )
    const list = el('div', 'imm-prof-list')
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', 'Профили погружения')
    const profiles = all?.profiles ?? []
    for (const p of profiles) {
      try {
      const selected = p.id === cfg?.id
      const row = el('div', `imm-prof${selected ? ' selected' : ''}`)
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(selected))
      if (editing?.mode === 'rename' && editing.id === p.id) {
        row.classList.add('editing')
        row.append(nameEditor())
      } else {
        row.tabIndex = selected ? 0 : -1
        const name = el('div', 'imm-prof-title')
        name.append(el('span', 'imm-prof-name', p.name))
        if (p.id === STANDARD_PROFILE_ID) name.append(el('span', 'imm-prof-tag', 'по умолчанию'))
        row.append(name, el('div', 'imm-prof-meta', profileSummary(p)))
        row.title = p.id === STANDARD_PROFILE_ID ? 'Профиль по умолчанию: его нельзя удалить или переименовать' : 'Двойной щелчок или F2 — переименовать'
        row.addEventListener('click', () => select(p.id))
        row.addEventListener('dblclick', () => startRename(p))
        row.addEventListener('keydown', (e) => {
          const i = profiles.indexOf(p)
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const next = profiles[Math.max(0, Math.min(profiles.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
            select(next.id)
            window.requestAnimationFrame(() => card.querySelector<HTMLElement>('.imm-prof.selected')?.focus())
          } else if (e.key === 'F2') {
            e.preventDefault()
            startRename(p)
          } else if (e.key === 'Delete') {
            e.preventDefault()
            askDelete(p)
          }
        })
      }
      list.append(row)
      } catch (err) {
        // один битый профиль не должен скрывать весь список
        console.error('[immersion] profile row failed', err)
        const bad = el('div', 'imm-prof')
        bad.append(
          el('div', 'imm-prof-title'),
          el('div', 'imm-prof-meta imm-prof-error', `Профиль «${String(p?.name ?? p?.id ?? '?')}» не отрисовался: ${err instanceof Error ? err.message : String(err)}`)
        )
        list.append(bad)
      }
      if (confirmDelete?.id === p.id) {
        const ask = el('div', 'imm-prof-confirm')
        ask.setAttribute('role', 'alertdialog')
        const n = confirmDelete.chats
        ask.append(
          el(
            'div',
            undefined,
            `Удалить профиль «${p.name}»? ${n > 0 ? `${plural(n, 'чат с ним перейдёт', 'чата с ним перейдут', 'чатов с ним перейдут')} на «Стандартный».` : 'Чатов с этим профилем нет.'}`
          )
        )
        const yes = el('button', 'tool-btn danger', 'Удалить')
        yes.addEventListener('click', () => doDelete(p))
        const no = el('button', 'tool-btn', 'Отмена')
        no.addEventListener('click', () => {
          confirmDelete = null
          render()
        })
        const btns = el('div', 'imm-prof-confirm-btns')
        btns.append(yes, no)
        ask.append(btns)
        list.append(ask)
        window.requestAnimationFrame(() => no.focus())
      }
    }
    if (editing?.mode === 'create') {
      const row = el('div', 'imm-prof selected editing')
      row.append(nameEditor())
      list.append(row)
    }
    box.append(list)

    const actions = el('div', 'imm-prof-actions')
    const full = profiles.length >= PROFILES_MAX
    const add = el('button', 'tool-btn', '＋ Создать')
    add.disabled = full || editing !== null
    add.title = full ? `Не больше ${PROFILES_MAX} профилей` : 'Новый профиль со значениями по умолчанию'
    add.addEventListener('click', startCreate)
    const isStandard = cfg?.id === STANDARD_PROFILE_ID
    const rename = el('button', 'tool-btn', 'Переименовать')
    rename.disabled = isStandard || editing !== null
    rename.title = isStandard ? '«Стандартный» не переименовывается' : 'Переименовать выбранный профиль'
    rename.addEventListener('click', () => cfg && startRename(cfg))
    const dup = el('button', 'tool-btn', 'Дублировать')
    dup.disabled = full || editing !== null
    dup.title = full ? `Не больше ${PROFILES_MAX} профилей` : 'Копия выбранного профиля со всеми параметрами'
    dup.addEventListener('click', () => cfg && duplicate(cfg))
    const del = el('button', 'tool-btn danger', 'Удалить')
    del.disabled = isStandard || editing !== null
    del.title = isStandard ? '«Стандартный» нельзя удалить' : 'Удалить выбранный профиль'
    del.addEventListener('click', () => cfg && askDelete(cfg))
    // порядок списка — порядок в выпадающем списке у поля ввода
    const index = cfg ? profiles.findIndex((p) => p.id === cfg?.id) : -1
    const up = el('button', 'tool-btn', 'Выше')
    up.disabled = index <= 0 || editing !== null
    up.title = 'Поднять выбранный профиль в списке'
    up.addEventListener('click', () => cfg && move(cfg, -1))
    const down = el('button', 'tool-btn', 'Ниже')
    down.disabled = index < 0 || index >= profiles.length - 1 || editing !== null
    down.title = 'Опустить выбранный профиль в списке'
    down.addEventListener('click', () => cfg && move(cfg, 1))
    actions.append(add, rename, dup, del, up, down)
    box.append(actions)
    if (opNote) {
      const note = el('div', opNote.error ? 'imm-prof-error' : 'imm-prof-note', opNote.text)
      note.setAttribute('role', opNote.error ? 'alert' : 'status')
      box.append(note)
    }
    return box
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
    card.append(profilesBlock())
    const paramsHead = el('div', 'imm-params-title')
    paramsHead.append('Параметры профиля ', el('b', undefined, `«${c.name}»`))
    card.append(paramsHead)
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
    const deepeInfo = info(c.deepe.model || chatModel())
    const ew = el('label', 'imm-field')
    const effort = el('select', 'imm-effort')
    if (deepeInfo && deepeInfo.levels.length === 0) {
      option(effort, c.deepe.effort, 'Уровень задаёт модель')
      effort.disabled = true
    } else {
      for (const level of DEEPE_EFFORTS) {
        // у модели со своими ступенями показываем, во что уровень превратится в запросе
        const sent = deepeInfo ? apiLevel(level, deepeInfo) : level
        option(effort, level, sent === level ? levelLabel(level) : `${levelLabel(level)} → ${sent}`)
      }
    }
    effort.value = c.deepe.effort
    effort.title = 'У ведущей Дипи размышление всегда включено. Выше уровень — дольше и дороже, но внимательнее к вариантам участников'
    effort.addEventListener('change', () => save({ ...c, deepe: { ...c.deepe, effort: effort.value as DeepeEffort } }, true))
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

    // пределы режима: одни на все профили
    const lim = all?.limits
    if (!lim) return
    const shared = el('div', 'imm-params-title')
    shared.append('Для всех профилей')
    card.append(shared)
    const limits = el('div', 'imm-group imm-shared')
    limits.append(el('div', 'imm-group-title', 'Пределы «Погружения»'))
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
    stepsSel.value = lim.steps.unlimited ? 'unlimited' : 'limit'
    const stepsNum = num(lim.steps.limit, 1, (v) => saveLimits({ ...lim, steps: { ...lim.steps, limit: v ?? lim.steps.limit } }))
    stepsNum.hidden = lim.steps.unlimited
    stepsSel.addEventListener('change', () => saveLimits({ ...lim, steps: { ...lim.steps, unlimited: stepsSel.value === 'unlimited' } }, true))
    const stepsRow = line('Шаги Дипи', stepsSel, stepsNum)
    stepsRow.append(el('div', 'help', 'Шаг — одно решение Дипи о следующем действии или итоговом ответе. Запросы советникам и сетевые повторы считаются отдельно.'))
    limits.append(stepsRow)

    const consultSel = el('select')
    option(consultSel, 'auto', 'По решению Дипи, без ограничения')
    option(consultSel, 'limit', 'Не больше N на задачу')
    option(consultSel, 'off', 'Выключены')
    consultSel.value = lim.consult.mode
    const consultNum = num(lim.consult.limit, 1, (v) => saveLimits({ ...lim, consult: { ...lim.consult, limit: v ?? lim.consult.limit } }))
    consultNum.hidden = lim.consult.mode !== 'limit'
    consultSel.addEventListener('change', () => saveLimits({ ...lim, consult: { ...lim.consult, mode: consultSel.value as ImmersionLimits['consult']['mode'] } }, true))
    const consultRow = line('Повторные консультации', consultSel, consultNum)
    consultRow.append(el('div', 'help', 'Одна консультация — один вопрос Дипи одному или нескольким участникам. Начальная подготовка не считается.'))
    limits.append(consultRow)

    // деньги — в разделе «Лимиты»: здесь только что действует и переход туда
    const vals = getValues()
    const moneyOn = vals['limits.enabled'] === true
    const parts: string[] = []
    if (moneyOn && vals['limits.week.enabled'] === true) parts.push(`недельный $${Number(vals['limits.week.usd'] ?? 0).toFixed(2)} за ${Number(vals['limits.week.days'] ?? 7)} дн. (вместе с чатом)`)
    if (moneyOn && vals['limits.immersion.enabled'] === true) {
      const unit = vals['limits.immersion.unit'] === 'days' ? 'дн.' : 'ч'
      parts.push(`«Погружение» $${Number(vals['limits.immersion.usd'] ?? 0).toFixed(2)} за ${Number(vals['limits.immersion.period'] ?? 24)} ${unit}`)
      const task = Number(vals['limits.immersion.taskUsd'] ?? 0)
      if (task > 0) parts.push(`$${task.toFixed(2)} на задачу`)
    }
    const goLimits = el('button', 'tool-btn', 'Открыть «Лимиты»')
    goLimits.addEventListener('click', () => window.deepe.openSettings('limits'))
    const moneyRow = line('Расходы API', goLimits)
    moneyRow.append(
      el(
        'div',
        'help',
        parts.length > 0
          ? `Действуют: ${parts.join(', ')}. ${ONE_CALL_NOTE}. Лимит обычного чата на «Погружение» не влияет.`
          : 'Денежные лимиты для «Погружения» выключены: расход только учитывается в статистике.'
      )
    )
    limits.append(moneyRow)

    const remindOn = el('input')
    remindOn.type = 'checkbox'
    remindOn.checked = lim.remindEveryUsd !== null
    const remindNum = num(lim.remindEveryUsd ?? 1, 0.01, (v) => saveLimits({ ...lim, remindEveryUsd: v ?? 1 }))
    remindNum.hidden = lim.remindEveryUsd === null
    remindOn.addEventListener('change', () => saveLimits({ ...lim, remindEveryUsd: remindOn.checked ? 1 : null }, true))
    const remindRow = line('Напоминать о расходе каждые $X', remindOn, remindNum)
    remindRow.append(el('div', 'help', 'Мягкое напоминание в строке статуса, задачу не останавливает.'))
    limits.append(remindRow)

    const free = el('div', 'imm-free')
    const freeBtn = el('button', noAppLimits(lim) ? 'tool-btn active' : 'tool-btn', noAppLimits(lim) ? '✓ Без лимитов шагов и консультаций' : 'Без лимитов шагов и консультаций')
    freeBtn.addEventListener('click', () => saveLimits(withoutAppLimits(lim), true))
    free.append(
      freeBtn,
      el(
        'div',
        'help',
        'Снимает предел шагов и включает консультации по решению Дипи без ограничения. Введённые числа сохраняются, к ним можно вернуться. Денежные лимиты меняются в разделе «Лимиты» (под паролем, если он задан). «Остановить» работает всегда.'
      )
    )
    limits.append(free)
    card.append(limits)
  }

  const hooks: CardHooks = {
    onConfig: (next) => {
      // тумблер и выбор профиля в чате не перерисовывают настройки; список и параметры профилей — да
      const structural = !all || JSON.stringify(next.profiles) !== JSON.stringify(all.profiles) || JSON.stringify(next.limits) !== JSON.stringify(all.limits)
      all = next
      cfg = profileById(next, cfg?.id ?? rememberedId)
      if (structural && !card.contains(document.activeElement)) render()
    },
    select: (id) => {
      rememberedId = id
      if (!all || cfg?.id === id) return
      select(id)
      // перерисовка заменила блок, который панель подсветила при переходе: подсветить новый
      const block = card.querySelector<HTMLElement>('.imm-profiles')
      block?.classList.add('flash')
      window.setTimeout(() => block?.classList.remove('flash'), 1600)
    }
  }
  currentCard = hooks
  void Promise.all([window.deepe.immersionGet(), window.deepe.immersionModels().catch(() => [] as ModelInfo[])]).then(([c, m]) => {
    all = c
    cfg = profileById(c, rememberedId)
    models = m
    render()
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
.imm-profiles { border-top: none; }
.imm-profiles.flash { animation: section-flash 1.6s ease-out; border-radius: 10px; }
.imm-prof-list { display: flex; flex-direction: column; gap: 4px; }
.imm-prof { display: flex; flex-direction: column; gap: 2px; padding: 7px 10px; border-radius: 10px; border: 1px solid rgba(139, 92, 246, 0.16); background: rgba(255, 255, 255, 0.03); cursor: pointer; outline: none; transition: border-color 0.12s, background 0.12s; animation: immProfIn 0.16s ease-out; }
.imm-prof:hover { border-color: rgba(167, 139, 250, 0.4); }
.imm-prof:focus-visible { box-shadow: 0 0 0 2px rgba(167, 139, 250, 0.7); }
.imm-prof.selected { border-color: rgba(167, 139, 250, 0.75); background: linear-gradient(140deg, rgba(91, 141, 239, 0.14), rgba(109, 74, 255, 0.16)); }
.imm-prof.editing { cursor: default; }
.imm-prof-title { display: flex; align-items: center; gap: 7px; min-width: 0; }
.imm-prof-name { font-weight: 700; font-size: 12.5px; color: #ede9fe; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-prof-tag { flex: 0 0 auto; font-size: 9.5px; padding: 1px 6px; border-radius: 6px; background: rgba(139, 92, 246, 0.18); color: #c4b5fd; }
.imm-prof-meta { font-size: 10.5px; color: #8f89ad; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-prof-edit { display: flex; flex-direction: column; gap: 3px; }
.imm-prof-edit-row { display: flex; align-items: center; gap: 6px; }
.imm-prof-edit-row .imm-prof-input { flex: 1; min-width: 0; max-width: none; }
.imm-prof-input.invalid { border-color: rgba(248, 113, 113, 0.75); }
.imm-prof-count { font-size: 10px; color: #8f89ad; font-variant-numeric: tabular-nums; }
.imm-prof-count.over { color: #f87171; }
.imm-prof-error { font-size: 11px; color: #fca5a5; }
.imm-prof-error:empty { display: none; }
.imm-prof-note { font-size: 11px; color: #86efac; }
.imm-prof-confirm { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(244, 63, 94, 0.4); background: rgba(244, 63, 94, 0.08); font-size: 11.5px; color: #fecdd3; animation: immProfIn 0.16s ease-out; }
.imm-prof-confirm-btns { display: flex; gap: 6px; }
.imm-prof-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.imm-prof-actions .tool-btn { padding: 5px 9px; }
.imm-prof-actions .tool-btn.danger { margin-left: auto; }
.imm-settings .tool-btn:focus-visible { outline: 2px solid rgba(167, 139, 250, 0.85); outline-offset: 1px; }
.imm-settings .tool-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.imm-settings .tool-btn.primary { background: linear-gradient(140deg, #5b8def, #6d4aff); border-color: rgba(167, 139, 250, 0.8); color: #fff; }
.imm-settings .tool-btn.danger { border-color: rgba(244, 63, 94, 0.4); background: rgba(244, 63, 94, 0.1); color: #fda4af; }
.imm-params-title { margin: 4px 12px 6px; padding-top: 8px; border-top: 1px solid rgba(139, 92, 246, 0.12); font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #a59fc9; }
.imm-params-title b { text-transform: none; letter-spacing: 0; color: #ddd6fe; font-size: 12px; }
@keyframes immProfIn { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .imm-prof, .imm-prof-confirm { animation: none; } }
:root[data-theme='light'] .imm-prof { background: rgba(109, 74, 255, 0.03); }
:root[data-theme='light'] .imm-prof.selected { background: rgba(109, 74, 255, 0.09); }
:root[data-theme='light'] .imm-prof-name, :root[data-theme='light'] .imm-params-title b { color: #2e2a45; }
:root[data-theme='light'] .imm-prof-tag { color: #5b3fd6; }
:root[data-theme='light'] .imm-prof-error { color: #dc2626; }
:root[data-theme='light'] .imm-prof-note { color: #15803d; }
:root[data-theme='light'] .imm-prof-confirm { color: #9f1239; }
:root[data-theme='light'] .imm-settings .tool-btn.danger { color: #be123c; }
:root[data-theme='light'] .imm-card { background: rgba(109, 74, 255, 0.04); }
:root[data-theme='light'] .imm-num { color: #5b3fd6; }
:root[data-theme='light'] .imm-settings .imm-counts { color: #2c4a8a; }
`
