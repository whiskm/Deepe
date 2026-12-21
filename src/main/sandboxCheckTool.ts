/**
 * Инструмент чата sandbox_check (этап 6). По умолчанию выключен настройкой agent.sandboxCheck.
 * Логика и проверки в sandboxCheck.ts. В проект пишет только после явного подтверждения карточкой
 * в окне ПК (sandboxTransferGate.ts), с журналом и откатом (sandboxTransfer.ts).
 */
import { app } from 'electron'
import { join } from 'node:path'
import type { ToolDef } from './tools'
import { get } from './settings'
import { onProjectChange, projectDir } from './project'
import { sandboxAvailability } from './sandbox'
import { parseCheckRequest, requestKey, reserveAttempt, runExclusive, runSandboxCheck } from './sandboxCheck'
import { pruneTransfers, recoverTransfers, rollbackTransfer, transferState } from './sandboxTransfer'
import { annulSession, type GateDeps, offerTransfer, setGateDeps } from './sandboxTransferGate'

/** Сколько карточка переноса ждёт ответа. */
const TRANSFER_TIMEOUT_MS = 10 * 60 * 1000
const TRANSFER_ID = /^[0-9a-f]{16}$/

function journalRoot(): string {
  return join(app.getPath('userData'), 'sandbox-transfers')
}

/**
 * При старте, до загрузки чатов: откат переносов, прерванных сбоем, затем удаление старых завершённых журналов.
 * Журналы незавершённых и частично откатанных переносов остаются.
 */
export function startSandboxTransfers(windows: Pick<GateDeps, 'send' | 'onWindowClosed'>): void {
  setGateDeps({ ...windows, projectDir: id => projectDir(id), timeoutMs: TRANSFER_TIMEOUT_MS })
  onProjectChange(id => annulSession(id))
  const root = journalRoot()
  try {
    const r = recoverTransfers(root)
    if (r.recovered.length || r.failed.length) console.warn(`[sandbox] восстановление переносов: откатано ${r.recovered.length}, не завершено ${r.failed.length}`)
    pruneTransfers(root)
  } catch (err) {
    console.warn('[sandbox] восстановление переносов:', err instanceof Error ? err.message : String(err))
  }
}

export function rollbackTransferById(id: string): { ok: true, restored: number, kept: string[] } | { ok: false, error: string } {
  if (!TRANSFER_ID.test(id)) return { ok: false, error: 'Неверный перенос' }
  const r = rollbackTransfer(journalRoot(), id)
  return r.ok ? { ok: true, restored: r.restored, kept: r.kept } : { ok: false, error: r.detail }
}

export function transferStates(ids: string[]): Record<string, ReturnType<typeof transferState>> {
  const out: Record<string, ReturnType<typeof transferState>> = {}
  for (const id of ids.slice(0, 100)) if (TRANSFER_ID.test(id)) out[id] = transferState(journalRoot(), id)
  return out
}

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
    'expect: отдельная строка целиком, которая при успехе обязательно есть в выводе тестов (например «TESTS PASSED» или «0 failed»); без неё код 0 не считается подтверждением. ' +
    'Тесты не должны менять или удалять незаявленные файлы проекта: новые файлы сборки допустимы и не переносятся. Попыток на ход немного (обычно 3), ' +
    'повтор того же набора не запускается. Вывод тестов недоверенный. ' +
    'transfer: true: если тесты подтверждены, пользователь увидит карточку с diff каждого файла в окне чата на ПК и решит, переносить ли набор в проект. ' +
    'Без transfer проект не меняется. Перенос только после нажатия пользователем, откат кнопкой под ответом.',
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
      expect: { type: 'string', description: 'Полная строка вывода, которая подтверждает успех тестов' },
      transfer: { type: 'boolean', description: 'true: при подтверждённом успехе предложить пользователю перенести набор в проект' }
    },
    required: ['files', 'command'],
    additionalProperties: false
  },
  run: async (args, signal, ctx) => {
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
    if (!req.transfer) {
      return report.status === 'passed' && report.plan ? `${report.text}\nЧтобы перенести набор в проект, вызови sandbox_check ещё раз с transfer: true.` : report.text
    }
    if (report.status !== 'passed' || !report.plan) return `${report.text}\nПеренос не предлагается: тесты не подтверждены.`
    if (!signal) return `${report.text}\nПеренос недоступен: ход без остановки. Проект не изменён.`
    const outcome = await offerTransfer(report, req.command, { windowId: ctx.turn.windowId ?? null, sessionId: ctx.sessionId, source }, signal, {
      journalRoot: journalRoot(), turn: ctx.turn
    })
    return `${report.text}\n${outcome}`
  }
}
