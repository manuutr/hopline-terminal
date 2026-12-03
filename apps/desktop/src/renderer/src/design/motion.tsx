import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from './cn'
import { springEasing, type SpringName } from './spring'
import { reducedMotion } from './theme'

/*
 * Motion primitives (docs/design/VISUAL-DIRECTION.md, "Motion vocabulary"). Every one of them:
 *  - explains a change (something arrived, left, grew, or changed its words); nothing loops;
 *  - starts from what is on screen now, so a second change mid-way re-targets instead of jumping;
 *  - runs on a spring token (design/spring.ts) and only touches transform, opacity or height;
 *  - becomes a 120 ms opacity fade under reduced motion (or nothing, where a fade says nothing).
 * They are Web Animations, so they never fight the CSS of the element they move.
 *
 * The rest of the vocabulary already exists: list rows (useListMotion), counters (Roll), the
 * indicator slide (SelectionIndicator), disclosures (Disclosure, on useAutoHeight).
 */

const FADE_MS = 120

/** Spring timing for Web Animations, from a spring token. */
export function springTiming(spring: SpringName = 'smooth'): KeyframeAnimationOptions {
  const { easing, duration } = springEasing(spring)
  return { easing, duration }
}

/**
 * Animate `el` to `to` from wherever it is on screen now (a running animation with the same `id`
 * included), then hand the end state to its inline style. Reduced motion: only opacity moves
 * (120 ms); every other property lands at once.
 */
export function animateFrom(el: HTMLElement, to: Keyframe, options: { spring?: SpringName; from?: Keyframe; id?: string } = {}): Animation | null {
  if (typeof el.animate !== 'function') return null
  const reduce = reducedMotion()
  const cs = getComputedStyle(el)
  const id = options.id ?? 'hop-motion'
  const keys = Object.keys(to).filter((k) => !reduce || k === 'opacity')
  const now: Keyframe = {}
  for (const key of keys) now[key] = options.from?.[key] ?? cs.getPropertyValue(key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()))
  for (const a of el.getAnimations()) if (a.id === id) a.cancel()
  if (reduce) for (const key of Object.keys(to)) if (key !== 'opacity') el.style.setProperty(key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()), String(to[key]))
  const end: Keyframe = Object.fromEntries(keys.map((k) => [k, to[k]]))
  const timing: KeyframeAnimationOptions = reduce ? { duration: keys.length ? FADE_MS : 0, easing: 'linear' } : springTiming(options.spring)
  const animation = el.animate([now, end], { ...timing, id, fill: 'forwards' })
  void animation.finished.then(() => {
    try {
      animation.commitStyles?.()
      animation.cancel()
    } catch {
      /* detached */
    }
  }, () => {})
  return animation
}

/**
 * Height auto-animate: when the content of `ref` changes height (a Disclosure opening, a card
 * expanding, a list growing), the box glides from its old height to the new one on the smooth
 * spring instead of snapping. Interruptible: a change mid-glide starts from the height on screen.
 * Reduced motion: the box takes its new height at once and the content fades up over 120 ms.
 *
 * Pass a `key` that changes whenever the content may have changed (cheap: a count, a flag).
 */
export function useAutoHeight(ref: React.RefObject<HTMLElement | null>, key: unknown): void {
  const last = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const running = el.getAnimations().find((a) => a.id === 'hop-auto-height')
    // The height on screen now: mid-glide, the running animation's value.
    const from = running ? el.getBoundingClientRect().height : last.current
    running?.cancel()
    const to = el.getBoundingClientRect().height
    last.current = to
    if (from === null || Math.abs(from - to) < 1) return
    if (reducedMotion()) {
      el.animate({ opacity: [0.4, 1] }, { duration: FADE_MS, easing: 'linear' })
      return
    }
    el.animate({ height: [`${from}px`, `${to}px`], overflow: ['clip', 'clip'] }, { ...springTiming('smooth'), id: 'hop-auto-height' })
  }, [ref, key])
}

/** A box that glides to its content's height (useAutoHeight as a wrapper). */
export function AutoHeight({ children, className, deps }: { children: ReactNode; className?: string; deps: unknown }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useAutoHeight(ref, deps)
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  )
}

/**
 * Enter/exit presence for one element (a banner, a notice, a card): it rises 4 px and fades in on
 * the smooth spring; when `show` turns false it stays mounted while it fades and drops 4 px in
 * 120 ms, then unmounts. Showing it again mid-exit reverses from where it is. Reduced motion: fades
 * only. (Lists of rows use useListMotion, which also glides the rows around them.)
 */
export function Presence({ show, children, className }: { show: boolean; children: ReactNode; className?: string }): React.JSX.Element | null {
  const [mounted, setMounted] = useState(show)
  const ref = useRef<HTMLDivElement>(null)
  const first = useRef(true)
  if (show && !mounted) setMounted(true)
  useLayoutEffect(() => {
    const el = ref.current
    const initial = first.current
    first.current = false
    if (!el || (initial && show)) return
    const running = el.getAnimations().some((a) => a.id === 'hop-presence')
    if (show) {
      // A fresh entrance starts hidden; an exit caught mid-way reverses from where it is.
      animateFrom(el, { opacity: '1', transform: 'none' }, { id: 'hop-presence', from: running ? undefined : { opacity: '0', transform: 'translateY(4px)' } })
      return
    }
    const cs = getComputedStyle(el)
    const exit: Keyframe[] = reducedMotion()
      ? [{ opacity: cs.opacity }, { opacity: '0' }]
      : [{ opacity: cs.opacity, transform: cs.transform }, { opacity: '0', transform: 'translateY(4px)' }]
    for (const a of el.getAnimations()) if (a.id === 'hop-presence') a.cancel()
    const a = el.animate(exit, { duration: FADE_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards', id: 'hop-presence' })
    void a.finished.then(() => setMounted(false), () => {})
  }, [show, mounted])
  if (!mounted) return null
  return (
    <div ref={ref} className={className} aria-hidden={show ? undefined : true} inert={!show || undefined}>
      {children}
    </div>
  )
}

/**
 * State text that cross-fades when it changes ("Connecting…" → "Connected"): the old words fade out
 * in 120 ms while the new ones fade in, in the same grid cell, so the line never blanks. The box
 * holds the wider of the two for those 120 ms. No motion on first render. Opacity only, so reduced
 * motion keeps it. `value` is the words; `children` may render them (with an icon, say).
 */
export function CrossFade({ value, children, className }: { value: string | number; children?: ReactNode; className?: string }): React.JSX.Element {
  const [state, setState] = useState<{ value: string | number; was: ReactNode; n: number }>({ value, was: null, n: 0 })
  const shown = useRef<ReactNode>(children ?? value)
  if (state.value !== value) setState({ value, was: shown.current, n: state.n + 1 })
  useLayoutEffect(() => {
    shown.current = children ?? value
  })
  useLayoutEffect(() => {
    if (state.was === null) return
    const n = state.n
    const t = setTimeout(() => setState((s) => (s.n === n ? { ...s, was: null } : s)), 160)
    return () => clearTimeout(t)
  }, [state.n, state.was])
  return (
    <span className={cn('inline-grid', className)}>
      <span key={`now-${state.n}`} className={cn('col-start-1 row-start-1', state.was !== null && 'hop-xfade-in')}>
        {children ?? value}
      </span>
      {state.was !== null && (
        <span key={`was-${state.n}`} aria-hidden className="hop-xfade-out pointer-events-none col-start-1 row-start-1">
          {state.was}
        </span>
      )}
    </span>
  )
}
