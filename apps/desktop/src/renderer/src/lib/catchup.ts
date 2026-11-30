/**
 * Local counting for the catch-up row (docs/design/LIVENESS-AI.md §5): lines and syslog messages by
 * severity that a tab received while the engineer was away. Plain counters, updated per written
 * chunk without any store write, so a flood never re-renders anything.
 */
export const CATCH_UP_AWAY_MS = 2 * 60_000

/** Any Cisco-style syslog mnemonic, severity captured: `%LINK-3-UPDOWN`, `%BGP-5-ADJCHANGE`. */
export const SYSLOG = /%[A-Z][A-Z0-9_]*(?:-[A-Z][A-Z0-9_]*)?-([0-7])-[A-Z0-9_]+/g

export interface OutputCounters {
  lines: number
  /** Index = severity 0..7. */
  syslog: number[]
}

export const newCounters = (): OutputCounters => ({ lines: 0, syslog: [0, 0, 0, 0, 0, 0, 0, 0] })

export const copyCounters = (c: OutputCounters): OutputCounters => ({ lines: c.lines, syslog: [...c.syslog] })

/** Count one chunk of device output into `c` (O(n), no allocation for chunks without syslog). */
export function countChunk(c: OutputCounters, data: string): void {
  for (let i = data.indexOf('\n'); i >= 0; i = data.indexOf('\n', i + 1)) c.lines++
  if (data.indexOf('%') < 0) return
  SYSLOG.lastIndex = 0
  for (const m of data.matchAll(SYSLOG)) c.syslog[Number(m[1])]!++
}

export function diffCounters(now: OutputCounters, then: OutputCounters): OutputCounters {
  return { lines: now.lines - then.lines, syslog: now.syslog.map((n, i) => n - (then.syslog[i] ?? 0)) }
}

/** Whether a return after `awayMs` with `diff` new output earns a catch-up row. */
export function shouldCatchUp(awayMs: number, diff: OutputCounters): boolean {
  return awayMs >= CATCH_UP_AWAY_MS && diff.lines > 0
}

const hhmm = (at: number) => {
  const d = new Date(at)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

/** `Since 14:02 · 412 lines · 3 syslog (1 sev-3)`; severities 0 to 3 are named, the rest only counted. */
export function catchUpText(since: number, diff: OutputCounters): string {
  const parts = ['Since ' + hhmm(since), diff.lines.toLocaleString('en-US') + (diff.lines === 1 ? ' line' : ' lines')]
  const total = diff.syslog.reduce((a, b) => a + b, 0)
  if (total > 0) {
    const severe = diff.syslog.slice(0, 4).flatMap((n, sev) => (n > 0 ? [`${n} sev-${sev}`] : []))
    parts.push(`${total} syslog` + (severe.length ? ` (${severe.join(', ')})` : ''))
  }
  return parts.join(' · ')
}

/** Running time as a clock: `0:07`, `1:12`, `1:02:03`. */
export function formatClock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const s = String(sec % 60).padStart(2, '0')
  if (sec < 3600) return Math.floor(sec / 60) + ':' + s
  return Math.floor(sec / 3600) + ':' + String(Math.floor((sec % 3600) / 60)).padStart(2, '0') + ':' + s
}

/** Cap text for the model by keeping its tail (the newest output), with a note of what was cut. */
export function capTail(text: string, max: number): string {
  if (text.length <= max) return text
  return `[… first ${(text.length - max).toLocaleString('en-US')} characters of output omitted]\n` + text.slice(-max)
}
