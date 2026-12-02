import type { LaneStatus } from '@shared/fleet'
import { clock, elapsed } from '../../lib/time'

/**
 * A fleet run in one line, the same in the run header and the status bar:
 * "Running · 3/5 devices · 1:12" while it runs, "Finished · 5 devices · 2m 10s" after.
 * Pure, so it is unit tested.
 */
export interface FleetSummaryInput {
  status: 'idle' | 'starting' | 'running' | 'done' | 'cancelled' | 'error'
  lanes: { status: LaneStatus; excluded?: string }[]
  startedAt: number
  endedAt: number | null
}

const ENDED: LaneStatus[] = ['found', 'not_found', 'blocked', 'error', 'timeout', 'cancelled']

const devices = (n: number) => `${n} device${n === 1 ? '' : 's'}`

export function fleetSummary(s: FleetSummaryInput, now: number = Date.now()): string {
  const lanes = s.lanes.filter((l) => !l.excluded && l.status !== 'excluded')
  const n = lanes.length
  const took = (s.endedAt ?? now) - s.startedAt
  switch (s.status) {
    case 'idle':
      return ''
    case 'starting':
      return n ? `Starting · ${devices(n)}` : 'Starting'
    case 'running': {
      const done = lanes.filter((l) => ENDED.includes(l.status)).length
      return `Running · ${done}/${devices(n)} · ${clock(took)}`
    }
    case 'done':
      return `Finished · ${devices(n)} · ${elapsed(took, { whole: true })}`
    case 'cancelled':
      return `Stopped · ${devices(n)} · ${elapsed(took, { whole: true })}`
    case 'error':
      return `Failed · ${devices(n)} · ${elapsed(took, { whole: true })}`
  }
}
