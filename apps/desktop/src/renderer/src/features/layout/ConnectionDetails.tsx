import { Popover, PopoverContent, PopoverTrigger, StatusDot } from '../../design'
import type { Tab } from '../../store'
import { elapsed, useSignals } from '../terminal/liveness'
import { RttSparkline } from '../liveness/Sparkline'

function Details({ tab }: { tab: Tab }) {
  const vitals = useSignals((s) => s[tab.tabId]?.vitals)
  return <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
    <dt>State</dt><dd>{tab.state}</dd>
    {vitals?.steps.map((step, i) => <div key={step + i} className="contents"><dt>Step {i + 1}</dt><dd>{step}</dd></div>)}
    {vitals?.connectedAt && <><dt>Connected</dt><dd>{new Date(vitals.connectedAt).toLocaleTimeString()}</dd></>}
    {vitals?.sampledAt && <><dt>Device echo</dt><dd className="flex items-center gap-2 tabular-nums">{vitals.echoRtt} ms · {elapsed(Date.now() - vitals.sampledAt)} ago<RttSparkline id={tab.tabId} className="shrink-0" /></dd></>}
    <dt>Encoding</dt><dd>UTF-8</dd>
  </dl>
}
export function ConnectionDetails({ tab, name }: { tab: Tab; name: string }) {
  return <Popover>
    <PopoverTrigger
      className="-mx-1 inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1 text-fg-muted transition-colors duration-[var(--dur-fast)] ease-[var(--ease-std)] hover:bg-hover hover:text-fg focus-visible:text-fg active:bg-active data-[state=open]:bg-active data-[state=open]:text-fg"
      aria-label={'Connection details for ' + name}
    >
      <StatusDot state={tab.state} />{name}
    </PopoverTrigger>
    <PopoverContent side="top" align="start" sideOffset={8} aria-label={'Connection details for ' + name}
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
