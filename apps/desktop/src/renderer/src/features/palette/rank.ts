/** The palette's list rules (G1, G13): pure, so they are unit-tested. */

/** The value prefix of the "Ask Aira: …" row. */
export const ASK = '__ask'

/**
 * The Ask Aira row's score: always shown for a real question, and always last (below the bare
 * quick-connect guess at 0.05), so Enter picks it only when nothing else matches.
 */
export function askScore(query: string): number {
  return query.trim().length > 1 ? 0.01 : 0
}

/** Saved sessions without an open tab: an open one is listed once, under Open connections. */
export function closedSessions<S extends { id: string }>(sessions: readonly S[], tabs: readonly { sessionId: string }[]): S[] {
  const open = new Set(tabs.map((t) => t.sessionId))
  return sessions.filter((s) => !open.has(s.id))
}
