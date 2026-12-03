import { useEffect, useState, type RefObject } from 'react'
import { reducedMotion } from '../../design/theme'

/**
 * When a mascot may move on its own (breathe, glance): it asked to (`want`), it is on screen, the
 * window is shown and focused, motion is allowed, and this is not an e2e run (specs expect a still
 * page; `data-mascot-motion` on <html> turns it back on for the mascot's own spec). Re-checked when
 * any of those changes, so a hidden window or the Reduce motion switch stops it at once.
 */
export function useAmbient(ref: RefObject<HTMLElement | null>, want: boolean): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!want || !el) return setOn(false)
    let visible = false
    const root = document.documentElement
    const update = () => {
      const tests = !!window.netaira?.testMode && !root.hasAttribute('data-mascot-motion')
      setOn(visible && !document.hidden && document.hasFocus() && !reducedMotion() && !tests)
    }
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting
      update()
    })
    io.observe(el)
    const mo = new MutationObserver(update)
    mo.observe(root, { attributes: true, attributeFilter: ['data-reduce-motion', 'data-mascot-motion'] })
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    update()
    return () => {
      io.disconnect()
      mo.disconnect()
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [ref, want])
  return on
}

export type Gesture = 'glance-left' | 'glance-right' | 'perk'
const GESTURES: Gesture[] = ['glance-left', 'glance-right', 'perk']
/** How long a gesture's keyframes run (styles/aira.css), so the attribute is dropped after. */
export const GESTURE_MS = 1400

/** Now and then (every 7 to 13 s) a small gesture while the mascot is idle and ambient. */
export function useIdleGesture(on: boolean): Gesture | undefined {
  const [gesture, setGesture] = useState<Gesture>()
  useEffect(() => {
    if (!on) return setGesture(undefined)
    let t: ReturnType<typeof setTimeout>
    let last: Gesture | undefined
    const next = () => {
      t = setTimeout(() => {
        const options = GESTURES.filter((g) => g !== last)
        last = options[Math.floor(Math.random() * options.length)]
        setGesture(last)
        t = setTimeout(() => {
          setGesture(undefined)
          next()
        }, GESTURE_MS)
      }, 7000 + Math.random() * 6000)
    }
    next()
    return () => {
      clearTimeout(t)
      setGesture(undefined)
    }
  }, [on])
  return gesture
}

/**
 * A large mascot leans toward the pointer: a skew in degrees, -LEAN to LEAN, from where the pointer
 * is beside it. Written to a CSS variable on the element (no React render per move); the element's
 * own transition is the spring, so every new target starts from where it is.
 */
export const LEAN = 3
export function usePointerLean(ref: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    const el = ref.current
    if (!on || !el) return
    let frame = 0
    let x = 0
    const apply = () => {
      frame = 0
      const r = el.getBoundingClientRect()
      const centre = r.left + r.width / 2
      // Full lean at three widths away; nearer, proportionally less.
      const t = Math.max(-1, Math.min(1, (x - centre) / (r.width * 3)))
      el.style.setProperty('--aira-lean', (t * LEAN).toFixed(2) + 'deg')
    }
    const move = (e: PointerEvent) => {
      x = e.clientX
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const leave = () => el.style.setProperty('--aira-lean', '0deg')
    window.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerleave', leave)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move)
      document.removeEventListener('pointerleave', leave)
      el.style.removeProperty('--aira-lean')
    }
  }, [ref, on])
}
