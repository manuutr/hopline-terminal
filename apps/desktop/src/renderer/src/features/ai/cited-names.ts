/** Which terminal rows an answer names (features/ai/cited-rows). Pure, so it is unit-tested. */

const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g
// Full interface names (Cisco, Arista, Juniper-style units); abbreviations are left alone on purpose.
const IFACE = /\b(?:(?:Ten|Twenty[Ff]ive|Forty|Hundred)?Gig(?:abit)?Ethernet|FastEthernet|Ethernet|Port-channel|Vlan|Loopback|Tunnel|Management|ge-|xe-|et-)[\d/.:]+\d\b/g
export const MAX_ROWS = 6

export function citedNames(answer: string): string[] {
  const names = new Set<string>()
  for (const m of answer.matchAll(IPV4)) names.add(m[0])
  for (const m of answer.matchAll(IFACE)) names.add(m[0])
  return [...names]
}

/** Absolute buffer rows (newest first) whose first word is one of `names`. */
export function citedRows(lines: readonly string[], names: readonly string[], max = MAX_ROWS): number[] {
  if (!names.length) return []
  const wanted = new Set(names)
  const rows: number[] = []
  for (let y = lines.length - 1; y >= 0 && rows.length < max; y--) {
    const first = lines[y]!.trimStart().split(/\s+/, 1)[0]
    if (first && wanted.has(first)) rows.push(y)
  }
  return rows
}
