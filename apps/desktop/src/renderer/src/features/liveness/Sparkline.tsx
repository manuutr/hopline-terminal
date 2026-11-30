import { sparkPoints } from '../../lib/rtt-history'
import { useSignals } from '../terminal/liveness'

const W = 48
const H = 12

/**
 * The last 60 device echo round trips as a 48×12 line (docs/design/LIVENESS-AI.md §3): muted, only
 * the newest point in the accent. Redrawn as is (no transition); nothing under two samples.
 */
export function RttSparkline({ id, className }: { id: string; className?: string }): React.JSX.Element | null {
  const rtt = useSignals((s) => s[id]?.rtt)
  const p = rtt && sparkPoints(rtt, W, H)
  if (!p || !rtt) return null
  const min = Math.min(...rtt)
  const max = Math.max(...rtt)
  return (
    <svg
      role="img"
      aria-label={`Echo round trip, last ${rtt.length} samples: ${min} to ${max} ms`}
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      className={className}
      data-rtt-sparkline=""
    >
      <polyline points={p.points} fill="none" stroke="var(--c-fg-subtle)" strokeWidth={1} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={p.last.x} cy={p.last.y} r={1.5} fill="var(--c-accent)" />
    </svg>
  )
}
