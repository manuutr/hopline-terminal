import { useUi } from '../../store'
import { useAi } from '../ai/store'
import { useWorkspaceChat } from '../ai/workspace-chat'
import { useSummon } from './store'

export type EdgePhase = 'listening' | 'thinking' | 'answered'

/**
 * Edge presence (docs/design/SUMMON.md), the Siri edge: a thin ring in the AI hues on the pane's
 * border with a soft glow falling inward, while Ask Hopline is up. Listening: a faint ring, the glow
 * breathing. Thinking: the colours flow around the edge (a compositor rotate, no JS frames).
 * Answered: one bright beat, then it fades. High contrast keeps one solid accent ring; reduced
 * motion keeps it still. Clipped to the pane, and it never takes a pointer event.
 */
export function SummonEdge({ paneId }: { paneId: string }): React.JSX.Element | null {
  const here = useSummon((s) => s.open && s.paneId === paneId)
  const collapsed = useSummon((s) => s.collapsed)
  const answered = useSummon((s) => s.answered)
  const tabId = useSummon((s) => s.tabId)
  const wsFrom = useSummon((s) => s.wsFrom)
  const running = useAi((s) => !!(tabId && s.byTab[tabId]?.runId))
  const wsPending = useWorkspaceChat((s) => !!s.pendingId)
  // No model connected: the bar only offers to connect one, and AI colour means AI is here.
  const configured = useUi((s) => !!s.settings?.aiConfigured)
  if (!here || !configured) return null
  const phase: EdgePhase | null = running || (wsFrom !== null && wsPending) ? 'thinking' : answered ? 'answered' : collapsed ? null : 'listening'
  if (!phase) return null
  return (
    <div aria-hidden data-summon-edge={phase} className="summon-edge pointer-events-none z-10">
      <div className="summon-edge-glow">
        <div className="summon-edge-band" />
      </div>
      <div className="summon-edge-rim" />
    </div>
  )
}
