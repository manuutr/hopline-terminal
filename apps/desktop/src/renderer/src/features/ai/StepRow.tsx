import type { StepStatus } from '@shared/types'
import { Check, ChevronRight, Circle, Pause, ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import { cn, RiskLabel, Tooltip } from '../../design'
import { LiveDot } from './LiveStatus'
import { fmtBytes, rowState, startsOpen, STEP_STATUS_LABEL, type RowState } from './status'

/** One device command, as the panel and the Fleet lanes both show it (LIVENESS-AI.md, feature 12). */
export interface StepView {
  command: string
  status: StepStatus
  cmdKind?: string
  reason?: string
  durationMs?: number
  bytes?: number
  preview?: string
  filter?: string
  filterNote?: string
  /** Fleet: this command contains text that appeared in another device's output. */
  copiedFrom?: string
}

const ICON: Record<RowState, React.JSX.Element> = {
  pending: <Circle aria-hidden className="size-3 text-fg-subtle" />,
  running: <LiveDot />,
  done: <Check aria-hidden className="size-3.5 text-ok" />,
  failed: <X aria-hidden className="size-3.5 text-warn" />,
  waiting: <Pause aria-hidden className="size-3 text-warn" />,
  blocked: <ShieldAlert aria-hidden className="size-3.5 text-danger" />
}

/** Status icon in a fixed 14 px cell; a new state fades in over --dur-fast. */
export function StepIcon({ state }: { state: RowState }): React.JSX.Element {
  return (
    <span className="grid size-3.5 shrink-0 place-items-center">
      <span key={state} className="grid place-items-center animate-fade-in">
        {ICON[state]}
      </span>
    </span>
  )
}

/**
 * A 28 px row: icon, the command in mono, the device, duration and bytes. Reads start collapsed
 * (a click shows the preview); blocked and refused steps start open with the guard's reason.
 * `as="li"` for Fleet's command lists.
 */
export function StepRow({ s, device, as: Tag = 'div', attrs }: { s: StepView; device?: string; as?: 'div' | 'li'; attrs?: Record<string, string> }): React.JSX.Element {
  const [open, setOpen] = useState(() => startsOpen(s.status))
  // A step that turns blocked or refused after it was shown opens with the guard's reason too.
  const [seen, setSeen] = useState(s.status)
  if (seen !== s.status) {
    setSeen(s.status)
    if (startsOpen(s.status)) setOpen(true)
  }
  const state = rowState(s.status)
  const failed = s.status !== 'ok' && s.status !== 'running'
  const expandable = !!s.preview || !!s.filterNote || (!!s.reason && failed)
  const tone = state === 'blocked' ? 'danger' : 'warn'
  return (
    <Tag {...attrs} className="-mx-1.5 list-none">
      <Tooltip label={s.reason ?? ''} disabled={!s.reason || failed}>
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-hover active:bg-active disabled:cursor-default disabled:hover:bg-transparent disabled:active:bg-transparent"
      >
        <StepIcon state={state} />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className={cn('truncate font-mono text-xs', s.filter && 'max-w-[70%] shrink-0', state === 'blocked' ? 'text-fg-subtle line-through' : 'text-fg')}>{s.command}</span>
          {s.filter && (
            <Tooltip label={s.filterNote ? `Filtered in Netaira: ${s.filterNote}` : 'Filtered in Netaira, not on the device'}>
              <span data-testid="step-filter" className="min-w-0 truncate text-2xs text-fg-subtle">
                · {s.filter}
              </span>
            </Tooltip>
          )}
          {device && <span className="min-w-0 shrink truncate text-2xs text-fg-subtle">{device}</span>}
        </span>
        {failed && <RiskLabel tone={tone}>{STEP_STATUS_LABEL[s.status]}</RiskLabel>}
        {s.cmdKind === 'config' && state !== 'blocked' && <RiskLabel tone="warn">config</RiskLabel>}
        {s.copiedFrom && (
          <Tooltip label={`This command contains text from ${s.copiedFrom}'s output`}>
            <span className="shrink-0 text-2xs text-warn">copied</span>
          </Tooltip>
        )}
        {s.durationMs !== undefined && <span className="shrink-0 text-2xs tabular-nums text-fg-subtle">{(s.durationMs / 1000).toFixed(1)}s</span>}
        {s.bytes !== undefined && s.bytes > 0 && <span className="shrink-0 text-2xs tabular-nums text-fg-subtle">{fmtBytes(s.bytes)}</span>}
        {expandable && <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-fg-subtle transition-transform duration-[var(--dur-chevron)]', open && 'rotate-90')} />}
      </button>
      </Tooltip>
      {open && expandable && (
        <div className="step-detail">
          <div className="mb-1 ml-[22px] mr-1.5 min-h-0 space-y-1 overflow-hidden">
            {s.reason && failed && <div className="text-xs text-fg-muted">{s.reason}</div>}
            {s.filterNote && <div className="text-2xs text-fg-subtle">Filtered in Netaira: {s.filterNote}</div>}
            {s.preview && (
              <pre tabIndex={0} aria-label="Preview" className="selectable max-h-64 overflow-auto rounded bg-term px-2.5 py-2 font-mono text-xs leading-[1.45] text-fg-muted">
                {s.preview}
              </pre>
            )}
          </div>
        </div>
      )}
    </Tag>
  )
}
