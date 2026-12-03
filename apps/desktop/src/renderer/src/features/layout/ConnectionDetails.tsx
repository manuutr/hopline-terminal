import { Info } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger, StatusDot, Tooltip } from '../../design'
import type { Tab } from '../../store'
import { elapsed, useSignals } from '../terminal/liveness'
import { RttSparkline } from '../liveness/Sparkline'
import { fmtWhen } from '../../lib/time'

function Details({ tab }: { tab: Tab }) {
  const vitals = useSignals((s) => s[tab.tabId]?.vitals)
  return <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
    <dt>State</dt><dd>{tab.state}</dd>
    {vitals?.steps.map((step, i) => <div key={step + i} className="contents"><dt>Step {i + 1}</dt><dd>{step}</dd></div>)}
    {vitals?.connectedAt && <><dt>Connected</dt><dd>{fmtWhen(vitals.connectedAt, { seconds: true })}</dd></>}
    {vitals?.sampledAt && <><dt>Device echo</dt><dd className="flex items-center gap-2 tabular-nums">{vitals.echoRtt} ms · {elapsed(Date.now() - vitals.sampledAt)} ago<RttSparkline id={tab.tabId} className="shrink-0" /></dd></>}
    <dt>Encoding</dt><dd>UTF-8</dd>
  </dl>
}
/**
 * The connection details popover: from the status bar (the dot and name) or, with `info`, the
 * pane's connection strip (an info button; its own name, so the two never share one).
 */
/**
 * `compact`: the trigger is the state dot alone (the status bar, where the pane's strip already
 * names the session: one home per fact); its accessible name still says which session.
 */
export function ConnectionDetails({ tab, name, info, compact }: { tab: Tab; name: string; info?: boolean; compact?: boolean }) {
  const label = (info ? 'Session details for ' : 'Connection details for ') + name
  const trigger = info ? (
    <PopoverTrigger
      className="flex size-5 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active data-[state=open]:bg-active data-[state=open]:text-fg"
      aria-label={label}
    >
      <Info aria-hidden className="size-3.5" />
    </PopoverTrigger>
  ) : (
    <PopoverTrigger
      className="-mx-1 inline-flex h-5 min-w-5 shrink-0 items-center justify-center gap-1.5 rounded-sm px-1 text-fg-muted transition-colors duration-[var(--dur-fast)] ease-[var(--ease-std)] hover:bg-hover hover:text-fg focus-visible:text-fg active:bg-active data-[state=open]:bg-active data-[state=open]:text-fg"
      aria-label={label}
    >
      <StatusDot state={tab.state} />{!compact && name}
    </PopoverTrigger>
  )
  return <Popover>
    {info ? <Tooltip label="Session details" side="bottom">{trigger}</Tooltip> : compact ? <Tooltip label={'Connection details · ' + name} side="top">{trigger}</Tooltip> : trigger}
    <PopoverContent side={info ? 'bottom' : 'top'} align={info ? 'end' : 'start'} sideOffset={8} aria-label={label}
      onCloseAutoFocus={(event) => {
        // A keyboard shortcut can open another dialog while this popover is unmounting.
        const active = document.activeElement
        if (active && active !== document.body && event.currentTarget instanceof HTMLElement && !event.currentTarget.contains(active)) {
          event.preventDefault()
        }
      }}
      className="max-w-sm text-fg-muted">
      <p className="mb-2 font-medium text-fg">{name}</p><Details tab={tab} />
    </PopoverContent>
  </Popover>
}
