import { bufferLines, findCited, MIN_CITE } from './cite-match'
import { terminals } from './terminals'
import { useUi } from '../store'

export { MIN_CITE }

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

// One snapshot per tab, reused while the buffer has not grown: an answer can hold many spans.
const cache = new Map<string, { length: number; base: number; lines: { row: number; text: string }[] }>()

/** Where `text` is in the tab's terminal, or null (no terminal, too short, not there). */
export function citeRow(tabId: string | undefined, text: string): number | null {
  if (!tabId || norm(text).length < MIN_CITE) return null
  const term = terminals.get(tabId)?.term
  if (!term) return null
  const buf = term.buffer.active
  let snap = cache.get(tabId)
  if (!snap || snap.length !== buf.length || snap.base !== buf.baseY) {
    snap = { length: buf.length, base: buf.baseY, lines: bufferLines(term) }
    cache.set(tabId, snap)
  }
  return findCited(snap.lines, text)
}

/** Show the cited line: its tab comes forward, the row scrolls into view and is selected. */
export function revealCite(tabId: string, text: string): boolean {
  const row = citeRow(tabId, text)
  const handle = terminals.get(tabId)
  if (row === null || !handle) return false
  const ui = useUi.getState()
  if (ui.activeTabId !== tabId) ui.activate(tabId)
  requestAnimationFrame(() => {
    const { term } = handle
    term.scrollToLine(Math.max(0, row - Math.floor(term.rows / 2)))
    term.selectLines(row, row)
  })
  return true
}
