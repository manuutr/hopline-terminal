/**
 * The governor for proactive inline hints (docs/design/LIVENESS-AI.md): the catch-up row, the error
 * chip and the selection chip. Quiet by default:
 * - one proactive hint per tab at a time (the selection chip, a reply to the user's own selection, is exempt)
 * - a kind is not offered again for 10 minutes after it is dismissed
 * - three dismissals switch that kind off (persisted)
 * - nothing appears while the user is typing at the prompt (callers pass `typingAt`)
 * - Settings › Assistant › Inline hints turns all of them off
 * Detection is local; a hint never sends anything to a model by itself.
 */
export type HintKind = 'catch-up' | 'error' | 'selection'

const COOLDOWN_MS = 10 * 60_000
const OFF_AFTER = 3
/** How long after the last keystroke at the prompt a hint may appear. */
export const TYPING_QUIET_MS = 1500
const KEY = 'hopline.hints'

interface Persisted {
  enabled: boolean
  dismissals: Partial<Record<HintKind, number>>
}

function load(): Persisted {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<Persisted>
    return { enabled: v.enabled !== false, dismissals: v.dismissals ?? {} }
  } catch {
    return { enabled: true, dismissals: {} }
  }
}

let state: Persisted = typeof localStorage === 'undefined' ? { enabled: true, dismissals: {} } : load()
const cooldown = new Map<HintKind, number>()
const showing = new Map<string, HintKind>()
const listeners = new Set<() => void>()

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    /* storage unavailable: keep the in-memory state */
  }
  for (const l of listeners) l()
}

export function hintsEnabled(): boolean {
  return state.enabled
}

export function setHintsEnabled(on: boolean): void {
  state = { ...state, enabled: on, dismissals: on ? {} : state.dismissals }
  // Turning hints back on is a fresh start: the cooldowns go with the dismissal counts.
  if (on) cooldown.clear()
  save()
}

/**
 * When a hint held back by typing may be checked again: a hint that was due while the user typed
 * (an error arrives milliseconds after Enter) re-checks once the quiet window has passed.
 */
export function quietAt(typingAt: number): number {
  return typingAt + TYPING_QUIET_MS
}

/** Whether `kind` may appear in `tabId` now. `typingAt` is the last keystroke time at the prompt. */
export function canShow(tabId: string, kind: HintKind, typingAt = 0, now = Date.now()): boolean {
  if (!state.enabled) return false
  if ((state.dismissals[kind] ?? 0) >= OFF_AFTER) return false
  if ((cooldown.get(kind) ?? 0) > now) return false
  if (now - typingAt < TYPING_QUIET_MS) return false
  // The selection chip answers something the user just did, so it never waits for a passive hint.
  if (kind === 'selection') return true
  const current = showing.get(tabId)
  return !current || current === kind
}

/** Claim the tab's one hint slot. Returns false when another kind holds it. */
export function claim(tabId: string, kind: HintKind): boolean {
  if (kind === 'selection') return true
  const current = showing.get(tabId)
  if (current && current !== kind) return false
  showing.set(tabId, kind)
  return true
}

/** The hint went away without a decision (used, or its trigger ended). */
export function release(tabId: string, kind: HintKind): void {
  if (showing.get(tabId) === kind) showing.delete(tabId)
}

/** The user dismissed the hint: cool the kind down, and count towards switching it off. */
export function dismiss(tabId: string, kind: HintKind, now = Date.now()): void {
  release(tabId, kind)
  cooldown.set(kind, now + COOLDOWN_MS)
  state = { ...state, dismissals: { ...state.dismissals, [kind]: (state.dismissals[kind] ?? 0) + 1 } }
  save()
}

/** The user acted on the hint (clicked Explain, Summarize…): it was wanted, so reset its count. */
export function used(tabId: string, kind: HintKind): void {
  release(tabId, kind)
  if (state.dismissals[kind]) {
    state = { ...state, dismissals: { ...state.dismissals, [kind]: 0 } }
    save()
  }
}

export function subscribeHints(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Tests only. */
export function resetHints(): void {
  state = { enabled: true, dismissals: {} }
  cooldown.clear()
  showing.clear()
}
