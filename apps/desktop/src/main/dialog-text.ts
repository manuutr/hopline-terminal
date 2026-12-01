/**
 * Text main puts in a native dialog that came from the renderer or a device: a session or profile
 * name, a host, a remote file name. One line, no controls, no bidi overrides or zero-width
 * characters (which can reorder or hide what the user reads), bounded. Review M10.
 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u180e\u{E0000}-\u{E007F}]/gu

export function dialogText(s: string, max = 120): string {
  const t = s
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/ {2,}/g, ' ')
    .trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/**
 * Every distinct item, one per line, for a question whose answer sends a secret or opens a port to
 * each of them: nothing may hide behind "and N more" (an attacker chooses how many there are and in
 * what order). More than `max` distinct items is refused; ask about fewer at a time.
 */
export const MAX_DESTINATIONS = 40
export class TooManyToShow extends Error {}
export function everyItem(items: readonly string[], max = MAX_DESTINATIONS): string {
  const distinct = [...new Set(items.map((x) => dialogText(x)))]
  if (distinct.length > max) throw new TooManyToShow(`Not saved: that would send a saved credential or open a port to ${distinct.length} different addresses, too many to list in one question. Do it for at most ${max} at a time.`)
  return distinct.map((x) => `• ${x}`).join('\n')
}

/** Up to `max` items, one per line, then "and N more". Only for lists that are not destinations. */
export function dialogList(items: readonly string[], max = 8): string {
  const shown = items.slice(0, max).map((x) => `• ${dialogText(x)}`)
  if (items.length > max) shown.push(`and ${items.length - max} more`)
  return shown.join('\n')
}
