import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { durationText, MODE_TEXT, sessionSummary } from '../src/renderer/src/features/liveness/session-text'

const src = (f: string) => readFileSync(join(__dirname, '../src/renderer/src', f), 'utf8')

describe('status bar Session item (G9)', () => {
  it('reads durations as people say them', () => {
    expect(durationText(0)).toBe('under a minute')
    expect(durationText(59_000)).toBe('under a minute')
    expect(durationText(7 * 60_000 + 30_000)).toBe('7 min')
    expect(durationText(2 * 3600_000)).toBe('2 h')
    expect(durationText(2 * 3600_000 + 5 * 60_000)).toBe('2 h 5 min')
    expect(durationText(-5)).toBe('under a minute')
  })

  it('summarises mode, uptime and round trip in one line, skipping what is unknown', () => {
    expect(sessionSummary(MODE_TEXT.priv, 7 * 60_000, 1)).toBe('Privileged exec · 7 min · 1 ms')
    expect(sessionSummary(undefined, undefined, 12)).toBe('12 ms')
    expect(sessionSummary(undefined, undefined, undefined)).toBe('')
  })

  it('keeps configuration mode glanceable in the bar', () => {
    const item = src('features/liveness/StatusVitals.tsx')
    expect(item).toMatch(/mode === 'config' && \(\s*<span data-cfg-badge/)
  })
})

describe('status bar (G9, G10)', () => {
  const bar = src('features/layout/StatusBar.tsx')

  it('has no always-on palette hint', () => {
    expect(bar).not.toMatch(/sc\('palette\.open'\)/)
  })

  it('never hides the read-only word: the lock and "Read-only" or "Changes allowed" at every width', () => {
    const ro = bar.slice(bar.indexOf('data-testid="read-only-status"'), bar.indexOf('</ReadOnlyConfirm>'))
    expect(ro).toContain('role="switch"')
    expect(ro).toContain('readOnlyStateText(ro.readOnly)')
    expect(ro).not.toMatch(/max-\[\d+px\]:hidden/)
    expect(ro).toMatch(/<Lock\b/)
  })

  it('uses a key, not a lock, for the vault, so the only lock is read-only', () => {
    const vault = bar.slice(bar.indexOf("vault?.mode === 'master'"), bar.indexOf('{localOnly &&'))
    expect(vault).not.toMatch(/<Lock(Open)?\b/)
  })

  it('dismisses the "tightened" toast when the confirm opens', () => {
    expect(bar).toMatch(/toast\.dismiss\(toastId\('default', READ_ONLY_COPY\.tightened\)\)/)
  })
})
