/** Words for the status bar's Session item (G9): pure, so they are unit-tested. */

/** The CLI mode as a sentence-case label (the popover's Mode row and the item's tooltip). */
export const MODE_TEXT = { exec: 'User exec', priv: 'Privileged exec', config: 'Configuration' } as const

/** "under a minute", "7 min", "2 h 5 min": a duration people read, not a stopwatch. */
export function durationText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000)
  if (min < 1) return 'under a minute'
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`
}

/** What the trigger's tooltip says: "Privileged exec · 7 min · 1 ms". */
export function sessionSummary(mode: string | undefined, connectedFor: number | undefined, rtt: number | undefined): string {
  return [mode, connectedFor !== undefined ? durationText(connectedFor) : undefined, rtt !== undefined ? `${rtt} ms` : undefined].filter(Boolean).join(' · ')
}
