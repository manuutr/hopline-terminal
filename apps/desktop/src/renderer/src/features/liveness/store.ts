import { create } from 'zustand'
import type { IMarker } from '@xterm/xterm'
import type { RunFinished, RunState } from '../../lib/blocks'
import type { OutputCounters } from '../../lib/catchup'

/** What the catch-up row shows, and where the new output starts in the buffer. */
export interface CatchUp {
  since: number
  diff: OutputCounters
  /** First line of the new output; disposed when the row goes. Undefined: the alt screen was up. */
  marker?: IMarker
}

/**
 * Per-tab liveness (docs/design/LIVENESS-AI.md §1 to §5). Written only on state changes (a command
 * starts or ends, the prompt mode changes, the engineer comes back), never per output chunk.
 */
export interface LiveTab {
  run?: RunState
  done?: RunFinished
  /** The block tracker's prompt mode. */
  mode?: 'user' | 'exec' | 'config'
  /** A long command finished while the tab was not focused: the still dot on its tab row. */
  finished?: RunFinished
  catchUp?: CatchUp
}

export const useLive = create<Record<string, LiveTab>>(() => ({}))

export function patchLive(tabId: string, patch: Partial<LiveTab>): void {
  useLive.setState((s) => ({ [tabId]: { ...s[tabId], ...patch } }))
}

export function dropLive(tabId: string): void {
  useLive.setState((s) => {
    const { [tabId]: gone, ...rest } = s
    gone?.catchUp?.marker?.dispose()
    return rest
  }, true)
}

/** The row went away (dismissed, used, a key, the tab left): forget it and its marker. */
export function clearCatchUp(tabId: string): void {
  const c = useLive.getState()[tabId]?.catchUp
  if (!c) return
  c.marker?.dispose()
  patchLive(tabId, { catchUp: undefined })
}

/** A command must run this long before an unfocused tab gets the finish dot. */
export const FINISH_DOT_MS = 10_000
/** The strip shows the timer once a command has gone this long without a prompt. */
export const TIMER_AFTER_MS = 2_000
/** How long `done 0:41` stays before it fades. */
export const DONE_HOLD_MS = 4_000
