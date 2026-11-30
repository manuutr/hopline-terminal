/**
 * Numeric trends of a watched command (docs/design/LIVENESS-AI.md, feature 13). Pure and local:
 * each line of a read is matched across reads by its text with the numbers masked, and every number
 * that moved becomes a series. Counters, errors, drops and prefix counts are what usually moves.
 *
 * Only whole numeric tokens are masked ("1,234", "0,", "12.5%"); IPs, interface names, prefixes and
 * clocks keep their digits, so "10.0.0.2 4 65001 …" stays one row per neighbor.
 */

export interface TrendRow {
  /** Stable across reads: the masked line, its occurrence and the number's position in it. */
  key: string
  /** Short name: the interface or first token, then the words around the number or its column header. */
  label: string
  /** The line as last read (for a tooltip). */
  line: string
  value: number
  /** Against the previous read that had this number (0 when the change was earlier). */
  delta: number
  /** Up to the last 20 reads, oldest first; NaN where a read did not have the line. */
  series: number[]
  /** An error, drop or discard style counter that went up in the latest read. */
  warn: boolean
  /** Read index (in the window) of the last change. */
  changedAt: number
}

export const TREND_READS = 20
export const TREND_ROWS = 6
/** Lines looked at per read: big outputs are tables of routes, not counters. */
const MAX_LINES = 400

const NUM = /^[-+]?\d+(?:,\d{3})*(?:\.\d+)?%?[,;:]?$/
const ALPHA = /^[A-Za-z][\w/().+-]*$/
const TIME_UNIT = /^(?:weeks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|ms|msec|usec|[ywdhms])[,;.]?$/i
const IFACE = /^(?:[A-Z][A-Za-z-]*\d+(?:\/\d+)*(?:\.\d+)?|(?:xe|ge|et|ae|fxp|em|irb|lo|vlan|eth|po|mgmt|tunnel|port-channel)[-\d/.:]*\d)$/i
const BAD = /err|drop|discard|crc|fail|reset|flap|giant|runt|collision|overrun|underrun|ignored|abort|lost|timeout|denied|reject/i

interface Token {
  text: string
  start: number
  end: number
  clause: number
  num?: number
}

function tokenize(line: string): Token[] {
  const out: Token[] = []
  let clause = 0
  for (const m of line.matchAll(/\S+/g)) {
    const text = m[0]
    const t: Token = { text, start: m.index, end: m.index + text.length, clause }
    if (NUM.test(text)) t.num = Number(text.replace(/[,;:%+]/g, ''))
    out.push(t)
    if (/[,;]$/.test(text)) clause++
  }
  return out
}

const word = (t: Token | undefined): string => {
  const w = t && t.num === undefined ? t.text.replace(/[,;:.]+$/, '') : ''
  return ALPHA.test(w) ? w : ''
}

/** The header line above a table row: three or more tokens, all of them words. */
function headerAbove(lines: string[], i: number): Token[] | undefined {
  for (let j = i - 1; j >= Math.max(0, i - 40); j--) {
    const toks = tokenize(lines[j]!)
    if (toks.length >= 3 && toks.every((t) => t.num === undefined && /^[A-Za-z#*]/.test(t.text))) return toks
  }
  return undefined
}

function qualifier(toks: Token[], k: number, header: () => Token[] | undefined): string {
  const t = toks[k]!
  const before: string[] = []
  for (let j = k - 1; j >= 0 && before.length < 2; j--) {
    const w = toks[j]!
    if (w.clause !== t.clause || !word(w)) break
    before.unshift(word(w))
  }
  const after: string[] = []
  for (let j = k + 1; j < toks.length && after.length < 2; j++) {
    const w = toks[j]!
    if (w.clause !== t.clause || !word(w)) break
    after.push(word(w))
    if (/[,;]$/.test(w.text)) break
  }
  const around = [...before, ...after].join(' ')
  if (around) return around
  const h = header()
  if (h?.length) {
    // The header token whose span overlaps the number, else the nearest one.
    const over = h.find((c) => c.start < t.end && t.start < c.end)
    if (over) return over.text
    const mid = (t.start + t.end) / 2
    let best = h[0]!
    for (const c of h) if (Math.abs((c.start + c.end) / 2 - mid) < Math.abs((best.start + best.end) / 2 - mid)) best = c
    return best.text
  }
  return `#${toks.filter((x) => x.num !== undefined).indexOf(t) + 1}`
}

interface Point {
  label: string
  line: string
  value: number
}

/** Every number of one read, keyed by its masked line. */
export function readNumbers(output: string): Map<string, Point> {
  const lines = output.split('\n').slice(0, MAX_LINES)
  const out = new Map<string, Point>()
  const seen = new Map<string, number>()
  let section = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\s+$/, '')
    if (!line.trim()) continue
    const toks = tokenize(line)
    const first = toks[0]!
    // "GigabitEthernet1/0/1 is up, …" at the left edge starts a block of counters for that interface.
    if (first.start === 0 && IFACE.test(first.text.replace(/[,:]$/, ''))) section = first.text.replace(/[,:]$/, '')
    if (!toks.some((t) => t.num !== undefined)) continue
    const masked = toks.map((t) => (t.num !== undefined ? '#' : t.text)).join(' ')
    const n = (seen.get(masked) ?? 0) + 1
    seen.set(masked, n)
    const own = toks.find((t) => t.num === undefined && IFACE.test(t.text.replace(/[,:]$/, '')))?.text.replace(/[,:]$/, '')
    // The row's own name: an interface or a non-word first token (a neighbor address), else the block's interface.
    const lead = own ?? (first.num === undefined && !word(first) ? first.text.replace(/[,:]$/, '') : section)
    let hdr: Token[] | undefined | null = null
    const header = () => (hdr === null ? (hdr = headerAbove(lines, i)) : hdr)
    toks.forEach((t, k) => {
      if (t.num === undefined || !Number.isFinite(t.num)) return
      // Clock parts ("1 week, 2 days") are not counters.
      if (TIME_UNIT.test(toks[k + 1]?.text ?? '')) return
      const q = qualifier(toks, k, header)
      const label = [lead, q].filter(Boolean).join(' ') || first.text
      out.set(`${masked}\u0000${n}\u0000${k}`, { label, line: line.trim(), value: t.num })
    })
  }
  return out
}

/**
 * The rows to show for a watch: numbers that changed within the last 20 reads, the most recent change
 * first, then the biggest relative move. `outputs` are the successful reads, oldest first.
 */
export function trends(outputs: string[], limit = TREND_ROWS): TrendRow[] {
  const window = outputs.slice(-TREND_READS).map(readNumbers)
  if (window.length < 2) return []
  const last = window.length - 1
  const keys = new Set<string>()
  for (const m of window) for (const k of m.keys()) keys.add(k)
  const rows: TrendRow[] = []
  for (const key of keys) {
    const series = window.map((m) => m.get(key)?.value ?? NaN)
    let changedAt = -1
    let prev = NaN
    for (let i = 0; i < series.length; i++) {
      const v = series[i]!
      if (Number.isNaN(v)) continue
      if (!Number.isNaN(prev) && v !== prev) changedAt = i
      prev = v
    }
    const now = window[last]!.get(key)
    if (changedAt < 0 || !now) continue
    const before = series.slice(0, last).filter((v) => !Number.isNaN(v)).at(-1)
    const delta = before === undefined ? 0 : now.value - before
    rows.push({ key, label: now.label, line: now.line, value: now.value, delta, series, changedAt, warn: delta > 0 && BAD.test(`${now.label} ${now.line}`) })
  }
  const move = (r: TrendRow) => Math.abs(r.delta) / Math.max(1, Math.abs(r.value - r.delta))
  rows.sort((a, b) => b.changedAt - a.changedAt || Number(b.warn) - Number(a.warn) || move(b) - move(a) || a.key.localeCompare(b.key))
  return rows.slice(0, limit)
}

/** SVG polyline points for a sparkline of `w`×`h`; gaps are skipped, a flat series sits in the middle. */
export function sparkPoints(series: number[], w = 40, h = 12): string {
  const vals = series.filter((v) => !Number.isNaN(v))
  if (!vals.length) return ''
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const step = series.length > 1 ? w / (series.length - 1) : 0
  const pad = 1
  const pts: string[] = []
  series.forEach((v, i) => {
    if (Number.isNaN(v)) return
    const y = max === min ? h / 2 : pad + (1 - (v - min) / (max - min)) * (h - 2 * pad)
    pts.push(`${round(i * step)},${round(y)}`)
  })
  return pts.join(' ')
}

const round = (n: number) => Math.round(n * 10) / 10

/** "1,234" / "+12" / "−3" (a real minus sign). */
export const fmtValue = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 })
export const fmtDelta = (n: number): string => (n > 0 ? `+${fmtValue(n)}` : n < 0 ? `−${fmtValue(-n)}` : '±0')
