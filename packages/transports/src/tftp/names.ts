/**
 * TFTP file names (docs/design/TFTP.md § 6.2). A name from the wire is never rewritten: it is
 * accepted unchanged or refused. Reading additionally requires a byte-exact match against a listing
 * of the folder (tftp-host/files.ts); this validator decides which listed names may be served at
 * all and which names a device may create. Windows rules apply on every OS. Pure.
 */

/** Windows device names: `CON`, `con.txt`, `LPT1.tar.gz`, `COM¹` and friends are the device on Windows. */
export const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i

/** The suffix of an unfinished download or TFTP upload (case-insensitive: NTFS and APFS fold case; review B3). */
export const PART_SUFFIX_RE = /\.netaira-part$/i

/** A TFTP upload's part file: hidden, random, and never the SFTP pattern `name.netaira-part` (review B5). */
export const TFTP_PART_RE = /^\.netaira-tftp-[0-9a-f]{32}\.netaira-part$/

/** Longest accepted name, in bytes (ASCII only, so also in characters). */
export const MAX_NAME = 128

/** Why `name` can't be served or created, or null when it is acceptable. */
export function nameRefusal(name: string): string | null {
  if (name.length === 0) return 'empty name'
  if (name.length > MAX_NAME) return 'name too long'
  // Printable ASCII only (space allowed inside): no control characters, no bytes >= 0x80, so no
  // Unicode normalisation or bidi games, and the byte-exact match is a plain string compare.
  if (!/^[\x20-\x7e]+$/.test(name)) return 'unsupported characters'
  if (/[/\\:<>"|?*]/.test(name)) return 'a single file name only'
  if (name.startsWith('.') || name.includes('..')) return 'hidden or parent names are not served'
  if (name.startsWith(' ') || name.endsWith(' ') || name.endsWith('.')) return 'leading or trailing space or dot'
  const stem = name.split('.')[0]!.replace(/[ .]+$/, '')
  if (RESERVED_NAME.test(stem)) return 'reserved device name'
  if (PART_SUFFIX_RE.test(name)) return 'unfinished transfer'
  return null
}

/** The name a request carries, with one optional leading `/` removed (`tftp://host//file`). */
export function requestedName(raw: string): string {
  return raw.startsWith('/') ? raw.slice(1) : raw
}
