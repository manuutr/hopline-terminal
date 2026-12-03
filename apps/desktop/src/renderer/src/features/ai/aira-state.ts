import type { AiHealth } from '@shared/types'
import type { Entry } from './store'
import { waitingForDecision } from './fold'

/**
 * Aira's visible state (docs/DESIGN_NOTES.md, G2). Pure: no store or DOM imports, so the
 * derivation is unit-tested directly and the avatar can never show a state the assistant is not in.
 */
export type AiraState = 'idle' | 'listening' | 'thinking' | 'working' | 'success' | 'warning' | 'error' | 'readonly'

export const AIRA_STATES: readonly AiraState[] = ['idle', 'listening', 'thinking', 'working', 'success', 'warning', 'error', 'readonly']

/** What a run is doing now, as a state, not words (liveVerb is the words for the same moment). */
export type RunPhase = 'thinking' | 'working' | 'writing' | 'waiting'

/** The run's phase from the entries since it started: a card waiting for you, a command on the device, the answer, else thinking. */
export function runPhase(run: readonly Entry[]): RunPhase {
  if (waitingForDecision(run)) return 'waiting'
  for (let i = run.length - 1; i >= 0; i--) {
    const e = run[i]!
    if (e.kind === 'user') break
    if (e.kind === 'step' && e.status === 'running') return 'working'
  }
  const last = run.at(-1)
  if (last?.kind === 'assistant' && last.text) return 'writing'
  return 'thinking'
}

/** A provider problem, by how it can be fixed: `warn` you can fix here (a key, a model), `down` the provider can't be reached. */
export type ProviderProblem = 'none' | 'warn' | 'down'

export interface AiraInputs {
  /** A model is connected (Settings: aiConfigured). Not connected is not a problem: she introduces herself. */
  configured: boolean
  /** The provider's last health check, as a problem level. */
  provider: ProviderProblem
  readOnly: boolean
  /** A run is open (between asking and done). */
  phase: RunPhase | null
  /** The composer has focus and text. */
  listening: boolean
  /** The last run ended with an error (until the next question). */
  failed: boolean
  /** Inside the short window after an answer landed or a change was verified. */
  succeeded: boolean
}

/**
 * The one precedence (most important first). A run in progress always wins over a resting state,
 * because that is what she is doing; at rest a fresh success, then a failure, then a provider
 * problem, then you typing, then read-only.
 *
 * 1. Waiting for your approval while read-only is on: `readonly` (the card is disarmed, G4).
 * 2. Waiting for your approval: `warning`.
 * 3. A command on the device: `working`.
 * 4. Thinking or writing the answer: `thinking`.
 * 5. Just answered or verified: `success`.
 * 6. The last run failed, or the provider can't be reached: `error`.
 * 7. A provider problem you can fix: `warning`.
 * 8. The composer has focus and text: `listening`.
 * 9. Read-only: `readonly`.
 * 10. Otherwise `idle`.
 */
export function deriveAiraState(i: AiraInputs): AiraState {
  if (i.phase === 'waiting') return i.readOnly ? 'readonly' : 'warning'
  if (i.phase === 'working') return 'working'
  if (i.phase) return 'thinking'
  if (i.succeeded) return 'success'
  if (i.failed || (i.configured && i.provider === 'down')) return 'error'
  if (i.configured && i.provider === 'warn') return 'warning'
  if (i.listening) return 'listening'
  if (i.readOnly) return 'readonly'
  return 'idle'
}

/** The last run failed: its last entry is an error (a newer question clears it). Main's "no provider yet" race is not a failure. */
export function lastRunFailed(entries: readonly Entry[]): boolean {
  const last = entries.at(-1)
  return last?.kind === 'error' && !/No AI provider is connected/.test(last.text)
}

/** How long `success` shows after an answer lands or a change is verified. */
export const SUCCESS_MS = 2400

/** A provider health result as words and a fix (G5): never a bare red dot. */
export interface ProviderStatus {
  level: ProviderProblem
  /** "Can't reach Anthropic", "No API key", "Ollama isn't running". Empty when fine. */
  text: string
  /** The one fix: retry the check, or add or change something in Settings. */
  action?: 'retry' | 'add-key' | 'unlock' | 'settings'
  actionLabel?: string
}

/**
 * Classify a health result by its structured code (main sets `code`; never by message text).
 * Unreachable is `down` (danger); anything you can fix here is `warn`.
 */
export function providerStatus(h: Pick<AiHealth, 'ok' | 'code' | 'provider'> | null, name: string, account = false): ProviderStatus {
  if (!h || h.ok) return { level: 'none', text: '' }
  switch (h.code) {
    case 'network':
      return h.provider === 'ollama'
        ? { level: 'down', text: "Ollama isn't running", action: 'retry', actionLabel: 'Retry' }
        : { level: 'down', text: `Can't reach ${name}`, action: 'retry', actionLabel: 'Retry' }
    case 'no_key':
      return account ? { level: 'warn', text: 'Not signed in', action: 'settings', actionLabel: 'Sign in' } : { level: 'warn', text: 'No API key', action: 'add-key', actionLabel: 'Add' }
    case 'invalid_key':
      return { level: 'warn', text: 'API key not accepted', action: 'add-key', actionLabel: 'Replace' }
    case 'vault_locked':
      return { level: 'warn', text: 'Vault is locked', action: 'unlock', actionLabel: 'Unlock' }
    case 'model_not_found':
    case 'no_access':
      return { level: 'warn', text: 'Model not available', action: 'settings', actionLabel: 'Pick' }
    case 'no_credits':
      return { level: 'warn', text: 'No credits left', action: 'retry', actionLabel: 'Retry' }
    case 'rate_limit':
    case 'overloaded':
      return { level: 'warn', text: `${name} is busy`, action: 'retry', actionLabel: 'Retry' }
    case 'policy':
      return { level: 'warn', text: 'Not allowed by policy' }
    default:
      return { level: 'warn', text: `${name} didn't answer the check`, action: 'retry', actionLabel: 'Retry' }
  }
}

/**
 * What Aira is doing on one device right now (owner requirement 5): a run is open on the tab's
 * thread and she is thinking, writing, running a command there, or waiting for you. Null when she
 * is not acting on it. One derivation feeds every marker (the pane edge, the strip, Open
 * connections, Mod+P and the palette), so they always agree.
 */
export interface AiraActivity {
  phase: RunPhase
  /** The command on the device, while `phase` is `working`. */
  command?: string
  /** That command only reads (a show command); false for a configuration line. */
  read?: boolean
  /** The persona that runs it (its avatar id), when the run recorded one. */
  avatar?: string
}

/** The open run on a thread, as an activity. `run.from` is where the run's entries start. */
export function airaActivity(thread: { runId?: string; entries: readonly Entry[]; run?: { from: number; persona?: { avatar: string } } } | undefined): AiraActivity | null {
  if (!thread?.runId) return null
  const run = thread.entries.slice(thread.run?.from ?? 0)
  const phase = runPhase(run)
  const out: AiraActivity = { phase }
  if (phase === 'working') {
    for (let i = run.length - 1; i >= 0; i--) {
      const e = run[i]!
      if (e.kind === 'step' && e.status === 'running') {
        out.command = e.command
        out.read = e.cmdKind === 'read' || !e.cmdKind
        break
      }
    }
  }
  if (thread.run?.persona?.avatar) out.avatar = thread.run.persona.avatar
  return out
}

const SEP = '\u0001'

/** One primitive per activity, so a store selector re-renders only when it changes (never per streamed token). */
export function activityKey(a: AiraActivity | null): string {
  return a ? [a.phase, a.read ? 'r' : 'w', a.avatar ?? '', a.command ?? ''].join(SEP) : ''
}

export function parseActivityKey(key: string): AiraActivity | null {
  if (!key) return null
  const [phase, read, avatar, ...rest] = key.split(SEP)
  const command = rest.join(SEP)
  return { phase: phase as RunPhase, ...(command ? { command, read: read === 'r' } : {}), ...(avatar ? { avatar } : {}) }
}

/**
 * The one wording for what Aira is doing on a device: the strip, the row tooltips and the
 * accessible names all say this.
 */
export function airaActivityText(a: AiraActivity): string {
  switch (a.phase) {
    case 'waiting':
      return 'Aira is waiting for you'
    case 'working':
      return a.command ? `${airaVerb(a)} ${a.command}` : 'Aira is working…'
    case 'writing':
      return 'Aira is writing…'
    case 'thinking':
      return 'Aira is thinking…'
  }
}

/** The words before a command ("Aira is reading"), so a view can set the command apart (mono). */
export function airaVerb(a: AiraActivity): string {
  return a.read === false ? 'Aira is running' : 'Aira is reading'
}

/** Her pose while acting: the same precedence as `deriveAiraState` for an open run. */
export function airaActivityState(a: AiraActivity, readOnly: boolean): AiraState {
  return deriveAiraState({ configured: true, provider: 'none', readOnly, phase: a.phase, listening: false, failed: false, succeeded: false })
}
