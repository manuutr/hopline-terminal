import { describe, expect, it } from 'vitest'
import { ago, clock, elapsed } from '../src/renderer/src/lib/time'

describe('time vocabulary (lib/time)', () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0)
  it('ago: just now, minutes, hours, yesterday, days', () => {
    expect(ago(now, now)).toBe('just now')
    expect(ago(now - 59_000, now)).toBe('just now')
    expect(ago(now + 5_000, now)).toBe('just now')
    expect(ago(now - 60_000, now)).toBe('1m ago')
    expect(ago(now - 3 * 60_000 - 20_000, now)).toBe('3m ago')
    expect(ago(now - 59 * 60_000, now)).toBe('59m ago')
    expect(ago(now - 2 * 3_600_000, now)).toBe('2h ago')
    expect(ago(now - 23 * 3_600_000 - 59 * 60_000, now)).toBe('23h ago')
    expect(ago(now - 30 * 3_600_000, now)).toBe('yesterday')
    expect(ago(now - 3 * 86_400_000, now)).toBe('3d ago')
  })
  it('elapsed: tenths under a minute, then minutes and seconds, then a clock', () => {
    expect(elapsed(4200)).toBe('4.2s')
    expect(elapsed(0)).toBe('0.0s')
    expect(elapsed(-5)).toBe('0.0s')
    expect(elapsed(Number.NaN)).toBe('0.0s')
    expect(elapsed(59_960)).toBe('59.9s')
    expect(elapsed(60_000)).toBe('1m 00s')
    expect(elapsed(65_000)).toBe('1m 05s')
    expect(elapsed(130_400)).toBe('2m 10s')
    expect(elapsed(3_723_000)).toBe('1:02:03')
  })
  it('elapsed: whole seconds for a ticking figure', () => {
    expect(elapsed(4200, { whole: true })).toBe('4s')
    expect(elapsed(65_000, { whole: true })).toBe('1m 05s')
  })
  it('clock: a running timer', () => {
    expect(clock(7_400)).toBe('0:07')
    expect(clock(72_000)).toBe('1:12')
    expect(clock(3_723_000)).toBe('1:02:03')
    expect(clock(-1)).toBe('0:00')
  })
})
