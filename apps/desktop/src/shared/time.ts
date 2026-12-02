/**
 * One time vocabulary for the whole app (the renderer imports it as lib/time). Every relative time
 * and duration Netaira shows goes through here, so "3m ago" and "1m 05s" read the same in the
 * switcher, the device panel, the activity list, the fleet view, the assistant and notifications.
 *
 * - `ago(at)`: how long ago something happened ("just now", "3m ago", "2h ago", "yesterday", "4d ago").
 * - `elapsed(ms)`: how long something took ("4.2s", "1m 05s", "1:02:03"). `whole` drops the tenths.
 * - `clock(ms)`: a running timer that ticks once a second ("0:07", "1:12", "1:02:03").
 */

const pad = (n: number): string => String(n).padStart(2, '0')

/** "just now", "3m ago", "2h ago", "yesterday", "4d ago". A time in the future reads "just now". */
export function ago(at: number, now: number = Date.now()): string {
  const sec = Math.floor((now - at) / 1000)
  if (sec < 60) return 'just now'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return d === 1 ? 'yesterday' : `${d}d ago`
}

/** A duration: "4.2s" under a minute ("4s" with `whole`), "1m 05s" under an hour, then "1:02:03". */
export function elapsed(ms: number, opts: { whole?: boolean } = {}): string {
  const t = Math.max(0, Number.isFinite(ms) ? ms : 0)
  if (t < 60_000) return opts.whole ? `${Math.floor(t / 1000)}s` : `${(Math.floor(t / 100) / 10).toFixed(1)}s`
  const sec = Math.floor(t / 1000)
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${pad(sec % 60)}s`
  return `${Math.floor(sec / 3600)}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`
}

/** A ticking timer: "0:07", "1:12", "1:02:03". */
export function clock(ms: number): string {
  const sec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  if (sec < 3600) return `${Math.floor(sec / 60)}:${pad(sec % 60)}`
  return `${Math.floor(sec / 3600)}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`
}
