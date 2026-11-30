/**
 * The context chips above the summon input (docs/design/SUMMON.md). Pure: no store, no DOM, so the
 * derivation is unit-tested directly. The component reads the stores and passes a snapshot taken
 * when the bar opened.
 */

export type ChipId = 'device' | 'selection' | 'last' | 'readonly' | 'platform'

export interface Chip {
  id: ChipId
  label: string
  /** Context chips (device, selection, last command) can be removed; state chips cannot. */
  removable: boolean
  tone: 'neutral' | 'warn'
  /** The full text when the label is cut. */
  title?: string
}

export interface ChipInput {
  /** The focused tab's device, when there is a connected tab. */
  device?: {
    name: string
    /** The CLI mode the status bar shows. */
    mode?: 'exec' | 'priv' | 'config'
    /** Platform label ("Cisco IOS / IOS-XE"), when known. */
    platform?: string
    /** `unknown`: connected and not identified, so the guard refuses every AI command. */
    platformUnknown?: boolean
  }
  /** Lines in the terminal selection (0: none). */
  selectionLines: number
  /** The last command block that had a command. */
  last?: { command: string; error: boolean }
  readOnly: boolean
  /** Chips the user removed (× or Backspace on an empty input). */
  removed: readonly ChipId[]
}

/** Longest command shown in the "Last:" chip before it is cut with an ellipsis. */
export const LAST_MAX = 40

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)

export function deriveChips(i: ChipInput): Chip[] {
  const out: Chip[] = []
  const gone = new Set(i.removed)
  const d = i.device
  if (d && !gone.has('device')) {
    const label = [d.name, d.mode, d.platform].filter(Boolean).join(' · ')
    out.push({ id: 'device', label, removable: true, tone: 'neutral', title: label })
  }
  if (d && i.selectionLines > 0 && !gone.has('selection'))
    out.push({ id: 'selection', label: `${i.selectionLines} line${i.selectionLines === 1 ? '' : 's'} selected`, removable: true, tone: 'neutral' })
  const cmd = i.last?.command.trim()
  if (d && cmd && !gone.has('last')) {
    const full = `Last: ${cmd}${i.last!.error ? ' (error)' : ''}`
    out.push({ id: 'last', label: `Last: ${cut(cmd, LAST_MAX)}${i.last!.error ? ' (error)' : ''}`, removable: true, tone: 'neutral', title: full })
  }
  // What the answer can and can't do: quiet, and never removable.
  if (i.readOnly) out.push({ id: 'readonly', label: 'Read-only', removable: false, tone: 'neutral', title: 'Read-only mode is on: the assistant can read, not change' })
  if (d?.platformUnknown && !gone.has('device'))
    out.push({ id: 'platform', label: 'Platform unknown — AI commands blocked', removable: false, tone: 'warn' })
  return out
}

/** Backspace on an empty input: the last removable chip goes. Returns the new removed list (unchanged when there is none). */
export function removeLastChip(chips: readonly Chip[], removed: readonly ChipId[]): ChipId[] {
  const last = chips.findLast((c) => c.removable)
  return last ? [...removed, last.id] : [...removed]
}
