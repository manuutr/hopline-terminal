import { describe, expect, it } from 'vitest'
import { askScore, closedSessions } from '../src/renderer/src/features/palette/rank'

describe('palette lists (G1, G13)', () => {
  it('lists an open device once: it leaves Devices for Open connections', () => {
    const sessions = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(closedSessions(sessions, [{ sessionId: 'b' }, { sessionId: 'b' }]).map((s) => s.id)).toEqual(['a', 'c'])
    expect(closedSessions(sessions, []).map((s) => s.id)).toEqual(['a', 'b', 'c'])
  })

  it('keeps Ask Aira for a real question and always below every other match', () => {
    expect(askScore('')).toBe(0)
    expect(askScore('x')).toBe(0)
    expect(askScore('why is bgp down')).toBeGreaterThan(0)
    // Below the bare quick-connect guess (0.05) and any real cmdk match.
    expect(askScore('why is bgp down')).toBeLessThan(0.05)
  })
})
