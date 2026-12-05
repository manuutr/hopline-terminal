import { useEffect, useRef } from 'react'
import { ChevronRight, Compass, X } from 'lucide-react'
import type { ChecklistItem } from '@shared/ux'
import { cn, Kbd, Tooltip, CheckMark, Toggle } from '../../design'
import { useShortcutMap } from '../../lib/actions'
import { Row } from '../settings/parts'
import { checklistProgress, useOnboarding } from './store'
import { startTour } from './tour'
import { MeetAiraCard } from './MeetAira'
import { useUi } from '../../store'

/** Progress as one pip per item; a pip fills as its item is done (colour fades, never loops). */
export function Pips({ done, total, className }: { done: number; total: number; className?: string }): React.JSX.Element {
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center gap-1', className)}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={cn('h-1.5 rounded-full transition-[width,background-color] duration-[var(--dur-base)] ease-[var(--ease-out-quint)]', i < done ? 'w-3 bg-accent' : 'w-1.5 bg-line-strong')} />
      ))}
    </span>
  )
}

/** Progress as a small ring (design C): the arc grows on the smooth spring as items are done. */
export function ProgressRing({ done, total, className }: { done: number; total: number; className?: string }): React.JSX.Element {
  const r = 6
  const c = 2 * Math.PI * r
  return (
    <svg aria-hidden data-progress-ring width="16" height="16" viewBox="0 0 16 16" className={cn('shrink-0 -rotate-90', className)}>
      <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-line-strong" />
      <circle
        cx="8" cy="8" r={r} fill="none" strokeWidth="2" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - done / Math.max(1, total))}
        className="stroke-accent transition-[stroke-dashoffset] duration-[var(--spring-smooth-duration)] ease-[var(--spring-smooth)] motion-reduce:transition-none"
      />
    </svg>
  )
}

const ITEMS: { id: ChecklistItem; label: string; how: (sc: (id: string) => string | undefined) => React.ReactNode }[] = [
  { id: 'connect', label: 'Connect to a device', how: () => 'Double-click a saved session to connect' },
  { id: 'palette', label: 'Try the command palette', how: (sc) => <Kbd keys={sc('palette.open') ?? 'Mod+K'} /> },
  { id: 'assistant', label: 'Ask Aira', how: (sc) => <>Type <span className="font-mono">@ai</span> at a prompt, or <Kbd keys={sc('ai.toggle') ?? 'Mod+I'} /></> },
  { id: 'multi', label: 'Run on many devices', how: () => 'Select sessions, then Run on many devices… from the palette' }
]

/**
 * "Getting started": four things worth knowing, at the foot of the session sidebar. One quiet line
 * until opened; ticks itself as the user does each thing; closes for good with ×, and comes back only
 * from the palette ("Show getting started") or Settings → Appearance. It never pops up by itself.
 */
export function Checklist(): React.JSX.Element | null {
  const { state, loaded, expanded, dismiss } = useOnboarding()
  const meetAira = useOnboarding((s) => s.meetAira)
  const aiOpen = useUi((s) => s.aiOpen)
  const meeting = meetAira && !aiOpen
  const sc = useShortcutMap()
  const { done, total } = checklistProgress(state)
  const previous = useRef(done)
  useEffect(() => {
    const completed = loaded && previous.current < total && done === total
    previous.current = done
    if (completed) {
      const timer = setTimeout(dismiss, 1200)
      return () => clearTimeout(timer)
    }
  }, [done, total, loaded, dismiss])
  if (!loaded || !state.stepsDone) return null
  // One onboarding card at a time (second pass): Meet Aira, the last first-run step, comes first;
  // Getting started follows once she is met. Two cards with two progress rows crowded the session
  // list out of a 700 px window and read as two different progress systems.
  if (state.checklistDismissed || meeting) return <MeetAiraCard />
  return (
    <>
    <section aria-label="Getting started" data-checklist className={cn('@container/checklist m-2 shrink-0 rounded-lg border border-line bg-raised p-1', done === total && 'animate-evidence-in')}>
      <div className="flex h-7 items-center gap-0.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => useOnboarding.setState({ expanded: !expanded })}
          className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-fg transition-colors duration-[var(--dur-fast)] hover:bg-hover active:bg-active"
        >
          {/* A ring, the label, the count (design C). Fits whole at the narrowest sidebar (180 px). */}
          <ProgressRing done={done} total={total} />
          <span className="truncate text-xs font-medium text-fg-muted @min-[200px]/checklist:text-sm">Getting started</span>
          <span aria-hidden className="shrink-0 text-xs tabular-nums text-fg-subtle">
            {done}/{total}
          </span>
          <span className="sr-only">{done} of {total}</span>
          <ChevronRight aria-hidden className={cn('ml-auto hidden size-4 shrink-0 text-fg-subtle @min-[200px]/checklist:block transition-transform duration-[var(--dur-chevron)] ease-[var(--ease-out-quint)]', expanded && '-rotate-90')} />
        </button>
        <Tooltip label="Close (reopen from the palette)" side="top">
          <button type="button" aria-label="Close getting started" onClick={dismiss} className="flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active">
            <X className="size-3.5" />
          </button>
        </Tooltip>
      </div>
      {expanded && (
        <ul className="mt-0.5 flex max-h-[40vh] animate-evidence-in flex-col overflow-y-auto pb-1">
          {ITEMS.map((it) => {
            const ok = !!state.done[it.id]
            return (
              <li key={it.id} data-item={it.id} data-done={ok || undefined} className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-1.5 px-1 py-1">
                <span className={cn('mt-0.5 flex size-3.5 items-center justify-center rounded-full border', ok ? 'border-transparent bg-accent text-accent-fg' : 'border-line-input')} aria-hidden>
                  {ok && <CheckMark />}
                </span>
                <div className="min-w-0">
                  <div className={cn('text-xs', ok ? 'text-fg-subtle' : 'text-fg')}>
                    {it.label}
                    <span className="sr-only">{ok ? ' (done)' : ''}</span>
                  </div>
                  {!ok && <div className="text-2xs text-fg-subtle">{it.how(sc)}</div>}
                </div>
              </li>
            )
          })}
          {/* The tour is part of the same flow; it is not counted. */}
          <li data-item="tour" className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-1.5 px-1 py-1">
            <Compass aria-hidden className="mt-0.5 size-3.5 text-fg-subtle" />
            <button type="button" data-tour-launch onClick={startTour} className="w-fit text-left text-xs text-fg hover:text-accent">
              Take the workspace tour
            </button>
          </li>
          {done === total && <li className="px-1 pt-1 text-2xs text-fg-subtle">Getting started complete.</li>}
        </ul>
      )}
    </section>
    </>
  )
}

/** Settings → Getting started: the sidebar checklist, on or off (a switch, as every on/off setting). */
export function GettingStartedRow(): React.JSX.Element {
  const { state } = useOnboarding()
  const shown = !state.checklistDismissed && state.stepsDone
  return (
    <Row k="gettingStarted" label="Sidebar checklist" hint="The getting started checklist at the foot of the session sidebar.">
      <Toggle label="Show the getting started checklist" checked={shown} onChange={(v) => (v ? useOnboarding.getState().reopen() : useOnboarding.getState().dismiss())} />
    </Row>
  )
}
