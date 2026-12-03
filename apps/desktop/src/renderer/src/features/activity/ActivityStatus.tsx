import { Network } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, cn, Kbd, Popover, PopoverContent, PopoverTrigger, Tooltip, useRovingList } from '../../design'
import { menuLabel } from '../../design/Menu'
import { activitySummary, type ActivityItem } from '../../lib/activity'
import { useShortcutMap } from '../../lib/actions'
import type { Glyph } from '../../lib/layout'
import { ago } from '../../lib/time'
import { StatusGlyph } from '../layout/StatusGlyph'
import { jumpTo } from './jump'
import { showOverview } from '../workspace/store'
import { clearAllFinished, openActivity, useActivity, useActivityList } from './store'

const GLYPH: Partial<Record<ActivityItem['kind'], Glyph>> = {
  approval: 'approval',
  confirm: 'approval',
  auth: 'auth',
  unknown: 'unknown',
  working: 'working',
  answer: 'answered',
  watch: 'watch',
  command: 'unread'
}

const GROUP_LABEL: Record<ActivityItem['group'], string> = { needs: 'Needs you', working: 'Working', finished: 'Finished' }

/** One row: where, what, when. A plain navigation target: no buttons inside, nothing to approve. */
function Row({ item, now, props }: { item: ActivityItem; now: number; props: ReturnType<ReturnType<typeof useRovingList>['optionProps']> }): React.JSX.Element {
  const glyph = GLYPH[item.kind]
  return (
    <div
      {...props}
      aria-selected={props.tabIndex === 0}
      data-activity={item.kind}
      data-activity-id={item.id}
      onClick={() => jumpTo(item)}
      className="flex h-8 cursor-default select-none items-center gap-2 rounded-md px-2 text-sm outline-none hover:bg-hover focus:bg-active aria-selected:focus:bg-active"
    >
      <span className="flex w-4 shrink-0 justify-center">
        {glyph ? <StatusGlyph glyph={glyph} tooltip={false} /> : <Network aria-hidden className="size-3.5 text-fg-subtle" />}
      </span>
      <span className="min-w-0 max-w-[45%] shrink truncate text-fg">{item.name}</span>
      <span className={cn('min-w-0 flex-1 truncate', item.group === 'needs' ? 'text-fg-muted' : 'text-fg-subtle')}>{item.verb}</span>
      <span className="shrink-0 pl-2 text-xs tabular-nums text-fg-subtle">{ago(item.at, Math.max(now, item.at))}</span>
    </div>
  )
}

/**
 * The status bar's activity item: "1 needs you · 2 working", hidden when nothing is pending. It
 * opens the list: Needs you, Working, Finished. Enter or a click goes to the tab and focuses the
 * card or panel; the list never decides anything itself.
 */
export function ActivityStatus({ className }: { className: string }): React.JSX.Element | null {
  const sc = useShortcutMap()
  const open = useActivity((s) => s.open)
  const list = useActivityList()
  const rows = [...list.needs, ...list.working, ...list.finished]
  const summary = activitySummary(list)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [open])
  const roving = useRovingList({ count: rows.length, onEnter: (i) => rows[i] && jumpTo(rows[i]) })
  if (!summary && !open) return null
  const groups = (['needs', 'working', 'finished'] as const).filter((g) => rows.some((r) => r.group === g))
  return (
    <Popover open={open} onOpenChange={(o) => openActivity(o)}>
      <Tooltip label={list.needs.length ? 'Waiting on you: open to see what, Enter jumps to it' : 'Background work: open to see it'} shortcut={sc('activity.open')} side="top" disabled={open}>
      <PopoverTrigger asChild>
        <button
          data-testid="activity-status"
          aria-label={summary ? `Activity: ${summary}` : 'Activity'}
          className={cn(className, list.needs.length ? 'rounded-full bg-accent-soft px-2 text-accent hover:bg-accent-soft hover:text-accent data-[state=open]:bg-accent-soft' : 'text-fg-muted data-[state=open]:bg-active')}
        >
          {list.needs.length > 0 && <span aria-hidden className="size-1.5 rounded-full bg-accent" />}
          <span className="tabular-nums">{summary || 'No activity'}</span>
        </button>
      </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        aria-label="Activity"
        data-testid="activity-list"
        className="w-[min(380px,92vw)] p-1"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          roving.setActive(0, true)
        }}
      >
        {rows.length === 0 ? (
          // One line, one action (empty states everywhere): where to look instead.
          <div data-empty-state="" className="flex items-center gap-2 px-2 py-1.5">
            <p className="flex-1 text-sm text-fg-muted">Nothing needs you.</p>
            <Button size="sm" onClick={() => (openActivity(false), showOverview())}>
              Session overview
            </Button>
          </div>
        ) : (
          <div {...roving.listProps} aria-label="Activity" className="flex max-h-[min(420px,60vh)] flex-col overflow-y-auto">
            {groups.map((g) => (
              <div key={g} role="group" aria-labelledby={`activity-${g}`} data-activity-group={g}>
                <div id={`activity-${g}`} className={menuLabel}>
                  {GROUP_LABEL[g]}
                </div>
                {rows.map((r, i) => (r.group === g ? <Row key={r.id} item={r} now={now} props={roving.optionProps(i)} /> : null))}
              </div>
            ))}
          </div>
        )}
        <div className="mt-1 flex h-7 items-center gap-2 border-t border-line px-2 pt-1 text-2xs text-fg-subtle">
          <span className="flex items-center gap-1">
            <Kbd keys={sc('activity.next') ?? 'Mod+Alt+N'} /> next that needs you
          </span>
          <span className="flex-1" />
          {list.finished.length > 0 && (
            <Button size="sm" variant="ghost" onClick={clearAllFinished}>
              Clear finished
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
