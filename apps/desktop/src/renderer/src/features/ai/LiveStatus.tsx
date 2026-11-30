import { memo, useEffect, useState } from 'react'
import { cn } from '../../design'
import { fmtElapsed } from './status'

/** Elapsed time since `since`, ticking every 100 ms while `live` (a leaf, so its parent never re-renders per tick). */
export function Elapsed({ since, until, live = true, className }: { since: number; until?: number | null; live?: boolean; className?: string }): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(t)
  }, [live])
  return <span className={cn('tabular-nums', className)}>{fmtElapsed((until ?? (live ? now : Date.now())) - since)}</span>
}

/** The still accent dot of a live run. It breathes like the connected dot; reduced motion keeps it still. */
export function LiveDot({ className }: { className?: string }): React.JSX.Element {
  return <span aria-hidden className={cn('live-dot size-1.5 shrink-0 rounded-full bg-accent', className)} />
}

/**
 * One status line for every AI surface (docs/design/LIVENESS-AI.md, feature 11):
 * `● Reading show ip bgp summary on R1 · 4.2s · Esc to stop`. Only the verb is announced
 * (role="status"); the timer ticks silently.
 */
export const LiveStatus = memo(function LiveStatus({
  verb,
  since,
  hint,
  onStop,
  className,
  testId = 'ai-status'
}: {
  verb: string
  since: number
  /** A key hint ("Esc to stop"), shown when the surface binds that key. */
  hint?: string
  /** A Stop button, for surfaces without a key to stop. */
  onStop?: () => void
  className?: string
  testId?: string
}): React.JSX.Element {
  return (
    <div data-testid={testId} className={cn('flex h-7 min-w-0 items-center gap-2 text-xs text-fg-muted', className)}>
      <LiveDot />
      <span role="status" className="min-w-0 truncate" title={verb}>
        {verb}
      </span>
      <span aria-hidden className="flex shrink-0 items-center gap-2 text-fg-subtle">
        <span>·</span>
        <Elapsed since={since} />
        {hint && (
          <>
            <span>·</span>
            <span>{hint}</span>
          </>
        )}
      </span>
      {onStop && (
        <button
          type="button"
          onClick={onStop}
          className="ml-auto h-6 shrink-0 rounded-md px-1.5 text-2xs font-medium text-fg-muted transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active"
        >
          Stop
        </button>
      )}
    </div>
  )
})

/** The quiet line under a finished answer. */
export function RunSummary({ text }: { text: string }): React.JSX.Element {
  return (
    <div data-testid="ai-run-summary" className="text-xs text-fg-subtle animate-fade-in">
      {text}
    </div>
  )
}
