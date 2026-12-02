import { useEffect, useState } from 'react'
import { Tooltip } from '../../design'
import { clock, elapsed } from '../../lib/time'
import { useAi } from '../ai/store'
import { DONE_HOLD_MS, TIMER_AFTER_MS, useLive } from './store'

/** `--dur-fast` in ms, so the JS removal matches the CSS fade (and still happens with motion off). */
function durFast(): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-fast'))
  return Number.isFinite(v) ? v : 120
}

/**
 * The connection strip's running-command timer (docs/design/LIVENESS-AI.md §1): `show tech · 0:07`
 * once a command has gone 2 s without a prompt, then `done 0:41` for 4 s, then a fade. `now` is the
 * strip's own 1 s clock. Not a live region: a ticking number would be announced every second.
 */
export function RunTimer({ tabId, now }: { tabId: string; now: number }): React.JSX.Element | null {
  const run = useLive((s) => s[tabId]?.run)
  const done = useLive((s) => s[tabId]?.done)
  const [phase, setPhase] = useState<'hold' | 'fade' | 'gone'>('gone')
  useEffect(() => {
    // Only a run that was on screen (2 s or more) says it is done.
    if (!done || done.ms < TIMER_AFTER_MS || Date.now() - done.finishedAt > DONE_HOLD_MS) return setPhase('gone')
    setPhase('hold')
    const fade = setTimeout(() => setPhase('fade'), DONE_HOLD_MS)
    const gone = setTimeout(() => setPhase('gone'), DONE_HOLD_MS + durFast())
    return () => {
      clearTimeout(fade)
      clearTimeout(gone)
    }
  }, [done])

  if (run) {
    const ms = now - run.startedAt
    if (ms < TIMER_AFTER_MS) return null
    return (
      <Tooltip label={'Running ' + run.command} side="bottom">
        <span data-run-timer="running" className="inline-flex min-w-0 items-center gap-1 tabular-nums text-fg-muted">
          <span className="min-w-0 max-w-[24ch] truncate font-mono">{run.command}</span>
          <span className="shrink-0">· {clock(ms)}</span>
        </span>
      </Tooltip>
    )
  }
  if (!done || phase === 'gone') return null
  return (
    <Tooltip label={done.command + ' finished in ' + elapsed(done.ms)} side="bottom">
      <span
        data-run-timer="done"
        className={'inline-flex shrink-0 items-center tabular-nums text-fg-subtle' + (phase === 'fade' ? ' run-timer-fade' : '')}
      >
        done {elapsed(done.ms)}
      </span>
    </Tooltip>
  )
}

/** The command the assistant is running in this tab now, if any (a primitive: no re-render per token). */
export function useAgentCommand(tabId: string): string | undefined {
  return useAi((s) => {
    const entries = s.byTab[tabId]?.entries
    if (!entries) return undefined
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!
      if (e.kind === 'step' && e.status === 'running') return e.command
    }
    return undefined
  })
}

/**
 * Assistant at the wheel (docs/design/LIVENESS-AI.md §6): what the assistant is running in this tab.
 * No "Esc to take over": Esc in the terminal goes to the device, it does not stop the run (Stop is in
 * the assistant panel).
 */
export function AgentAtWheel({ tabId }: { tabId: string }): React.JSX.Element {
  const command = useAgentCommand(tabId)
  return (
    <Tooltip label={command ? 'Assistant running ' + command : 'The assistant is driving this session'} side="bottom">
      <span data-agent-wheel="" className="inline-flex min-w-0 items-center gap-1">
        <span className="shrink-0 text-accent">{command ? 'Assistant running' : 'Assistant working'}</span>
        {command && <span className="min-w-0 max-w-[32ch] truncate font-mono text-fg-muted">{command}</span>}
      </span>
    </Tooltip>
  )
}
