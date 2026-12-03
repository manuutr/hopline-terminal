import { Lock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../../design'
import { reducedMotion } from '../../design/theme'
import { avatarSrc } from './avatars'
import { AIRA_CLIPS, personaClip, useClipsOn } from './aira-clips'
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
 * Aira, animated (G2). `state` comes from `useAiraState` (the real assistant state), never chosen
 * for decoration. Motion is opacity and transform only, on the compositor, and in CSS
 * (styles/aira.css), so the app's reduced-motion rule turns it into fades:
 *  - the poses cross-fade on the smooth spring's duration;
 *  - success: one breath and a check that rises and fades;
 *  - listening: a slight tilt;
 *  - working: a gentle bob, the one loop, because it shows real work;
 *  - warning and error: no motion (calmer, not louder).
 * Nothing animates on mount: the one-shot effects play only on a change seen after mount.
 *
 * Another persona's avatar keeps its own picture, with a thin state ring from the same state.
 *
 * Sizes: 20, 28 and 56 px, or any number for the empty state and onboarding (96, 120).
 */
export function Aira({
  state,
  size = 28,
  avatar = AIRA_AVATAR,
  lock = false,
  className,
  label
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
}): React.JSX.Element {
  const art = avatar === AIRA_AVATAR
  // One-shot effects only after the first change, so opening the panel never replays a success.
  const first = useRef(state)
  const [live, setLive] = useState(false)
  useEffect(() => {
    if (state !== first.current) setLive(true)
  }, [state])
  // Count successes so each one replays the burst.
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    if (live && state === 'success') setBeat((b) => b + 1)
  }, [state, live])
  // Her animated pose, where one exists, at 28 px and up (smaller, the motion is lost).
  const ref = useRef<HTMLSpanElement>(null)
  // Another persona has one loop; it plays in every state but a problem (warning, error keep the still
  // tile and the coloured ring, so a problem reads at a glance).
  const ownClip = art ? undefined : state === 'warning' || state === 'error' ? undefined : personaClip(avatar)
  const clips = useClipsOn(ref, (art || !!ownClip) && size >= 28)
  const clip = !clips ? undefined : art ? AIRA_CLIPS[state] : ownClip
  const shut = useBlink(art && state === 'idle' && !clip)
  const badge = Math.max(10, Math.round(size * 0.36))
  return (
    <span
      ref={ref}
      data-aira-state={state}
      data-aira-art={art || undefined}
      data-aira-clip={clip ? state : undefined}
      data-aira-live={live || undefined}
      role={label ? 'img' : undefined}
      aria-label={label ? `${label}: ${AIRA_STATE_TEXT[state]}${lock && state !== 'readonly' ? ', read-only' : ''}` : undefined}
      aria-hidden={label ? undefined : true}
      className={cn('aira relative inline-block shrink-0', className)}
      style={{ width: size, height: size, ['--aira-size' as string]: `${size}px` }}
    >
      <span className="aira-body absolute inset-0 overflow-hidden rounded-[22%]">
        {art ? (
          <>
            {(Object.keys(AIRA_POSES) as AiraState[]).map((s) => (
              <img key={s} src={AIRA_POSES[s]} alt="" draggable={false} className="aira-pose" data-on={s === state} />
            ))}
            <img src={blink} alt="" draggable={false} className="aira-pose aira-blink" data-on={shut} />
            {/* Keyed by state: a new state starts its loop from its first frame, the still pose. */}
            {clip && <img key={state} src={clip} alt="" draggable={false} className="aira-pose aira-clip" data-on />}
          </>
        ) : (
          <>
            <img src={avatarSrc(avatar)} alt="" draggable={false} className="aira-pose" data-on />
            {clip && <img src={clip} alt="" draggable={false} className="aira-pose aira-clip" data-on />}
          </>
        )}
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
