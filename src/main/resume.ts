import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Progress {
  sessionId: string
  userAt: number
  step: number
  attempts: number
  outputs: string[]
}
function file(dir: string): string { return join(dir,'unfinished.json') }

// Сообщения, план и результаты уже лежат в истории чата. Здесь только
// указатель на незакрытый ход. Ни токенов, ни разрешений сюда не записываем.
export function saveProgress(dir: string, state: Progress): void {
  const path = file(dir)
  try {
    writeFileSync(path+'.tmp', JSON.stringify(state), {mode:0o600})
    renameSync(path+'.tmp', path)
  } catch (e) { console.error('[resume] Не удалось сохранить ход',e) }
}
export function forgetProgress(dir: string): void {
  try { rmSync(file(dir),{force:true}) } catch (e) { console.error('[resume] Не удалось закрыть ход',e) }
}
export function readProgress(dir: string): Progress | undefined {
  if (!existsSync(file(dir))) return
  try {
    const p: Progress = JSON.parse(readFileSync(file(dir),'utf8'))
    if (/^[a-zA-Z0-9_-]{1,160}$/.test(p.sessionId) && Number.isSafeInteger(p.userAt) &&
        Number.isSafeInteger(p.step) && p.step >= 0 && Number.isSafeInteger(p.attempts) && p.attempts >= 0 &&
        Array.isArray(p.outputs) && p.outputs.every(s=>typeof s==='string')) return p
  } catch { /* повреждённый указатель не влияет на историю */ }
  forgetProgress(dir)
}

interface Message {
  role: string
  ts: number
  notice?: boolean
  tool_calls?: { id: string; function: {name: string} }[]
  tool_call_id?: string
}
export function resumePoint(p: Progress, history: Message[]) {
  let i = history.length - 1
  while (i >= 0 && history[i].role !== 'user') i--
  if (i < 0 || history[i].ts !== p.userAt || p.attempts >= 3) return
  const turn = history.slice(i+1)
  if (turn.some(m => m.role === 'assistant' && !m.notice && !m.tool_calls?.length)) return
  const done = new Set(turn.filter(m => m.role==='tool').map(m=>m.tool_call_id))
  const calls = turn.flatMap(m=>m.tool_calls ?? [])
  return { index:i, missing:calls.filter(c=>!done.has(c.id)), steps:turn.filter(m=>m.tool_calls?.length).length }
}
