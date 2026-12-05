import type { IDisposable, Terminal } from '@xterm/xterm'
import { terminals } from '../../lib/terminals'
import { useAi } from './store'
import { useWorkspaceChat } from './workspace-chat'
import { citedNames, citedRows } from './cited-names'

/**
 * The rows an answer is about (design C, docs/design/juice-2026-12-05): when Aira finishes a device
 * answer, the terminal rows that start with an address or interface she named get a quiet tint, so
 * the eye goes from her words to the evidence. Only rows already on screen or in recent scrollback
 * that begin with the name (the first column of `show ip bgp summary`, `show ip interface brief`
 * and the like), never a mention mid-line. The tint is a decoration over the canvas: nothing is
 * written into the buffer. It goes away when the user types in that terminal or the next answer
 * arrives.
 */

/** How far back to look: one run's output, never the whole scrollback. */
const LOOKBACK = 400

const marks = new Map<string, IDisposable[]>()

export function clearCited(tabId: string): void {
  for (const d of marks.get(tabId) ?? []) d.dispose()
  marks.delete(tabId)
}

export function markCited(tabId: string, term: Terminal, answer: string): number {
  clearCited(tabId)
  const buf = term.buffer.active
  if (buf.type !== 'normal' || !term.element?.isConnected) return 0
  const names = citedNames(answer)
  if (!names.length) return 0
  const end = buf.length
  const start = Math.max(0, end - LOOKBACK)
  const lines: string[] = []
  for (let y = start; y < end; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? '')
  const rows = citedRows(lines, names).map((y) => y + start)
  if (!rows.length) return 0
  const cursor = buf.baseY + buf.cursorY
  const held: IDisposable[] = []
  for (const y of rows) {
    const marker = term.registerMarker(y - cursor)
    if (!marker) continue
    const deco = term.registerDecoration({ marker, width: term.cols, layer: 'top' })
    if (!deco) { marker.dispose(); continue }
    deco.onRender((el) => {
      el.classList.add('cited-row')
      el.setAttribute('aria-hidden', 'true')
    })
    held.push(deco, marker)
  }
  // Typing in the terminal moves on: the tint has done its job.
  held.push(term.onData(() => clearCited(tabId)))
  marks.set(tabId, held)
  return rows.length
}

let started = false

/** Watch Aira's device threads and the workspace chat; each new answer marks its rows. Called once at startup. */
export function startCitedRows(): void {
  if (started) return
  started = true
  const seen = new Map<string, string>()
  useAi.subscribe((s) => {
    for (const [tabId, t] of Object.entries(s.byTab)) {
      const id = t.lastRun?.entryId
      if (!id || seen.get(tabId) === id) continue
      seen.set(tabId, id)
      const entries = t.entries
      let from = entries.length - 1
      while (from > 0 && entries[from]!.kind !== 'user') from--
      const answer = entries.slice(from).map((e) => (e.kind === 'assistant' ? e.text : '')).join('\n')
      const term = terminals.get(tabId)?.term
      if (term && answer.trim()) requestAnimationFrame(() => markCited(tabId, term, answer))
    }
  })
  // The workspace chat answers from every open terminal: each one marks the rows that are its own.
  let lastTurn: string | undefined
  useWorkspaceChat.subscribe((s) => {
    const turn = s.turns.at(-1)
    if (!turn?.reply?.text || turn.id === lastTurn) return
    lastTurn = turn.id
    const answer = turn.reply.text
    requestAnimationFrame(() => {
      for (const [tabId, handle] of terminals) markCited(tabId, handle.term, answer)
    })
  })
}
