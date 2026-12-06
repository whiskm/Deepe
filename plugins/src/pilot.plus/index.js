/**
 * «Пилот+» — внешний плагин Deepe: уверенное управление окнами Windows без снимков экрана.
 * D — окно как якорь: window_focus (найти и вывести на передний план, вернуть клиентскую область)
 * и window_click (клик в координатах относительно окна — окно можно двигать, координаты не протухают).
 * E — UI Automation: window_elements (тип/имя/прямоугольник элементов) и window_click_element
 * (клик по элементу по имени или типу). Native-часть — команды v5 в C#-хелпере, доступ через host.windows.
 *
 * Настройки плагина (вкладка «Плагины» → Настройки): maxDepth, maxElements, wakeAccessibility.
 */
module.exports = function (host) {
  const HELPER_MISSING = 'Управление ПК недоступно: helper ввода не запущен (нужна Windows и build/helper/deepe-input.exe v5).'

  /** окно, с которым работали последним: для window_click/window_elements без window */
  let lastWindow = null
  /** слепок: положение окна на момент window_elements — против устаревших координат */
  let snapshot = null

  const setting = {
    maxDepth: () => Math.max(1, Math.min(10, Math.round(Number(host.settings.get('maxDepth')) || 8))),
    maxElements: () => Math.max(10, Math.min(60, Math.round(Number(host.settings.get('maxElements')) || 60))),
    wake: () => host.settings.get('wakeAccessibility') !== false
  }

  /** Прямоугольник клиентской области окна (физические пиксели экрана). */
  async function clientOf(title) {
    const query = String(title || lastWindow || '').trim()
    if (!query) return { error: 'Укажи window или сначала вызови window_focus.' }
    const r = await host.windows.rect(query)
    if (!r.ok || !r.client) return { error: r.error || `Окно «${query}» не найдено.` }
    return { query, name: r.name, client: r.client }
  }

  /** Режим управления ПК перед кликом: щит и блокировка ввода, как у обычных ui_* инструментов. */
  async function pilotFirst() {
    if (host.pilot.active()) return null
    return (await host.pilot.ensure()) ? null : 'Не удалось включить режим управления ПК (helper недоступен).'
  }

  /* ------------------------------ window_focus ------------------------------ */
  host.tools.register(
    {
      name: 'window_focus',
      controlsComputer: true,
      description:
        'Найти окно программы по заголовку (например «Блокнот», «проводник», «Главная») и вывести его на передний план. ' +
        'Возвращает положение и размер клиентской области окна на экране — дальше кликай window_click в координатах от её левого верхнего угла, без снимков экрана.',
      dangerous: true,
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Заголовок окна или его часть (ищется и по классу окна)' }
        },
        required: ['title'],
        additionalProperties: false
      }
    },
    async (args) => {
      const title = String(args.title || '').trim()
      if (!title) return 'Нужен заголовок окна.'
      const r = await host.windows.focus(title)
      if (!r.ok) return r.error || `Окно «${title}» не найдено (поиск по заголовку или классу).`
      lastWindow = title
      const c = r.client || [0, 0, 0, 0]
      return (
        `Окно ${r.name ? `«${r.name}»` : 'найдено'} на переднем плане. Клиентская область: левый верхний угол (${c[0]}, ${c[1]}) на экране, размер ${c[2]}×${c[3]}. ` +
        'window_click считает координаты от левого верхнего угла клиентской области.'
      )
    }
  )

  /* ------------------------------ window_click ------------------------------ */
  host.tools.register(
    {
      name: 'window_click',
      controlsComputer: true,
      description:
        'Кликнуть мышью в координатах относительно клиентской области окна: (0,0) — левый верхний угол содержимого окна. ' +
        'Окно ищется по заголовку и выводится на передний план, снимок экрана не нужен; окно можно передвигать — координаты остаются верными. ' +
        'Отвечает, была ли видимая реакция в точке.',
      dangerous: true,
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Заголовок окна; не указан — окно из window_focus' },
          x: { type: 'number', description: 'X от левого края клиентской области окна' },
          y: { type: 'number', description: 'Y от верхнего края клиентской области окна' },
          button: { type: 'string', enum: ['left', 'right'], description: 'Кнопка мыши' },
          double: { type: 'boolean', description: 'Двойной клик' },
          force: { type: 'boolean', description: 'Повторить клик в точку, где дважды не было видимой реакции (защита от цикла)' }
        },
        required: ['x', 'y'],
        additionalProperties: false
      }
    },
    async (args) => {
      const x = Number(args.x)
      const y = Number(args.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Нужны числовые координаты.'
      const win = await clientOf(args.window)
      if (win.error) return win.error
      // координаты из window_elements устарели, если окно сдвинули/изменили после чтения
      if (snapshot && Date.now() - snapshot.at < 15 * 60 * 1000 && args.force !== true) {
        const moved = Math.abs(win.client[0] - snapshot.rect[0]) + Math.abs(win.client[1] - snapshot.rect[1]) > 8
        if (moved) {
          return 'Окно изменилось после window_elements (сдвинуто или изменено) — координаты из списка устарели. Перечитай window_elements или кликни с force: true, если уверен в координатах.'
        }
      }
      const sx = Math.round(win.client[0] + x)
      const sy = Math.round(win.client[1] + y)
      if (args.force !== true) {
        const blocked = host.input.guard(sx, sy)
        if (blocked) return blocked
      }
      const pilot = await pilotFirst()
      if (pilot) return pilot
      const r = await host.windows.click(win.query, x, y, {
        button: args.button === 'right' ? 'right' : 'left',
        double: args.double === true,
        force: args.force === true
      })
      host.input.remember(sx, sy, r.changed)
      return r.text
    }
  )

  /* ------------------------------ window_elements ------------------------------ */
  host.tools.register(
    {
      name: 'window_elements',
      description:
        'Список элементов окна через UI Automation: тип, имя и прямоугольник (в координатах клиентской области окна, как у window_click). ' +
        'Позволяет найти кнопку, поле или пункт меню и кликнуть по нему window_click_element. Работает для обычных программ Windows; там, где элементов не видно, используй window_click по координатам.',
      dangerous: true,
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Заголовок окна; не указан — окно из window_focus' }
        },
        additionalProperties: false
      }
    },
    async (args) => {
      const win = await clientOf(args.window)
      if (win.error) return win.error
      const r = await host.windows.elements(win.query, { depth: setting.maxDepth(), wake: setting.wake() })
      if (!r.ok) return r.error || 'Не удалось прочитать элементы окна (UI Automation).'
      const elements = r.elements || []
      // слепок для защиты от устаревших координат
      snapshot = { at: Date.now(), rect: win.client }
      const named = elements.filter((e) => e.name && e.name.trim().length > 0 && !e.p)
      const rest = elements.filter((e) => !(e.name && e.name.trim().length > 0) && !e.p)
      const patterned = elements.filter((e) => e.p)
      const picked = named.concat(rest).slice(0, setting.maxElements() - patterned.length)
      const cx = win.client[0]
      const cy = win.client[1]
      const lines = picked.map((e, i) => {
        const rel = `(${Math.round(e.x - cx)}, ${Math.round(e.y - cy)}, ${Math.round(e.w)}×${Math.round(e.h)})`
        return `${i + 1}. ${e.type.replace('ControlType.', '')}${e.name ? ` «${e.name}»` : ''} ${rel}`
      })
      for (const e of patterned) {
        lines.push(`${lines.length + 1}. ${e.type.replace('ControlType.', '')}${e.name ? ` «${e.name}»` : ''} — кликается UIA-паттерном (${e.p}, без координат)`)
      }
      const calibNote = r.calib && (r.calib[0] !== 0 || r.calib[1] !== 0) ? ` Координаты скорректированы на (${r.calib[0]}, ${r.calib[1]}).` : ''
      if (lines.length === 0) {
        return `В окне ${win.name ? `«${win.name}»` : ''} не видно элементов UI Automation (бывает у современных приложений) — кликай window_click по координатам.`
      }
      return (
        `Элементы окна ${win.name ? `«${win.name}»` : ''} (${lines.length}${elements.length > picked.length + patterned.length ? ` из ${elements.length}` : ''}, координаты — от левого верхнего угла клиентской области).${calibNote}\n` +
        lines.join('\n') +
        '\nКликнуть: window_click_element с name или type элемента.'
      )
    }
  )

  /* ------------------------------ window_click_element ------------------------------ */
  host.tools.register(
    {
      name: 'window_click_element',
      controlsComputer: true,
      description:
        'Кликнуть по элементу окна (кнопке, полю, пункту меню) через UI Automation — по имени или типу. ' +
        'Имя — подстрока имени элемента (например «Сохранить»), тип — тип элемента (Button, Edit, MenuItem, TabItem, ListItem…). ' +
        'Элемент ищется в дереве окна, клик идёт в центр его прямоугольника, с проверкой видимой реакции.',
      dangerous: true,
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
      if (win.error) return win.error
      const kind = name ? 'name' : 'type'
      const needle = name || type
      const pilot = await pilotFirst()
      if (pilot) return pilot
      const r = await host.windows.clickElement(win.query, kind, needle, {
        button: args.button === 'right' ? 'right' : 'left',
        force: args.force === true,
        wake: setting.wake()
      })
      if (r.elementRect) {
        const cx = Math.round(r.elementRect[0] + r.elementRect[2] / 2)
        const cy = Math.round(r.elementRect[1] + r.elementRect[3] / 2)
        host.input.remember(cx, cy, r.changed)
      }
      return r.text
    }
  )

  host.log('«Пилот+» активен: окна как якорь и UI Automation (maxDepth=' + setting.maxDepth() + ', maxElements=' + setting.maxElements() + ')')

  return {
    deactivate: () => {
      lastWindow = null
      snapshot = null
      host.log('«Пилот+» выключен')
    }
  }
}
