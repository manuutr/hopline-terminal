/**
 * 1Password secret references (`op://Vault/Item/field`, or `op://Vault/Item/section/field`).
 *
 * Only the characters 1Password documents for names in a reference are accepted: letters, digits,
 * `-`, `_`, `.` and spaces (a name with anything else is written with its ID instead). No query
 * (`?attribute=`), no leading or trailing space in a segment, nothing that could read as an option.
 * The reference is not a secret; what it points at is, and only main ever reads that.
 */
const SEGMENT = String.raw`[\p{L}\p{N}._-](?:[\p{L}\p{N} ._-]{0,126}[\p{L}\p{N}._-])?`
export const OP_REFERENCE = new RegExp(`^op://${SEGMENT}/${SEGMENT}(?:/${SEGMENT})?/${SEGMENT}$`, 'u')
export const OP_REFERENCE_MAX = 512

export function isOpReference(v: string): boolean {
  return v.length <= OP_REFERENCE_MAX && OP_REFERENCE.test(v) && v.split('/').slice(2).every((s) => !/^\.+$/.test(s))
}

export const OP_INSTALL_URL = 'https://developer.1password.com/docs/cli/get-started/'
