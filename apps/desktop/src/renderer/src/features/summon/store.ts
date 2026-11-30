import { create } from 'zustand'
import { terminals } from '../../lib/terminals'
import { visibleSelection } from '../../lib/selection-lines'
import { activeTab, activeWorkspace, useUi } from '../../store'
import { askable } from '../blocks/controller'
import { DEVICE_ERROR } from '../blocks/useBlockError'
import { useAi } from '../ai/store'
import { useWorkspaceChat } from '../ai/workspace-chat'
import type { ChipId } from './chips'

/**
 * The summon bar (docs/design/SUMMON.md): "Ask Hopline" over the focused pane. It asks through the
 * same `ask` as the panel, on the same per-tab thread; this store only holds where the bar is, what
 * context it attaches, and which part of the thread its card shows.
 */

/** What the bar attaches, taken when it opened (focus moves to the bar, the terminal keeps its selection). */
export interface SummonContext {
  /** The selection, scrubbed like every inline ask (`askable`). */
  selection: string
  selectionLines: number
  /** The last block with a command: its prompt, command and output, scrubbed (`askText`). */
  last?: { command: string; error: boolean; text: string }
}

interface SummonState {
  open: boolean
  /** A run still going when the user clicked away: the bar shrinks to its status line. */
  collapsed: boolean
  /** Bound when the bar opens: it never follows focus to another tab. */
  tabId: string | null
  paneId: string | null
  /** The thread entry index this summon's exchange starts at (null until the first ask). */
  from: number | null
  /** The workspace-chat turn index this summon's exchange starts at (no tab, or the device chip removed). */
  wsFrom: number | null
  /** When the current workspace question was sent (its status line timer). */
  wsAt: number
  removed: ChipId[]
  draft: string
  ctx: SummonContext
  /** The last run ended while the bar was up: the edge ring completes and fades. */
  answered: boolean
}

const EMPTY: SummonContext = { selection: '', selectionLines: 0 }

export const useSummon = create<SummonState>(() => ({
  open: false,
  collapsed: false,
  tabId: null,
  paneId: null,
  from: null,
  wsFrom: null,
  wsAt: 0,
  removed: [],
  draft: '',
  ctx: EMPTY,
  answered: false
}))

/** Lines of the last block scanned for a device error (blocks are small; a huge one is not read whole). */
const ERROR_SCAN_LINES = 400

/** The last block with a command, scrubbed for the model, and whether the device rejected it. */
function lastOf(tabId: string | null): SummonContext['last'] {
  const ctl = tabId ? terminals.get(tabId)?.blocks : undefined
  const b = ctl ? [...ctl.blocks].reverse().find((x) => !x.start.isDisposed && x.command.trim()) : undefined
  if (!ctl || !b) return undefined
  const out = ctl.output(b)
  const error = out.split('\n').slice(0, ERROR_SCAN_LINES).some((l) => DEVICE_ERROR.test(l))
  return { command: b.command.trim(), error, text: ctl.askText(b) }
}

function snapshot(tabId: string | null): SummonContext {
  const h = tabId ? terminals.get(tabId) : undefined
  if (!h) return EMPTY
  const raw = h.term.hasSelection() ? visibleSelection(h.term) : ''
  const selection = raw.trim() ? askable(raw) : ''
  const selectionLines = selection ? raw.replace(/\n+$/, '').split('\n').length : 0
  const last = lastOf(tabId)
  return { selection, selectionLines, ...(last ? { last } : {}) }
}

/**
 * A block that closes while the bar is up (the bar opened right after the output, before the next
 * prompt closed the block): the "Last:" chip catches up, until the first question is sent.
 */
export function refreshLast(): void {
  const s = useSummon.getState()
  if (!s.open || s.from !== null || s.wsFrom !== null) return
  const last = lastOf(s.tabId)
  if (last && last.text !== s.ctx.last?.text) useSummon.setState({ ctx: { ...s.ctx, last } })
}

/** Open the bar over the focused pane (or bring a collapsed one back). */
export function openSummon(): void {
  const s = useSummon.getState()
  if (s.open && s.collapsed) return void useSummon.setState({ collapsed: false })
  if (s.open) return
  const ui = useUi.getState()
  const tab = activeTab(ui)
  const ws = activeWorkspace(ui)
  const tabId = tab?.tabId ?? null
  const thread = tabId ? useAi.getState().byTab[tabId] : undefined
  // The assistant is already working on this tab (from the panel, a chip): the card shows that run.
  const from = thread?.runId ? (thread.run?.from ?? thread.entries.length) : null
  useSummon.setState({
    open: true,
    collapsed: false,
    tabId,
    paneId: ws?.focusedPaneId ?? null,
    from,
    wsFrom: null,
    removed: [],
    draft: s.tabId === tabId ? s.draft : '',
    ctx: snapshot(tabId),
    answered: false
  })
}

/** Close the bar. `refocus`: give the keyboard back to the terminal (Esc, not a click elsewhere). */
export function closeSummon(refocus = false): void {
  const { tabId, open } = useSummon.getState()
  if (!open) return
  useSummon.setState({ open: false, collapsed: false, from: null, wsFrom: null, answered: false, ctx: EMPTY })
  if (refocus && tabId) terminals.get(tabId)?.focus()
}

/** The shortcut: open, bring back a collapsed bar, or close an open one. */
export function toggleSummon(): void {
  const s = useSummon.getState()
  if (s.open && !s.collapsed) closeSummon(true)
  else openSummon()
}

/** Where the card's exchange starts: set on the first ask, kept for follow-ups. */
export function markAsked(kind: 'device' | 'workspace'): void {
  const s = useSummon.getState()
  if (kind === 'device') {
    const entries = s.tabId ? (useAi.getState().byTab[s.tabId]?.entries.length ?? 0) : 0
    useSummon.setState({ from: s.from ?? entries, answered: false })
  } else {
    useSummon.setState({ wsFrom: s.wsFrom ?? useWorkspaceChat.getState().turns.length, wsAt: Date.now(), answered: false })
  }
}
