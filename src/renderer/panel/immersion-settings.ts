/**
 * Настройки → Погружение: профили погружения (создать, переименовать, дублировать, удалить) и параметры
 * выбранного профиля: состав участников (карточки с моделью, уровнем, ролью и фокусом), раунды проверки,
 * разведение по фокусу, помощники от Дипи, ведущая Дипи (модель, уровень размышления, лимит токенов).
 * Ниже общее для всех профилей: библиотека ролей с черновиками помощников и пределы режима (шаги,
 * консультации, напоминание о расходе). Деньги настраиваются в разделе «Лимиты».
 */
import {
  DEEPE_EFFORTS,
  FOCUS_MAX,
  HELPERS_MAX,
  PARTICIPANT_TOOL_STEPS_MAX,
  PROFILES_MAX,
  PROFILE_NAME_MAX,
  ROLES_MAX,
  ROLE_BASES,
  ROLE_BASE_HINTS,
  ROLE_BASE_LABELS,
  ROLE_NAME_MAX,
  ROLE_PROMPT_MAX,
  STANDARD_PROFILE_ID,
  apiLevel,
  blankCard,
  cleanFocus,
  cleanProfileName,
  cleanRoleName,
  cleanRolePrompt,
  cardId,
  deepeCompatible,
  initialCalls,
  levelLabel,
  misfitCards,
  noAppLimits,
  paramsOf,
  participantsOf,
  presetRoles,
  profileById,
  profileRoleCount,
  roleFits,
  roleUsage,
  uniqueProfileName,
  validateProfileName,
  validateRoleName,
  validateRolePrompt,
  withoutAppLimits,
  type AdvisorCard,
  type DeepeEffort,
  type EffortChoice,
  type HelperDraft,
  type ImmersionConfig,
  type ImmersionLimits,
  type ImmersionProfile,
  type ImmersionRole,
  type ModelInfo,
  type Participant,
  type ProfileResult,
  type RoleBase,
  type RoleOp,
  type RoleResult
} from '../../shared/immersion'
import { effortLabel } from '../../shared/effort'
import { plural } from '../../shared/plural'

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


/** Короткая сводка профиля для строки списка. */
function profileSummary(p: ImmersionProfile): string {
  // защита от старых/битых профилей: профиль без участников или без deepe не должен ломать список
  const analysts = Array.isArray(p.analysts) ? p.analysts : []
  const rounds = Array.isArray(p.rounds) ? p.rounds : []
  const deepe = p.deepe ?? { model: '', effort: '—' }
  const roles = profileRoleCount({ analysts, rounds: rounds.filter((r) => Array.isArray(r.reviewers)) }).roles
  return [
    plural(analysts.length, 'аналитик', 'аналитика', 'аналитиков'),
    rounds.length > 0 ? plural(rounds.length, 'раунд проверки', 'раунда проверки', 'раундов проверки') : 'без проверки',
    roles > 0 ? plural(roles, 'роль', 'роли', 'ролей') : '',
    p.helpers?.enabled ? 'помощники' : '',
    `Дипи: ${deepe.model || 'как в чате'}, ${deepe.effort || '—'}`
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Место карточки: аналитик готовит вариант, проверяющий ищет ошибки. */
type Stage = 'analyst' | 'reviewer'

/**
 * Редактор роли. Один на окно: в библиотеке (новая роль, правка, черновик помощника) или под карточкой
 * участника («＋ Новая роль…»: роль создаётся и сразу назначается этой карточке).
 */
interface RoleEditing {
  mode: 'create' | 'edit' | 'draft'
  /** роль (edit) или черновик помощника (draft) */
  id?: string
  name: string
  base: RoleBase
  prompt: string
  /** карточка выбранного профиля, которой назначить новую роль */
  assign?: { cardId: string; label: string; stage: Stage }
  where: 'library' | 'card'
  /** редактор уже получил фокус: перерисовка из-за другого поля его не перехватывает */
  focused?: boolean
}

/** Первая часть угла разведения: «факты и логика: …» → «факты и логика». */
function angleName(focus: string): string {
  return focus.split(':')[0].trim()
}

/** Карточка с этим id в профиле: правка роли или фокуса одной карточки. */
function withCard(p: ImmersionProfile, id: string, patch: (card: AdvisorCard) => AdvisorCard): ImmersionProfile {
  return {
    ...p,
    analysts: p.analysts.map((c) => (c.id === id ? patch(c) : c)),
    rounds: p.rounds.map((r) => ({ ...r, reviewers: r.reviewers.map((c) => (c.id === id ? patch(c) : c)) }))
  }
}

/** Инструкция роли одной строкой для списка и подсказки карточки. */
function preview(text: string, max = 140): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** Дата черновика помощника: «12 дек., 14:05». */
function draftDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) || d.getTime() === 0 ? '' : d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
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
  /** открытый редактор роли */
  let roleEditing: RoleEditing | null = null
  /** подтверждение удаления роли: её id */
  let roleConfirmDelete: string | null = null
  /** итог последнего действия с ролями */
  let roleNote: { text: string; error: boolean } | null = null
  wire()

  const select = (id: string): void => {
    if (!all) return
    cfg = profileById(all, id)
    rememberedId = cfg.id
    editing = null
    confirmDelete = null
    render()
  }

  /** Ответ main на действие с ролью: новая библиотека и карточки (роль могла сняться с карточек). */
  const applyRoles = (res: RoleResult): boolean => {
    if (!res.ok) {
      roleNote = { text: res.error, error: true }
      return false
    }
    all = res.config
    cfg = profileById(all, cfg?.id ?? rememberedId)
    return true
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
    getValues()['model.thinking'] === false ? 'без размышления' : effortLabel(String(getValues()['model.reasoningEffort'] ?? 'high'))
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

  /** Поле «Роль»: нейтральный, роли библиотеки, подходящие месту карточки, и «＋ Новая роль…». */
  const roleSelect = (c: AdvisorCard, stage: Stage, label: string, onPick: (roleId: string) => void): HTMLSelectElement => {
    const select = el('select', 'imm-role-select')
    select.dataset.focusKey = `role-${c.id}`
    option(select, '', 'Нейтральный')
    const roles = all?.roles ?? []
    for (const base of ROLE_BASES) {
      if (!roleFits(base, stage)) continue
      const fit = roles.filter((r) => r.base === base)
      if (fit.length === 0) continue
      const group = el('optgroup')
      group.label = ROLE_BASE_LABELS[base]
      for (const r of fit) {
        const o = el('option', undefined, r.name)
        o.value = r.id
        group.append(o)
      }
      select.append(group)
    }
    const full = roles.length >= ROLES_MAX
    option(select, '__new', full ? `＋ Новая роль… (не больше ${ROLES_MAX})` : '＋ Новая роль…', full)
    select.value = roles.some((r) => r.id === c.roleId) ? c.roleId : ''
    select.addEventListener('change', () => {
      if (select.value !== '__new') return onPick(select.value)
      roleEditing = { mode: 'create', name: '', base: stage, prompt: '', assign: { cardId: c.id, label, stage }, where: 'card' }
      roleConfirmDelete = null
      roleNote = null
      render()
    })
    return select
  }

  /**
   * Карточка участника: модель и уровень, ниже роль и фокус. Пустой фокус при разведении показывает угол,
   * который участник получит в задаче; под полями одной строкой видна инструкция выбранной роли.
   */
  const advisorCard = (p: Participant | undefined, label: string, c: AdvisorCard, stage: Stage, onChange: (next: AdvisorCard | null) => void, canDelete: boolean): HTMLElement => {
    const row = el('div', 'imm-card')
    row.append(el('span', 'imm-num', label))
    const fields = el('div', 'imm-card-fields')
    const modelWrap = el('label', 'imm-field')
    modelWrap.append(el('span', 'imm-field-label', 'Модель'), modelSelect(c.model, (id) => onChange({ ...c, model: id })))
    const { select, warn } = effortSelect(c.model, c.effort, (e) => onChange({ ...c, effort: e }))
    const effortWrap = el('label', 'imm-field')
    effortWrap.append(el('span', 'imm-field-label', 'Уровень размышления'), select)
    const roleWrap = el('label', 'imm-field')
    roleWrap.append(el('span', 'imm-field-label', 'Роль'), roleSelect(c, stage, label, (roleId) => onChange({ ...c, roleId })))
    const focusWrap = el('label', 'imm-field imm-field-wide')
    const focus = el('input', 'imm-focus')
    focus.type = 'text'
    focus.maxLength = FOCUS_MAX
    focus.value = c.focus
    focus.dataset.focusKey = `focus-${c.id}`
    const auto = p?.focusAuto && p.focus ? p.focus : ''
    focus.placeholder = auto ? `Авто: ${angleName(auto)}` : stage === 'reviewer' ? 'Например: безопасность, расчёты' : 'Например: цена, новичок, скорость'
    focus.title = auto
      ? `Своего фокуса нет: в задаче будет угол «${auto}», чтобы ответ не повторял соседей. Впишите свой, чтобы задать фокус вручную.`
      : 'На что участник смотрит в первую очередь. Пустое поле: без фокуса.'
    focus.addEventListener('change', () => {
      const next = cleanFocus(focus.value)
      if (next !== c.focus) onChange({ ...c, focus: next })
    })
    focusWrap.append(el('span', 'imm-field-label', 'Фокус'), focus)
    fields.append(modelWrap, effortWrap, roleWrap, focusWrap)
    row.append(fields)
    const del = el('button', 'imm-icon', '✕')
    del.title = 'Удалить'
    del.disabled = !canDelete
    del.addEventListener('click', () => onChange(null))
    row.append(del, warn)
    const role = all?.roles.find((r) => r.id === c.roleId)
    if (role) {
      const line = el('div', 'imm-card-role')
      line.append(el('span', `imm-chip base-${role.base}`, ROLE_BASE_LABELS[role.base]), el('span', 'imm-card-role-text', preview(role.prompt)))
      line.title = role.prompt
      row.append(line)
    }
    if (roleEditing?.where === 'card' && roleEditing.assign?.cardId === c.id) {
      const slot = el('div', 'imm-card-editor')
      slot.append(roleEditor())
      row.append(slot)
    }
    return row
  }

  /**
   * Редактор роли: имя, основа (Вариант, Проверка, Свободная) и инструкция. Ошибки видны сразу,
   * Ctrl+Enter сохраняет, Esc закрывает. Новая основа, которая не подходит месту карточки, снимает роль
   * с таких карточек: редактор заранее пишет, со скольких.
   */
  const roleEditor = (): HTMLElement => {
    const st = roleEditing!
    const box = el('div', 'imm-role-editor')
    box.setAttribute('role', 'group')
    const title = st.mode === 'edit' ? 'Роль' : st.mode === 'draft' ? 'Помощник от Дипи → роль' : st.assign ? `Новая роль для ${st.assign.label}` : 'Новая роль'
    box.setAttribute('aria-label', title)
    box.append(el('div', 'imm-role-editor-title', title))

    const nameInput = el('input', 'imm-role-name-input')
    nameInput.type = 'text'
    nameInput.value = st.name
    nameInput.maxLength = ROLE_NAME_MAX + 20
    nameInput.placeholder = 'Например: Тестировщик'
    nameInput.setAttribute('aria-label', 'Имя роли')
    const nameCount = el('span', 'imm-prof-count')
    const nameRow = el('div', 'imm-role-line')
    nameRow.append(el('span', 'imm-field-label', 'Имя'), nameInput, nameCount)

    const seg = el('div', 'imm-seg')
    seg.setAttribute('role', 'radiogroup')
    seg.setAttribute('aria-label', 'Основа роли')
    const segButtons = ROLE_BASES.map((b) => {
      const btn = el('button', `imm-seg-btn base-${b}`, ROLE_BASE_LABELS[b])
      btn.type = 'button'
      btn.setAttribute('role', 'radio')
      btn.addEventListener('click', () => {
        st.base = b
        update()
      })
      seg.append(btn)
      return { base: b, btn }
    })
    const baseRow = el('div', 'imm-role-line')
    baseRow.append(el('span', 'imm-field-label', 'Основа'), seg)
    const hint = el('div', 'imm-role-hint')
    const misfit = el('div', 'imm-card-warn')

    const area = el('textarea', 'imm-role-prompt')
    area.value = st.prompt
    area.rows = 5
    area.placeholder = 'Что делает участник в этой роли и на что смотрит. Например: «Пиши как опытный тестировщик: ищи, как сломать решение, и отвечай списком случаев».'
    area.setAttribute('aria-label', 'Инструкция роли')
    const promptCount = el('span', 'imm-prof-count')
    const promptHead = el('div', 'imm-role-line')
    promptHead.append(el('span', 'imm-field-label', 'Инструкция'), el('span', 'imm-role-spacer'), promptCount)

    const error = el('div', 'imm-prof-error')
    error.setAttribute('role', 'alert')
    const ok = el('button', 'tool-btn primary', st.mode === 'edit' ? 'Сохранить' : st.mode === 'draft' ? 'Сохранить ролью' : st.assign ? 'Создать и назначить' : 'Создать')
    const cancel = el('button', 'tool-btn', 'Отмена')
    const buttons = el('div', 'imm-role-btns')
    buttons.append(ok, cancel)
    if (st.mode === 'edit' && st.id) {
      const id = st.id
      const dup = el('button', 'tool-btn', 'Дублировать')
      dup.disabled = (all?.roles.length ?? 0) >= ROLES_MAX
      dup.title = dup.disabled ? `Не больше ${ROLES_MAX} ролей` : 'Копия роли: её можно переименовать и поправить'
      dup.addEventListener('click', () => duplicateRole(id))
      const del = el('button', 'tool-btn danger', 'Удалить')
      del.addEventListener('click', () => {
        roleConfirmDelete = id
        render()
      })
      buttons.append(dup, del)
    }

    let touched = false
    const update = (): string | null => {
      st.name = nameInput.value
      st.prompt = area.value
      const exceptId = st.mode === 'edit' ? st.id : undefined
      const nameProblem = validateRoleName(st.name, all?.roles ?? [], exceptId)
      const promptProblem = validateRolePrompt(st.prompt)
      const problem = nameProblem ?? promptProblem
      const nameLen = cleanRoleName(st.name).length
      nameCount.textContent = `${nameLen}/${ROLE_NAME_MAX}`
      nameCount.classList.toggle('over', nameLen > ROLE_NAME_MAX)
      const promptLen = cleanRolePrompt(st.prompt).length
      promptCount.textContent = `${promptLen}/${ROLE_PROMPT_MAX}`
      promptCount.classList.toggle('over', promptLen > ROLE_PROMPT_MAX)
      for (const { base, btn } of segButtons) {
        btn.classList.toggle('active', base === st.base)
        btn.setAttribute('aria-checked', String(base === st.base))
        btn.tabIndex = base === st.base ? 0 : -1
      }
      hint.textContent = ROLE_BASE_HINTS[st.base]
      let warnText = ''
      if (st.mode === 'edit' && st.id && all) {
        const lost = misfitCards(all, st.id, st.base)
        if (lost > 0) warnText = `Роль снимется с ${plural(lost, 'карточки', 'карточек', 'карточек')}: основа «${ROLE_BASE_LABELS[st.base]}» не подходит их месту, участники станут нейтральными.`
      } else if (st.assign && !roleFits(st.base, st.assign.stage)) {
        warnText = `Основа «${ROLE_BASE_LABELS[st.base]}» не подходит месту ${st.assign.label}: роль создастся, но назначить её этой карточке нельзя.`
      }
      misfit.textContent = warnText
      misfit.hidden = !warnText
      // «Создать и назначить» только когда основа подходит месту карточки
      if (st.mode === 'create') ok.textContent = st.assign && roleFits(st.base, st.assign.stage) ? 'Создать и назначить' : 'Создать'
      // пустые поля не ругаем, пока пользователь не попробовал сохранить
      const quiet = !touched && (problem === 'Введите имя роли' || problem === 'Опишите, что делает роль')
      error.textContent = problem && !quiet ? problem : ''
      nameInput.classList.toggle('invalid', Boolean(error.textContent) && nameProblem !== null)
      area.classList.toggle('invalid', Boolean(error.textContent) && nameProblem === null)
      ok.disabled = problem !== null
      return problem
    }
    const close = (): void => {
      roleEditing = null
      roleConfirmDelete = null
      render()
    }
    const commit = (): void => {
      touched = true
      if (update()) return
      ok.disabled = true
      const fields = { name: cleanRoleName(st.name), base: st.base, prompt: cleanRolePrompt(st.prompt) }
      const op: RoleOp = st.mode === 'edit' ? { op: 'update', id: st.id!, ...fields } : st.mode === 'draft' ? { op: 'saveDraft', id: st.id!, ...fields } : { op: 'create', ...fields }
      void window.deepe.immersionRole(op).then((res) => {
        if (!res.ok) {
          // main проверяет ещё раз: роль с тем же именем могла появиться из другого окна
          error.textContent = res.error
          ok.disabled = false
          return
        }
        applyRoles(res)
        roleEditing = null
        const cleared = res.cleared ?? 0
        roleNote = {
          text:
            st.mode === 'edit'
              ? `Роль «${fields.name}» сохранена.${cleared > 0 ? ` Снята с ${plural(cleared, 'карточки', 'карточек', 'карточек')}: новая основа не подходит их месту.` : ''}`
              : st.mode === 'draft'
                ? `Помощник «${fields.name}» сохранён ролью: её можно назначить карточке любого профиля.`
                : `Роль «${fields.name}» создана.`,
          error: false
        }
        const assign = st.assign
        if (assign && cfg && roleFits(fields.base, assign.stage)) {
          roleNote = null
          save(withCard(cfg, assign.cardId, (card) => ({ ...card, roleId: res.id })), true)
          return
        }
        render()
      })
    }
    nameInput.addEventListener('input', () => update())
    area.addEventListener('input', () => update())
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault()
        commit()
      } else if (e.key === 'Enter' && e.target === nameInput && !e.isComposing) {
        e.preventDefault()
        area.focus()
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && seg.contains(e.target as Node)) {
        e.preventDefault()
        const i = ROLE_BASES.indexOf(st.base)
        st.base = ROLE_BASES[(i + (e.key === 'ArrowRight' ? 1 : ROLE_BASES.length - 1)) % ROLE_BASES.length]
        update()
        segButtons.find((x) => x.base === st.base)?.btn.focus()
      }
    })
    ok.addEventListener('click', commit)
    cancel.addEventListener('click', close)
    box.append(nameRow, baseRow, hint, misfit, promptHead, area, error, buttons)
    if (st.mode === 'edit' && st.id && roleConfirmDelete === st.id) box.append(roleDeleteConfirm(st.id))
    update()
    if (!st.focused) {
      st.focused = true
      window.requestAnimationFrame(() => {
        const target = st.mode === 'create' && !st.name ? nameInput : area
        target.focus()
        if (target === nameInput) return
        // курсор в конец инструкции: дописать проще, чем начинать сначала
        area.setSelectionRange(area.value.length, area.value.length)
      })
    }
    return box
  }

  /** «Удалить роль «X»?» с тем, где она назначена: эти участники станут нейтральными. */
  const roleDeleteConfirm = (id: string): HTMLElement => {
    const role = all?.roles.find((r) => r.id === id)
    const used = all ? roleUsage(all, id) : { cards: 0, profiles: [] }
    const ask = el('div', 'imm-prof-confirm')
    ask.setAttribute('role', 'alertdialog')
    ask.append(
      el(
        'div',
        undefined,
        `Удалить роль «${role?.name ?? ''}»? ${
          used.cards > 0
            ? `Она назначена в ${plural(used.cards, 'карточке', 'карточках', 'карточках')} (${used.profiles.map((n) => `«${n}»`).join(', ')}): эти участники станут нейтральными.`
            : 'Роль нигде не назначена.'
        }${role?.preset ? ' Готовую роль можно вернуть кнопкой «Вернуть готовые».' : ''}`
      )
    )
    const yes = el('button', 'tool-btn danger', 'Удалить')
    yes.addEventListener('click', () => {
      void window.deepe.immersionRole({ op: 'delete', id }).then((res) => {
        roleConfirmDelete = null
        if (applyRoles(res)) {
          roleEditing = null
          const cleared = res.ok ? res.cleared ?? 0 : 0
          roleNote = { text: `Роль «${role?.name ?? ''}» удалена.${cleared > 0 ? ` Снята с ${plural(cleared, 'карточки', 'карточек', 'карточек')}, эти участники теперь нейтральные.` : ''}`, error: false }
        }
        render()
      })
    })
    const no = el('button', 'tool-btn', 'Отмена')
    no.addEventListener('click', () => {
      roleConfirmDelete = null
      render()
    })
    const btns = el('div', 'imm-prof-confirm-btns')
    btns.append(yes, no)
    ask.append(btns)
    window.requestAnimationFrame(() => no.focus())
    return ask
  }

  const duplicateRole = (id: string): void => {
    void window.deepe.immersionRole({ op: 'duplicate', id }).then((res) => {
      if (applyRoles(res) && res.ok) {
        const copy = all?.roles.find((r) => r.id === res.id)
        roleEditing = copy ? { mode: 'edit', id: copy.id, name: copy.name, base: copy.base, prompt: copy.prompt, where: 'library' } : null
        roleNote = copy ? { text: `Создана копия «${copy.name}»: переименуйте и поправьте её.`, error: false } : null
      }
      render()
    })
  }

  const openRole = (r: ImmersionRole): void => {
    if (roleEditing?.mode === 'edit' && roleEditing.id === r.id) roleEditing = null
    else roleEditing = { mode: 'edit', id: r.id, name: r.name, base: r.base, prompt: r.prompt, where: 'library' }
    roleConfirmDelete = null
    roleNote = null
    render()
  }

  /** Строка роли в библиотеке: имя, основа, где назначена, инструкция одной строкой. */
  const roleRow = (r: ImmersionRole): HTMLElement => {
    const open = roleEditing?.where === 'library' && roleEditing.mode === 'edit' && roleEditing.id === r.id
    const row = el('div', `imm-role${open ? ' open' : ''}`)
    const head = el('button', 'imm-role-head')
    head.type = 'button'
    head.setAttribute('aria-expanded', String(open))
    const used = all ? roleUsage(all, r.id) : { cards: 0, profiles: [] }
    const title = el('span', 'imm-role-title')
    title.append(el('span', 'imm-role-name', r.name), el('span', `imm-chip base-${r.base}`, ROLE_BASE_LABELS[r.base]))
    if (r.preset) title.append(el('span', 'imm-prof-tag', 'готовая'))
    const usage = el('span', `imm-role-usage${used.cards > 0 ? ' used' : ''}`, used.cards > 0 ? `в ${plural(used.cards, 'карточке', 'карточках', 'карточках')}` : 'не назначена')
    if (used.profiles.length > 0) usage.title = `Профили: ${used.profiles.map((n) => `«${n}»`).join(', ')}`
    title.append(usage)
    head.append(title, el('span', 'imm-role-text', preview(r.prompt, 180)))
    head.addEventListener('click', () => openRole(r))
    row.append(head)
    if (open) row.append(roleEditor())
    return row
  }

  /** Черновик помощника, которого Дипи создала в задаче: сохранить ролью или убрать. */
  const draftRow = (d: HelperDraft): HTMLElement => {
    const open = roleEditing?.mode === 'draft' && roleEditing.id === d.id
    const row = el('div', `imm-role imm-draft${open ? ' open' : ''}`)
    const head = el('div', 'imm-role-head static')
    const title = el('span', 'imm-role-title')
    title.append(el('span', 'imm-role-name', d.name), el('span', 'imm-role-usage', [d.source, draftDate(d.createdAt)].filter(Boolean).join(' · ')))
    const actions = el('span', 'imm-draft-actions')
    const keep = el('button', 'tool-btn', 'Сохранить ролью')
    keep.disabled = open || (all?.roles.length ?? 0) >= ROLES_MAX
    keep.title = keep.disabled && !open ? `Не больше ${ROLES_MAX} ролей` : 'Открыть редактор: имя, основу и инструкцию можно поправить'
    keep.addEventListener('click', () => {
      const taken = validateRoleName(d.name, all?.roles ?? []) !== null
      roleEditing = { mode: 'draft', id: d.id, name: taken ? uniqueProfileName(d.name, all?.roles ?? []) : d.name, base: 'free', prompt: d.prompt, where: 'library' }
      roleConfirmDelete = null
      roleNote = null
      render()
    })
    const drop = el('button', 'tool-btn', 'Убрать')
    drop.addEventListener('click', () => {
      void window.deepe.immersionRole({ op: 'dropDraft', id: d.id }).then((res) => {
        if (applyRoles(res) && open) roleEditing = null
        roleNote = null
        render()
      })
    })
    actions.append(keep, drop)
    title.append(actions)
    head.append(title, el('span', 'imm-role-text', preview(d.prompt, 180)))
    head.title = d.prompt
    row.append(head)
    if (open) row.append(roleEditor())
    return row
  }

  /** Библиотека ролей: одна на все профили. Под ней черновики помощников, которых создала Дипи. */
  const rolesBlock = (): HTMLElement => {
    const box = el('div', 'imm-group imm-roles')
    box.dataset.section = 'immersion-roles'
    box.append(el('div', 'imm-group-title', 'Роли участников'))
    box.append(
      el(
        'div',
        'help',
        'Роль задаёт участнику взгляд и манеру ответа. Основа решает, на какое место роль ставится: «Вариант» на место аналитика, «Проверка» на место проверяющего, «Свободная» на любое, такой участник отвечает заметкой. Роль назначается в карточке участника любого профиля.'
      )
    )
    const roles = all?.roles ?? []
    const list = el('div', 'imm-role-list')
    if (roles.length === 0) list.append(el('div', 'imm-empty', 'Ролей нет: все участники нейтральные. Создайте свою или верните готовые.'))
    for (const r of roles) list.append(roleRow(r))
    if (roleEditing?.where === 'library' && roleEditing.mode === 'create') {
      const row = el('div', 'imm-role open')
      row.append(roleEditor())
      list.append(row)
    }
    box.append(list)

    const actions = el('div', 'imm-prof-actions')
    const full = roles.length >= ROLES_MAX
    const add = el('button', 'tool-btn', '＋ Новая роль')
    add.disabled = full || roleEditing?.mode === 'create'
    add.title = full ? `Не больше ${ROLES_MAX} ролей` : 'Своя роль: имя, основа и инструкция'
    add.addEventListener('click', () => {
      roleEditing = { mode: 'create', name: '', base: 'analyst', prompt: '', where: 'library' }
      roleConfirmDelete = null
      roleNote = null
      render()
    })
    const missing = presetRoles().filter((p) => !roles.some((r) => r.preset === p.preset || r.id === p.id)).length
    const restore = el('button', 'tool-btn', missing > 0 ? `Вернуть готовые (${missing})` : 'Вернуть готовые')
    restore.disabled = missing === 0 || full
    restore.title = missing === 0 ? 'Все готовые роли уже в библиотеке' : 'Вернуть удалённые готовые роли. Свои правки готовых ролей останутся'
    restore.addEventListener('click', () => {
      void window.deepe.immersionRole({ op: 'restorePresets' }).then((res) => {
        if (applyRoles(res) && res.ok) roleNote = { text: `Вернулись готовые роли: ${res.restored ?? 0}.`, error: false }
        render()
      })
    })
    actions.append(add, restore)
    box.append(actions)
    if (roleNote) {
      const note = el('div', roleNote.error ? 'imm-prof-error' : 'imm-prof-note', roleNote.text)
      note.setAttribute('role', roleNote.error ? 'alert' : 'status')
      box.append(note)
    }

    const drafts = all?.drafts ?? []
    if (drafts.length > 0) {
      box.append(el('div', 'imm-subtitle', 'Помощники, которых создала Дипи'))
      box.append(el('div', 'help', 'Временные роли из задач, где Дипи звала помощников. Удачную можно сохранить в библиотеку и назначать участникам.'))
      const dl = el('div', 'imm-role-list')
      for (const d of drafts) dl.append(draftRow(d))
      box.append(dl)
    }
    return box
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
    // поле с фокусом (роль, фокус карточки) после перерисовки получает фокус обратно
    const focusKey = card.contains(document.activeElement) ? (document.activeElement as HTMLElement | null)?.dataset.focusKey : undefined
    card.replaceChildren()
    const head = el('div', 'section-head')
    head.append(el('div', 'section-title', 'Погружение'), el('div', 'badge', 'эксперимент'))
    card.append(head)
    card.append(
      el(
        'div',
        'section-desc',
        'Аналитики готовят варианты, проверяющие ищут в них ошибки, Дипи сверяет и отвечает сама. Каждому участнику можно дать роль и фокус. Каждое обращение к участнику идёт отдельным запросом к модели, ключ API один на всех. Тумблер находится под полем ввода в чате.'
      )
    )
    card.append(profilesBlock())
    const paramsHead = el('div', 'imm-params-title')
    paramsHead.append('Параметры профиля ', el('b', undefined, `«${c.name}»`))
    card.append(paramsHead)
    countsEl = el('div', 'imm-counts')
    card.append(countsEl)
    refreshCounts()
    const people = participantsOf(c, all?.roles ?? [])
    const personOf = (id: string): Participant | undefined => people.find((p) => p.cardId === id)
    const labelOf = (id: string): string => personOf(id)?.label ?? '?'

    // аналитики
    const analysts = el('div', 'imm-group')
    analysts.append(el('div', 'imm-group-title', 'Аналитики'))
    c.analysts.forEach((a, i) => {
      analysts.append(
        advisorCard(
          personOf(a.id),
          labelOf(a.id),
          a,
          'analyst',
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
    addAnalyst.addEventListener('click', () => save({ ...c, analysts: [...c.analysts, blankCard('a')] }, true))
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
            personOf(p.id),
            labelOf(p.id),
            p,
            'reviewer',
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
        const list = c.rounds.map((x, k) => (k === r ? { ...x, reviewers: [...x.reviewers, blankCard('p')] } : x))
        save({ ...c, rounds: list }, true)
      })
      box.append(addReviewer)
      rounds.append(box)
    })
    const addRound = el('button', 'tool-btn', '＋ Раунд')
    addRound.addEventListener('click', () => save({ ...c, rounds: [...c.rounds, { id: cardId('r'), reviewers: [blankCard('p')] }] }, true))
    rounds.append(addRound)
    card.append(rounds)

    // без повторов: разведение по фокусу
    const spread = el('div', 'imm-group')
    spread.append(el('div', 'imm-group-title', 'Без повторов'))
    const spreadOn = el('input')
    spreadOn.type = 'checkbox'
    spreadOn.checked = c.spread
    spreadOn.addEventListener('change', () => save({ ...c, spread: spreadOn.checked }, true))
    const spreadLabel = el('label', 'imm-check')
    spreadLabel.append(spreadOn, el('span', undefined, 'Разводить участников по фокусу'))
    spread.append(spreadLabel)
    spread.append(
      el(
        'div',
        'help',
        'Участники одного этапа с одной ролью (или без роли) и без своего фокуса получают разные углы: факты и логика, риски, другой путь, цена, человек у экрана. Каждый знает, кто отвечает рядом. Ответ, который почти дословно повторяет другой, Дипи видит с пометкой и не считает отдельным мнением.'
      )
    )
    const angles = people.filter((p) => p.focusAuto && p.focus)
    if (angles.length > 0) {
      const now = el('div', 'imm-angles')
      for (const p of angles) {
        const chip = el('span', 'imm-angle')
        chip.append(el('b', undefined, p.label), ` ${angleName(p.focus ?? '')}`)
        chip.title = p.focus ?? ''
        now.append(chip)
      }
      spread.append(now)
    } else if (c.spread) {
      spread.append(el('div', 'imm-empty', 'Сейчас разводить некого: у участников разные роли или свой фокус.'))
    }
    card.append(spread)

    // помощники от Дипи: временные роли, которые она пишет сама
    const helpers = el('div', 'imm-group')
    helpers.append(el('div', 'imm-group-title', 'Помощники от Дипи'))
    const helpersOn = el('input')
    helpersOn.type = 'checkbox'
    helpersOn.checked = c.helpers.enabled
    helpersOn.addEventListener('change', () => save({ ...c, helpers: { ...c.helpers, enabled: helpersOn.checked } }, true))
    const helpersLabel = el('label', 'imm-check')
    helpersLabel.append(helpersOn, el('span', undefined, 'Дипи может создавать своих помощников'))
    helpers.append(helpersLabel)
    helpers.append(
      el(
        'div',
        'help',
        'Когда участникам не хватает взгляда, Дипи сама придумывает временную роль (например, «Тестировщик») и задаёт ей вопрос. Помощник отвечает с номером В1, В2, …, дальше Дипи может спросить его снова. Каждый помощник стоит отдельного платного запроса, в лимит консультаций он не входит. Созданные роли появляются ниже, в «Роли участников»: удачную можно сохранить.'
      )
    )
    if (c.helpers.enabled) {
      const hc = el('div', 'imm-card')
      hc.append(el('span', 'imm-num', 'В'))
      const hf = el('div', 'imm-card-fields imm-helper-fields')
      const maxWrap = el('label', 'imm-field imm-field-narrow')
      const maxSel = el('select')
      for (let n = 1; n <= HELPERS_MAX; n++) option(maxSel, String(n), String(n))
      maxSel.value = String(c.helpers.max)
      maxSel.addEventListener('change', () => save({ ...c, helpers: { ...c.helpers, max: Number(maxSel.value) } }))
      maxWrap.append(el('span', 'imm-field-label', 'Не больше на задачу'), maxSel)
      const hm = el('label', 'imm-field')
      hm.append(el('span', 'imm-field-label', 'Модель'), modelSelect(c.helpers.model, (id) => save({ ...c, helpers: { ...c.helpers, model: id } }, true)))
      const he = effortSelect(c.helpers.model, c.helpers.effort, (e) => save({ ...c, helpers: { ...c.helpers, effort: e } }, true))
      const hw = el('label', 'imm-field')
      hw.append(el('span', 'imm-field-label', 'Уровень размышления'), he.select)
      hf.append(hm, hw, maxWrap)
      hc.append(hf, el('span'), he.warn)
      helpers.append(hc)
    }
    card.append(helpers)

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
    for (const n of [16384, 32768, 65536, 131072]) option(tokens, String(n), plural(n, 'токен', 'токена', 'токенов'))
    if (c.deepe.maxTokens && ![16384, 32768, 65536, 131072].includes(c.deepe.maxTokens)) option(tokens, String(c.deepe.maxTokens), plural(c.deepe.maxTokens, 'токен', 'токена', 'токенов'))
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
    card.append(rolesBlock())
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
      let last = input.value
      input.addEventListener('change', () => {
        // пустое поле возвращает прошлое значение, меньше шага и дробные шаги поле показывает так, как их сохранит main
        if (input.value.trim() === '') {
          input.value = last
          return
        }
        let next = Math.max(step, Number(input.value))
        if (step >= 1) next = Math.round(next)
        input.value = String(next)
        last = input.value
        onSet(next)
      })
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

    const toolsOn = el('input')
    toolsOn.type = 'checkbox'
    toolsOn.checked = lim.tools.enabled
    const toolsNum = num(lim.tools.steps, 1, (v) => saveLimits({ ...lim, tools: { ...lim.tools, steps: v ?? lim.tools.steps } }))
    toolsNum.max = String(PARTICIPANT_TOOL_STEPS_MAX)
    toolsNum.hidden = !lim.tools.enabled
    toolsOn.addEventListener('change', () => saveLimits({ ...lim, tools: { ...lim.tools, enabled: toolsOn.checked } }, true))
    const toolsRow = line('Участники читают файлы и интернет', toolsOn, toolsNum)
    toolsRow.append(
      el(
        'div',
        'help',
        'Аналитики, проверяющие и помощники перед ответом читают файлы в разрешённых папках, ищут и читают страницы. Число: сколько запросов с инструментами у одного ответа участника. Каждый такой запрос оплачивается как обычный. При «Подтверждения: Спрашивать всегда» участники ничего не читают.'
      )
    )
    limits.append(toolsRow)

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
    if (focusKey) card.querySelector<HTMLElement>(`[data-focus-key="${focusKey}"]`)?.focus()
  }

  const hooks: CardHooks = {
    onConfig: (next) => {
      // тумблер и выбор профиля в чате не перерисовывают настройки; список и параметры профилей — да
      const structural =
        !all ||
        JSON.stringify(next.profiles) !== JSON.stringify(all.profiles) ||
        JSON.stringify(next.limits) !== JSON.stringify(all.limits) ||
        JSON.stringify(next.roles) !== JSON.stringify(all.roles) ||
        JSON.stringify(next.drafts) !== JSON.stringify(all.drafts)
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
.imm-settings .imm-counts { margin: 0 12px 6px; padding: 6px 9px; border-radius: 8px; background: rgba(var(--tint-strong), 0.12); color: #c7d8ff; font-size: calc(11.5px * var(--font-scale, 1)); }
.imm-group { border-top: 1px solid rgba(var(--tint), 0.12); padding: 8px 12px 10px; display: flex; flex-direction: column; gap: 6px; }
.imm-group > .field { padding-left: 0; padding-right: 0; }
.imm-group-title { font-size: calc(11px * var(--font-scale, 1)); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-2); }
.imm-group > .tool-btn, .imm-round > .tool-btn { align-self: flex-start; }
.imm-card { display: grid; grid-template-columns: 46px minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 10px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(var(--tint), 0.16); }
.imm-num { font-weight: 800; color: var(--accent-soft); font-size: calc(12px * var(--font-scale, 1)); text-align: center; }
.imm-card-fields { display: flex; flex-wrap: wrap; gap: 6px 10px; min-width: 0; }
.imm-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 170px; }
.imm-field-label { font-size: calc(10px * var(--font-scale, 1)); color: var(--muted); }
.imm-field select, .imm-field input { width: 100%; max-width: none; }
.imm-group .field-control input[type='number'] { width: 84px; }
.imm-group .field-control select { max-width: 210px; }
.imm-readonly { opacity: 0.8; cursor: default; }
.imm-icon { width: 24px; height: 24px; border-radius: 7px; border: 1px solid rgba(var(--tint), 0.25); background: transparent; color: var(--text-2); cursor: pointer; }
.imm-icon:disabled { opacity: 0.3; cursor: not-allowed; }
.imm-card-warn { grid-column: 2 / -1; font-size: calc(10.5px * var(--font-scale, 1)); color: rgb(var(--warn)); }
.imm-card-warn[hidden] { display: none; }
select.invalid { border-color: rgba(var(--warn), 0.7); }
.imm-round { display: flex; flex-direction: column; gap: 6px; padding: 7px; border-radius: 10px; border: 1px dashed rgba(var(--tint), 0.25); }
.imm-round-head { display: flex; align-items: center; gap: 6px; }
.imm-round-title { font-weight: 700; font-size: calc(11.5px * var(--font-scale, 1)); margin-right: auto; }
.imm-empty { font-size: calc(11px * var(--font-scale, 1)); color: var(--muted); }
.imm-free { display: flex; flex-direction: column; gap: 4px; padding-top: 4px; }
.imm-free .tool-btn { align-self: flex-start; }
.imm-free .tool-btn.active { border-color: rgba(var(--ok), 0.6); color: #6ee7b7; }
input[hidden] { display: none; }
.imm-profiles { border-top: none; }
.imm-profiles.flash { animation: section-flash 1.6s ease-out; border-radius: 10px; }
.imm-prof-list { display: flex; flex-direction: column; gap: 4px; }
.imm-prof { display: flex; flex-direction: column; gap: 2px; padding: 7px 10px; border-radius: 10px; border: 1px solid rgba(var(--tint), 0.16); background: rgba(255, 255, 255, 0.03); cursor: pointer; outline: none; transition: border-color 0.12s, background 0.12s; animation: immProfIn 0.16s ease-out; }
.imm-prof:hover { border-color: rgba(var(--tint-soft), 0.4); }
.imm-prof:focus-visible { box-shadow: 0 0 0 2px rgba(var(--tint-soft), 0.7); }
.imm-prof.selected { border-color: rgba(var(--tint-soft), 0.75); background: linear-gradient(140deg, rgba(var(--tint-strong), 0.14), rgba(var(--tint-strong), 0.16)); }
.imm-prof.editing { cursor: default; }
.imm-prof-title { display: flex; align-items: center; gap: 7px; min-width: 0; }
.imm-prof-name { font-weight: 700; font-size: calc(12.5px * var(--font-scale, 1)); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-prof-tag { flex: 0 0 auto; font-size: calc(9.5px * var(--font-scale, 1)); padding: 1px 6px; border-radius: 6px; background: rgba(var(--tint), 0.18); color: var(--accent-soft); }
.imm-prof-meta { font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-prof-edit { display: flex; flex-direction: column; gap: 3px; }
.imm-prof-edit-row { display: flex; align-items: center; gap: 6px; }
.imm-prof-edit-row .imm-prof-input { flex: 1; min-width: 0; max-width: none; }
.imm-prof-input.invalid { border-color: rgba(var(--bad), 0.75); }
.imm-prof-count { font-size: calc(10px * var(--font-scale, 1)); color: var(--muted); font-variant-numeric: tabular-nums; }
.imm-prof-count.over { color: rgb(var(--bad)); }
.imm-prof-error { font-size: calc(11px * var(--font-scale, 1)); color: var(--bad-text); }
.imm-prof-error:empty { display: none; }
.imm-prof-note { font-size: calc(11px * var(--font-scale, 1)); color: var(--ok-text); }
.imm-prof-confirm { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(var(--bad), 0.4); background: rgba(var(--bad), 0.08); font-size: calc(11.5px * var(--font-scale, 1)); color: #fecdd3; animation: immProfIn 0.16s ease-out; }
.imm-prof-confirm-btns { display: flex; gap: 6px; }
.imm-prof-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.imm-prof-actions .tool-btn { padding: 5px 9px; }
.imm-prof-actions .tool-btn.danger { margin-left: auto; }
.imm-settings .tool-btn:focus-visible { outline: 2px solid rgba(var(--tint-soft), 0.85); outline-offset: 1px; }
.imm-settings .tool-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.imm-settings .tool-btn.primary { background: linear-gradient(140deg, var(--accent), var(--accent-deep)); border-color: rgba(var(--tint-soft), 0.8); color: #fff; }
.imm-settings .tool-btn.danger { border-color: rgba(var(--bad), 0.4); background: rgba(var(--bad), 0.1); color: var(--bad-text); }
.imm-params-title { margin: 4px 12px 6px; padding-top: 8px; border-top: 1px solid rgba(var(--tint), 0.12); font-size: calc(11px * var(--font-scale, 1)); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-2); }
.imm-params-title b { text-transform: none; letter-spacing: 0; color: var(--text-hi); font-size: calc(12px * var(--font-scale, 1)); }
@keyframes immProfIn { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .imm-prof, .imm-prof-confirm { animation: none; } }
:root[data-theme='light'] .imm-prof { background: rgba(var(--tint-strong), 0.03); }
:root[data-theme='light'] .imm-prof.selected { background: rgba(var(--tint-strong), 0.09); }
:root[data-theme='light'] .imm-prof-name, :root[data-theme='light'] .imm-params-title b { color: var(--text); }
:root[data-theme='light'] .imm-prof-tag { color: var(--accent-deep); }
:root[data-theme='light'] .imm-prof-error { color: #dc2626; }
:root[data-theme='light'] .imm-prof-note { color: var(--ok-text); }
:root[data-theme='light'] .imm-prof-confirm { color: var(--bad-text); }
:root[data-theme='light'] .imm-settings .tool-btn.danger { color: var(--bad-text); }
:root[data-theme='light'] .imm-card { background: rgba(var(--tint-strong), 0.04); }
:root[data-theme='light'] .imm-num { color: var(--accent-deep); }
:root[data-theme='light'] .imm-settings .imm-counts { color: #2c4a8a; }
.imm-field-wide { flex: 2 1 240px; }
.imm-field-narrow { flex: 0 1 130px; }
/* помощники: модель и уровень в первой строке, предел на задачу во второй, как поля аналитиков */
.imm-helper-fields .imm-field { flex-basis: 220px; }
.imm-helper-fields .imm-field-narrow { flex: 0 0 130px; }
.imm-card-role { grid-column: 2 / -1; display: flex; align-items: center; gap: 7px; min-width: 0; font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); }
.imm-card-role-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.imm-card-editor { grid-column: 1 / -1; }
.imm-focus::placeholder { color: var(--faint); font-style: italic; }
.imm-chip { flex: 0 0 auto; font-size: calc(9.5px * var(--font-scale, 1)); font-weight: 700; letter-spacing: 0.3px; padding: 1px 7px; border-radius: 999px; border: 1px solid transparent; }
.imm-chip.base-analyst { color: #93c5fd; background: rgba(var(--tint-strong), 0.14); border-color: rgba(var(--tint-strong), 0.35); }
.imm-chip.base-reviewer { color: var(--warn-text); background: rgba(var(--warn), 0.13); border-color: rgba(var(--warn), 0.35); }
.imm-chip.base-free { color: #6ee7b7; background: rgba(var(--ok), 0.13); border-color: rgba(var(--ok), 0.35); }
.imm-check { display: flex; align-items: center; gap: 9px; font-size: calc(12px * var(--font-scale, 1)); color: var(--text-hi); cursor: pointer; align-self: flex-start; }
.imm-angles { display: flex; flex-wrap: wrap; gap: 5px; }
.imm-angle { font-size: calc(10.5px * var(--font-scale, 1)); padding: 2px 8px; border-radius: 999px; background: rgba(var(--tint), 0.12); border: 1px solid rgba(var(--tint), 0.25); color: var(--text-1); }
.imm-angle b { color: var(--accent-soft); }
.imm-subtitle { margin-top: 6px; font-size: calc(10.5px * var(--font-scale, 1)); font-weight: 700; color: var(--text-2); }
.imm-role-list { display: flex; flex-direction: column; gap: 4px; }
.imm-role { display: flex; flex-direction: column; border-radius: 10px; border: 1px solid rgba(var(--tint), 0.16); background: rgba(255, 255, 255, 0.03); transition: border-color 0.12s, background 0.12s; animation: immProfIn 0.16s ease-out; }
.imm-role:hover { border-color: rgba(var(--tint-soft), 0.4); }
.imm-role.open { border-color: rgba(var(--tint-soft), 0.75); background: linear-gradient(140deg, rgba(var(--tint-strong), 0.1), rgba(var(--tint-strong), 0.12)); }
.imm-role-head { display: flex; flex-direction: column; gap: 3px; padding: 7px 10px; border: none; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: 10px; min-width: 0; }
.imm-role-head.static { cursor: default; }
.imm-role-head:focus-visible { outline: 2px solid rgba(var(--tint-soft), 0.85); outline-offset: -2px; }
.imm-role-title { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-width: 0; }
.imm-role-name { font-weight: 700; font-size: calc(12.5px * var(--font-scale, 1)); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-role-usage { font-size: calc(10px * var(--font-scale, 1)); color: var(--muted); }
.imm-role-usage.used { color: var(--accent-soft); }
.imm-role-text { font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imm-draft-actions { display: flex; gap: 5px; margin-left: auto; }
.imm-draft-actions .tool-btn { padding: 3px 8px; font-size: calc(11px * var(--font-scale, 1)); }
.imm-role-editor { display: flex; flex-direction: column; gap: 6px; margin: 0 8px 8px; padding: 9px 10px; border-radius: 10px; border: 1px solid rgba(var(--tint-soft), 0.35); background: rgba(var(--well), 0.45); animation: immProfIn 0.16s ease-out; }
.imm-card-editor .imm-role-editor { margin: 4px 0 0; }
.imm-role-editor-title { font-size: calc(11px * var(--font-scale, 1)); font-weight: 700; color: var(--accent-soft); }
.imm-role-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.imm-role-line > .imm-field-label { flex: 0 0 64px; font-size: calc(10.5px * var(--font-scale, 1)); }
.imm-role-line .imm-role-name-input { flex: 1; min-width: 0; max-width: none; }
.imm-role-spacer { flex: 1; }
.imm-role-hint { font-size: calc(10.5px * var(--font-scale, 1)); color: var(--muted); padding-left: 72px; }
.imm-role-editor .imm-card-warn { padding-left: 72px; }
.imm-role-prompt { width: 100%; max-width: none; min-height: 92px; line-height: 1.45; box-sizing: border-box; }
.imm-role-prompt.invalid, .imm-role-name-input.invalid { border-color: rgba(var(--bad), 0.75); }
.imm-role-btns { display: flex; flex-wrap: wrap; gap: 6px; }
.imm-role-btns .tool-btn.danger { margin-left: auto; }
.imm-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: 9px; border: 1px solid rgba(var(--tint), 0.25); background: rgba(var(--well), 0.5); }
.imm-seg-btn { padding: 4px 11px; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--text-2); font: inherit; font-size: calc(11.5px * var(--font-scale, 1)); cursor: pointer; transition: background 0.12s, color 0.12s, border-color 0.12s; }
.imm-seg-btn:hover { color: var(--text); }
.imm-seg-btn:focus-visible { outline: 2px solid rgba(var(--tint-soft), 0.85); outline-offset: 1px; }
.imm-seg-btn.active.base-analyst { color: #dbeafe; background: rgba(var(--tint-strong), 0.28); border-color: rgba(var(--tint-soft), 0.6); }
.imm-seg-btn.active.base-reviewer { color: #fef3c7; background: rgba(var(--warn), 0.24); border-color: rgba(var(--warn), 0.6); }
.imm-seg-btn.active.base-free { color: #d1fae5; background: rgba(var(--ok), 0.24); border-color: rgba(var(--ok), 0.6); }
@media (prefers-reduced-motion: reduce) { .imm-role, .imm-role-editor { animation: none; } }
:root[data-theme='light'] .imm-role { background: rgba(var(--tint-strong), 0.03); }
:root[data-theme='light'] .imm-role.open { background: rgba(var(--tint-strong), 0.08); }
:root[data-theme='light'] .imm-role-name, :root[data-theme='light'] .imm-check { color: var(--text); }
:root[data-theme='light'] .imm-role-editor { background: rgba(255, 255, 255, 0.75); }
:root[data-theme='light'] .imm-role-editor-title, :root[data-theme='light'] .imm-angle b { color: var(--accent-deep); }
:root[data-theme='light'] .imm-role-usage.used { color: var(--accent-text); }
:root[data-theme='light'] .imm-angle { color: var(--text-1); background: rgba(var(--tint-strong), 0.07); }
:root[data-theme='light'] .imm-seg { background: rgba(var(--tint-strong), 0.05); }
:root[data-theme='light'] .imm-seg-btn { color: var(--text-2); }
:root[data-theme='light'] .imm-chip.base-analyst { color: #1d4ed8; background: rgba(var(--tint-strong), 0.1); }
:root[data-theme='light'] .imm-chip.base-reviewer { color: var(--warn-text); background: rgba(var(--warn), 0.12); }
:root[data-theme='light'] .imm-chip.base-free { color: #047857; background: rgba(var(--ok), 0.1); }
:root[data-theme='light'] .imm-seg-btn.active.base-analyst { color: var(--accent-text); background: rgba(var(--tint-strong), 0.16); }
:root[data-theme='light'] .imm-seg-btn.active.base-reviewer { color: #78350f; background: rgba(var(--warn), 0.18); }
:root[data-theme='light'] .imm-seg-btn.active.base-free { color: #064e3b; background: rgba(var(--ok), 0.16); }
:root[data-theme='light'] .imm-focus::placeholder { color: var(--faint); }
`
