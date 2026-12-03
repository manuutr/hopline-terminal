import { cn } from './cn'

/*
 * The font policy (VISUAL-DIRECTION.md, "Type"): the UI speaks in the system UI face; monospace is
 * for what the engineer would type or read off a device. Pick by what the text *is*, not by how
 * technical it looks:
 *
 *   dataText   commands, config lines, hostnames, IPs, ports, interface names, file paths, keys,
 *              fingerprints, anything inside the terminal or a code block. These keep mono because
 *              their characters matter one by one (0/O, l/1, column alignment with device output).
 *   uiNum      numbers in the UI that change in place or line up in a column (RTT, uptime, counts,
 *              durations, token totals): the UI face with tabular figures, so they don't jitter.
 *   labels     platform chips, protocol pills, modes (exec, config), "local" / "cloud", status words:
 *              plain UI text (the default; no class needed). Uppercase short codes stay sans too.
 *
 * test/typography.test.ts guards the common slips (a platform code or protocol pill in mono).
 */

/** Text the engineer types or reads off a device: commands, config, hostnames, addresses, paths. */
export const dataText = 'font-mono'

/** A UI number that ticks or aligns: the UI face with tabular figures. */
export const uiNum = 'font-sans tabular-nums'

/**
 * The one platform chip (G15): neutral for every platform, so "EOS" and "FOS" no longer borrow the
 * accent and warning colours. Colour on a chip means state, and a platform is not a state.
 */
export function PlatformChip({ children, className }: { children: React.ReactNode; className?: string }): React.JSX.Element {
  return <span className={cn('platform-chip', className)}>{children}</span>
}
