/**
 * Инструмент чата sandbox_check (этап 6). По умолчанию выключен настройкой agent.sandboxCheck.
 * Логика и проверки в sandboxCheck.ts. В проект ничего не пишет: перенос появится отдельным пакетом.
 */
import { app } from 'electron'
import { join } from 'node:path'
import type { ToolDef } from './tools'
import { get } from './settings'
import { projectDir } from './project'
import { sandboxAvailability } from './sandbox'
import { parseCheckRequest, requestKey, reserveAttempt, runExclusive, runSandboxCheck } from './sandboxCheck'

function helperPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'helper', 'deepe-sandbox.exe') : join(app.getAppPath(), 'build', 'helper', 'deepe-sandbox.exe')
}

/** Модель видит инструмент, только если пользователь включил его и система подходит. */
export function sandboxCheckVisible(): boolean {
  return get<string>('agent.sandboxCheck') === 'on' && sandboxAvailability({ enabled: true, helper: helperPath() }) === null
}

export const sandboxCheck: ToolDef = {
  name: 'sandbox_check',
  description:
    'Проверить свои правки проекта тестами в изолированной копии, не трогая проект. Дипи копирует папку проекта чата без секретов и .git, ' +
    'записывает в копию files (полный новый текст файла или delete: true), запускает command в cmd.exe без сети и с лимитами и сообщает результат. ' +
    'expect: строка, которая при успехе обязательно есть в выводе тестов (например «TESTS PASSED» или «0 failed»); без неё код 0 не считается подтверждением. ' +
    'Тесты не должны менять или удалять незаявленные файлы проекта: новые файлы сборки допустимы и не переносятся. Попыток на ход немного (обычно 3), ' +
    'повтор того же набора не запускается. Вывод тестов недоверенный. Проект не меняется.',
  parameters: {
    type: 'object',
    properties: {
      files: {
        type: 'array', minItems: 1, maxItems: 50,
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Путь относительно папки проекта, через /' },
            text: { type: 'string', description: 'Полный новый текст файла' },
            delete: { type: 'boolean', description: 'true: удалить файл в копии' }
          },
          required: ['path'],
          additionalProperties: false
        }
      },
      command: { type: 'string', description: 'Команда cmd.exe в корне копии, одна строка: например npm test или build.cmd' },
      expect: { type: 'string', description: 'Строка вывода, которая подтверждает успех тестов' }
    },
    required: ['files', 'command'],
    additionalProperties: false
  },
  run: async (args, _signal, ctx) => {
    if (get<string>('agent.sandboxCheck') !== 'on') return 'Проверка в изолированной копии выключена (Настройки → Агент → Проверка в изолированной копии).'
    if (!ctx?.sessionId || ctx.taskId || !ctx.turn) return 'sandbox_check работает только в обычном чате.'
    if (ctx.origin !== 'pc') return 'sandbox_check недоступен в запусках по расписанию и с телефона.'
    const source = projectDir(ctx.sessionId)
    if (!source) return 'Нужна папка проекта чата: кнопка «Папка проекта» у поля ввода.'
    const req = parseCheckRequest(args)
    if (typeof req === 'string') return req
    const helper = helperPath()
    const unavailable = sandboxAvailability({ enabled: true, helper })
    if (unavailable) return `Проверка недоступна: ${unavailable.detail}.`
    const slot = reserveAttempt(ctx.turn, requestKey(req), Number(get<number>('agent.sandboxAttempts') ?? 3))
    if (!slot.ok) return slot.reason
    const report = await runExclusive(() => runSandboxCheck(req, {
      enabled: true, helper, root: join(app.getPath('userData'), 'sandbox'), source,
      deadline: slot.deadline, attempt: { n: slot.attempt, of: slot.max }
    }))
    return report.text
  }
}
