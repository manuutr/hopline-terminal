import type { ModeId } from '@hopline/cli-model'
import { classify, isPlatform, type Platform } from '@hopline/guard'

/**
 * Pre-flight for a paste: what each pasted line would be, by the same classifier that gates the
 * assistant and automation, walking the CLI modes the lines enter (configure terminal, interface …,
 * exit, end). It informs, it never blocks: what the user pastes is theirs to send. Pure; runs in
 * the renderer on text the user already holds.
 */

export type PreflightKind = 'read' | 'config' | 'disruptive' | 'blocked' | 'comment'

export interface PreflightLine {
  text: string
  kind: PreflightKind
  reason: string
}

export interface Preflight {
  /** The platform is modelled: the lines were classified. */
  supported: boolean
  /** The prompt's mode was known; otherwise the walk started at exec. */
  modeKnown: boolean
  lines: PreflightLine[]
  counts: Record<PreflightKind, number>
  /** The riskiest line, or null when nothing was classified. */
  worst: Exclude<PreflightKind, 'comment'> | null
}

const ORDER: Exclude<PreflightKind, 'comment'>[] = ['read', 'config', 'disruptive', 'blocked']
const COMMENT = /^\s*(!|#)/
/** "@ai …" lines go to the assistant (TerminalView), never to the device. */
const AI = /^\s*@ai\b/i

export function preflight(platform: string, lines: readonly string[], start: ModeId | null): Preflight {
  const counts: Record<PreflightKind, number> = { read: 0, config: 0, disruptive: 0, blocked: 0, comment: 0 }
  if (!isPlatform(platform)) return { supported: false, modeKnown: !!start, lines: lines.map((text) => ({ text, kind: 'config', reason: '' })), counts, worst: null }
  let mode: ModeId = start ?? 'exec'
  const out: PreflightLine[] = []
  let worst: Preflight['worst'] = null
  for (const text of lines) {
    if (!text.trim() || COMMENT.test(text) || AI.test(text)) {
      out.push({ text, kind: 'comment', reason: AI.test(text) ? 'goes to the assistant, not the device' : '' })
      counts.comment++
      continue
    }
    const c = classify(text, platform as Platform, { mode })
    out.push({ text, kind: c.kind, reason: c.reason })
    counts[c.kind]++
    if (!worst || ORDER.indexOf(c.kind) > ORDER.indexOf(worst)) worst = c.kind
    // The mode the next line is typed in.
    if (c.leavesConfig) {
      const word = (c.expanded || text).trim().toLowerCase()
      mode = /^end\b/.test(word) || mode === 'config' ? 'exec' : 'config'
    } else if (c.nextMode) mode = c.nextMode
  }
  return { supported: true, modeKnown: !!start, lines: out, counts, worst }
}

/** "3 configuration lines, 1 disruptive", for the dialog title area. */
export function preflightSummary(p: Preflight): string {
  if (!p.supported) return 'The platform is not set, so Hopline Terminal cannot tell what these lines do.'
  const parts: string[] = []
  const n = (k: PreflightKind, one: string, many: string) => p.counts[k] && parts.push(`${p.counts[k]} ${p.counts[k] === 1 ? one : many}`)
  n('blocked', 'line Hopline Terminal would never send for you', 'lines Hopline Terminal would never send for you')
  n('disruptive', 'disruptive line', 'disruptive lines')
  n('config', 'configuration line', 'configuration lines')
  n('read', 'read-only line', 'read-only lines')
  return parts.join(', ') + '.'
}
