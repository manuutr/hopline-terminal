import { useEffect, useState } from 'react'
import { Roll } from '../../design/Roll'
import { cn, Tooltip } from '../../design'
import { cliModeLabel } from '../../lib/layout'
import type { Tab } from '../../store'
import { AlertJump, EchoLatency } from '../terminal/ConnectionStrip'
import { elapsed, useSignals } from '../terminal/liveness'
import { RttSparkline } from './Sparkline'
import { useLive } from './store'
import { fmtWhen } from '../../lib/time'

const MODE_TEXT = { exec: 'User EXEC', priv: 'Privileged EXEC', config: 'Configuration mode' } as const

/** `exec`, `priv` or `config` (config in the warn colour: a state, like the tab's CFG glyph). */
function CliMode({ tab }: { tab: Tab }): React.JSX.Element | null {
  const mode = useLive((s) => s[tab.tabId]?.mode)
  const label = cliModeLabel(mode, tab.configMode)
  if (!label || tab.state !== 'connected') return null
  return (
    <Tooltip label={'CLI mode: ' + MODE_TEXT[label]} side="top">
      <span data-cli-mode={label} aria-label={'CLI mode ' + MODE_TEXT[label]} className={cn('font-mono', label === 'config' && 'text-warn')}>{label}</span>
    </Tooltip>
  )
}

/** Uptime, ticking on its own: only this leaf re-renders each second. */
function Uptime({ id }: { id: string }): React.JSX.Element | null {
  const connectedAt = useSignals((s) => s[id]?.vitals?.connectedAt)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!connectedAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [connectedAt])
  if (!connectedAt) return null
  return (
    <Tooltip label={'Connected ' + fmtWhen(connectedAt, { seconds: true })} side="top">
      <span aria-label="Session uptime" className="tabular-nums max-[1100px]:hidden"><Roll value={elapsed(now - connectedAt)} off={now - connectedAt < 60_000} /></span>
    </Tooltip>
  )
}

/** The activity blip: replays on traffic (vitals are applied at most once per frame). */
function Activity({ id }: { id: string }): React.JSX.Element {
  const at = useSignals((s) => {
    const v = s[id]?.vitals
    return Math.max(v?.rxAt ?? 0, v?.txAt ?? 0)
  })
  return <span aria-hidden className="relative inline-flex h-3 w-0.5">{at > 0 && <span key={at} className="activity-blip" />}</span>
}

/**
 * The focused tab's vitals in the status bar (docs/design/LIVENESS-AI.md §4): CLI mode, uptime,
 * activity, the syslog alert jump, and the echo RTT with its sparkline. Leaf components with narrow
 * selectors, so the bar itself never re-renders for them.
 */
export function FocusedVitals({ tab }: { tab: Tab }): React.JSX.Element {
  return (
    <span data-focused-vitals="" className="flex shrink-0 items-center gap-2">
      <CliMode tab={tab} />
      <Uptime id={tab.tabId} />
      <span className="flex items-center gap-1">
        <Activity id={tab.tabId} />
        <AlertJump tab={tab} />
      </span>
      <span className="flex items-center gap-1.5">
        <RttSparkline id={tab.tabId} className="shrink-0 max-[1100px]:hidden" />
        <EchoLatency id={tab.tabId} />
      </span>
    </span>
  )
}
