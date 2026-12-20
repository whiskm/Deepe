import { app } from 'electron'
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { LearningTrace, type LearningDiagnostic } from '../shared/experienceDiagnostics'
import type { LearningMode } from '../shared/experienceLearn'

async function appendDiagnostic(row: LearningDiagnostic): Promise<void> {
  const dir = join(app.getPath('userData'), 'logs')
  const month = new Date(row.ts).toISOString().slice(0, 7)
  await mkdir(dir, { recursive: true })
  await appendFile(join(dir, `experience-${month}.jsonl`), JSON.stringify(row) + '\n', { mode: 0o600 })
}

export function learningTrace(mode: LearningMode): LearningTrace {
  return new LearningTrace(mode, appendDiagnostic)
}
