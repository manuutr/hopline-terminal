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
/** The panels (or handoff) transition still on screen, if any. */
let panelsRunning: ViewTransition | null = null

export function viewTransition(kind: VtKind, update: () => void, options: VtOptions = {}): ViewTransition | null {
  if (depth > 0 || !canViewTransition(kind)) {
    update()
    return null
  }
  if (pending) {
    pending.push(update)
    return null
  }
  // Side panels: where each one is on screen now (mid-way through the last move, if it is still
  // running), read before anything below ends that move.
  const panels = kind === 'panels' || kind === 'handoff' ? panelsNow() : null
  // Reopening a panel that is still sliding out: a new transition would first capture (and show,
  // for a few frames) the panel fully closed. End the running one and slide the live panel back
  // from where it is instead.
  if (kind === 'panels' && panels && panelsRunning && !reducedMotion() && closingPanel()) {
    panelsRunning.skipTransition()
    update()
    requestAnimationFrame(() => slideLive(panels))
    return null
  }
  const root = document.documentElement
  const id = ++seq
  // Closing a panel that is still sliding in: hold the live panel at its current reveal until the
  // old state is captured, so the frames before the new transition starts don't show it fully open.
  const held = panels ? holdPanels(panels) : new Set<string>()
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
      releasePanels(held)
      if (panels) shownAfter = shownPanels()
      options.after?.()
    } finally {
      depth--
    }
  }
  const transition = document.startViewTransition(run)
  if (panels) panelsRunning = transition
  transition.ready.then(() => {
    if (panels) movePanels(panels, shownAfter, held)
    options.ready?.(transition)
  }, () => {})
  void transition.finished.catch(() => {}).finally(() => {
    releasePanels(held)
    if (panelsRunning === transition) panelsRunning = null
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
 * its image moves, on the smooth spring (out on the snappy one). Toggling again mid-way reverses
 * from where the panel is on screen, not from the end. Reduced motion: a 120 ms cross-fade.
 */
const PANELS = [
  { name: 'hop-dock', element: '.assistant-dock', side: 'right' },
  { name: 'hop-sidebar', element: '.side-dock', side: 'left' }
] as const

/** How open each panel looks (0 closed, 1 open), and the animation drawing it while one runs. */
const live = new Map<string, { animation: Animation; from: number; to: number }>()

const shownSelector = (p: (typeof PANELS)[number]) => `${p.element}[data-shown=true]`

function shownPanels(): Record<string, boolean> {
  return Object.fromEntries(PANELS.map((p) => [p.name, !!document.querySelector(shownSelector(p))]))
}

function panelsNow(): Record<string, number> {
  const shown = shownPanels()
  const out: Record<string, number> = {}
  for (const p of PANELS) {
    const run = live.get(p.name)
    // `progress` is after the easing, so this is how far open the panel looks.
    const progress = run?.animation.playState === 'running' ? run.animation.effect?.getComputedTiming().progress : null
    out[p.name] = typeof progress === 'number' ? run!.from + (run!.to - run!.from) * progress : shown[p.name] ? 1 : 0
  }
  return out
}

/** A panel is sliding out right now. */
function closingPanel(): boolean {
  return [...live.values()].some((r) => r.to === 0 && r.animation.playState === 'running')
}

function panelFrame(side: 'left' | 'right', open: number): Keyframe {
  const hidden = Math.min(100, Math.max(0, (1 - open) * 100))
  const clip = side === 'right' ? `inset(0 0 0 ${hidden}% round 8px)` : `inset(0 ${hidden}% 0 0 round 8px)`
  const shift = (1 - open) * 24 * (side === 'right' ? 1 : -1)
  return { clipPath: clip, transform: `translateX(${shift}px)`, opacity: Math.min(1, Math.max(0, open * 1.6)) }
}

/** Pin each shown, part-open panel's live element at its current reveal (inline clip-path). */
function holdPanels(now: Record<string, number>): Set<string> {
  const held = new Set<string>()
  for (const p of PANELS) {
    const f = now[p.name] ?? 0
    const el = document.querySelector<HTMLElement>(shownSelector(p))
    if (!el || f <= 0 || f >= 1) continue
    for (const a of el.getAnimations()) if (a.id === 'hop-panel-live') a.cancel()
    el.style.clipPath = String(panelFrame(p.side, f).clipPath)
    held.add(p.name)
  }
  return held
}

function releasePanels(held: Set<string>): void {
  for (const p of PANELS) if (held.has(p.name)) document.querySelector<HTMLElement>(p.element)?.style.removeProperty('clip-path')
}

/** Slide the live panel elements that just reopened from where they were (no View Transition). */
function slideLive(before: Record<string, number>): void {
  const { easing, duration } = springEasing('smooth')
  for (const p of PANELS) {
    const el = document.querySelector<HTMLElement>(shownSelector(p))
    const from = before[p.name] ?? 0
    if (!el || from >= 1) continue
    const animation = el.animate([{ ...panelFrame(p.side, from), opacity: 1 }, { ...panelFrame(p.side, 1), opacity: 1 }], { duration, easing, id: 'hop-panel-live' })
    live.set(p.name, { animation, from, to: 1 })
    void animation.finished.then(() => { if (live.get(p.name)?.animation === animation) live.delete(p.name) }, () => {})
  }
}

function movePanels(before: Record<string, number>, after: Record<string, boolean>, held: Set<string>): void {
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
      // Closing leaves faster than it came (exits are short): the snappy spring. A held panel was
      // captured as it looked (clipped, unshifted, opaque), so it starts from exactly that.
      const { easing, duration } = springEasing(to ? 'smooth' : 'snappy')
      const start = held.has(p.name) ? { ...panelFrame(p.side, from), transform: 'translateX(0px)', opacity: 1 } : panelFrame(p.side, from)
      animation = root.animate([start, panelFrame(p.side, to)], { duration, easing, fill: 'both', pseudoElement })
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
