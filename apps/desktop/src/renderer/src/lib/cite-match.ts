import type { Terminal } from '@xterm/xterm'

/**
 * Citations: an answer's inline `code` that is a line of this session's output (or a command it
 * ran) links back to the terminal, so a finding can be checked against the device's own words.
 * Matching ignores runs of spaces (models re-space table columns) and case, and needs at least
 * MIN_CITE characters so `up` or `Gi0/1` alone never link.
 */
export const MIN_CITE = 8
/**
 * A line of a code block must start a terminal line (after a prompt, for a command) and be at least
 * this long: blocks also hold proposed config, where ` shutdown` alone would link to some other
 * interface's line.
 */
export const MIN_CITE_LINE = 12
const PROMPT = /^\S+[#>$] ?/
/** How far back to look: a citation is about the investigation, not last week's scrollback. */
const SCAN_ROWS = 5000

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** Rows of a buffer, newest last, as plain text; wrapped rows are joined to their line. */
export function bufferLines(term: Pick<Terminal, 'buffer'>, rows = SCAN_ROWS): { row: number; text: string }[] {
  const buf = term.buffer.active
  const out: { row: number; text: string }[] = []
  const start = Math.max(0, buf.length - rows)
  for (let y = start; y < buf.length; y++) {
    const line = buf.getLine(y)
    if (!line) continue
    const text = line.translateToString(true)
    const last = out.at(-1)
    if (line.isWrapped && last) last.text += text
    else out.push({ row: y, text })
  }
  return out
}

/**
 * The newest row whose line contains `needle` (spacing and case aside), or null. `whole`: a line of
 * a code block, which must start the row (or follow its prompt) and be MIN_CITE_LINE long.
 */
export function findCited(lines: readonly { row: number; text: string }[], needle: string, whole = false): number | null {
  const want = norm(needle)
  if (want.length < (whole ? MIN_CITE_LINE : MIN_CITE)) return null
  // A snapshot is searched once per quote, and the workspace chat searches every open terminal:
  // normalize its lines once.
  let normed = normCache.get(lines)
  if (!normed) normCache.set(lines, (normed = lines.map((l) => norm(l.text))))
  const hit = whole ? (l: string) => l.startsWith(want) || l.replace(PROMPT, '').startsWith(want) : (l: string) => l.includes(want)
  for (let i = lines.length - 1; i >= 0; i--) if (hit(normed[i]!)) return lines[i]!.row
  return null
}
const normCache = new WeakMap<readonly unknown[], string[]>()
