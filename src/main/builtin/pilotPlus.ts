/**
 * Встроенный плагин «Пилот+»: уверенное управление окнами Windows без снимков экрана.
 * D — окно как якорь: window_focus (найти и вывести на передний план, вернуть клиентскую область)
 * и window_click (клик в координатах относительно окна — окно можно двигать, координаты не протухают).
 * E — UI Automation: window_elements (тип/имя/прямоугольник элементов) и window_click_element
 * (клик по элементу по имени или типу). Native-часть — команды v5 в C#-хелпере (focus/rect/uia/uia_click).
 */
import { registerBuiltinPlugin } from '../plugins'
import { input } from '../input'
import { clickLoopGuard, clickRemember, describeInput } from '../tools'
import { enterPilot, isPilotActive } from '../pilot'

const PLUGIN_ID = 'builtin.pilot-plus'

const HELPER_MISSING = 'Управление ПК недоступно: helper ввода не запущен (нужна Windows и build/helper/deepe-input.exe v5).'

function windowName(r: { window?: { title?: string; cls?: string } } | null): string {
  if (r?.window?.title) return `«${r.window.title}»`
  return r?.window?.cls ? `(класс ${r.window.cls})` : 'окно'
}

export function registerPilotPlusPlugin(): void {
  registerBuiltinPlugin(
    {
      api: 1,
      id: PLUGIN_ID,
      name: 'Пилот+',
      version: '1.0.0',
      description:
        'Уверенное управление окнами Windows: фокус окна по заголовку, клики в координатах относительно окна и клики по элементам интерфейса (UI Automation) — без снимков экрана.',
      aiDescription:
        'Уверенное управление окнами Windows без снимков экрана. Для чего: пользователь просит что-то сделать в программе (нажать кнопку, открыть меню) — действуй через это окно, а не вслепую по снимку. ' +
        'Как пользоваться: 1) window_focus — найди окно по заголовку и выведи на передний план (ответит размерами клиентской области); 2) window_elements — посмотри элементы окна (кнопки, поля, пункты меню) с координатами от левого верхнего угла окна; ' +
        '3) window_click_element — кликни по элементу по имени или типу (Button, Edit, MenuItem…); либо window_click — клик по координатам от угла окна. Окно можно двигать и менять размер — координаты остаются верными. ' +
        'Когда не работает: если window_elements не видит элементов (часть веб-интерфейсов) — используй window_click по координатам или обычный ui_click по снимку screen_capture.',
      author: 'whiskm',
      homepage: 'https://github.com/whiskm/deepe',
      settings: []
    },
    (host) => {
      /** окно, с которым работали последним: для window_click/window_elements без window */
      let lastWindow: string | null = null

      /** Прямоугольник клиентской области окна (физические пиксели экрана). */
      async function clientOf(title?: string): Promise<{ name: string; client: [number, number, number, number] } | string> {
        const query = String(title ?? lastWindow ?? '').trim()
        if (!query) return 'Укажи window или сначала вызови window_focus.'
        const out = await input.windowRect(query)
        if (out.missing) return HELPER_MISSING
        if (!out.result?.ok || !out.result.client) return `Окно «${query}» не найдено (поиск по заголовку или классу).`
        return { name: windowName(out.result), client: out.result.client }
      }

      /** Режим управления ПК перед кликом: щит и блокировка ввода, как у обычных ui_* инструментов. */
      async function pilotFirst(): Promise<string | null> {
        if (isPilotActive()) return null
        return (await enterPilot('agent')) ? null : 'Не удалось включить режим управления ПК (helper недоступен).'
      }

      /* ------------------------------ window_focus ------------------------------ */
      host.tools.register(
        {
          name: 'window_focus',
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
          const title = String(args.title ?? '').trim()
          if (!title) return 'Нужен заголовок окна.'
          const out = await input.focusWindow(title)
          if (out.missing) return HELPER_MISSING
          if (!out.result?.ok) {
            return out.result?.window
              ? `Окно ${windowName(out.result)} найдено, но не удалось вывести его на передний план.`
              : `Окно «${title}» не найдено (поиск по заголовку или классу).`
          }
          lastWindow = title
          const c = out.result.client ?? [0, 0, 0, 0]
          return (
            `Окно ${windowName(out.result)} на переднем плане. Клиентская область: левый верхний угол (${c[0]}, ${c[1]}) на экране, размер ${c[2]}×${c[3]}. ` +
            `window_click считает координаты от левого верхнего угла клиентской области.`
          )
        }
      )

      /* ------------------------------ window_click ------------------------------ */
      host.tools.register(
        {
          name: 'window_click',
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
          const resolved = await clientOf(args.window ? String(args.window) : undefined)
          if (typeof resolved === 'string') return resolved
          const sx = Math.round(resolved.client[0] + x)
          const sy = Math.round(resolved.client[1] + y)
          if (args.force !== true) {
            const blocked = clickLoopGuard(sx, sy)
            if (blocked) return blocked
          }
          const pilot = await pilotFirst()
          if (pilot) return pilot
          const outcome = await input.clickPhysical(sx, sy, args.button === 'right' ? 'right' : 'left', args.double ? 2 : 1, args.force === true)
          clickRemember(sx, sy, outcome.result?.changed)
          const label = `${args.double ? 'Двойной клик' : args.button === 'right' ? 'Правый клик' : 'Клик'} (${Math.round(x)}, ${Math.round(y)}) в окне ${resolved.name}`
          return describeInput(label, outcome)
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
          const resolved = await clientOf(args.window ? String(args.window) : undefined)
          if (typeof resolved === 'string') return resolved
          const out = await input.uiaElements(String(args.window ?? lastWindow ?? ''), 8)
          if (out.missing) return HELPER_MISSING
          if (!out.result?.ok) {
            return out.result?.reason === 'no-window'
              ? `Окно ${resolved.name} не найдено.`
              : 'Не удалось прочитать элементы окна (UI Automation).'
          }
          const elements = out.result.elements ?? []
          const named = elements.filter((e) => e.name && e.name.trim().length > 0)
          const rest = elements.filter((e) => !(e.name && e.name.trim().length > 0))
          const picked = [...named, ...rest].slice(0, 60)
          const cx = resolved.client[0]
          const cy = resolved.client[1]
          const lines = picked.map((e, i) => {
            const rel = `(${Math.round(e.x - cx)}, ${Math.round(e.y - cy)}, ${Math.round(e.w)}×${Math.round(e.h)})`
            return `${i + 1}. ${e.type.replace('ControlType.', '')}${e.name ? ` «${e.name}»` : ''} ${rel}`
          })
          if (lines.length === 0) return `В окне ${resolved.name} не видно элементов UI Automation (бывает у современных приложений) — кликай window_click по координатам.`
          return (
            `Элементы окна ${resolved.name} (${lines.length}${elements.length > picked.length ? ` из ${elements.length}` : ''}, координаты — от левого верхнего угла клиентской области):\n` +
            lines.join('\n') +
            '\nКликнуть: window_click_element с name или type элемента.'
          )
        }
      )

      /* ------------------------------ window_click_element ------------------------------ */
      host.tools.register(
        {
          name: 'window_click_element',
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
          const name = String(args.name ?? '').trim()
          const type = String(args.type ?? '').trim()
          if (!name && !type) return 'Укажи name или type элемента.'
          const kind = name ? 'name' : 'type'
          const needle = name || type
          const resolved = await clientOf(args.window ? String(args.window) : undefined)
          if (typeof resolved === 'string') return resolved
          const pilot = await pilotFirst()
          if (pilot) return pilot
          const out = await input.uiaClick(String(args.window ?? lastWindow ?? ''), kind, needle, args.button === 'right' ? 'right' : 'left', args.force === true)
          if (out.missing) return HELPER_MISSING
          if (out.result?.reason === 'no-window') return `Окно ${resolved.name} не найдено.`
          if (out.result?.reason === 'no-element') return `В окне ${resolved.name} нет элемента ${kind === 'name' ? `с именем «${needle}»` : `типа «${needle}»`}. Посмотри список window_elements.`
          const er = out.result?.elementRect
          if (er) {
            const cx = Math.round(er[0] + er[2] / 2)
            const cy = Math.round(er[1] + er[3] / 2)
            if (args.force !== true) {
              const blocked = clickLoopGuard(cx, cy)
              if (blocked) return blocked
            }
            clickRemember(cx, cy, out.result?.changed)
          }
          const el = out.result?.elementType ? `${out.result.elementType.replace('ControlType.', '')}${out.result?.element ? ` «${out.result.element}»` : ''}` : 'элемент'
          return describeInput(`Клик по элементу ${el} в окне ${resolved.name}`, out)
        }
      )

      host.log('«Пилот+» активен: окна как якорь и UI Automation')
      return {
        deactivate: () => {
          lastWindow = null
        }
      }
    }
  )
}
