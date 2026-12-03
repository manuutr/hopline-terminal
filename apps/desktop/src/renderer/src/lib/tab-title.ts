/**
 * Tab titles: one name per open connection. A second connection to the same device is numbered
 * ("core-sw1 · 2"), so Open connections and Mod+P never show two identical rows. Numbering goes by
 * the shown name, not the session id: a quick connect can take a saved session's name too.
 */

const SEP = ' · '

/** The name a title was numbered from: "core-sw1 · 2" → "core-sw1". */
export function baseTitle(title: string): string {
  const m = /^(.*) · (\d+)$/.exec(title)
  return m && Number(m[2]) >= 2 ? m[1]! : title
}

/** `name` if no open tab shows it, otherwise `name · n` with the smallest free n (2, 3, …). */
export function uniqueTitle(name: string, titles: readonly string[]): string {
  const taken = new Set(titles)
  if (!taken.has(name)) return name
  for (let n = 2; ; n++) {
    const t = `${name}${SEP}${n}`
    if (!taken.has(t)) return t
  }
}

/**
 * The Open connections row of a split: every pane's name, in reading order, each once
 * ("core-sw1 + dist-eos1"). A row with one pane is just that pane's title.
 */
export function splitTitle(titles: readonly string[]): string {
  const seen: string[] = []
  for (const t of titles) if (t && !seen.includes(t)) seen.push(t)
  return seen.join(' + ')
}
