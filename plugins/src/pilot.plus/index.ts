/**
 * «Пилот+»: уверенное управление окнами Windows без снимков экрана.
 *
 * Окно как якорь: window_focus находит окно и выводит его вперёд, window_click кликает в координатах
 * от угла клиентской области (окно можно двигать). UI Automation: window_elements показывает элементы
 * окна, window_click_element кликает по элементу по номеру из списка (с повторным поиском перед кликом),
 * по имени или типу (двойники не нажимаются наугад).
 *
 * Ядро даёт только сырые возможности хелпера (host.windows, host.input). Вся логика здесь: выбор окна,
 * защита от устаревших координат, отбор элементов и текст ответа модели.
 */
import { definePlugin, type ClickResult, type DeepeHost, type WindowElement, type WindowInfo } from '../../sdk'

const NO_HELPER = 'Управление ПК недоступно: helper ввода не запущен (нужна Windows и build/helper/deepe-input.exe v5 или новее).'
/** Координаты из window_elements считаются свежими 15 минут. */
const SNAPSHOT_MS = 15 * 60 * 1000
/** Столько элементов helper отдаёт за раз (UIA_MAX в build/helper/InputHelper.cs). */
const HELPER_MAX = 200

/** Типы, на которые нажимают или в которые пишут: по ним видно, что UI Automation отдаёт интерфейс окна. */
const ACTIONABLE = new Set([
  'Button', 'SplitButton', 'Edit', 'Document', 'MenuItem', 'CheckBox', 'RadioButton', 'ComboBox', 'ListItem',
  'DataItem', 'TabItem', 'TreeItem', 'Hyperlink', 'Slider', 'Spinner'
])

/** Безымянные элементы этих типов: рамка без смысла, по ним не кликают. В список без filter не попадают. */
const HIDDEN_UNNAMED = new Set(['Pane', 'Group', 'Custom', 'Text', 'Image', 'Separator'])

const typeOf = (e: WindowElement): string => e.type.replace('ControlType.', '')

/** Порядок в списке: именованные кнопки и поля, кликабельные паттерном, прочие именованные, безымянные кнопки и поля. */
function rankOf(e: WindowElement): number {
  const named = e.name.trim().length > 0
  if (e.p) return 1
  if (named) return ACTIONABLE.has(typeOf(e)) ? 0 : 2
  return ACTIONABLE.has(typeOf(e)) ? 3 : 4
}

/**
 * UI Automation ничего полезного не отдал: кроме корня окна только безымянные контейнеры (Pane, Group, Custom).
 * Так бывает у Electron, Qt, игр и окон, которые рисуют интерфейс сами.
 */
function uiaUseless(elements: WindowElement[]): boolean {
  return !elements.some((e) => typeOf(e) !== 'Window' && (e.name.trim().length > 0 || Boolean(e.p) || ACTIONABLE.has(typeOf(e))))
}

/** По порядку rankOf, внутри одного ранга в порядке дерева. */
function byRank(list: WindowElement[]): WindowElement[] {
  return list
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rankOf(a.e) - rankOf(b.e) || a.i - b.i)
    .map(({ e }) => e)
}

/** Список window_elements по порядку rankOf, без безымянных контейнеров (с filter они остаются). */
function orderList(all: WindowElement[], filter: string): { elements: WindowElement[]; hidden: number } {
  const matched = filter ? all.filter((e) => `${typeOf(e)} ${e.name}`.toLowerCase().includes(filter)) : all
  const hide = (e: WindowElement): boolean => !filter && !e.p && e.name.trim().length === 0 && HIDDEN_UNNAMED.has(typeOf(e))
  const elements = byRank(matched.filter((e) => !hide(e)))
  return { elements, hidden: matched.length - elements.length }
}

/** «2 элемента», «5 элементов». */
function elementsWord(n: number): string {
  const d = n % 10
  const dd = n % 100
  if (d === 1 && dd !== 11) return `${n} элемент`
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return `${n} элемента`
  return `${n} элементов`
}

/** Строка списка: номер, тип, имя и прямоугольник от угла клиентской области. */
function lineOf(e: WindowElement, n: number, client: [number, number, number, number]): string {
  const head = `${n}. ${typeOf(e)}${e.name ? ` «${e.name}»` : ''}`
  if (e.p) return `${head}: кликается UIA-паттерном (${e.p}, без координат)`
  return `${head} (${Math.round(e.x - client[0])}, ${Math.round(e.y - client[1])}, ${Math.round(e.w)}×${Math.round(e.h)})`
}

/**
 * Кого найдёт helper по name или type (FuWalk в InputHelper.cs): точные совпадения без учёта регистра,
 * без них совпадения по части. Из нескольких helper берёт первый найденный.
 */
function matchesOf(all: WindowElement[], kind: 'name' | 'type', needle: string): WindowElement[] {
  const want = needle.trim().toLowerCase()
  const field = (e: WindowElement): string => (kind === 'name' ? e.name : typeOf(e)).trim().toLowerCase()
  const exact = all.filter((e) => field(e) === want)
  return exact.length > 0 ? exact : all.filter((e) => field(e).length > 0 && field(e).includes(want))
}

/** Насколько элемент сместился внутри окна между двумя чтениями: наибольшая разница x, y, ширины и высоты. */
function drift(a: WindowElement, ac: [number, number, number, number], b: WindowElement, bc: [number, number, number, number]): number {
  return Math.round(
    Math.max(Math.abs(a.x - ac[0] - (b.x - bc[0])), Math.abs(a.y - ac[1] - (b.y - bc[1])), Math.abs(a.w - b.w), Math.abs(a.h - b.h))
  )
}

/** Элемент из списка считается тем же, если сместился не больше чем на столько пикселей. */
const MOVE_TOLERANCE = 8
/** Столько кандидатов показываем, когда name или type подходит нескольким элементам. */
const TWINS_SHOWN = 20

interface Client {
  query: string
  name: string
  client: [number, number, number, number]
}

interface ElementList {
  at: number
  query: string
  name: string
  client: [number, number, number, number]
  items: WindowElement[]
}

function windowError(query: string, info: WindowInfo): string {
  if (info.error === 'helper') return NO_HELPER
  if (info.error === 'no-focus') return `Окно «${query}» найдено, но Windows не дала фокус. Кликни по его заголовку сам.`
  if (info.error === 'no-window' || !info.ok) return `Окно «${query}» не найдено (поиск по заголовку или классу).`
  return `Окно «${query}»: ${info.error}`
}

function elementLabel(kind: 'name' | 'type', needle: string): string {
  return kind === 'name' ? `«${needle}»` : `типа «${needle}»`
}

/** Текст результата клика по элементу для модели. */
function elementClickText(query: string, kind: 'name' | 'type', needle: string, r: ClickResult): string {
  const label = r.element ? `«${r.element}»` : `«${needle}»`
  if (r.reason === 'helper') return NO_HELPER
  if (r.invoked) return `Клик по элементу ${label} в окне «${query}» выполнен через UIA-паттерн (${r.method ?? 'invoke'}), без мыши. Проверь результат screen_capture.`
  if (r.reason === 'no-window') return `Окно «${query}» не найдено.`
  if (r.reason === 'no-element') return `В окне «${query}» нет элемента ${kind === 'name' ? `с именем «${needle}»` : `типа «${needle}»`}. Посмотри список window_elements.`
  if (r.reason === 'no-rect') return `У элемента ${elementLabel(kind, needle)} нет ни прямоугольника, ни UIA-паттерна: кликнуть нечем. Попробуй window_click по координатам.`
  if (r.reason === 'invoke-failed') return `UIA-паттерн элемента ${elementLabel(kind, needle)} не сработал (${r.message ?? ''}). Попробуй window_click по координатам.`
  if (r.reason === 'covered') return `Элемент ${label} в окне «${query}» закрыт другим окном. Закрой мешающее окно или нажми элемент клавиатурой (ui_key: tab, enter).`
  return r.summary
}

export default definePlugin(async (host: DeepeHost) => {
  /** окно, с которым работали последним: для window_click и window_elements без window */
  let lastWindow = ''
  /** положение окна на момент window_elements: защита от устаревших координат */
  let snapshot: { at: number; rect: [number, number, number, number] } | null = null
  /** Последний показанный список (window_elements или кандидаты): номера в нём для window_click_element с index. */
  let lastList: ElementList | null = null

  const setting = {
    maxDepth: () => Math.max(1, Math.min(10, Math.round(Number(host.settings.get('maxDepth')) || 8))),
    maxElements: () => Math.max(10, Math.min(HELPER_MAX, Math.round(Number(host.settings.get('maxElements')) || 100))),
    wake: () => host.settings.get('wakeAccessibility') !== false
  }

  async function clientOf(title: unknown): Promise<Client | { error: string }> {
    const query = String(title || lastWindow || '').trim()
    if (!query) return { error: 'Укажи window или сначала вызови window_focus.' }
    const r = await host.windows.rect(query)
    if (!r.ok || !r.client) return { error: windowError(query, r) }
    return { query, name: r.name, client: r.client }
  }

  /** Режим управления ПК перед кликом: щит и блокировка ввода, как у обычных ui_* инструментов. */
  async function pilotFirst(): Promise<string | null> {
    if (await host.input.pilotActive()) return null
    return (await host.input.ensurePilot()) ? null : 'Не удалось включить режим управления ПК (helper недоступен).'
  }

  await host.tools.register(
    {
      name: 'window_focus',
      controlsComputer: true,
      dangerous: true,
      description:
        'Найти окно программы по заголовку (например «Блокнот», «проводник», «Главная») и вывести его на передний план. ' +
        'Возвращает положение и размер клиентской области окна на экране. Дальше кликай window_click в координатах от её левого верхнего угла, без снимков экрана.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string', description: 'Заголовок окна или его часть (ищется и по классу окна)' } },
        required: ['title'],
        additionalProperties: false
      }
    },
    async (args) => {
      const title = String(args.title || '').trim()
      if (!title) return 'Нужен заголовок окна.'
      const r = await host.windows.focus(title)
      if (!r.ok) return windowError(title, r)
      lastWindow = title
      const c = r.client ?? [0, 0, 0, 0]
      return (
        `Окно ${r.name ? `«${r.name}»` : 'найдено'} на переднем плане. Клиентская область: левый верхний угол (${c[0]}, ${c[1]}) на экране, размер ${c[2]}×${c[3]}. ` +
        'window_click считает координаты от левого верхнего угла клиентской области.'
      )
    }
  )

  await host.tools.register(
    {
      name: 'window_click',
      controlsComputer: true,
      dangerous: true,
      description:
        'Кликнуть мышью в координатах относительно клиентской области окна: (0,0) — левый верхний угол содержимого окна. ' +
        'Окно ищется по заголовку и выводится на передний план, снимок экрана не нужен; окно можно передвигать, координаты остаются верными. ' +
        'Отвечает, была ли видимая реакция в точке.',
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Заголовок окна; не указан — окно из window_focus' },
          x: { type: 'number', description: 'X от левого края клиентской области окна' },
          y: { type: 'number', description: 'Y от верхнего края клиентской области окна' },
          button: { type: 'string', enum: ['left', 'right'], description: 'Кнопка мыши' },
          double: { type: 'boolean', description: 'Двойной клик' },
          force: { type: 'boolean', description: 'Кликнуть туда, где клики уже не дали реакции (2 в ту же точку или 4 рядом). Новый снимок force не заменяет' }
        },
        required: ['x', 'y'],
        additionalProperties: false
      }
    },
    async (args) => {
      const x = Number(args.x)
      const y = Number(args.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Нужны числовые координаты.'
      const force = args.force === true
      const win = await clientOf(args.window)
      if ('error' in win) return win.error
      if (snapshot && Date.now() - snapshot.at < SNAPSHOT_MS && !force) {
        const moved = Math.abs(win.client[0] - snapshot.rect[0]) + Math.abs(win.client[1] - snapshot.rect[1]) > 8
        if (moved) {
          return 'Окно сдвинули или изменили после window_elements: координаты из списка устарели. Перечитай window_elements или кликни с force: true, если уверен в координатах.'
        }
      }
      const sx = Math.round(win.client[0] + x)
      const sy = Math.round(win.client[1] + y)
      const blocked = await host.input.guard(sx, sy, force)
      if (blocked) return blocked
      const pilot = await pilotFirst()
      if (pilot) return pilot
      const r = await host.input.click(win.query, x, y, { button: args.button === 'right' ? 'right' : 'left', double: args.double === true, force })
      if (r.reason === 'helper') return NO_HELPER
      if (r.reason === 'no-window') return `Окно «${win.query}» не найдено (поиск по заголовку или классу).`
      await host.input.remember(sx, sy, r.changed)
      return r.summary
    }
  )

  await host.tools.register(
    {
      name: 'window_elements',
      description:
        'Список элементов окна через UI Automation: тип, имя и прямоугольник (в координатах клиентской области окна, как у window_click). ' +
        'Позволяет найти кнопку, поле или пункт меню и кликнуть по нему window_click_element. Сначала идут кнопки и поля с именами. ' +
        'filter оставляет только нужное, offset продолжает длинный список. ' +
        'Если ответ «UI Automation здесь бесполезен», не повторяй вызов: работай по снимку screen_capture с title окна.',
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Заголовок окна; не указан: окно из window_focus' },
          filter: { type: 'string', description: 'Часть имени или типа элемента без учёта регистра: «Сохран», «Button», «MenuItem»' },
          offset: { type: 'number', description: 'С какого элемента продолжить: число из подсказки «Дальше: offset N»' }
        },
        additionalProperties: false
      }
    },
    async (args) => {
      const win = await clientOf(args.window)
      if ('error' in win) return win.error
      const r = await host.windows.elements(win.query, { depth: setting.maxDepth(), wake: setting.wake() })
      if (!r.ok) {
        if (r.error === 'helper') return NO_HELPER
        if (r.error === 'no-window') return `Окно «${win.query}» не найдено.`
        return 'Не удалось прочитать элементы окна (UI Automation).'
      }
      snapshot = { at: Date.now(), rect: win.client }
      const title = win.name ? `«${win.name}» ` : ''
      const all = r.elements
      if (all.length === 0) {
        return `В окне ${title}не видно элементов UI Automation. Сделай screen_capture с title «${win.query}» и кликай по снимку.`
      }
      if (uiaUseless(all)) {
        const kinds = [...new Set(all.map(typeOf))].join(', ')
        return (
          `UI Automation здесь бесполезен: в окне ${title}${all.length} элементов (${kinds}), ни одного с именем или кнопки. ` +
          'Программа рисует интерфейс сама (так бывает у Electron, Qt и игр). Не вызывай window_elements снова: ' +
          `сделай screen_capture с title «${win.query}» и кликай по снимку ui_click или window_click.`
        )
      }
      const filter = typeof args.filter === 'string' ? args.filter.trim().toLowerCase() : ''
      const { elements, hidden: hiddenCount } = orderList(all, filter)
      if (elements.length + hiddenCount === 0) {
        return `В окне ${title}нет элементов, где имя или тип содержит «${filter}» (всего элементов ${all.length}). Вызови без filter или с другим словом.`
      }
      const hiddenNote = hiddenCount > 0 ? ` Скрыто безымянных контейнеров (Pane, Group и похожих): ${hiddenCount}, по ним не кликают.` : ''
      if (elements.length === 0) {
        return `В окне ${title}только безымянные контейнеры (${hiddenCount}): кнопок и полей с именами нет. Сделай screen_capture с title «${win.query}» и кликай по снимку.`
      }
      lastList = { at: Date.now(), query: win.query, name: win.name, client: win.client, items: elements }
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
      if (offset >= elements.length) {
        return `В списке окна ${title}${elements.length} элементов, offset ${offset} за его концом. Вызови с offset 0 или с filter.`
      }
      const picked = elements.slice(offset, offset + setting.maxElements())
      const lines = picked.map((e, i) => lineOf(e, offset + i + 1, win.client))
      const calibNote = r.calib && (r.calib[0] !== 0 || r.calib[1] !== 0) ? ` Координаты скорректированы на (${r.calib[0]}, ${r.calib[1]}).` : ''
      const shown = picked.length < elements.length ? `показано ${picked.length} из ${elements.length}${offset > 0 ? `, с ${offset + 1}-го` : ''}` : `${picked.length}`
      const filterNote = filter ? `, filter «${filter}»` : ''
      const next = offset + picked.length
      const cut = next < elements.length ? ` Дальше: window_elements с offset ${next}, или сузь список параметром filter.` : ''
      const helperCut = all.length >= HELPER_MAX ? ` Окно большое: прочитаны первые ${HELPER_MAX} элементов дерева, нужного может не быть в списке.` : ''
      return (
        `Элементы окна ${title}(${shown}${filterNote}, координаты от левого верхнего угла клиентской области).${calibNote}${hiddenNote}${cut}${helperCut}\n` +
        lines.join('\n') +
        '\nКликнуть: window_click_element с index (номер из этого списка) или с name.'
      )
    }
  )

  /** Короткое имя элемента для ответа: «№3 Button «Сохранить»». */
  const labelOf = (e: WindowElement, n: number): string => `№${n} ${typeOf(e)}${e.name ? ` «${e.name}»` : ''}`

  /**
   * Клик по номеру из последнего списка. Элемент ищется в окне заново: пропал или сместился больше
   * MOVE_TOLERANCE, клик не идёт. Единственное имя в окне: клик через helper по имени (UIA-паттерн, если есть),
   * иначе клик в центр нового прямоугольника.
   */
  /** Свежий список и окно для действий по номерам: строка, если номера не к чему привязать. */
  async function listWindow(args: Record<string, unknown>, tool: string): Promise<{ list: ElementList; win: Client } | string> {
    const list = lastList
    if (!list || Date.now() - list.at > SNAPSHOT_MS) return `Номера не к чему привязать: сначала вызови window_elements, потом ${tool} из его списка.`
    const win = await clientOf(args.window || list.query)
    if ('error' in win) return win.error
    if (args.window && win.name !== list.name) return `Номера из списка окна «${list.name}», а указано окно «${win.name}». Вызови window_elements для нужного окна.`
    return { list, win }
  }

  /**
   * Элемент №index последнего списка в свежем дереве окна: тот же тип и имя, ближайший к прежнему месту.
   * Пропал или сместился больше MOVE_TOLERANCE: строка с причиной.
   */
  function refind(list: ElementList, index: number, win: Client, fresh: WindowElement[]): { target: WindowElement; found: WindowElement; label: string } | string {
    if (!Number.isInteger(index) || index < 1 || index > list.items.length) return `В последнем списке ${elementsWord(list.items.length)}, номера ${index} в нём нет.`
    const target = list.items[index - 1]
    const label = labelOf(target, index)
    const same = fresh.filter((e) => typeOf(e) === typeOf(target) && e.name.trim().toLowerCase() === target.name.trim().toLowerCase())
    if (same.length === 0) return `Элемента ${label} больше нет в окне «${win.name}»: интерфейс изменился. Перечитай window_elements.`
    const found = same.reduce((best, e) => (drift(e, win.client, target, list.client) < drift(best, win.client, target, list.client) ? e : best))
    const moved = drift(found, win.client, target, list.client)
    if (moved > MOVE_TOLERANCE) {
      return `Элемент ${label} сместился на ${moved} px с момента списка (прокрутка или перерисовка). Перечитай window_elements и выбери номер заново.`
    }
    return { target, found, label }
  }

  async function clickByIndex(index: number, args: Record<string, unknown>): Promise<string> {
    const lw = await listWindow(args, 'window_click_element с index')
    if (typeof lw === 'string') return lw
    const { list, win } = lw
    const r = await host.windows.elements(win.query, { depth: setting.maxDepth(), wake: setting.wake() })
    if (!r.ok) return r.error === 'helper' ? NO_HELPER : `Не удалось перечитать элементы окна «${win.name}» перед кликом.`
    const hit = refind(list, index, win, r.elements)
    if (typeof hit === 'string') return hit
    const { target, found: nearest, label } = hit
    const button = args.button === 'right' ? 'right' : 'left'
    const force = args.force === true
    const twins = target.name.trim() ? matchesOf(r.elements, 'name', target.name) : []
    const pilot = await pilotFirst()
    if (pilot) return pilot
    if (twins.length === 1) {
      // имя единственное: helper найдёт именно этот элемент и нажмёт его паттерном, если он есть
      const c = await host.input.clickElement(win.query, 'name', target.name, { button, force, wake: setting.wake() })
      const rect = c.elementRect
      if (rect) await host.input.remember(Math.round(rect[0] + rect[2] / 2), Math.round(rect[1] + rect[3] / 2), c.changed)
      const other = rect && !nearest.p && Math.max(Math.abs(rect[0] - nearest.x), Math.abs(rect[1] - nearest.y)) > MOVE_TOLERANCE
      const warn = other ? ` Внимание: helper нажал элемент в (${rect[0]}, ${rect[1]}) экрана, а не ${label}. Проверь screen_capture.` : ''
      return `${label}: ${elementClickText(win.query, 'name', target.name, c)}${warn}`
    }
    if (nearest.p || nearest.w <= 0 || nearest.h <= 0) {
      return `У элемента ${label} нет прямоугольника, а его имя в окне не единственное: точно нажать нечем. Нажми его клавиатурой (ui_key: tab, enter).`
    }
    const sx = Math.round(nearest.x + nearest.w / 2)
    const sy = Math.round(nearest.y + nearest.h / 2)
    const blocked = await host.input.guard(sx, sy, force)
    if (blocked) return blocked
    const c = await host.input.click(win.query, sx - win.client[0], sy - win.client[1], { button, force })
    if (c.reason === 'helper') return NO_HELPER
    if (c.reason === 'no-window') return `Окно «${win.query}» не найдено.`
    await host.input.remember(sx, sy, c.changed)
    return `${label}: ${c.summary}`
  }

  await host.tools.register(
    {
      name: 'window_click_element',
      controlsComputer: true,
      dangerous: true,
      description:
        'Кликнуть по элементу окна (кнопке, полю, пункту меню). Надёжнее всего index: номер из последнего ответа window_elements. ' +
        'Перед кликом элемент ищется заново: если он пропал или сместился, клик не идёт. ' +
        'Можно и по name (имя или его часть, «Сохранить») или type (Button, Edit, MenuItem, TabItem, ListItem…). ' +
        'Если под name или type подходят несколько элементов, клик не идёт: придёт список кандидатов с номерами.',
      parameters: {
        type: 'object',
        properties: {
          index: { type: 'number', description: 'Номер элемента из последнего списка window_elements или списка кандидатов' },
          window: { type: 'string', description: 'Заголовок окна; не указан: для index окно его списка, для name и type окно из window_focus' },
          name: { type: 'string', description: 'Имя элемента или его часть' },
          type: { type: 'string', description: 'Тип элемента: Button, Edit, MenuItem, TabItem, ListItem, CheckBox…' },
          button: { type: 'string', enum: ['left', 'right'], description: 'Кнопка мыши' },
          force: { type: 'boolean', description: 'Повторить клик в точку, где дважды не было видимой реакции (защита от цикла)' }
        },
        additionalProperties: false
      }
    },
    async (args) => {
      if (args.index !== undefined) return clickByIndex(Number(args.index), args)
      const name = String(args.name || '').trim()
      const type = String(args.type || '').trim()
      if (!name && !type) return 'Укажи index из списка window_elements, name или type элемента.'
      const win = await clientOf(args.window)
      if ('error' in win) return win.error
      const kind = name ? 'name' : 'type'
      const needle = name || type
      // helper нажмёт первый подходящий элемент: при двойниках модель выбирает сама по номеру
      const tree = await host.windows.elements(win.query, { depth: setting.maxDepth(), wake: setting.wake() })
      const twins = tree.ok ? byRank(matchesOf(tree.elements, kind, needle)) : []
      if (twins.length > 1) {
        const items = twins.slice(0, TWINS_SHOWN)
        lastList = { at: Date.now(), query: win.query, name: win.name, client: win.client, items }
        const more = twins.length > items.length ? ` Показаны первые ${items.length}: уточни name.` : ''
        return (
          `В окне «${win.name}» под ${kind === 'name' ? 'имя' : 'тип'} «${needle}» подходят ${elementsWord(twins.length)}, helper нажал бы первый попавшийся. ` +
          `Клик не выполнен. Выбери нужный и кликни window_click_element с index.${more}\n` +
          items.map((e, i) => lineOf(e, i + 1, win.client)).join('\n')
        )
      }
      const pilot = await pilotFirst()
      if (pilot) return pilot
      const r = await host.input.clickElement(win.query, kind, needle, { button: args.button === 'right' ? 'right' : 'left', force: args.force === true, wake: setting.wake() })
      if (r.elementRect) {
        const ex = Math.round(r.elementRect[0] + r.elementRect[2] / 2)
        const ey = Math.round(r.elementRect[1] + r.elementRect[3] / 2)
        await host.input.remember(ex, ey, r.changed)
      }
      return elementClickText(win.query, kind, needle, r)
    }
  )

  /** Конец перетаскивания: центр элемента по номеру (в свежем дереве) или точка от угла клиентской области. */
  function dragEnd(side: 'from' | 'to', args: Record<string, unknown>, win: Client, byIndex: { list: ElementList; fresh: WindowElement[] } | null): { x: number; y: number; label: string } | string {
    const index = args[`${side}_index`]
    if (index !== undefined && byIndex) {
      const hit = refind(byIndex.list, Number(index), win, byIndex.fresh)
      if (typeof hit === 'string') return hit
      const e = hit.found
      if (e.p || e.w <= 0 || e.h <= 0) return `У элемента ${hit.label} нет прямоугольника на экране: перетащить его мышью нельзя.`
      return { x: Math.round(e.x + e.w / 2) - win.client[0], y: Math.round(e.y + e.h / 2) - win.client[1], label: hit.label }
    }
    const x = Number(args[`${side}_x`])
    const y = Number(args[`${side}_y`])
    if (args[`${side}_x`] === undefined || args[`${side}_y`] === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
      return `Нужна точка ${side}: ${side}_index из списка window_elements или ${side}_x и ${side}_y от угла окна.`
    }
    return { x: Math.round(x), y: Math.round(y), label: `(${Math.round(x)}, ${Math.round(y)})` }
  }

  await host.tools.register(
    {
      name: 'window_drag',
      controlsComputer: true,
      dangerous: true,
      description:
        'Перетащить мышью в окне: файл в папку, строку списка на новое место, ползунок, карточку. ' +
        'Откуда и куда: номер из последнего списка window_elements (from_index, to_index; надёжнее всего, элементы ищутся заново) ' +
        'или точка от левого верхнего угла клиентской области (from_x и from_y, to_x и to_y). Можно смешивать: элемент тащить в точку. ' +
        'Ответ скажет, изменилось ли что-то в начальной и конечной точке.',
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Заголовок окна; не указан: для номеров окно их списка, иначе окно из window_focus' },
          from_index: { type: 'number', description: 'Номер элемента, который тащить, из списка window_elements' },
          from_x: { type: 'number', description: 'X точки, где нажать, от левого края клиентской области' },
          from_y: { type: 'number', description: 'Y точки, где нажать' },
          to_index: { type: 'number', description: 'Номер элемента, на который отпустить' },
          to_x: { type: 'number', description: 'X точки, где отпустить' },
          to_y: { type: 'number', description: 'Y точки, где отпустить' },
          button: { type: 'string', enum: ['left', 'right'], description: 'left (обычно) или right (в Проводнике после отпускания появится меню «Копировать/Переместить»)' },
          force: { type: 'boolean', description: 'Тащить по координатам, даже если окно сдвинули после window_elements' }
        },
        additionalProperties: false
      }
    },
    async (args) => {
      if (typeof host.input.drag !== 'function') return 'Перетаскивание недоступно в этой версии Deepe: обнови приложение.'
      const force = args.force === true
      let win: Client
      let byIndex: { list: ElementList; fresh: WindowElement[] } | null = null
      if (args.from_index !== undefined || args.to_index !== undefined) {
        const lw = await listWindow(args, 'window_drag с номерами')
        if (typeof lw === 'string') return lw
        win = lw.win
        const r = await host.windows.elements(win.query, { depth: setting.maxDepth(), wake: setting.wake() })
        if (!r.ok) return r.error === 'helper' ? NO_HELPER : `Не удалось перечитать элементы окна «${win.name}» перед перетаскиванием.`
        byIndex = { list: lw.list, fresh: r.elements }
      } else {
        const found = await clientOf(args.window)
        if ('error' in found) return found.error
        win = found
        if (snapshot && Date.now() - snapshot.at < SNAPSHOT_MS && !force) {
          const moved = Math.abs(win.client[0] - snapshot.rect[0]) + Math.abs(win.client[1] - snapshot.rect[1]) > 8
          if (moved) return 'Окно сдвинули или изменили после window_elements: координаты из списка устарели. Перечитай window_elements или повтори с force: true, если уверен в координатах.'
        }
      }
      const from = dragEnd('from', args, win, byIndex)
      if (typeof from === 'string') return from
      const to = dragEnd('to', args, win, byIndex)
      if (typeof to === 'string') return to
      if (Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y)) < 3) return `Начальная и конечная точки совпадают (${from.label}). Для клика есть window_click_element.`
      const pilot = await pilotFirst()
      if (pilot) return pilot
      const r = await host.input.drag(win.query, from.x, from.y, to.x, to.y, { button: args.button === 'right' ? 'right' : 'left', force })
      if (r.reason === 'helper') return NO_HELPER
      if (r.reason === 'no-window') return `Окно «${win.query}» не найдено.`
      return byIndex ? `${from.label} в ${to.label}: ${r.summary}` : r.summary
    }
  )

  host.log(`«Пилот+» активен: maxDepth=${setting.maxDepth()}, maxElements=${setting.maxElements()}`)

  return {
    deactivate: () => {
      lastWindow = ''
      snapshot = null
      lastList = null
    }
  }
})
