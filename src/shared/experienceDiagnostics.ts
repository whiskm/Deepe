import type { LearningMode } from './experienceLearn'

export function learningGate(input: {
  aborted: boolean
  incomplete: boolean
  scheduled: boolean
  generation?: number
  current?: number
  missingStart?: boolean
}) {
  if (input.aborted) return 'aborted'
  if (input.incomplete) return 'incomplete'
  if (input.scheduled) return 'scheduled'
  if (input.generation === undefined) return 'disabled'
  if (input.generation !== input.current) return 'generation_changed'
  if (input.missingStart) return 'no_turn_start'
  return undefined
}

type GateReason = NonNullable<ReturnType<typeof learningGate>> | 'scope_changed' | 'step_limit' | 'budget_limit'
type Outcome = {
  status: 'saved' | 'updated' | 'skipped' | 'aborted' | 'error'
  reason: string
  beforeQueue?: boolean
}
const codes = new Set(`
  aborted incomplete scheduled disabled generation_changed no_turn_start scope_changed step_limit budget_limit
  empty untrusted small_talk external_failure unverified_failure no_signal unsafe_input duplicate_turn queue_full
  shutdown invalidated encryption storage main_budget learn_budget no_api_key request_failed analysis_failed
  incomplete_llm invalid_json model_skip empty_entries invalid_entry unverified invalid_kind missing_error
  transient_error unverified_fix project_mismatch injection unknown_candidate invalid_evaluation unknown_presented
  revision_mismatch invalid_eval_state unverified_helped unverified_failed ambiguous_evidence rejected
  invalid secret link duplicate missing conflict full unreadable version pinned user_edited unsafe_update
  ok superseded evaluated nothing_saved eval_duplicate eval_stale eval_missing
  mixed_source mixed_unconfirmed derived_param external_text local_hint
`.trim().split(/\s+/))

export type LearningDiagnostic = {
  ts: number
  mode: LearningMode
  stage: 'gate' | 'worth' | 'job'
  status: Outcome['status']
  reason: string
  historyOnly?: boolean
}

// Track the complete chain, including the interval between job settlement
// and its observer starting the write. Ordinary turns never await this set.
const pending = new Set<Promise<void>>()

function track(work: Promise<void>): void {
  const done = work.catch(() => {})
  pending.add(done)
  void done.then(() => pending.delete(done))
}

export async function flushLearningDiagnostics(): Promise<void> {
  while (pending.size) await Promise.all(pending)
}

// One owner per task, including across immersion pauses. Reserve the result
// before cleanup runs, without making the chat wait for a background job.
export class LearningTrace {
  private claimed = false
  constructor(private mode: LearningMode, private write: (row: LearningDiagnostic) => Promise<void>) {}

  private emit(stage: LearningDiagnostic['stage'], result: Outcome, historyOnly?: boolean): Promise<void> {
    const reason = codes.has(result.reason) ? result.reason : 'unknown'
    const row: LearningDiagnostic = {
      ts: Date.now(), mode: this.mode, stage, status: result.status, reason,
      ...(stage === 'worth' && reason === 'untrusted' && historyOnly !== undefined ? { historyOnly } : {})
    }
    return Promise.resolve().then(() => this.write(row))
  }

  skip(reason: GateReason): void {
    if (this.claimed) return
    this.claimed = true
    track(this.emit('gate', { status: reason === 'aborted' ? 'aborted' : 'skipped', reason }))
  }

  observe(job: Promise<Outcome>, historyOnly?: boolean): void {
    if (this.claimed) return
    this.claimed = true
    track(job.then(
      result => this.emit(result.beforeQueue ? 'worth' : 'job', result, historyOnly),
      () => this.emit('job', { status: 'error', reason: 'analysis_failed' })
    ))
  }
}
