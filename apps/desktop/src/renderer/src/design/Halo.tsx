import { cn } from './cn'

/**
 * Halo: one light that runs along the edge of the control that is acting, in the AI hues (styles/
 * ai-glass.css, "Halo"). A bright head with a fading tail on a 1.5 px ring, and a soft bloom under
 * it. Place it inside a positioned, rounded element; it takes the parent's radius.
 *  - `run`: circles for as long as it is shown (Aira thinking or working).
 *  - `once`: one lap, then it fades (something arrived or changed). Remount (a new key) to replay.
 * Decorative only: hidden from assistive tech, never takes the pointer. Reduced motion: `run` is a
 * still gradient ring, `once` shows nothing.
 */
export function Halo({ mode, className }: { mode: 'run' | 'once'; className?: string }): React.JSX.Element {
  return (
    <span aria-hidden data-halo={mode} className={cn('halo', className)}>
      <i className="halo-bloom" />
      <i className="halo-ring" />
    </span>
  )
}
