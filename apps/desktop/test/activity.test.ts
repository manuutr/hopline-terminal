import { describe, expect, it } from 'vitest'
import { activitySummary, deriveActivity, needIds, nextNeed, type ActivityInput, type ActivityTab } from '../src/renderer/src/lib/activity'
import { fleetSummary } from '../src/renderer/src/features/fleet/summary'
import { elapsed } from '../src/renderer/src/lib/time'

const tab = (tabId: string, name: string, extra: Partial<ActivityTab> = {}): ActivityTab => ({ tabId, name, state: 'connected', ...extra })
const now = 1_000_000

const input = (over: Partial<ActivityInput> = {}): ActivityInput => ({
  tabs: [tab('t1', 'core-sw1'), tab('t2', 'dist-eos1'), tab('t3', 'edge-r1')],
  threads: {},
  finished: [],
  since: {},
  now,
  ...over
})

describe('activity list derivation', () => {
  it('is empty with nothing pending, and the status item has no words', () => {
    const a = deriveActivity(input())
    expect(a).toEqual({ needs: [], working: [], finished: [] })
    expect(activitySummary(a)).toBe('')
  })

  it('needs you: approvals first in the window, then confirm, auth and platform unknown, in tab order', () => {
    const a = deriveActivity(
      input({
        tabs: [tab('t1', 'core-sw1', { state: 'down', detail: 'All configured authentication methods failed' }), tab('t2', 'dist-eos1', { platformUnknown: true }), tab('t3', 'edge-r1')],
        threads: { t3: { approval: 'p9' }, t2: { confirm: 'p7' } },
        since: { 'approval:t3': now - 120_000 }
      })
    )
    expect(a.needs.map((n) => [n.id, n.verb])).toEqual([
      ['approval:t3', 'waits for your approval'],
      ['confirm:t2', 'waits for confirm or roll back'],
      ['auth:t1', 'authentication failed'],
      ['unknown:t2', 'platform unknown']
    ])
    expect(a.needs[0]).toMatchObject({ tabId: 't3', targetId: 'p9', name: 'edge-r1', at: now - 120_000 })
    // A row with no stamp yet is "now".
    expect(a.needs[1]!.at).toBe(now)
    expect(activitySummary(a)).toBe('4 needs you')
  })

  it('platform unknown counts only while connected; a plain drop is not an auth failure', () => {
    const a = deriveActivity(input({ tabs: [tab('t1', 'a', { state: 'down', detail: 'closed', platformUnknown: true })] }))
    expect(a.needs).toEqual([])
  })

  it('working rows, and a run waiting for approval counts once (as needs you)', () => {
    const a = deriveActivity(input({ threads: { t1: { working: true }, t2: { working: true, approval: 'p1' } } }))
    expect(a.working.map((w) => w.id)).toEqual(['working:t1'])
    expect(activitySummary(a)).toBe('1 needs you · 1 working')
  })

  it('finished rows: newest first, fixed verbs, no text from the device or the model, gone with their tab', () => {
    const a = deriveActivity(
      input({
        finished: [
          { kind: 'answer', tabId: 't1', at: now - 5000 },
          { kind: 'fleet', at: now - 1000, summary: 'Finished · 5 devices · 2m 10s' },
          { kind: 'command', tabId: 't2', at: now - 3000, ms: 65_000 },
          { kind: 'watch', tabId: 't3', at: now - 2000 },
          { kind: 'answer', tabId: 'gone', at: now },
          { kind: 'answer', tabId: 't3', at: now - 9000, failed: true }
        ]
      }),
      (ms) => elapsed(ms)
    )
    expect(a.finished.map((f) => [f.name, f.verb])).toEqual([
      ['Fleet run', 'finished · 5 devices · 2m 10s'],
      ['edge-r1', 'watch output changed'],
      ['dist-eos1', 'command finished · 1m 05s'],
      ['core-sw1', 'assistant answered'],
      ['edge-r1', 'assistant stopped']
    ])
    expect(a.finished[0]!.tabId).toBeUndefined()
    expect(activitySummary(a)).toBe('5 finished')
  })

  it('needIds lists the rows the store stamps', () => {
    expect(needIds({ tabs: [tab('t1', 'a'), tab('t2', 'b', { platformUnknown: true })], threads: { t1: { approval: 'p', confirm: 'q' } } })).toEqual(['approval:t1', 'confirm:t1', 'unknown:t2'])
  })

  it('next: the row after the focused tab, wrapping; the first when the focused tab has none', () => {
    const { needs } = deriveActivity(input({ threads: { t1: { approval: 'a' }, t2: { approval: 'b' }, t3: { confirm: 'c' } } }))
    expect(nextNeed(needs, null)?.tabId).toBe('t1')
    expect(nextNeed(needs, 't1')?.tabId).toBe('t2')
    expect(nextNeed(needs, 't2')?.tabId).toBe('t3')
    expect(nextNeed(needs, 't3')?.tabId).toBe('t1')
    expect(nextNeed([], 't1')).toBeUndefined()
    // Only the focused tab needs you: go to it (its card gets the focus).
    expect(nextNeed(needs.slice(0, 1), 't1')?.id).toBe('approval:t1')
  })
})

describe('fleet run summary', () => {
  const lanes = [{ status: 'found' as const }, { status: 'running' as const }, { status: 'not_found' as const }, { status: 'queued' as const }, { status: 'connecting' as const }, { status: 'excluded' as const, excluded: 'telnet' }]
  it('running: devices done of the total, and a ticking clock', () => {
    expect(fleetSummary({ status: 'running', lanes, startedAt: 0, endedAt: null }, 72_000)).toBe('Running · 2/5 devices · 1:12')
  })
  it('finished, stopped, failed: the device count and how long it took', () => {
    expect(fleetSummary({ status: 'done', lanes, startedAt: 0, endedAt: 130_000 })).toBe('Finished · 5 devices · 2m 10s')
    expect(fleetSummary({ status: 'cancelled', lanes: lanes.slice(0, 1), startedAt: 0, endedAt: 4_000 })).toBe('Stopped · 1 device · 4s')
    expect(fleetSummary({ status: 'error', lanes, startedAt: 0, endedAt: 9_000 })).toBe('Failed · 5 devices · 9s')
    expect(fleetSummary({ status: 'idle', lanes: [], startedAt: 0, endedAt: null })).toBe('')
  })
})
