import type { Terminal } from '@xterm/xterm'
import { bufferLines, findCited, MIN_CITE } from './cite-match'
import { terminals } from './terminals'
import { useUi } from '../store'

export { MIN_CITE }

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

// One snapshot per tab, reused until the terminal prints again: an answer can hold many spans. Not
// keyed on the buffer's length: once the scrollback is full, length and baseY stop changing while
// the rows still shift.
const cache = new Map<string, { term: Terminal; dirty: boolean; lines: { row: number; text: string }[] }>()

function snapshot(tabId: string, term: Terminal, fresh = false): { row: number; text: string }[] {
  let snap = cache.get(tabId)
  if (!snap || snap.term !== term) {
    const entry = { term, dirty: true, lines: [] as { row: number; text: string }[] }
    term.onWriteParsed(() => { entry.dirty = true })
    snap = entry
    cache.set(tabId, snap)
  }
  if (snap.dirty || fresh) {
    snap.lines = bufferLines(term)
    snap.dirty = false
  }
  return snap.lines
}

/** Where `text` is in the tab's terminal, or null (no terminal, too short, not there). */
export function citeRow(tabId: string | undefined, text: string, fresh = false, whole = false): number | null {
  if (!tabId || norm(text).length < MIN_CITE) return null
  const term = terminals.get(tabId)?.term
  if (!term) return null
  return findCited(snapshot(tabId, term, fresh), text, whole)
}

/**
 * The first of `tabIds` whose terminal holds `text`, or null. The workspace chat's answers cover
 * several devices: each quote links to the terminal it came from. The active tab is tried first,
 * so a line two devices both printed goes to the one in front.
 */
export function citeTab(tabIds: readonly string[], text: string, fresh = false, whole = false): string | null {
  if (norm(text).length < MIN_CITE) return null
  const active = useUi.getState().activeTabId
  const order = active && tabIds.includes(active) ? [active, ...tabIds.filter((t) => t !== active)] : tabIds
  return order.find((t) => citeRow(t, text, fresh, whole) !== null) ?? null
}

/** "Show in terminal" for the device chat; with several terminals, the tab's name too. */
export function citeLabel(citeIn: readonly string[], tabId: string): string {
  if (citeIn.length < 2) return 'Show in terminal'
  const title = useUi.getState().tabs.find((t) => t.tabId === tabId)?.title
  return title ? 'Show in ' + title : 'Show in terminal'
}

/**
 * Following a link that was a text selection is not a click: a drag across a quote to copy part of
 * it ends with a click event too.
 */
export const selecting = (): boolean => !(window.getSelection()?.isCollapsed ?? true)

/** Show the cited line: its tab comes forward, the row scrolls into view and is selected. */
export function revealCite(tabId: string, text: string, whole = false): boolean {
  // Read the buffer again at the click: rows may have moved since the answer was drawn.
  const first = citeRow(tabId, text, true, whole)
  const handle = terminals.get(tabId)
  if (first === null || !handle) return false
  const ui = useUi.getState()
  if (ui.activeTabId !== tabId) ui.activate(tabId)
  const { term } = handle
  let row = first
  const centre = (): void => term.scrollToLine(Math.max(0, row - Math.floor(term.rows / 2)))
  const shown = (): boolean => row >= term.buffer.active.viewportY && row < term.buffer.active.viewportY + term.rows
  // Find the line again once the tab is in front: a tab coming forward is fitted to its pane, and
  // the reflow can move every row (seen on Windows, where the row above was selected).
  const select = (): void => {
    const now = citeRow(tabId, text, true, whole)
    if (now !== null) row = now
    centre()
    term.selectLines(row, row)
  }
  requestAnimationFrame(() => {
    select()
    // A layout change right after (a panel settling) can reflow again or put the viewport back at
    // the bottom: select once more, from the buffer as it is then.
    setTimeout(() => { if (citeRow(tabId, text, true, whole) !== row || !shown()) select() }, 150)
  })
  return true
}
