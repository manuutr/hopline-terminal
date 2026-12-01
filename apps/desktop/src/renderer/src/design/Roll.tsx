import { useEffect, useRef } from 'react'
import { cn } from './cn'

/**
 * A number that rolls when it changes: the new value rises 2 px into place and fades up
 * (`roll-value`, 120 ms). Never on first render, never when `off` (uptime seconds tick too often).
 * Reduced motion: an instant swap (the global rule removes the animation).
 */
export function Roll({ value, children, className, off }: { value: string | number; children?: React.ReactNode; className?: string; off?: boolean }): React.JSX.Element {
  const previous = useRef<string | number | undefined>(undefined)
  const changed = previous.current !== undefined && previous.current !== value && !off
  useEffect(() => {
    previous.current = value
  }, [value])
  return (
    <span key={String(value)} data-roll={changed || undefined} className={cn('inline-block', changed && 'metric-value', className)}>
      {children ?? value}
    </span>
  )
}
