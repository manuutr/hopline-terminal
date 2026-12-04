import type { Session, SessionPlatform } from '@shared/types'
import { stripInvisible } from '../agent/untrusted'
import { parseSafe } from '../parse/safe'

/**
 * CDP/LLDP neighbour tables → neighbour names and management addresses → saved sessions
 * (FLEET-AGENT §2, topology scope). Pure: the commands run elsewhere (scope.ts, guarded and audited).
 *
 * Neighbour names are device-controlled text (a hostile LLDP system name lands here first). They are
 * only ever used to *match* a saved session; a match contributes the saved session's own name, and
 * an unmatched neighbour is shown to the user as capped plain text. Nothing here reaches a prompt.
 */

/** Neighbour-table commands per platform, in the order they are tried. All are read-only on that platform. */
export const TOPOLOGY_COMMANDS: Partial<Record<SessionPlatform, string[]>> = {
  ios: ['show cdp neighbors detail', 'show lldp neighbors detail'],
  iosxe: ['show cdp neighbors detail', 'show lldp neighbors detail'],
  c9800: ['show cdp neighbors detail', 'show lldp neighbors detail'],
  nxos: ['show cdp neighbors detail', 'show lldp neighbors detail'],
  iosxr: ['show cdp neighbors detail', 'show lldp neighbors detail'],
  eos: ['show lldp neighbors detail'],
  junos: ['show lldp neighbors'],
  panos: ['show lldp neighbors all'],
  // The detail forms: the AOS-CX and VRP summaries have no management address.
  aoscx: ['show lldp neighbor-info detail'],
  vrp: ['display lldp neighbor'],
  // FortiOS 7.6.3 renamed the command (`lldp rx`); the older spelling is tried first, the other fails harmlessly.
  fortios: ['diagnose lldprx neighbor summary', 'diagnose lldp rx neighbor summary']
}

/**
 * Platforms whose topology commands are alternative spellings of one read (FortiOS before and after
 * 7.6.3): the next one runs only when the previous one failed. Elsewhere every command runs (CDP and
 * LLDP see different neighbours).
 */
export const TOPOLOGY_ALTERNATIVES: Partial<Record<SessionPlatform, true>> = { fortios: true }

export interface Neighbor {
  /** Normalised (lowercase, no quotes, no domain, no NX-OS serial). */
  name: string
  /** As printed, cleaned of control characters and capped. Display only. */
  shown: string
  ip?: string
}

const MAX_SHOWN = 64
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/

export function cleanShown(s: string): string {
  return stripInvisible(s).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^"(.*)"$/, '$1').slice(0, MAX_SHOWN)
}

/** A neighbour or session name in comparable form: `"edge-r1.lab.example.net"` → `edge-r1`, `spine1(FDO24120AB1)` → `spine1`. */
export function normaliseName(raw: string): string {
  let s = raw.trim().replace(/^["']|["']$/g, '').trim()
  s = s.replace(/\([^)]*\)\s*$/, '').trim()
  if (!IPV4.test(s)) s = s.split('.')[0] ?? s
  return s.toLowerCase()
}

const validIp = (s: string | undefined): string | undefined => {
  const v = s?.trim()
  if (!v || !IPV4.test(v) || v === '0.0.0.0' || v.split('.').some((o) => Number(o) > 255)) return undefined
  return v
}

const cell = (c: string | string[] | undefined): string => (Array.isArray(c) ? (c[0] ?? '') : (c ?? ''))

/** Neighbours from TextFSM rows (table formats), when a bundled template parses the output. */
function fromTemplate(platform: SessionPlatform, command: string, text: string): Neighbor[] | null {
  const p = parseSafe(platform, command, text)
  if (!p?.rows.length) return null
  const iName = p.headers.findIndex((h) => h === 'NEIGHBOR_NAME' || h === 'NEIGHBOR')
  const iIp = p.headers.findIndex((h) => h === 'MGMT_ADDRESS' || h === 'MANAGEMENT_IP')
  if (iName < 0) return null
  return p.rows.map((r) => ({ raw: cell(r[iName]), ip: iIp >= 0 ? validIp(cell(r[iIp])) : undefined })).filter((n) => n.raw.trim()).map((n) => ({ name: normaliseName(n.raw), shown: cleanShown(n.raw), ...(n.ip ? { ip: n.ip } : {}) }))
}

/**
 * Neighbours from the detail formats by their labels (Device ID, System Name, AOS-CX `Neighbor
 * Chassis-Name`, and the address lines after them). Also the fallback when a template rejects the output.
 */
function fromLabels(text: string): Neighbor[] {
  const out: Neighbor[] = []
  let cur: { raw: string; ip?: string } | null = null
  const push = () => {
    if (cur?.raw.trim()) out.push({ name: normaliseName(cur.raw), shown: cleanShown(cur.raw), ...(cur.ip ? { ip: cur.ip } : {}) })
    cur = null
  }
  for (const line of text.split(/\r?\n/)) {
    const name = /^\s*(?:-\s*)?(?:Device ID|System Name|Neighbor (?:Chassis|System)-Name)\s*:\s*(.+?)\s*$/i.exec(line)
    if (name) {
      push()
      cur = { raw: name[1]! }
      continue
    }
    // VRP prints `Management address :` or `Management address value :`, AOS-CX `Neighbor Management-Address :`.
    const ip = /^\s*(?:-\s*)?(?:IP(?:v4)? address|IP|Management Address(?:es)?(?: value)?|Neighbor Management-Address|IPv4 Address)\s*:\s*(\d{1,3}(?:\.\d{1,3}){3})\s*$/i.exec(line)
    if (ip && cur && !cur.ip) cur.ip = validIp(ip[1])
  }
  push()
  return out
}

/**
 * FortiOS `diagnose lldprx neighbor summary`, one line per neighbour:
 *   `1 port 'wan1' 5 mac E0:23:… chassis E0:23:… port 'port15' system 'Example_Router'` (7.0.4 and later)
 *   `1 port 24 mac AC:8F:… chassis AC:8F:… port 'Ethernet48' system 'sw1.example.com'` (earlier: index only)
 * The first `port` is this FortiGate's interface (name, then index), the second the neighbour's port.
 * LLDP reception is off by default, so an empty answer is normal. No management address in this format.
 */
const FORTI_LLDP = /^\s*\d+\s+port\s+(?:'([^'\n]{0,64})'\s+)?(\d+)\s+mac\s+\S+\s+chassis\s+\S+\s+port\s+'([^'\n]{0,128})'\s+system\s+'([^'\n]{0,255})'/

function fromFortiSummary(text: string): LinkEntry[] {
  const out: LinkEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = FORTI_LLDP.exec(line)
    if (!m || !m[4]!.trim()) continue
    const localPort = port(m[1] ?? `index ${m[2]}`)
    const remotePort = port(m[3]!)
    out.push({ name: normaliseName(m[4]!), shown: cleanShown(m[4]!), ...(localPort ? { localPort } : {}), ...(remotePort ? { remotePort } : {}) })
  }
  return out
}

/** Neighbours in one command's (redacted) output. Deduplicated by name. */
export function parseNeighbors(platform: SessionPlatform, command: string, text: string): Neighbor[] {
  // The labelled detail formats keep a name whole (a template's \S+ would cut "a b" to "a");
  // the table formats (Junos) need the bundled template.
  const labelled = platform === 'fortios' ? fromFortiSummary(text) : fromLabels(text)
  const list = labelled.length ? labelled : (fromTemplate(platform, command, text) ?? [])
  const seen = new Map<string, Neighbor>()
  for (const n of list) {
    if (!n.name) continue
    const prev = seen.get(n.name)
    if (!prev) seen.set(n.name, n)
    else if (!prev.ip && n.ip) prev.ip = n.ip
  }
  return [...seen.values()]
}

export type MatchBy = 'name' | 'short name' | 'host' | 'ip'

/**
 * The saved session a neighbour is, or null: by session name, then by the session's host as a name,
 * then by management IP, but only when exactly one saved session has that host. `by` says how:
 * `name` only when the advertised name is the session name as printed; `short name` when it took
 * stripping a domain or "(serial)" (`PROD-FW1.attacker.example(x)` is a short-name match). Every
 * one of these is device-controlled text, so a match only ever proposes a device: scope.ts leaves
 * it unselected until the user ticks it.
 */
export function matchSession(n: Neighbor, sessions: Session[]): { session: Session; by: MatchBy } | null {
  const shown = n.shown.trim().toLowerCase()
  const exact = sessions.filter((s) => s.name.trim().toLowerCase() === n.name)
  if (exact.length === 1) return { session: exact[0]!, by: exact[0]!.name.trim().toLowerCase() === shown ? 'name' : 'short name' }
  const byName = sessions.filter((s) => normaliseName(s.name) === n.name)
  if (!exact.length && byName.length === 1) return { session: byName[0]!, by: 'short name' }
  const byHost = sessions.filter((s) => !IPV4.test(s.host) && normaliseName(s.host) === n.name)
  if (byHost.length === 1) return { session: byHost[0]!, by: 'host' }
  if (n.ip) {
    const byIp = sessions.filter((s) => s.host === n.ip)
    if (byIp.length === 1) return { session: byIp[0]!, by: 'ip' }
  }
  return null
}

/** One CDP/LLDP entry with its ports, for the live neighbour view (one entry per link, not per device). */
export interface LinkEntry extends Neighbor {
  localPort?: string
  remotePort?: string
  platform?: string
}

const MAX_PORT = 40
/** Cisco's long interface names in their usual short form (the CLI accepts both): GigabitEthernet1/0/6 → Gi1/0/6. */
const SHORT: [RegExp, string][] = [
  [/^TenGigabitEthernet/i, 'Te'],
  [/^TwentyFiveGigE/i, 'Twe'],
  [/^FortyGigabitEthernet/i, 'Fo'],
  [/^HundredGigE/i, 'Hu'],
  [/^TwoGigabitEthernet/i, 'Tw'],
  [/^FiveGigabitEthernet/i, 'Fi'],
  [/^AppGigabitEthernet/i, 'Ap'],
  [/^GigabitEthernet/i, 'Gi'],
  [/^FastEthernet/i, 'Fa'],
  [/^Port-channel/i, 'Po']
]
export function shortPort(name: string): string {
  for (const [re, to] of SHORT) if (re.test(name)) return name.replace(re, to).replace(/^(\w+)\s+(?=\d)/, '$1')
  return name
}
const port = (s: string): string | undefined => {
  const v = shortPort(cleanShown(s)).slice(0, MAX_PORT)
  return v && v !== '-' ? v : undefined
}
const firstCol = (headers: string[], names: string[]) => names.map((n) => headers.indexOf(n)).find((i) => i >= 0) ?? -1
/** A port ID that is only a MAC address (access points and hosts often send one): `70:3a:0e:cd:41:fe`, `f55f-c2c5-e180`. */
const MAC_ID = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^[0-9a-f]{4}([.-])[0-9a-f]{4}\1[0-9a-f]{4}$/i
/** A port ID that is only a local index (`0`, `24`: Linux hosts and some APs send one). */
const INDEX_ID = /^\d{1,4}$/

/**
 * Links in one command's (redacted) output: the bundled template gives the ports and the platform;
 * when no template parses the output, the labelled names are listed without ports. Not deduplicated:
 * two uplinks to the same switch are two links.
 */
export function parseLinks(platform: SessionPlatform, command: string, text: string): LinkEntry[] {
  if (platform === 'fortios') return fromFortiSummary(text)
  const p = parseSafe(platform, command, text)
  const iName = p ? firstCol(p.headers, ['NEIGHBOR_NAME', 'NEIGHBOR']) : -1
  if (!p?.rows.length || iName < 0) return fromLabels(text)
  const iIp = firstCol(p.headers, ['MGMT_ADDRESS', 'MANAGEMENT_IP'])
  const iLocal = firstCol(p.headers, ['LOCAL_INTERFACE'])
  const iRemote = firstCol(p.headers, ['NEIGHBOR_PORT_ID', 'NEIGHBOR_INTERFACE'])
  // The port description, shown instead of a MAC or index port ID (`eth0` says more than the AP's MAC or `0`).
  const iRemoteDesc = iRemote === p.headers.indexOf('NEIGHBOR_PORT_ID') ? p.headers.indexOf('NEIGHBOR_INTERFACE') : -1
  const iPlatform = firstCol(p.headers, ['PLATFORM'])
  const out: LinkEntry[] = []
  for (const r of p.rows) {
    const raw = cell(r[iName])
    if (!raw.trim()) continue
    const ip = iIp >= 0 ? validIp(cell(r[iIp])) : undefined
    const localPort = iLocal >= 0 ? port(cell(r[iLocal])) : undefined
    const id = iRemote >= 0 ? cell(r[iRemote]).trim() : ''
    const desc = (MAC_ID.test(id) || INDEX_ID.test(id)) && iRemoteDesc >= 0 ? port(cell(r[iRemoteDesc])) : undefined
    const remotePort = desc ?? (id ? port(id) : undefined)
    const plat = iPlatform >= 0 ? cleanShown(cell(r[iPlatform])).replace(/^cisco\s+/i, '').slice(0, 40) : ''
    out.push({ name: normaliseName(raw), shown: cleanShown(raw), ...(ip ? { ip } : {}), ...(localPort ? { localPort } : {}), ...(remotePort ? { remotePort } : {}), ...(plat ? { platform: plat } : {}) })
  }
  return out
}

/** An interface name in comparable form: `GigabitEthernet1/0/2` and `Gi1/0/2` → `gi1/0/2`, `Ethernet1` → `et1`. */
export function portKey(name: string): string {
  const m = /^([a-z]+)[\s-]*(.*)$/i.exec(name.trim())
  return m ? (m[1]!.slice(0, 2) + m[2]!).toLowerCase() : name.trim().toLowerCase()
}
