/**
 * The optional "double-tap Ctrl" (⌘ on macOS) trigger for the summon bar, as a pure state machine
 * (docs/design/SUMMON.md). Two presses of the modifier on its own within 300 ms, with no other key
 * between, and each press short. The window-level listener only observes: it never prevents a key,
 * and a bare modifier sends nothing to the device.
 */

export const DOUBLE_TAP_MS = 300

export type TapKey = 'Control' | 'Meta'

export type TapEvent =
  | { type: 'down'; key: string; repeat: boolean; ctrl: boolean; shift: boolean; alt: boolean; meta: boolean; t: number }
  | { type: 'up'; key: string; t: number }
  /** A pointer press, the window losing focus, the setting turned off: start over. */
  | { type: 'reset' }

export type TapState =
  | { phase: 'idle' }
  | { phase: 'down'; first: number; at: number }
  | { phase: 'up'; first: number }
  | { phase: 'down2'; first: number; at: number }

export const TAP_IDLE: TapState = { phase: 'idle' }

/** Only the target modifier is held (Ctrl alone, not Ctrl+Shift). */
function alone(e: Extract<TapEvent, { type: 'down' }>, key: TapKey): boolean {
  return key === 'Control' ? e.ctrl && !e.shift && !e.alt && !e.meta : e.meta && !e.ctrl && !e.shift && !e.alt
}

/** One step. `fire` is true on the release that completes a double tap. */
export function tapStep(s: TapState, e: TapEvent, key: TapKey, windowMs = DOUBLE_TAP_MS): { state: TapState; fire: boolean } {
  const idle = { state: TAP_IDLE, fire: false }
  if (e.type === 'reset') return idle
  if (e.type === 'down') {
    // Held: auto-repeat changes nothing (the release decides whether it was a tap).
    if (e.repeat && (s.phase === 'down' || s.phase === 'down2')) return { state: s, fire: false }
    if (e.key !== key || !alone(e, key)) return idle
    if (s.phase === 'up' && e.t - s.first <= windowMs) return { state: { phase: 'down2', first: s.first, at: e.t }, fire: false }
    return { state: { phase: 'down', first: e.t, at: e.t }, fire: false }
  }
  // Key up.
  if (e.key !== key) return idle
  if (s.phase === 'down') return e.t - s.at <= windowMs ? { state: { phase: 'up', first: s.first }, fire: false } : idle
  if (s.phase === 'down2') return e.t - s.at <= windowMs ? { state: TAP_IDLE, fire: true } : idle
  return idle
}
