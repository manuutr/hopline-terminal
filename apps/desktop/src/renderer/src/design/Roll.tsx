import { useEffect, useRef } from 'react'
import { cn } from './cn'

const num = (v: string | number | undefined) => (typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^\d.-]/g, '')))

/**
 * The counter tick: a number that rolls when it changes. A larger value rises 2 px into place and
 * fades up, a smaller one drops in from above (`roll-value`, 120 ms), so the direction of the change
 * reads at a glance. Tabular figures, so the digits never shift sideways. Never on first render,
 * never when `off` (uptime seconds tick too often to animate). Reduced motion: an instant swap.
 */
export function Roll({ value, children, className, off }: { value: string | number; children?: React.ReactNode; className?: string; off?: boolean }): React.JSX.Element {
  const previous = useRef<string | number | undefined>(undefined)
  const changed = previous.current !== undefined && previous.current !== value && !off
  const down = changed && num(value) < num(previous.current)
  useEffect(() => {
    previous.current = value
  }, [value])
  return (
    <span key={String(value)} data-roll={changed ? (down ? 'down' : 'up') : undefined} className={cn('inline-block tabular-nums', changed && 'metric-value', className)}>
      {children ?? value}
    </span>
  )
}
