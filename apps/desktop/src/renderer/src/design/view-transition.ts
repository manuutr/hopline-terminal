import { flushSync } from 'react-dom'
import { reducedMotion } from './theme'

/**
 * View Transitions for the big moves (docs/design/PREMIUM-POLISH.md, "Motion (1.4)").
 *
 * `kind` lands on <html data-vt> for the life of the transition; styles.css keys every
 * per-kind rule off it. The terminal area is named `hop-main`: its old image (a frozen xterm) is
 * never shown and its new image is live and unscaled, so terminal text never animates.
 *
 * The update runs synchronously, with no transition, under reduced motion, without the API, or
 * when called from inside another transition's update (it then belongs to that transition).
 */
export type VtKind = 'panels' | 'handoff' | 'pane' | 'theme'

let depth = 0
let seq = 0

export interface VtOptions {
  /** Runs before the old state is captured (name the elements that leave). */
  before?: () => void
  /** Runs after the update, before the new state is captured (name the elements that arrive). */
  after?: () => void
  /** The pseudo-elements exist: start custom animations. */
  ready?: (t: ViewTransition) => void
  /** Always runs at the end, skipped or not (undo inline names). */
  done?: () => void
}

export const inViewTransitionUpdate = (): boolean => depth > 0

export function canViewTransition(): boolean {
  return typeof document !== 'undefined' && typeof document.startViewTransition === 'function' && document.visibilityState === 'visible' && !reducedMotion()
}

// Updates of the transition whose old state is being captured. A request arriving in that window
// joins it instead of starting a second transition (which would skip the first and run its update
// late, after the newer change).
let pending: (() => void)[] | null = null

export function viewTransition(kind: VtKind, update: () => void, options: VtOptions = {}): ViewTransition | null {
  if (depth > 0 || !canViewTransition()) {
    update()
    return null
  }
  if (pending) {
    pending.push(update)
    return null
  }
  const root = document.documentElement
  const id = ++seq
  root.dataset.vt = kind
  root.dataset.vtPhase = 'old'
  options.before?.()
  const updates = (pending = [update])
  const run = () => {
    if (pending === updates) pending = null
    depth++
    try {
      flushSync(() => { for (const u of updates.splice(0)) u() })
      root.dataset.vtPhase = 'new'
      options.after?.()
    } finally {
      depth--
    }
  }
  const transition = document.startViewTransition(run)
  transition.ready.then(() => options.ready?.(transition), () => {})
  void transition.finished.catch(() => {}).finally(() => {
    options.done?.()
    if (seq !== id) return
    delete root.dataset.vt
    delete root.dataset.vtPhase
  })
  return transition
}

/** Read a duration token in milliseconds (minifiers may write 200ms as .2s). */
export function durationToken(name: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) || 0
}
