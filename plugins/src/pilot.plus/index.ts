/**
 * «Пилот+»: уверенное управление окнами Windows без снимков экрана.
 *
 * Окно как якорь: window_focus находит окно и выводит его вперёд, window_click кликает в координатах
 * от угла клиентской области (окно можно двигать). UI Automation: window_elements показывает элементы
 * окна, window_click_element кликает по элементу по имени или типу.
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

interface Client {
  query: string
  name: string
  client: [number, number, number, number]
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
      const matched = filter ? all.filter((e) => `${typeOf(e)} ${e.name}`.toLowerCase().includes(filter)) : all
      if (matched.length === 0) {
        return `В окне ${title}нет элементов, где имя или тип содержит «${filter}» (всего элементов ${all.length}). Вызови без filter или с другим словом.`
      }
      // безымянные контейнеры занимают место и ничего не говорят; с filter модель просит их сама
      const hidden = (e: WindowElement): boolean => !filter && !e.p && e.name.trim().length === 0 && HIDDEN_UNNAMED.has(typeOf(e))
      const elements = matched
        .filter((e) => !hidden(e))
        .map((e, i) => ({ e, i }))
        .sort((a, b) => rankOf(a.e) - rankOf(b.e) || a.i - b.i)
        .map(({ e }) => e)
      const hiddenCount = matched.length - elements.length
      const hiddenNote = hiddenCount > 0 ? ` Скрыто безымянных контейнеров (Pane, Group и похожих): ${hiddenCount}, по ним не кликают.` : ''
      if (elements.length === 0) {
        return `В окне ${title}только безымянные контейнеры (${hiddenCount}): кнопок и полей с именами нет. Сделай screen_capture с title «${win.query}» и кликай по снимку.`
      }
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
      if (offset >= elements.length) {
        return `В списке окна ${title}${elements.length} элементов, offset ${offset} за его концом. Вызови с offset 0 или с filter.`
      }
      const picked = elements.slice(offset, offset + setting.maxElements())
      const [cx, cy] = win.client
      const lines = picked.map((e, i) => {
        const head = `${offset + i + 1}. ${typeOf(e)}${e.name ? ` «${e.name}»` : ''}`
        if (e.p) return `${head}: кликается UIA-паттерном (${e.p}, без координат)`
        return `${head} (${Math.round(e.x - cx)}, ${Math.round(e.y - cy)}, ${Math.round(e.w)}×${Math.round(e.h)})`
      })
      const calibNote = r.calib && (r.calib[0] !== 0 || r.calib[1] !== 0) ? ` Координаты скорректированы на (${r.calib[0]}, ${r.calib[1]}).` : ''
      const shown = picked.length < elements.length ? `показано ${picked.length} из ${elements.length}${offset > 0 ? `, с ${offset + 1}-го` : ''}` : `${picked.length}`
      const filterNote = filter ? `, filter «${filter}»` : ''
      const next = offset + picked.length
      const cut = next < elements.length ? ` Дальше: window_elements с offset ${next}, или сузь список параметром filter.` : ''
      const helperCut = all.length >= HELPER_MAX ? ` Окно большое: прочитаны первые ${HELPER_MAX} элементов дерева, нужного может не быть в списке.` : ''
      return (
        `Элементы окна ${title}(${shown}${filterNote}, координаты от левого верхнего угла клиентской области).${calibNote}${hiddenNote}${cut}${helperCut}\n` +
        lines.join('\n') +
        '\nКликнуть: window_click_element с name или type элемента.'
      )
    }
  )

  await host.tools.register(
    {
      name: 'window_click_element',
      controlsComputer: true,
      dangerous: true,
      description:
        'Кликнуть по элементу окна (кнопке, полю, пункту меню) через UI Automation, по имени или типу. ' +
        'Имя — подстрока имени элемента (например «Сохранить»), тип — тип элемента (Button, Edit, MenuItem, TabItem, ListItem…). ' +
        'Элемент ищется в дереве окна, клик идёт в центр его прямоугольника, с проверкой видимой реакции.',
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Заголовок окна; не указан — окно из window_focus' },
          name: { type: 'string', description: 'Имя элемента или его часть' },
          type: { type: 'string', description: 'Тип элемента: Button, Edit, MenuItem, TabItem, ListItem, CheckBox…' },
          button: { type: 'string', enum: ['left', 'right'], description: 'Кнопка мыши' },
          force: { type: 'boolean', description: 'Повторить клик в точку, где дважды не было видимой реакции (защита от цикла)' }
        },
        additionalProperties: false
      }
    },
    async (args) => {
      const name = String(args.name || '').trim()
      const type = String(args.type || '').trim()
      if (!name && !type) return 'Укажи name или type элемента.'
      const win = await clientOf(args.window)
      if ('error' in win) return win.error
      const kind = name ? 'name' : 'type'
      const needle = name || type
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

  host.log(`«Пилот+» активен: maxDepth=${setting.maxDepth()}, maxElements=${setting.maxElements()}`)

  return {
    deactivate: () => {
      lastWindow = ''
      snapshot = null
    }
  }
})
