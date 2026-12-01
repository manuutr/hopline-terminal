import { isOpReference } from '@shared/onepassword'

/**
 * How a 1Password reference is kept, without a schema change: encrypted in the profile's secret
 * field like a password, behind a prefix no typed password can carry (IPC refuses NUL in a
 * password). The encrypted value is the source of truth; `key_type = OP_MARKER` on a password row
 * only lets the list say "from 1Password" while the vault is locked. Export files and folder sync
 * carry the wrapped value as the profile's secret.
 */
export const OP_ENVELOPE = '\u0000hopline-1password:'
export const OP_MARKER = '1password'

export const wrapRef = (reference: string): string => OP_ENVELOPE + reference

/** The reference, when a stored secret is one; null for a plain password (or a malformed wrap). */
export function unwrapRef(secret: string | undefined | null): string | null {
  if (!secret?.startsWith(OP_ENVELOPE)) return null
  const ref = secret.slice(OP_ENVELOPE.length)
  return isOpReference(ref) ? ref : null
}

export const isWrapped = (secret: string | undefined | null): boolean => !!secret?.startsWith(OP_ENVELOPE)
