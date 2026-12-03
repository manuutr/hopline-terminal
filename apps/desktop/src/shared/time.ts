/**
 * One time vocabulary for the whole app (the renderer imports it as lib/time). Every relative time
 * and duration Netaira shows goes through here, so "3m ago" and "1m 05s" read the same in the
 * switcher, the device panel, the activity list, the fleet view, the assistant and notifications.
 *
 * - `ago(at)`: how long ago something happened ("just now", "3m ago", "2h ago", "yesterday", "4d ago").
 * - `elapsed(ms)`: how long something took ("4.2s", "1m 05s", "1:02:03"). `whole` drops the tenths.
 * - `clock(ms)`: a running timer that ticks once a second ("0:07", "1:12", "1:02:03").
 * - `fmtTime(at)`: a time of day, 24-hour, in the locale's own separators ("14:05", "14:05:09").
 * - `fmtWhen(at)`: a moment, with relative day words near today ("today 14:05", "yesterday 09:12",
 *   "Mon 1 Dec 02:30", "3 Nov 14:05", "3 Nov 2025 14:05").
 *
 * Clock times are always 24-hour, whatever the locale: they sit next to device output, syslog and
 * NTP time, which are 24-hour, and a "10:35 PM" beside "22:35:02 UTC" reads as two different times.
 * Day and month names follow the locale.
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

const DAY = 86_400_000

/** A time of day: "14:05", or "14:05:09" with `seconds`. 24-hour in every locale. */
export function fmtTime(ts: number, seconds = false): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23' })
}

/**
 * A moment: "today 14:05", "yesterday 09:12", "tomorrow 02:30", "Mon 1 Dec 02:30" (the coming week),
 * "3 Nov 14:05", "3 Nov 2025 14:05" (another year). `cap` capitalizes the relative word when the text
 * starts a label ("Today 14:05"); `seconds` adds seconds to the time.
 */
export function fmtWhen(ts: number, opts: { now?: number; seconds?: boolean; cap?: boolean } = {}): string {
  const now = opts.now ?? Date.now()
  const d = new Date(ts)
  const time = fmtTime(ts, opts.seconds)
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const start = day.getTime()
  const rel = (w: string) => `${opts.cap ? w[0]!.toUpperCase() + w.slice(1) : w} ${time}`
  if (ts >= start + 2 * DAY && ts < start + 7 * DAY) return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
  if (ts >= start + DAY && ts < start + 2 * DAY) return rel('tomorrow')
  if (ts >= start && ts < start + DAY) return rel('today')
  if (ts >= start - DAY && ts < start) return rel('yesterday')
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== day.getFullYear() ? { year: 'numeric' } : {}) })} ${time}`
}
