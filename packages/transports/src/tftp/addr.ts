/**
 * Canonical IPv4 addresses for the TFTP allowlist gate (docs/design/TFTP.md § 5.3, review B6).
 * Addresses are compared as 32-bit numbers, never as strings: a source spelled `::ffff:10.0.0.1`,
 * `::FFFF:a00:1` or `10.0.0.1%eth0` is the same host as `10.0.0.1`. Pure (no Node APIs).
 */

/** Strict dotted quad (four decimal octets 0–255, no leading zeros) as an unsigned 32-bit number, or null. */
export function parseIpv4(s: string): number | null {
  const parts = s.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(p)) return null
    const v = Number(p)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n >>> 0
}

/** Eight 16-bit groups of an IPv6 literal (with an optional embedded IPv4 tail), or null. */
function ipv6Groups(raw: string): number[] | null {
  let h = raw
  if (!h.includes(':')) return null
  const lastColon = h.lastIndexOf(':')
  const last = h.slice(lastColon + 1)
  if (last.includes('.')) {
    const v4 = parseIpv4(last)
    if (v4 === null) return null
    h = `${h.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`
  }
  const halves = h.split('::')
  if (halves.length > 2) return null
  const group = (s: string): number[] | null => {
    if (!s) return []
    const out: number[] = []
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
      out.push(parseInt(g, 16))
    }
    return out
  }
  const a = group(halves[0]!)
  const b = halves.length === 2 ? group(halves[1]!) : []
  if (!a || !b) return null
  if (halves.length === 1) return a.length === 8 ? a : null
  if (a.length + b.length >= 8) return null
  return [...a, ...Array<number>(8 - a.length - b.length).fill(0), ...b]
}

/**
 * A datagram's source address as a 32-bit IPv4 number: dotted quad, or IPv4-mapped IPv6 in any
 * spelling, with any `%scope` removed. Anything else (a real IPv6 address, garbage) is null, which
 * the gate treats as "not allowed".
 */
export function canonicalIpv4(source: string): number | null {
  let h = source.trim()
  const pct = h.indexOf('%')
  if (pct >= 0) h = h.slice(0, pct)
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
  const v4 = parseIpv4(h)
  if (v4 !== null) return v4
  const g = ipv6Groups(h)
  if (!g) return null
  if (!g.slice(0, 5).every((x) => x === 0) || g[5] !== 0xffff) return null
  return ((g[6]! << 16) | g[7]!) >>> 0
}

/** A 32-bit IPv4 number back to dotted form. */
export function formatIpv4(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}
