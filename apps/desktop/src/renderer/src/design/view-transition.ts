import { flushSync } from 'react-dom'
import { springEasing } from './spring'
import { reducedMotion } from './theme'

/**
 * View Transitions for the big moves (docs/design/PREMIUM-POLISH.md, "Motion (1.4)").
 *
 * `kind` lands on <html data-vt> for the life of the transition; styles.css keys every
 * per-kind rule off it. The terminal area is named `hop-main`: its old image (a frozen xterm) is
 * never shown and its new image is live and unscaled, so terminal text never animates.
 *
 * The update runs synchronously, with no transition, without the API, or when called from inside
 * another transition's update (it then belongs to that transition). Under reduced motion only the
 * panels and the theme still transition, as a 120 ms cross-fade; the others are instant.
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

const CROSS_FADE: VtKind[] = ['panels', 'theme']

export function canViewTransition(kind?: VtKind): boolean {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function' || document.visibilityState !== 'visible') return false
  return !reducedMotion() || (!!kind && CROSS_FADE.includes(kind))
}

// Updates of the transition whose old state is being captured. A request arriving in that window
// joins it instead of starting a second transition (which would skip the first and run its update
// late, after the newer change).
let pending: (() => void)[] | null = null

export function viewTransition(kind: VtKind, update: () => void, options: VtOptions = {}): ViewTransition | null {
  if (depth > 0 || !canViewTransition(kind)) {
    update()
    return null
  }
  if (pending) {
    pending.push(update)
    return null
  }
  const root = document.documentElement
  const id = ++seq
  // Panels: where each side panel is now (mid-way through the last move, if it is still running),
  // read before this transition skips that one.
  const panels = kind === 'panels' ? panelsNow() : null
  root.dataset.vt = kind
  root.dataset.vtPhase = 'old'
  options.before?.()
  const updates = (pending = [update])
  let shownAfter: Record<string, boolean> = {}
  const run = () => {
    if (pending === updates) pending = null
    depth++
    try {
      flushSync(() => { for (const u of updates.splice(0)) u() })
      root.dataset.vtPhase = 'new'
      if (panels) shownAfter = shownPanels()
      options.after?.()
    } finally {
      depth--
    }
  }
  const transition = document.startViewTransition(run)
  transition.ready.then(() => {
    if (panels) movePanels(panels, shownAfter)
    options.ready?.(transition)
  }, () => {})
  void transition.finished.catch(() => {}).finally(() => {
    options.done?.()
    if (seq !== id) return
    delete root.dataset.vt
    delete root.dataset.vtPhase
  })
  return transition
}

/*
 * Side panels (the assistant dock and the session sidebar) open and close as one motion: the card's
 * edge sweeps in from the window side, its contents riding 24 px behind the edge, so nothing ever
 * shows outside the card. The panel already has its final width (the terminal refits once); only
 * the image moves, on the smooth spring. Toggling again mid-way reverses from where the panel is on
 * screen, not from the end. Reduced motion: a 120 ms cross-fade.
 */
const PANELS = [
  { name: 'hop-dock', selector: '.assistant-dock[data-shown=true]', side: 'right' },
  { name: 'hop-sidebar', selector: '.side-dock[data-shown=true]', side: 'left' }
] as const

/** How open each panel looks (0 closed, 1 open), and the animation drawing it if one is running. */
const live = new Map<string, { animation: Animation; from: number; to: number }>()

function shownPanels(): Record<string, boolean> {
  return Object.fromEntries(PANELS.map((p) => [p.name, !!document.querySelector(p.selector)]))
}

function panelsNow(): Record<string, number> {
  const shown = shownPanels()
  const out: Record<string, number> = {}
  for (const p of PANELS) {
    const run = live.get(p.name)
    const progress = run?.animation.playState === 'running' ? run.animation.effect?.getComputedTiming().progress : null
    out[p.name] = typeof progress === 'number' ? run!.from + (run!.to - run!.from) * progress : shown[p.name] ? 1 : 0
  }
  return out
}

function panelFrame(side: 'left' | 'right', open: number): Keyframe {
  const hidden = Math.min(100, Math.max(0, (1 - open) * 100))
  const clip = side === 'right' ? `inset(0 0 0 ${hidden}% round 8px)` : `inset(0 ${hidden}% 0 0 round 8px)`
  const shift = (1 - open) * 24 * (side === 'right' ? 1 : -1)
  return { clipPath: clip, transform: `translateX(${shift}px)`, opacity: Math.min(1, Math.max(0, open * 1.6)) }
}

function movePanels(before: Record<string, number>, after: Record<string, boolean>): void {
  const reduce = reducedMotion()
  const root = document.documentElement
  for (const p of PANELS) {
    const from = before[p.name] ?? 0
    const to = after[p.name] ? 1 : 0
    live.delete(p.name)
    if (from === to) continue
    // Opening draws the new image; closing draws the old one (the panel is already gone).
    const pseudoElement = `::view-transition-${to ? 'new' : 'old'}(${p.name})`
    let animation: Animation
    if (reduce) {
      animation = root.animate({ opacity: [to ? 0 : 1, to] }, { duration: 120, easing: 'linear', fill: 'both', pseudoElement })
    } else {
      // Closing leaves faster than it came (exits are short): the snappy spring.
      const { easing, duration } = springEasing(to ? 'smooth' : 'snappy')
      animation = root.animate([panelFrame(p.side, from), panelFrame(p.side, to)], { duration, easing, fill: 'both', pseudoElement })
    }
    live.set(p.name, { animation, from, to })
    void animation.finished.then(() => { if (live.get(p.name)?.animation === animation) live.delete(p.name) }, () => {})
  }
}

/** Read a duration token in milliseconds (minifiers may write 200ms as .2s). */
export function durationToken(name: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) || 0
}
