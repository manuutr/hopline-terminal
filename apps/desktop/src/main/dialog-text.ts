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

/** Up to `max` items, one per line, then "and N more". */
export function dialogList(items: readonly string[], max = 8): string {
  const shown = items.slice(0, max).map((x) => `• ${dialogText(x)}`)
  if (items.length > max) shown.push(`and ${items.length - max} more`)
  return shown.join('\n')
}
