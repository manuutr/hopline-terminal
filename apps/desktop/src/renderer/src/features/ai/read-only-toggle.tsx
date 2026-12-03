import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { Button, cn, Popover, PopoverAnchor, PopoverContent, Tooltip } from '../../design'
import { notifyError } from '../../lib/connect'
import { toast } from '../../lib/notify'
import { READ_ONLY_OFF, READ_ONLY_ON } from '../../lib/read-only'
import { useUi } from '../../store'
import { useLocks, useTrust } from '../trust/store'
import { headerPill } from './look'

/**
 * The read-only mode's one flow (UX audit F01), shared by the assistant header and the status bar.
 * Tightening (back to read-only) is one click and a toast. Loosening asks first, in a popover
 * anchored to the control that was clicked. `aiReadOnly` itself is unchanged: main still enforces
 * it, and a policy lock (`locks.readOnly`) still wins over every click.
 */
export const READ_ONLY_COPY = {
  label: 'Assistant can propose changes',
  title: 'Let the assistant propose changes?',
  body: 'Every change still waits for your approval and is logged with your name.',
  allow: 'Allow changes',
  keep: 'Keep read-only',
  tightened: 'Assistant is read-only. It can read and explain, not propose changes.'
} as const

/** The state word a control shows (never cut: a narrow control shows its icon instead). */
export const readOnlyStateText = (readOnly: boolean): string => (readOnly ? 'Read-only' : 'Changes allowed')

export interface ReadOnlyToggle {
  /** The saved mode (read-only until settings load). */
  readOnly: boolean
  /** Turned on by the team policy: no click changes it. */
  locked: boolean
  /** The "Let the assistant propose changes?" popover is open on this control. */
  confirming: boolean
  /** What a click does: tighten at once, or open the confirm. A no-op under the policy lock. */
  toggle: () => void
  /** The confirm's primary action: changes allowed (re-checks the lock). */
  allow: () => Promise<void>
  /** Close the confirm and stay read-only. */
  keep: () => void
  /** The tooltip for the control: the state and what it covers. */
  hint: string
}

async function save(readOnly: boolean): Promise<void> {
  const ui = useUi.getState()
  ui.setSettings(await window.netaira.settings.update({ aiReadOnly: readOnly }))
}

/**
 * Read-only mode as a switch with the shared confirm. One per control: render the control inside
 * `<ReadOnlyConfirm state={…}>` so the confirm anchors to it.
 *
 * ```tsx
 * const ro = useReadOnlyToggle()
 * <ReadOnlyConfirm state={ro}><button role="switch" aria-checked={!ro.readOnly} onClick={ro.toggle}>…</button></ReadOnlyConfirm>
 * ```
 */
export function useReadOnlyToggle(): ReadOnlyToggle {
  const readOnly = useUi((s) => s.settings?.aiReadOnly ?? true)
  const loaded = useUi((s) => !!s.settings)
  const locked = useLocks().readOnly
  const [confirming, setConfirming] = useState(false)
  const toggle = useCallback(() => {
    if (!loaded || locked) return
    if (readOnly) return setConfirming((c) => !c)
    setConfirming(false)
    // Explicit values only (never `!current`): a double click can't flip it back.
    void save(true).then(() => toast(READ_ONLY_COPY.tightened), (e) => notifyError('Read-only mode did not change', e))
  }, [loaded, locked, readOnly])
  const allow = useCallback(async () => {
    setConfirming(false)
    // The policy may have turned it on while the popover was open.
    if (useTrust.getState().policy.locks.readOnly) return
    await save(false).catch((e) => notifyError('Read-only mode did not change', e))
  }, [])
  const keep = useCallback(() => setConfirming(false), [])
  const hint = locked ? `${READ_ONLY_ON} Managed by policy: your administrator turned it on.` : readOnly ? READ_ONLY_ON : READ_ONLY_OFF
  return { readOnly, locked, confirming, toggle, allow, keep, hint }
}

/**
 * The anchored confirm around a read-only control (the child is the anchor, not a trigger: a click
 * that tightens must not open it). Focus starts on "Keep read-only".
 */
export function ReadOnlyConfirm({
  state,
  children,
  side = 'bottom',
  align = 'end'
}: {
  state: ReadOnlyToggle
  children: React.ReactNode
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
}): React.JSX.Element {
  const anchor = useRef<HTMLSpanElement>(null)
  const keepBtn = useRef<HTMLButtonElement>(null)
  return (
    <Popover open={state.confirming} onOpenChange={(o) => !o && state.keep()}>
      <PopoverAnchor asChild>
        <span ref={anchor} className="inline-flex min-w-0 shrink-0">
          {children}
        </span>
      </PopoverAnchor>
      <PopoverContent
        side={side}
        align={align}
        role="alertdialog"
        aria-labelledby="read-only-confirm-title"
        aria-describedby="read-only-confirm-body"
        data-testid="read-only-confirm"
        className="w-72 space-y-1.5"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          keepBtn.current?.focus()
        }}
        // A click on the control itself toggles it closed (not dismiss, then reopen).
        onInteractOutside={(e) => anchor.current?.contains(e.target as Node) && e.preventDefault()}
      >
        {/* TODO(batch1): text-base semibold is the dialog-title step until the type tokens land. */}
        <h2 id="read-only-confirm-title" className="text-sm font-semibold text-fg">
          {READ_ONLY_COPY.title}
        </h2>
        <p id="read-only-confirm-body" className="text-xs leading-relaxed text-fg-muted">
          {READ_ONLY_COPY.body}
        </p>
        <div className="flex justify-end gap-1.5 pt-1.5">
          <Button ref={keepBtn} size="sm" onClick={state.keep}>
            {READ_ONLY_COPY.keep}
          </Button>
          <Button size="sm" variant="primary" onClick={() => void state.allow()}>
            {READ_ONLY_COPY.allow}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The assistant header's control: a switch with a fixed name ("Assistant can propose changes"),
 * the state word beside a small track, and only the icon and track when the header is narrow
 * (the state stays in the tooltip, never cut). Lives in a `@container` header.
 */
export function ReadOnlySwitch({ className }: { className?: string }): React.JSX.Element {
  const ro = useReadOnlyToggle()
  const on = !ro.readOnly
  return (
    <ReadOnlyConfirm state={ro}>
      <Tooltip label={`${readOnlyStateText(ro.readOnly)}. ${ro.hint}`} disabled={ro.confirming}>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={READ_ONLY_COPY.label}
          aria-disabled={ro.locked || undefined}
          data-testid="ai-readonly"
          data-state-text={readOnlyStateText(ro.readOnly)}
          onClick={ro.toggle}
          className={cn(
            headerPill,
            'gap-1.5 data-[open=true]:bg-hover',
            ro.readOnly ? 'border-accent/35 text-accent' : 'border-warn/45 text-warn',
            ro.locked && 'cursor-not-allowed',
            className
          )}
          data-open={ro.confirming || undefined}
        >
          {ro.readOnly ? <ShieldCheck aria-hidden className="size-3" /> : <ShieldAlert aria-hidden className="size-3" />}
          <span aria-hidden className="hidden @[22rem]:inline">
            {readOnlyStateText(ro.readOnly)}
          </span>
          {/* The thumb glides on the switch spring (styles.css .switch-thumb). */}
          <span aria-hidden className={cn('relative h-2.5 w-4 shrink-0 rounded-full transition-colors duration-[var(--dur-fast)]', on ? 'bg-warn/70' : 'bg-accent/30')}>
            <span className={cn('switch-thumb absolute left-0 top-0.5 size-1.5 rounded-full bg-current', on ? 'translate-x-[9px]' : 'translate-x-0.5')} />
          </span>
        </button>
      </Tooltip>
    </ReadOnlyConfirm>
  )
}
