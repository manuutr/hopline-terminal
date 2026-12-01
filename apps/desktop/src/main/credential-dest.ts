import { dialogText } from './dialog-text'

/**
 * Where a session's stored credential goes (P8 C-L1, review H1/H2): protocol, host and port, and
 * for SSH every jump hop in order, by id and the hop's current host and port, the way `retargets()`
 * treats a .hopline file. A new or changed hop is a new destination: the hop could answer the
 * tunnelled connection itself. `lookup` gives the sessions as they are, or as they will be after a
 * write.
 */
export type DestSession = { protocol: string; host: string; port: number; options?: { ssh?: { jump?: string[] } } }
export type HopLookup = (id: string) => Pick<DestSession, 'host' | 'port'> | undefined

const hopsOf = (s: DestSession, lookup: HopLookup) => (s.protocol === 'ssh' ? (s.options?.ssh?.jump ?? []) : []).map((id) => ({ id, hop: lookup(id) }))

export function destOf(s: DestSession, lookup: HopLookup): string {
  const base = `${s.protocol}|${s.host.trim().toLowerCase()}|${s.port}`
  const hops = hopsOf(s, lookup).map(({ id, hop }) => (hop ? `${id}@${hop.host.trim().toLowerCase()}:${hop.port}` : `${id}@?`))
  return hops.length ? `${base}|via ${hops.join(',')}` : base
}

/** "10.0.0.1:22", or "10.0.0.1:22 via 10.9.9.9:22 → …", for a native question. */
export function whereOf(s: DestSession, lookup: HopLookup): string {
  const hops = hopsOf(s, lookup).map(({ hop }) => (hop ? `${dialogText(hop.host, 80)}:${hop.port}` : '(missing jump host)'))
  return `${dialogText(s.host, 80)}:${s.port}${hops.length ? ` via ${hops.join(' → ')}` : ''}`
}
