import { cn, Tooltip } from '../../design'
import { useUi } from '../../store'
import { Aira } from './Aira'
import { airaActivityState, airaActivityText, type AiraActivity } from './aira-state'
import { useAiraActivity } from './useAiraState'

/**
 * The small Aira on a row (Open connections, Mod+P, the palette, the tree) while she acts on that
 * connection: her pose for the moment (thinking, working, waiting for you), the one wording as its
 * tooltip and name. Waiting for you keeps the "needs approval" hook and gets an accent ring that
 * nudges twice, like the hand it replaces; nothing loops but her own bob while she works.
 */
export function AiraMark({ activity, size = 16, className, tooltip = true }: { activity: AiraActivity; size?: number; className?: string; tooltip?: boolean }): React.JSX.Element {
  const readOnly = useUi((s) => s.settings?.aiReadOnly ?? true)
  const text = airaActivityText(activity)
  const waiting = activity.phase === 'waiting'
  const el = (
    <span
      role="img"
      aria-label={text}
      data-aira-on={activity.phase}
      data-glyph={waiting ? 'approval' : 'working'}
      className={cn('aira-mark relative flex h-4 min-w-4 shrink-0 items-center justify-center', className)}
    >
      <span key={activity.phase} className={cn('flex rounded-[22%]', waiting && 'aira-mark-wait animate-attention')}>
        <Aira state={airaActivityState(activity, readOnly)} size={size} avatar={activity.avatar} />
      </span>
    </span>
  )
  return tooltip ? <Tooltip label={text}>{el}</Tooltip> : el
}

/** The mark for any of these tabs, or nothing when Aira is not acting on them. */
export function AiraMarkFor({ tabIds, ...rest }: { tabIds: readonly string[]; size?: number; className?: string; tooltip?: boolean }): React.JSX.Element | null {
  const activity = useAiraActivity(tabIds)
  return activity ? <AiraMark activity={activity} {...rest} /> : null
}
