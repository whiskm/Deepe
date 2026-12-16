import { basename, normalize } from 'node:path'

// В приложении один активный ход. Отдаём последний вариант каждого результата.
const pending = new Map<string, string>()
const key = (path: string): string => process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path)
export const clearOutputs = (): void => pending.clear()
export const outputPaths = (): string[] => [...pending.values()]
export const pendingOutput = (path: string): boolean => pending.has(key(path))
export function produced(path: string): void {
  if (!path || /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|secrets?\.json|credentials\.json|~\$.*)$|\.(?:key|pfx|pem|p12|tmp|part)$/i.test(basename(path))) return
  pending.set(key(path), path)
}
export function movedOutput(from: string, to: string): void {
  if (pending.delete(key(from))) produced(to)
}
