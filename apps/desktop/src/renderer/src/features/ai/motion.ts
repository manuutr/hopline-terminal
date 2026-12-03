import { springTiming } from '../../design/motion'
import { reducedMotion } from '../../design/theme'

/**
 * Assistant motion helpers (UX audit, Batch 3). Every animation here is an entrance that plays
 * once: nothing loops at rest. CSS entrances (`animate-evidence-in`, a 4 px rise and fade) follow
 * the app's reduced-motion rule in styles.css; the Web Animations ones below check it themselves
 * and fall back to a short fade. Timing comes from the tokens: the smooth spring for a card opening,
 * the snappy spring for the drawn check, --dur-fast for the reduced-motion fade.
 */

/** A list that arrives together (suggestion chips): each item 40 ms after the one before it. */
export function staggerIn(index: number, stepMs = 40): React.CSSProperties {
  return { animationDelay: `${index * stepMs}ms`, animationFillMode: 'backwards' }
}

const cssMs = (el: Element, name: string, fallback: number): number => {
  const v = getComputedStyle(el).getPropertyValue(name).trim()
  const n = parseFloat(v)
  return Number.isFinite(n) ? n * (v.endsWith('ms') ? 1 : 1000) : fallback
}

/**
 * Open an element to its natural height (a card arriving in the thread). Interruptible: a later
 * call cancels the running one, and the element is never left with a fixed height. Reduced
 * motion: a fade only.
 */
export function expandIn(el: HTMLElement | null): Animation | undefined {
  if (!el || typeof el.animate !== 'function') return
  for (const a of el.getAnimations()) if (a.id === 'expand-in') a.cancel()
  const anim = reducedMotion()
    ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: cssMs(el, '--dur-fast', 120), easing: 'linear' })
    : el.animate([{ height: '0px', opacity: 0 }, { height: `${el.scrollHeight}px`, opacity: 1 }], springTiming('smooth'))
  anim.id = 'expand-in'
  return anim
}

/** Draw an SVG stroke in (the approved check). The path needs `pathLength={1}`. */
export function drawIn(path: SVGPathElement | null): void {
  if (!path || typeof path.animate !== 'function' || reducedMotion()) return
  path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { ...springTiming('snappy'), delay: 60, fill: 'backwards' })
}
