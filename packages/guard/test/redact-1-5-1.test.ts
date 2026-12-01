import { describe, expect, it } from 'vitest'
import { redact, REDACT_RULESET_VERSION } from '../src'

/** Security review 1.5: redaction cost (M12) and misses (M13). */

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

/** Security review 1.5 M13: secrets devices print in clear, and typed-only forms (the audit log). */
describe('M13: redaction misses', () => {
  it.each([
    ' ospf authentication-mode md5 1 plain S3cretVal',
    ' ospf authentication-mode simple plain S3cretVal',
    ' ospf authentication-mode hmac-sha256 1 plain S3cretVal',
    ' isis authentication-mode md5 plain S3cretVal',
    ' key-string plain S3cretVal',
    ' peer 10.1.1.1 password plain S3cretVal',
    ' md5-password plain 10.1.1.1 S3cretVal',
    'ip msdp password peer 1.1.1.1 0 S3cretVal',
    'ip msdp password peer 1.1.1.1 S3cretVal',
    'ip msdp vrf V password peer 1.1.1.1 7 S3cretVal',
    'ip msdp password 1.1.1.1 S3cretVal',
    '<snmp-community-string>S3cretVal</snmp-community-string>',
    '<entry name="x"><snmp-community-string>S3cretVal</snmp-community-string></entry>',
    '<radius-secret>S3cretVal</radius-secret>',
    'snmp mib community-map S3cretVal engineid 800000',
    'snmp mib community-map S3cretVal context c',
    'set security ike policy p pre-shared-key hexadecimal S3cretVal',
    '  bfd authentication keyed-sha1 key-id 1 key S3cretVal',
    '  bfd authentication keyed-sha1 key-id 1 hex-key S3cretVal',
    'snmp-server comm S3cretVal RO',
    'snmp-server commu S3cretVal RO',
    'snmp-server com S3cretVal RO',
    'ftp://user:S3c@retVal@host/x',
    'scp://user:S3c@ret@Val@host.example:/x'
  ])('%j is masked, and only the secret', (line) => {
    const r = redact(line)
    for (const part of ['S3cretVal', 'retVal', 'Val@host']) expect(r.text).not.toContain(part)
    expect(r.count).toBe(1)
    // The keyword and its context stay readable (the secret span alone becomes <redacted>).
    for (const kept of ['plain', 'peer', 'hexadecimal', 'engineid', 'context', 'key-id', '@host', 'snmp-server com'])
      if (line.includes(kept)) expect(r.text).toContain(kept)
  })

  it('leaves public and unrelated text alone', () => {
    for (const line of ['snmp-server contact Ops', 'show running-config | i plain', '<public-key>ssh-rsa AAAApublic</public-key>', 'mail me@x.com about https://host/x'])
      expect(redact(line)).toEqual({ text: line, count: 0 })
  })

  it('bumped the ruleset version so stored audit rows are redacted again', () => {
    expect(REDACT_RULESET_VERSION).toBeGreaterThanOrEqual(5)
  })

  const MB = 1024 * 1024
  const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB)
  it.each([
    'ip msdp password peer ',
    'msdp password peer 1.1.1.1 ',
    'md5-password plain ',
    'snmp mib community-map ',
    'bfd authentication x key-id 1 ',
    'snmp-server comm ',
    'a://b:c@',
    'x://u:@@',
    'ftp://u:' + '@'.repeat(300),
    '<a-b-c-',
    '<x-community-string>',
    'key-string plain '
  ])('1 MB of %j redacts in well under a second', (unit) => {
    for (const text of [fill(unit), fill(unit.replace(/ /g, '\n'))]) {
      const t = performance.now()
      redact(text)
      expect(performance.now() - t).toBeLessThan(400)
    }
  })
})
