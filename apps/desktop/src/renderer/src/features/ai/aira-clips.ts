import { useEffect, useState, type RefObject } from 'react'
import { reducedMotion } from '../../design/theme'
import type { AiraState } from './aira-state'
import { RETIRED_AVATARS } from '@shared/persona'

/**
 * Aira's animated poses: short loops made from her own pose tiles (image-to-video, then
 * scripts/mascot-clip.py), so the motion is the art's, not an effect laid over it. A pose without
 * a clip stays the still tile.
 */
const files = import.meta.glob<string>('../../assets/aira/clips/*.webp', { eager: true, import: 'default' })
export const AIRA_CLIPS: Partial<Record<AiraState, string>> = Object.fromEntries(
  Object.entries(files).map(([path, src]) => [path.slice(path.lastIndexOf('/') + 1, -'.webp'.length), src])
)

/**
 * The other personas' loops (assets/avatars/clips/<name>.webp, made the same way), keyed by avatar
 * id (`builtin:bgp`). A retired avatar plays its replacement's. One loop each: the persona at work.
 */
const personaFiles = import.meta.glob<string>('../../assets/avatars/clips/*.webp', { eager: true, import: 'default' })
const PERSONA_CLIPS: Record<string, string> = Object.fromEntries(
  Object.entries(personaFiles).map(([path, src]) => ['builtin:' + path.slice(path.lastIndexOf('/') + 1, -'.webp'.length), src])
)
export function personaClip(avatar: string | undefined): string | undefined {
  if (!avatar) return undefined
  return PERSONA_CLIPS[RETIRED_AVATARS[avatar] ?? avatar]
}

/**
 * Whether a clip may play: the avatar is on screen in a shown, focused window, motion is allowed,
 * and this is not an e2e run (specs expect a still page; `data-mascot-motion` on <html> turns it
 * back on). Off, the clip is not in the page at all, so nothing decodes in the background.
 */
export function useClipsOn(ref: RefObject<HTMLElement | null>, want: boolean): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!want || !el) return setOn(false)
    // The observer's last report can be stale: it only reports on a drawn frame, so a report taken
    // while the panel slid in ("off screen") may never be corrected in a window that is not drawing.
    // Every update also reads where the element is now.
    let visible = false
    const inView = (): boolean => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
    }
    const root = document.documentElement
    const update = () => {
      // A spec that turns motion on also stands in for focus (a test window is never focused).
      const forced = root.hasAttribute('data-mascot-motion')
      const shown = forced || (!window.netaira?.testMode && !document.hidden && document.hasFocus())
      setOn((visible || inView()) && shown && !reducedMotion())
    }
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting
      update()
    })
    io.observe(el)
    const mo = new MutationObserver(update)
    mo.observe(root, { attributes: true, attributeFilter: ['data-reduce-motion', 'data-mascot-motion'] })
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    mq.addEventListener('change', update)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    update()
    return () => {
      io.disconnect()
      mo.disconnect()
      mq.removeEventListener('change', update)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [ref, want])
  return on
}
