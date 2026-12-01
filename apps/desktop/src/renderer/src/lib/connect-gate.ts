/**
 * Hold a terminal's connection until its turn. Every open tab's TerminalView is mounted at once
 * (TerminalHost), and each connects as soon as it mounts; opening a saved layout with ten panes
 * would log in to ten devices in the same instant. The layout opener holds each new tab here and
 * releases them in order (features/layouts/open.ts). A tab that is not held connects at once.
 */

const held = new Map<string, { promise: Promise<void>; release: () => void }>()

export function holdConnect(tabId: string): void {
  if (held.has(tabId)) return
  let release!: () => void
  const promise = new Promise<void>((r) => (release = r))
  held.set(tabId, { promise, release })
}

export function releaseConnect(tabId: string): void {
  const h = held.get(tabId)
  if (!h) return
  held.delete(tabId)
  h.release()
}

export const isHeld = (tabId: string): boolean => held.has(tabId)

/** Resolves when the tab may connect (at once when it is not held). */
export function connectTurn(tabId: string): Promise<void> {
  return held.get(tabId)?.promise ?? Promise.resolve()
}
