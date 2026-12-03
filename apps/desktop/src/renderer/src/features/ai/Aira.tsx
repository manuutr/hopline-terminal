import { Lock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../../design'
import { reducedMotion } from '../../design/theme'
import { avatarSrc } from './avatars'
import { AIRA_PLATE, AIRA_POSE_LAYERS, avatarLayers } from './mascot-layers'
import { useAmbient, useIdleGesture, usePointerLean } from './mascot-motion'
import type { AiraState } from './aira-state'
import idle from '../../assets/aira/idle.webp'
import blink from '../../assets/aira/blink.webp'
import listening from '../../assets/aira/listening.webp'
import thinking from '../../assets/aira/thinking.webp'
import working from '../../assets/aira/working.webp'
import success from '../../assets/aira/success.webp'
import warning from '../../assets/aira/warning.webp'
import error from '../../assets/aira/error.webp'
import readonly from '../../assets/aira/readonly.webp'

export type { AiraState } from './aira-state'
export { AIRA_STATES, deriveAiraState } from './aira-state'
export { useAiraState, useWorkspaceAiraState, setComposerListening, useAiraActivity } from './useAiraState'

/** The pose for each state: nine matched tiles, one framing, so a cross-fade never moves her (docs/ui-polish/aira-states.png). */
export const AIRA_POSES: Record<AiraState, string> = { idle, listening, thinking, working, success, warning, error, readonly }

/** The avatar id whose persona has the state art. Any other avatar keeps its own picture plus a state ring. */
export const AIRA_AVATAR = 'builtin:aira'

/** What each state says, for tooltips and the hidden label. Calm and short. */
export const AIRA_STATE_TEXT: Record<AiraState, string> = {
  idle: 'Ready',
  listening: 'Listening',
  thinking: 'Thinking',
  working: 'Working on the device',
  success: 'Done',
  warning: 'Needs you',
  error: 'Something went wrong',
  readonly: 'Read-only'
}

export const READ_ONLY_BADGE = 'Read-only: Aira can read and explain, not change'

/** The idle blink: one blink every 6 to 10 s, only while idle, visible and motion allowed. */
function useBlink(on: boolean): boolean {
  const [shut, setShut] = useState(false)
  useEffect(() => {
    if (!on) return
    let t: ReturnType<typeof setTimeout>
    const next = () => {
      t = setTimeout(
        () => {
          if (document.hidden || reducedMotion()) return next()
          setShut(true)
          t = setTimeout(() => {
            setShut(false)
            next()
          }, 140)
        },
        6000 + Math.random() * 4000
      )
    }
    next()
    return () => {
      clearTimeout(t)
      setShut(false)
    }
  }, [on])
  return shut
}

/**
 * Aira, and every built-in mascot, animated (G2). `state` comes from `useAiraState` (the real
 * assistant state), never chosen for decoration. Each mascot is two layers (mascot-layers.ts): a
 * still plate and the character over it, so the animal moves, not the tile. Motion is transform
 * and opacity only, in CSS (styles/aira.css), anchored at the bottom edge where every character is
 * cropped. Reduced motion turns it into cross-fades.
 *  - State changes: the poses cross-fade, and the character answers once: a hop on success, a
 *    shake on error, a nudge when something needs you, leaning in to listen, settling when read-only.
 *  - Real work loops: a slow sway while thinking, a typing bob while working on the device.
 *  - `ambient` (one large mascot at a time: the greeting, onboarding, a gallery detail): breathing
 *    and a small gesture now and then, only while it is on screen in a focused window.
 *  - `follow`: it leans toward the pointer.
 * Nothing plays on mount: one-shot effects need a change seen after mount. An uploaded picture
 * has no layers: it stays still, with a thin state ring.
 *
 * Sizes: 20, 28 and 56 px, or any number for the empty state and onboarding (96, 120).
 */
export function Aira({
  state,
  size = 28,
  avatar = AIRA_AVATAR,
  lock = false,
  className,
  label,
  ambient = false,
  follow = false
}: {
  state: AiraState
  size?: number
  /** The persona's avatar id; only `builtin:aira` has the poses. */
  avatar?: string
  /** A small lock on the corner: read-only is on (it stays in every state, not only the readonly pose). */
  lock?: boolean
  className?: string
  /** An accessible name, when the avatar stands alone (it is hidden when a labelled control holds it). */
  label?: string
  /** Breathe and gesture while idle (one large mascot on screen). */
  ambient?: boolean
  /** Lean toward the pointer. */
  follow?: boolean
}): React.JSX.Element {
  const art = avatar === AIRA_AVATAR
  const layers = art ? { plate: AIRA_PLATE, fg: AIRA_POSE_LAYERS.idle } : avatarLayers(avatar)
  const ref = useRef<HTMLSpanElement>(null)
  // One-shot effects only after the first change, so opening the panel never replays a success.
  const first = useRef(state)
  const [live, setLive] = useState(false)
  useEffect(() => {
    if (state !== first.current) setLive(true)
  }, [state])
  // A persona switch: the new animal pops in (not on mount).
  const firstAvatar = useRef(avatar)
  const [entered, setEntered] = useState(0)
  useEffect(() => {
    if (avatar !== firstAvatar.current) setEntered((n) => n + 1)
  }, [avatar])
  // Count successes so each one replays the burst.
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    if (live && state === 'success') setBeat((b) => b + 1)
  }, [state, live])
  const moving = !!layers
  const still = useAmbient(ref, moving && ambient)
  // At rest is idle, or read-only (the default): both breathe and gesture.
  const rest = state === 'idle' || state === 'readonly'
  const gesture = useIdleGesture(still && rest)
  usePointerLean(ref, moving && follow && still)
  const shut = useBlink(art && state === 'idle')
  const badge = Math.max(10, Math.round(size * 0.36))
  return (
    <span
      ref={ref}
      data-aira-state={state}
      data-aira-art={art || undefined}
      data-aira-layers={moving || undefined}
      data-aira-live={live || undefined}
      data-aira-ambient={still || undefined}
      data-aira-gesture={gesture}
      data-aira-small={size < 28 || undefined}
      role={label ? 'img' : undefined}
      aria-label={label ? `${label}: ${AIRA_STATE_TEXT[state]}${lock && state !== 'readonly' ? ', read-only' : ''}` : undefined}
      aria-hidden={label ? undefined : true}
      className={cn('aira relative inline-block shrink-0', className)}
      style={{ width: size, height: size, ['--aira-size' as string]: `${size}px` }}
    >
      <span className="aira-body absolute inset-0 overflow-hidden rounded-[22%]">
        {layers && <img src={layers.plate} alt="" draggable={false} className="aira-plate" />}
        <span className="aira-lean">
          <span key={entered} className="aira-rig" data-entered={entered > 0 || undefined}>
            {art ? (
              <>
                {(Object.keys(AIRA_POSES) as AiraState[]).map((s) => (
                  <img key={s} src={AIRA_POSE_LAYERS[s]} alt="" draggable={false} className="aira-pose" data-on={s === state} />
                ))}
                <img src={AIRA_POSE_LAYERS.blink} alt="" draggable={false} className="aira-pose aira-blink" data-on={shut} />
              </>
            ) : (
              <img src={layers?.fg ?? avatarSrc(avatar)} alt="" draggable={false} className="aira-pose" data-on />
            )}
          </span>
        </span>
      </span>
      {!art && <span className="aira-ring" />}
      {beat > 0 && state === 'success' && (
        <span key={beat} className="aira-burst" style={{ width: badge + 2, height: badge + 2 }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </span>
      )}
      {lock && (
        <span data-testid="aira-lock" className="aira-lock" style={{ width: badge, height: badge }}>
          <Lock />
        </span>
      )}
    </span>
  )
}

/**
 * A persona's mascot as a still picture with a body: the same two layers, no state. It leans in
 * when the row or card holding it is hovered or focused (`.group`), and an upload stays flat.
 */
export function MascotTile({ avatar, size = 20, className, ambient = false }: { avatar: string | undefined; size?: number; className?: string; ambient?: boolean }): React.JSX.Element {
  const layers = avatarLayers(avatar ?? AIRA_AVATAR)
  const ref = useRef<HTMLSpanElement>(null)
  const still = useAmbient(ref, !!layers && ambient)
  const gesture = useIdleGesture(still)
  if (!layers) return <img src={avatarSrc(avatar)} alt="" aria-hidden draggable={false} width={size} height={size} className={cn('shrink-0 rounded-[22%] object-cover', className)} style={{ width: size, height: size }} />
  return (
    <span
      ref={ref}
      aria-hidden
      data-aira-layers=""
      data-aira-tile=""
      data-aira-ambient={still || undefined}
      data-aira-gesture={gesture}
      data-aira-small={size < 28 || undefined}
      className={cn('aira relative inline-block shrink-0', className)}
      style={{ width: size, height: size, ['--aira-size' as string]: `${size}px` }}
    >
      <span className="aira-body absolute inset-0 overflow-hidden rounded-[22%]">
        <img src={layers.plate} alt="" draggable={false} className="aira-plate" />
        <span className="aira-lean">
          <span className="aira-rig">
            <img src={layers.fg} alt="" draggable={false} className="aira-pose" data-on />
          </span>
        </span>
      </span>
    </span>
  )
}
