import { ANTHROPIC_MODELS, type StepStatus } from '@shared/types'
import type { Entry } from './store'
import { waitingForDecision } from './fold'
import { elapsed } from '../../lib/time'

/**
 * Pure helpers for the assistant's live status line and step timeline (docs/design/LIVENESS-AI.md,
 * features 11 to 13). No store or DOM imports, so they are unit-tested directly.
 */

export interface PhaseClock { phase: string; at: number; run: number }

/**
 * The status line's phase clock: a new run starts its first phase at the run's start, a new phase
 * ("Thinking" → "Reading show version on R1" → "Writing the answer") starts now, else no change.
 */
export function nextPhase(prev: PhaseClock, phase: string, runAt: number, now: number): PhaseClock {
  if (prev.run !== runAt) return { phase, at: runAt, run: runAt }
  if (prev.phase !== phase) return { phase, at: now, run: runAt }
  return prev
}

/**
 * What the run is doing right now, in the order that matters to the engineer: a card waiting for
 * them, a command on the device, the answer being written, otherwise thinking.
 */
export function liveVerb(entries: readonly Entry[], device?: string): string {
  if (waitingForDecision(entries)) {
    const card = entries.findLast((e) => e.kind === 'proposal')
    return card?.kind === 'proposal' && card.state !== 'pending' ? WAITING_CONFIRM : WAITING_APPROVAL
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.kind === 'user') break
    if (e.kind === 'step' && e.status === 'running') return `${e.cmdKind === 'read' || !e.cmdKind ? 'Reading' : 'Running'} ${e.command}${device ? ` on ${device}` : ''}`
  }
  const last = entries.at(-1)
  if (last?.kind === 'assistant' && last.text) return 'Writing the answer'
  return 'Thinking'
}

/** The status line while a card waits for the engineer: its timer stops, and a link goes to the card (F19). */
export const WAITING_APPROVAL = 'Waiting for your approval'
export const WAITING_CONFIRM = 'Waiting for you to confirm or roll back'
export const isWaitingVerb = (verb: string): boolean => verb === WAITING_APPROVAL || verb === WAITING_CONFIRM

/**
 * The one display name of a model (UX audit F18): the composer pill and the answer footer say the
 * same thing. Anthropic ids get their registry label without "Claude" ("Opus 5.5"); every other
 * provider's model is named by its id, as its own tools name it ("gpt-6.2-sol", "qwen3:8b").
 */
export function modelDisplayName(provider: string | undefined, id: string): string {
  if (provider === 'anthropic' || (!provider && id.startsWith('claude-'))) {
    const label = ANTHROPIC_MODELS.find((m) => m.id === id)?.label
    if (label) return label.replace(/^Claude /, '')
  }
  return id
}

/** Elapsed run time ("4.2s", "1m 05s"): the app's one duration format (lib/time.ts). */
export const fmtElapsed = (ms: number): string => elapsed(ms)

/** Output size, SI units: "512 B", "2.1 kB", "1.4 MB". */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1000) return `${Math.round(n)} B`
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`
  return `${(n / 1_000_000).toFixed(1)} MB`
}

/** A step row's state: the device statuses, plus the two the row can show without a status from main. */
/** A step's status as a label, never the raw enum word ("timeout", "error"). */
export const STEP_STATUS_LABEL: Record<StepStatus, string> = { running: 'running', ok: 'done', blocked: 'blocked', refused: 'refused', timeout: 'timed out', error: 'failed', capped: 'output capped' }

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

/**
 * The quiet line under a finished answer: "Answered in 10.8s · 1 step · gpt-6.2-sol · medium".
 * The model is the one the provider reported, else the one selected ("default model" for a
 * subscription left on its default); the effort only when one was chosen.
 */
export function runSummary(ms: number, steps: number, model?: { provider?: string; model: string; effort?: string }): string {
  const parts = [`Answered in ${fmtElapsed(ms)}`]
  if (steps) parts.push(`${steps} step${steps === 1 ? '' : 's'}`)
  if (model) parts.push(model.model ? modelDisplayName(model.provider, model.model) : 'default model')
  if (model?.effort) parts.push(model.effort)
  return parts.join(' · ')
}

/** No event from the provider for this long during a request: the status line says so (the run goes on). */
export const SILENCE_MS = 45_000

/**
 * The status line while a request is silent: "No response from ChatGPT for 45s". Whole seconds
 * up to a minute, then whole minutes, so a screen reader hears it change a few times, not every second.
 */
export function silenceText(provider: string, quietMs: number): string {
  const s = Math.floor(quietMs / 1000)
  const t = s < 60 ? `${s}s` : `${Math.floor(s / 60)}:00`
  return `No response from ${provider} for ${t}`
}

/**
 * Watch a request for silence. `last()` is when anything last arrived (null: no request open).
 * Calls `onChange` with the quiet time once it passes `limit` (in 15-second steps under a minute,
 * then per minute) and with null when it ends. Checks once a second; returns the stop function.
 */
export function watchSilence(last: () => number | null, onChange: (quietMs: number | null) => void, limit = SILENCE_MS, now: () => number = Date.now): () => void {
  let shown: number | null = null
  const tick = () => {
    const at = last()
    const quiet = at === null ? 0 : now() - at
    const step = quiet < limit ? null : quiet < 60_000 ? limit + Math.floor((quiet - limit) / 15_000) * 15_000 : Math.floor(quiet / 60_000) * 60_000
    if (step !== shown) {
      shown = step
      onChange(step)
    }
  }
  tick()
  const t = setInterval(tick, 1000)
  return () => clearInterval(t)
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
