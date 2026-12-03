/**
 * Tab titles: one name per open connection. A second connection to the same device is numbered
 * ("core-sw1 · 2"), so Open connections and Mod+P never show two identical rows. Numbering goes by
 * the shown name, not the session id: a quick connect can take a saved session's name too.
 */

import { panes, type LayoutNode } from './layout'

const SEP = ' · '

/**
 * The Open connections count (G17): open connections, not rows. A split row holds two or more; an
 * empty "Connect to…" pane holds none.
 */
export function connectionCount(workspaces: readonly { root: LayoutNode }[]): number {
  return workspaces.reduce((n, ws) => n + panes(ws.root).filter((p) => p.tabId).length, 0)
}

/**
 * Quick-connect sessions still named by their address ("admin@10.0.0.1:2222"). Their tab takes the
 * device's prompt hostname once it shows (G6). Renderer memory only, like the quick sessions.
 */
const addressNamed = new Set<string>()
export const markAddressNamed = (sessionId: string): void => void addressNamed.add(sessionId)
export const isAddressNamed = (sessionId: string): boolean => addressNamed.has(sessionId)
export const forgetAddressNamed = (sessionId: string): void => void addressNamed.delete(sessionId)

/**
 * The title a quick-connect tab takes from its device's prompt (G6), or null to leave it. Only a
 * tab still showing the session's address (never one the user renamed), only from an idle prompt
 * with a hostname, and only once (the caller forgets the session after).
 */
export function promptTitle(tab: { title: string }, sessionName: string, prompt: { mode: string; hostname: string; pending: string }, others: readonly string[]): string | null {
  if (baseTitle(tab.title) !== sessionName) return null
  if (prompt.mode === 'unknown' || prompt.pending.trim()) return null
  const h = hostTitle(prompt.hostname)
  return h ? uniqueTitle(h, others) : null
}

/** A hostname from the device prompt as a tab title: printable, trimmed, capped (device text is untrusted). */
export function hostTitle(hostname: string): string {
  // eslint-disable-next-line no-control-regex
  return hostname.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 64)
}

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
