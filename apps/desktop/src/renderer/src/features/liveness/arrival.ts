import { useState } from 'react'

/** Ids already drawn once in this window: reopening the panel never replays an arrival. */
const seen = new Set<string>()

/**
 * True on the first render of `id` when `fresh` holds (a proposal still waiting for you, a step
 * still running): the thing just arrived, so it may animate in. History restored at launch is not
 * fresh, and a second mount of the same id is not an arrival.
 */
export function useArrives(id: string, fresh: boolean): boolean {
  const [arrives] = useState(() => {
    const first = fresh && !seen.has(id)
    seen.add(id)
    return first
  })
  return arrives
}
