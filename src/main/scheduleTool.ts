import type { ToolDef } from './tools'
import { get } from './settings'
import { briefMode } from './economy'
import { describeRule, formatTime, nextRunAt, patchFromUnknown, type ScheduleTask } from '../shared/schedule'
import { removeSchedule, runSchedule, saveSchedule, scheduleDraft, scheduleList, scheduleNow, scheduleTask, setSchedule } from './scheduler'

const actions = ['list', 'create', 'update', 'delete', 'enable', 'disable', 'run_now', 'history']
type Args = Record<string, unknown>
export function scheduleRead(args: Args): boolean {
  return args.action === 'list' || args.action === 'history'
}

export function scheduleConfirmation(args: Args, policy: string): string | null {
  if (scheduleRead(args)) return null
  if (['create', 'update', 'enable'].includes(String(args.action))) return 'задача сможет запускаться без тебя'
  return policy === 'never' ? null : 'изменится расписание или начнётся новый ход'
}

function proposal(args: Args) {
  if (args.action === 'create') return scheduleDraft(args)
  const task = scheduleTask(String(args.id))
  if (!task) return null
  if (args.action === 'update') {
    const patch = patchFromUnknown(args)
    return patch && scheduleDraft({ ...task, ...patch })
  }
  return { ...task, enabled: args.action === 'enable' || task.enabled }
}

function summary(task: Pick<ScheduleTask, 'title' | 'prompt' | 'rule' | 'enabled' | 'projectDir' | 'profileId' | 'newChat'>, createdAt: number): string {
  const next = nextRunAt({ ...task, createdAt }, new Date(scheduleNow()))
  const when = next && !get('schedule.enabled')
    ? `Общая пауза. Задача не запустится до снятия паузы. Ближайшее время по расписанию — ${formatTime(next)}`
    : `Ближайший запуск — ${next ? formatTime(next) : task.enabled ? 'дата прошла' : 'выключено'}`
  return [`«${task.title}» · ${describeRule(task.rule)}`, when,
    task.newChat ? 'Каждый запуск в новом чате' : 'Запуски в одном чате задачи',
    task.profileId && `Профиль — ${task.profileId}`, task.projectDir && `Папка — ${task.projectDir}`, task.prompt].filter(Boolean).join('\n')
}

export function schedulePreview(args: Args): string {
  const task = proposal(args)
  if (!task) return 'Проверь данные задачи и расписание'
  const verbs: Record<string, string> = { create: 'Создать', update: 'Изменить', delete: 'Удалить', enable: 'Включить', disable: 'Выключить', run_now: 'Запустить сейчас' }
  const old = args.action === 'create' ? undefined : scheduleTask(String(args.id))
  return `${verbs[String(args.action)]} задачу?\n${summary(task, old?.createdAt ?? scheduleNow())}`
}

async function control(args: Args, sessionId?: string): Promise<string> {
  const { action } = args
  if (action === 'list') {
    const list = scheduleList()
    // «Экономия» → краткие ответы инструментов: по строке на задачу вместо JSON со всеми полями
    if (briefMode(args)) {
      if (list.length === 0) return 'Задач по расписанию нет.'
      return list
        .map((t) => `${t.id} · ${t.enabled ? 'вкл' : 'выкл'} · «${t.title}» · ${describeRule(t.rule)}${t.newChat ? ' · каждый раз новый чат' : ''}${t.projectDir ? ` · папка ${t.projectDir}` : ''}${t.profileId ? ` · профиль ${t.profileId}` : ''}`)
        .join('\n')
    }
    return JSON.stringify(list.map(({ history, ...t }) => ({ ...t, schedule: describeRule(t.rule) })))
  }
  const id = String(args.id ?? '')
  const task = scheduleTask(id)
  if (action !== 'create' && !task) return 'Задача не найдена'
  if (action === 'history') return JSON.stringify(task?.history)
  const result = action === 'create' ? saveSchedule({ ...args, id: undefined }, 'agent', sessionId)
    : action === 'update' ? setSchedule(id, args)
    : action === 'enable' || action === 'disable' ? setSchedule(id, { enabled: action === 'enable' })
    : action === 'delete' ? removeSchedule(id)
    : action === 'run_now' ? runSchedule(id) : null
  if (!result) return 'Неизвестное действие schedule'
  if (!result.ok) return `Не выполнено. ${result.error}`
  if (action === 'run_now') return 'Запуск поставлен в очередь после текущего ответа'
  const saved = scheduleTask(result.id)
  return saved ? `Сохранено, id=${saved.id}\n${summary(saved, saved.createdAt)}` : 'Задача удалена'
}

const clock = { type: 'string', description: 'Местное время ЧЧ:ММ' }
export const scheduleTool: ToolDef = {
  name: 'schedule',
  description: 'Задачи по расписанию и напоминания. Для create передай title, prompt и rule, для остальных действий над задачей — id из list. Переводи слова пользователя в местное время ПК. После сохранения назови расписание и ближайший запуск по результату инструмента. При общей паузе сообщи о ней и не снимай её без отдельной просьбы. Внутри задачи допускаются только list и history. По умолчанию каждый запуск продолжает один и тот же чат — тот, где задачу создали; newChat: true включает отдельный новый чат для каждого запуска.',
  dangerous: true,
  parameters: {
    type: 'object', required: ['action'],
    properties: {
      action: { type: 'string', enum: actions }, id: { type: 'string' }, title: { type: 'string' },
      prompt: { type: 'string', description: 'Полный текст просьбы без ссылки на этот диалог: задача продолжит текущий чат' },
      rule: {
        type: 'object', required: ['kind'],
        description: 'once требует at, daily — time, weekly — time и days, monthly — time и day, interval — minutes и при желании обе границы окна from, to.',
        properties: {
          kind: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly', 'interval'] },
          at: { type: 'string', description: 'Местная дата и время YYYY-MM-DDTHH:MM без часового пояса' },
          time: clock, days: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 }, description: 'Пн = 1, вс = 7. Будни [1,2,3,4,5]' },
          day: { type: 'integer', minimum: 1, maximum: 31, description: 'Число месяца. Если такого числа нет, задача автоматически выполнится в последний день месяца.' },
          minutes: { type: 'integer', minimum: 15, maximum: 10080 }, from: clock, to: clock
        }
      },
      catchUp: { type: 'string', enum: ['once', 'skip'], description: 'После сна выполнить один раз или пропустить. Если пользователь не уточнил, не передавай поле, чтобы сохранить его настройку.' },
      newChat: { type: 'boolean', description: 'true — каждый запуск в новом чате. Не передавай или false — задача продолжает один чат (где её создали), если пользователь не просил иначе.' },
      brief: { type: 'boolean', description: 'list: false — полный JSON задач (по умолчанию при включённой «Экономии» кратко, по строке на задачу)' },
      enabled: { type: 'boolean' }, profileId: { type: 'string' }, projectDir: { type: 'string', description: 'Полный путь к уже разрешённой папке' }
    }
  },
  // Вызов из плагина вне чата обходил бы карточку подтверждения.
  run: (args, _signal, ctx) => ctx?.sessionId || scheduleRead(args)
    ? control(args, ctx?.sessionId)
    : Promise.resolve('Изменить расписание можно только в чате или настройках')
}
