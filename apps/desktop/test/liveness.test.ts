import { describe, expect, it } from 'vitest'
import { BlockTracker, QUIET_MS, type BufferLike, type MarkerLike, type TermLike } from '../src/renderer/src/lib/blocks'
import { capTail, catchUpText, countChunk, diffCounters, newCounters, shouldCatchUp } from '../src/renderer/src/lib/catchup'
import { pushSample, RTT_SAMPLES, sparkPoints } from '../src/renderer/src/lib/rtt-history'
import { cliModeLabel } from '../src/renderer/src/lib/layout'

class FakeTerm implements TermLike {
  rows: string[] = ['']
  get buffer(): { active: BufferLike } {
    const rows = this.rows
    return {
      active: {
        length: rows.length,
        baseY: 0,
        cursorY: rows.length - 1,
        getLine: (y: number) => (rows[y] === undefined ? undefined : { isWrapped: false, translateToString: () => rows[y]! })
      }
    }
  }
  registerMarker(offset = 0): MarkerLike {
    const m = { line: this.rows.length - 1 + offset, isDisposed: false, dispose: () => (m.isDisposed = true) }
    return m
  }
  write(s: string): void {
    for (const ch of s) {
      if (ch === '\n') this.rows.push('')
      else this.rows[this.rows.length - 1] += ch
    }
  }
}

function setup(platform: 'iosxe' | 'auto' = 'iosxe') {
  const term = new FakeTerm()
  let t = 1000
  const pending: (() => void)[] = []
  const tracker = new BlockTracker(term, {
    platform: () => platform,
    onBlock: () => {},
    now: () => t,
    schedule: (fn) => (pending.push(fn), 0 as unknown as ReturnType<typeof setTimeout>),
    afterParsed: (fn) => fn()
  })
  let changes = 0
  tracker.onState(() => changes++)
  const out = (s: string) => {
    term.write(s)
    tracker.written()
    t += QUIET_MS + 1
    while (pending.length) pending.shift()!()
  }
  /** Keys typed and echoed by the device, then Enter. */
  const enter = (cmd: string) => {
    for (const ch of cmd) {
      tracker.sent(ch)
      out(ch)
    }
    tracker.sent('\r')
  }
  return { tracker, out, enter, advance: (ms: number) => (t += ms), changes: () => changes }
}

describe('running command', () => {
  it('on a session still being identified (auto), a typed command is timed too', () => {
    const { tracker, out, enter } = setup('auto')
    out('core-sw1#')
    enter('show clock')
    expect(tracker.running).toMatchObject({ command: 'show clock' })
    out('\n*10:00:00.000 UTC Thu Dec 3 2026\ncore-sw1#')
    expect(tracker.running).toBeNull()
    expect(tracker.lastRun).toMatchObject({ command: 'show clock' })
  })

  it('a Unix shell on an unidentified session is not timed', () => {
    const { tracker, out, enter } = setup('auto')
    out('bash-4.4# ')
    enter('ls -l')
    expect(tracker.running).toBeNull()
  })

  it('starts on Enter at a prompt and finishes when the next prompt appears', () => {
    const { tracker, out, enter, advance } = setup()
    out('core-sw1#')
    expect(tracker.mode).toBe('exec')
    enter('show tech')
    expect(tracker.running).toMatchObject({ command: 'show tech' })
    out('\n------ show version ------\n')
    advance(41_000)
    expect(tracker.running).not.toBeNull()
    out('lots of output\ncore-sw1#')
    expect(tracker.running).toBeNull()
    expect(tracker.lastRun).toMatchObject({ command: 'show tech' })
    expect(tracker.lastRun!.ms).toBeGreaterThanOrEqual(41_000)
  })

  it('an empty Enter does not start a run; a pager or confirm prompt does not restart one', () => {
    const { tracker, out, enter } = setup()
    out('core-sw1#')
    tracker.sent('\r')
    expect(tracker.running).toBeNull()
    out('\ncore-sw1#')
    enter('reload')
    const started = tracker.running
    expect(started).toMatchObject({ command: 'reload' })
    out('\nProceed with reload? [confirm]')
    tracker.sent('\r')
    expect(tracker.running).toBe(started)
  })

  it('a paste carries its command before the echo', () => {
    const { tracker, out } = setup()
    out('core-sw1#')
    tracker.sent('show clock\r')
    expect(tracker.running).toMatchObject({ command: 'show clock' })
  })

  it('tracks the prompt mode and can abandon a run', () => {
    const { tracker, out, enter, changes } = setup()
    out('core-sw1>')
    expect(tracker.mode).toBe('user')
    enter('enable')
    out('\ncore-sw1(config)#')
    expect(tracker.mode).toBe('config')
    enter('do show run')
    const before = changes()
    tracker.abandonRun()
    expect(tracker.running).toBeNull()
    expect(changes()).toBe(before + 1)
  })
})

describe('cli mode label', () => {
  it('maps prompt modes to exec, priv and config, falling back on the config flag', () => {
    expect(cliModeLabel('user')).toBe('exec')
    expect(cliModeLabel('exec')).toBe('priv')
    expect(cliModeLabel('config')).toBe('config')
    expect(cliModeLabel(undefined, true)).toBe('config')
    expect(cliModeLabel('exec', true)).toBe('config')
    expect(cliModeLabel(undefined)).toBeUndefined()
  })
})

describe('catch-up counting', () => {
  it('counts lines and syslog by severity across chunks', () => {
    const c = newCounters()
    countChunk(c, 'a\nb\n')
    const then = { lines: c.lines, syslog: [...c.syslog] }
    countChunk(c, '*Nov 30: %LINK-3-UPDOWN: Gi1 down\r\n%BGP-5-ADJCHANGE: up\n%SYS-5-CONFIG_I: x\nplain')
    const d = diffCounters(c, then)
    expect(d.lines).toBe(3)
    expect(d.syslog[3]).toBe(1)
    expect(d.syslog[5]).toBe(2)
    expect(catchUpText(new Date(2026, 10, 30, 14, 2).getTime(), d)).toBe('Since 14:02 · 3 lines · 3 syslog (1 sev-3)')
  })

  it('names only what there is', () => {
    const since = new Date(2026, 10, 30, 9, 5).getTime()
    expect(catchUpText(since, { lines: 1, syslog: [0, 0, 0, 0, 0, 0, 0, 0] })).toBe('Since 09:05 · 1 line')
    expect(catchUpText(since, { lines: 1412, syslog: [0, 0, 1, 2, 0, 1, 0, 0] })).toBe('Since 09:05 · 1,412 lines · 4 syslog (1 sev-2, 2 sev-3)')
    expect(catchUpText(since, { lines: 2, syslog: [0, 0, 0, 0, 0, 2, 0, 0] })).toBe('Since 09:05 · 2 lines · 2 syslog')
  })

  it('needs two minutes away and new lines', () => {
    expect(shouldCatchUp(119_999, { lines: 5, syslog: [] })).toBe(false)
    expect(shouldCatchUp(120_000, { lines: 0, syslog: [] })).toBe(false)
    expect(shouldCatchUp(120_000, { lines: 1, syslog: [] })).toBe(true)
  })

  it('caps the tail', () => {
    expect(capTail('abcdef', 10)).toBe('abcdef')
    expect(capTail('abcdef', 2)).toBe('[… first 4 characters of output omitted]\nef')
  })
})

describe('sparkline', () => {
  it('keeps the last 60 samples', () => {
    let ring: number[] | undefined
    for (let i = 0; i < 70; i++) ring = pushSample(ring, i)
    expect(ring).toHaveLength(RTT_SAMPLES)
    expect(ring![0]).toBe(10)
    expect(ring!.at(-1)).toBe(69)
  })

  it('draws nothing under two samples, and the newest point last', () => {
    expect(sparkPoints([5], 48, 12)).toBeNull()
    const p = sparkPoints([10, 20, 10], 48, 12)!
    expect(p.points).toBe('1,11 24,1 47,11')
    expect(p.last).toEqual({ x: 47, y: 11 })
    expect(sparkPoints([3, 3], 48, 12)!.points).toBe('1,6 47,6')
  })
})
