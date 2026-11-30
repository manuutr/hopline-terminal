import type { StepStatus } from '@shared/types'
import type { Entry } from './store'
import { waitingForDecision } from './fold'

/**
 * Pure helpers for the assistant's live status line and step timeline (docs/design/LIVENESS-AI.md,
 * features 11 to 13). No store or DOM imports, so they are unit-tested directly.
 */

/**
 * What the run is doing right now, in the order that matters to the engineer: a card waiting for
 * them, a command on the device, the answer being written, otherwise thinking.
 */
export function liveVerb(entries: readonly Entry[], device?: string): string {
  if (waitingForDecision(entries)) {
    const card = entries.findLast((e) => e.kind === 'proposal')
    return card?.kind === 'proposal' && card.state !== 'pending' ? 'Waiting for confirm or roll back' : 'Waiting for approval'
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.kind === 'user') break
    if (e.kind === 'step' && e.status === 'running') return `${e.cmdKind === 'read' || !e.cmdKind ? 'Reading' : 'Running'} ${e.command}${device ? ` on ${device}` : ''}`
  }
  const last = entries.at(-1)
  if (last?.kind === 'assistant' && last.text) return 'Writing'
  return 'Thinking'
}

/** Elapsed run time: tenths under a minute ("4.2s"), then m:ss ("1:05"). */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, ms) / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const whole = Math.floor(s)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** Output size, SI units: "512 B", "2.1 kB", "1.4 MB". */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1000) return `${Math.round(n)} B`
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`
  return `${(n / 1_000_000).toFixed(1)} MB`
}

/** A step row's state: the device statuses, plus the two the row can show without a status from main. */
export type RowState = 'pending' | 'running' | 'done' | 'failed' | 'waiting' | 'blocked'

export function rowState(status: StepStatus): RowState {
  switch (status) {
    case 'running':
      return 'running'
    case 'ok':
      return 'done'
    case 'blocked':
    case 'refused':
      return 'blocked'
    default:
      return 'failed'
  }
}

/** Blocked and refused steps open with the guard's reason; reads start collapsed. */
export const startsOpen = (status: StepStatus): boolean => status === 'blocked' || status === 'refused'

/** The quiet line under a finished answer: "Answered in 6.2s · 3 steps". */
export function runSummary(ms: number, steps: number): string {
  return `Answered in ${fmtElapsed(ms)}${steps ? ` · ${steps} step${steps === 1 ? '' : 's'}` : ''}`
}

/**
 * The thread's line for an explain intent (feature 10): the question as a person would type it,
 * not the instructions sent to the model. Text between backticks renders as code.
 */
export function explainDisplay(intent: 'explain' | 'why-error' | 'fix' | 'summarize', subject?: string): string {
  const code = subject ? `\`${subject.replace(/`/g, "'")}\`` : ''
  switch (intent) {
    case 'why-error':
      return subject ? `Why did the device reject ${code}?` : 'Why did the device reject this?'
    case 'fix':
      return subject ? `How do I fix ${code}?` : 'How do I fix this?'
    case 'summarize':
      return subject ? `Summarize ${subject}.` : 'Summarize this output.'
    default:
      return subject ? `Explain this output of ${code}.` : 'Explain this output.'
  }
}
