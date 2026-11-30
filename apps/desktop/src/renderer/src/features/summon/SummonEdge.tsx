import { useAi } from '../ai/store'
import { useWorkspaceChat } from '../ai/workspace-chat'
import { useSummon } from './store'

export type EdgePhase = 'listening' | 'thinking' | 'answered'

/**
 * Edge presence (docs/design/SUMMON.md): a 1 px accent line on the pane's border while Ask Hopline
 * is up. Listening: a still ring at low opacity. Thinking: a short segment travels the perimeter
 * (CSS stroke-dashoffset, no JS frames). Answered: the ring completes and fades. No blur, no glow,
 * one colour; reduced motion keeps a still ring. It never takes a pointer event.
 */
export function SummonEdge({ paneId }: { paneId: string }): React.JSX.Element | null {
  const here = useSummon((s) => s.open && s.paneId === paneId)
  const collapsed = useSummon((s) => s.collapsed)
  const answered = useSummon((s) => s.answered)
  const tabId = useSummon((s) => s.tabId)
  const wsFrom = useSummon((s) => s.wsFrom)
  const running = useAi((s) => !!(tabId && s.byTab[tabId]?.runId))
  const wsPending = useWorkspaceChat((s) => !!s.pendingId)
  if (!here) return null
  const phase: EdgePhase | null = running || (wsFrom !== null && wsPending) ? 'thinking' : answered ? 'answered' : collapsed ? null : 'listening'
  if (!phase) return null
  return (
    <svg aria-hidden data-summon-edge={phase} className="summon-edge pointer-events-none absolute inset-0 z-10 size-full overflow-visible">
      <rect className="summon-edge-base" x="0.5" y="0.5" pathLength={100} />
      {phase === 'thinking' && (
        <>
          <rect className="summon-edge-tail" x="0.5" y="0.5" pathLength={100} />
          <rect className="summon-edge-head" x="0.5" y="0.5" pathLength={100} />
        </>
      )}
    </svg>
  )
}
