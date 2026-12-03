/**
 * G3: before and after for a proposal card. "Before" is the stanza main read from the device;
 * "after" is a prediction: the ticked lines typed under that stanza's head, applied the way IOS-style
 * configs apply them. It is labelled as predicted on the card; the ticked lines stay the thing you
 * approve. Pure, so the mapping is unit-tested.
 */

/** Commands that hold one value per interface: a new one replaces the old line ("description", "ip address"). */
const SINGLE = [
  'description',
  'ip address',
  'switchport mode',
  'switchport access vlan',
  'switchport trunk native vlan',
  'switchport voice vlan',
  'speed',
  'duplex',
  'mtu',
  'bandwidth',
  'encapsulation',
  'load-interval',
  'channel-group',
  'vrf forwarding',
  'ip vrf forwarding',
  'vrf member',
  'service-policy input',
  'service-policy output',
  'ip helper-address'
]

const norm = (l: string) => l.trim().replace(/\s+/g, ' ')
const lower = (l: string) => norm(l).toLowerCase()

/** The single-value key a line sets ("description"), or null. Longest key first ("ip vrf forwarding" before "ip address"). */
function keyOf(line: string): string | null {
  const l = lower(line)
  let best: string | null = null
  for (const k of SINGLE) if ((l === k || l.startsWith(k + ' ')) && (!best || k.length > best.length)) best = k
  return best
}

/**
 * Apply sub-mode lines to a stanza (header first, body lines indented one space, as main sends it).
 * `no X` removes the lines X or X …; a single-value command replaces its old line; anything else is
 * added unless it is already there.
 */
export function predictStanza(before: readonly string[], typed: readonly string[]): string[] {
  const [header = '', ...rest] = before
  const body = rest.map(norm)
  for (const raw of typed) {
    const line = norm(raw)
    if (!line) continue
    const neg = /^no\s+(.+)$/i.exec(line)
    if (neg) {
      const target = lower(neg[1]!)
      for (let i = body.length - 1; i >= 0; i--) {
        const b = lower(body[i]!)
        if (b === target || b.startsWith(target + ' ')) body.splice(i, 1)
      }
      continue
    }
    if (body.some((b) => lower(b) === lower(line))) continue
    // Turning something on replaces its explicit "no" form (NX-OS shows "no shutdown"; IOS "no cdp enable").
    const off = body.findIndex((b) => lower(b) === 'no ' + lower(line))
    if (off >= 0) {
      body[off] = line
      continue
    }
    const key = keyOf(line)
    const at = key ? body.findIndex((b) => keyOf(b) === key) : -1
    if (at >= 0) body[at] = line
    else body.push(line)
  }
  return [header.trimEnd(), ...body.map((b) => ' ' + b)]
}

/** One stanza's before and after for the card, from the proposal and the ticked lines. */
export interface StanzaDiff {
  head: string
  before: string[]
  after: string[]
  /** Lines added or changed (for the card's height and its summary). */
  changed: number
}

/**
 * Map each stanza main read to the proposal lines typed under its head (by the head line, as main
 * matched it), keep only the ticked ones, and predict the result. A stanza whose head is not ticked
 * shows no change.
 */
export function stanzaDiffs(
  stanzas: readonly { head: string; lines: string[] }[],
  commands: readonly string[],
  groups: readonly { head: number; members: number[] }[] | undefined,
  ticked: readonly boolean[]
): StanzaDiff[] {
  return stanzas.map((s) => {
    const g = groups?.find((x) => norm(commands[x.head] ?? '').toLowerCase() === norm(s.head).toLowerCase())
    const typed = g && ticked[g.head] !== false ? g.members.filter((m) => ticked[m] !== false).map((m) => commands[m]!) : []
    const after = predictStanza(s.lines, typed)
    const was = new Set(s.lines.map(lower))
    const now = new Set(after.map(lower))
    const changed = after.filter((l) => !was.has(lower(l))).length + s.lines.filter((l) => !now.has(lower(l))).length
    return { head: s.head, before: [...s.lines], after, changed }
  })
}
