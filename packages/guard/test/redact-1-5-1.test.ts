import { describe, expect, it } from 'vitest'
import { redact } from '../src'

/** Security review 1.5: redaction cost (M12). */

const ms = (s: string) => {
  const t = performance.now()
  redact(s)
  return performance.now() - t
}

describe('M12: linear on blank and whitespace-only lines', () => {
  it.each([
    ['blank lines', '\n'],
    ['whitespace-only lines', ' \t \n'],
    ['CRLF blank lines', '\r\n']
  ])('%s after "community" stay linear', (_, unit) => {
    // The review's shape: the gate word, then 160,000 empty lines (was over 3 s, quadratic).
    for (const lead of ['community\n', 'snmp {\n  community\n', 'set snmp community\n']) {
      const t = ms(lead + unit.repeat(160_000))
      expect(t).toBeLessThan(400)
    }
  })

  it('the ratio for 4x the input stays near 4', () => {
    const small = ms('community\n' + '\n'.repeat(40_000))
    const big = ms('community\n' + '\n'.repeat(160_000))
    expect(big).toBeLessThan(Math.max(small * 8, 100))
  })

  it('still masks the hierarchical community', () => {
    expect(redact('snmp {\n    community S3cretVal {\n').text).not.toContain('S3cretVal')
    expect(redact('\n\n  community "S3cretVal";').text).not.toContain('S3cretVal')
  })
})
