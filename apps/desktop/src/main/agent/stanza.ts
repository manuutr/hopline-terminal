import type { PlatformId } from '@netaira/cli-model'

/**
 * G3: the running config a proposal changes, read before its card so the card can show before and
 * after. Pure: which stanzas to read (from the proposal's own section heads, never from the
 * renderer), the read-only command for each, and the stanza cut out of the device's answer. The
 * caller (Proposals) still classifies every command with the guard and checks the team policy
 * before anything is sent.
 */

/** At most this many stanzas are read for one card (a proposal touching more shows plain lines for the rest). */
export const MAX_STANZA_READS = 3

/** The interface name of a section head ("interface Gi1/0/2" → "Gi1/0/2"), or null for any other line. */
export function interfaceOf(head: string): string | null {
  const m = /^interface\s+(\S+(?:\s+\S+)?)\s*$/i.exec(head.trim())
  // "interface range …" and "interface vlan 10, 20" are not one stanza.
  if (!m || /^range\b/i.test(m[1]!)) return null
  const name = m[1]!.replace(/\s+/g, '')
  // A plain interface name only (letters, digits, / . : -): nothing that could carry another command.
  return /^[A-Za-z][\w./:-]{0,63}$/.test(name) ? name : null
}

/** The read-only command that prints one interface's running config, or null where this platform has none Netaira knows. */
export function stanzaCommand(platform: PlatformId, iface: string): string | null {
  switch (platform) {
    case 'ios':
    case 'iosxe':
    case 'c9800':
    case 'nxos':
    case 'iosxr':
    case 'asa':
    case 'aoscx':
      return `show running-config interface ${iface}`
    case 'eos':
      return `show running-config interfaces ${iface}`
    default:
      return null
  }
}

/** The stanzas to read for a proposal: one per interface head that has lines typed under it, in order, deduplicated. */
export function stanzaReads(platform: PlatformId, commands: readonly string[], groups: readonly { head: number; members: number[] }[]): { head: string; command: string }[] {
  const out: { head: string; command: string }[] = []
  for (const g of groups) {
    const head = commands[g.head]
    const iface = head ? interfaceOf(head) : null
    const command = iface ? stanzaCommand(platform, iface) : null
    if (!head || !command || out.some((o) => o.command === command)) continue
    out.push({ head: head.trim(), command })
    if (out.length === MAX_STANZA_READS) break
  }
  return out
}

/**
 * The stanza in a device's answer: from its `interface …` line to the line that closes it (`!`,
 * `end`, `exit`, or the next top-level line). Banners and "Building configuration…" are dropped.
 * Null when the answer holds no such stanza (an error, an unknown interface).
 */
export function extractStanza(output: string): string[] | null {
  const lines = output.replace(/\r/g, '').split('\n')
  const start = lines.findIndex((l) => /^interface\s+\S/i.test(l))
  if (start < 0) return null
  const out = [lines[start]!.trimEnd()]
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(!|end|exit)\s*$/i.test(l) || (l.trim() && !/^\s/.test(l))) break
    if (l.trim()) out.push(' ' + l.trim())
  }
  return out
}
