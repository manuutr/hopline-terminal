import { describe, expect, it } from 'vitest'
import { redact } from '../src'

// Audit 2026-11-28: each input reached a model with its secret intact. Several come from
// read-classified show commands the assistant may run on its own.
describe('redact: secrets found in the 2026-11 audit', () => {
  const cases: [string, ...string[]][] = [
    [' authentication remote pre-share key Ik3v2Remote', 'Ik3v2Remote'],
    [' authentication local pre-share key Ik3v2Local', 'Ik3v2Local'],
    [' server-private 10.1.1.1 key TacPriv8', 'TacPriv8'],
    [' server-private 10.1.1.2 timeout 5 key 7 0822455D0A16', '0822455D0A16'],
    [' pac key Plain2', 'Plain2'],
    ['Community name: Publ1cRW\nCommunity Index: Publ1cRW\nCommunity SecurityName: Publ1cRW\nstorage-type: nonvolatile active', 'Publ1cRW'],
    ['Key-chain BGP:\n    key 1 -- text "BgpK3yPlain"\n        accept lifetime (always valid) - (always valid) [valid now]', 'BgpK3yPlain'],
    ['username bob privilege 15 secret 0 two words', 'two', 'words'],
    ['username admin password 0 P@ss;w0rd', 'P@ss', 'w0rd'],
    ['snmp-server community ab{cd RO', 'ab', 'cd'],
    [' key-octet-string 7 075e731f1a5c4f524f43595f507f7d73706267', '075e731f1a5c4f524f43595f507f7d73706267'],
    ['config ap mgmtuser add username a password Pw1 enablesecret Sec1 all', 'Pw1', 'Sec1'],
    ['curl -H "X-PAN-KEY: LUFRPT14MW5xOEo1R09KVlBZNnpnemh0VHRBOWl6TGM9bXcwM3JHUGVhRlNiY0dCR0srNERUQT09" https://fw/api/', 'LUFRPT14MW5x'],
    ['GET /api/?type=op&key=c2VjcmV0LWFwaS1rZXk%3D&cmd=<show></show>', 'c2VjcmV0LWFwaS1rZXk']
  ]
  it.each(cases)('%s', (input, ...secrets) => {
    const { text, count } = redact(input)
    for (const s of secrets) expect(text).not.toContain(s)
    expect(count).toBeGreaterThan(0)
  })

  it('redacts every row of show crypto isakmp key and stops at the prompt', () => {
    const out = [
      'edge1#show crypto isakmp key',
      'Keyring      Hostname/Address                            Preshared Key',
      '',
      'default      203.0.113.5                                 IsakmpPl41n',
      'default      2001:DB8::1                                 Second6Key',
      'edge1#'
    ].join('\n')
    const { text, count } = redact(out)
    expect(text).not.toMatch(/IsakmpPl41n|Second6Key/)
    expect(count).toBe(2)
    expect(text).toContain('203.0.113.5')
    expect(text.split('\n').at(-1)).toBe('edge1#')
  })

  it('fails closed on unusual isakmp key rows', () => {
    const out = [
      'Keyring      Hostname/Address                            Preshared Key',
      'default      0.0.0.0        [0.0.0.0        ]           Wild1',
      '             198.51.100.7                                Cont2',
      'default      203.0.113.9                                 Ends#',
      'vrf-a        203.0.113.10                                After3',
      'edge1#'
    ].join('\n')
    const { text } = redact(out)
    expect(text).not.toMatch(/Wild1|Cont2|Ends#|After3/)
    expect(text).toContain('198.51.100.7')
    expect(text.endsWith('edge1#')).toBe(true)
  })

  it('ends the isakmp table at the next command in a multi-command selection', () => {
    const after = ['edge1#show ip route 10.0.0.0', 'Routing entry for 10.0.0.0/8', '  Known via "static", distance 1, metric 0']
    const out = ['Keyring      Hostname/Address                            Preshared Key', 'default      203.0.113.9                                 Ends#', ...after].join('\n')
    const { text } = redact(out)
    expect(text).not.toContain('Ends#')
    expect(text.split('\n').slice(-3)).toEqual(after)
  })

  it('keeps the context an engineer needs around the secret', () => {
    expect(redact('username admin password 5 $5$abc role network-admin').text).toBe('username admin password 5 <redacted> role network-admin')
    expect(redact('    key 1 -- text "BgpK3yPlain"').text).toBe('    key 1 -- text <redacted>')
    expect(redact(' authentication-key "x";').text).toBe(' authentication-key <redacted>;')
    expect(redact('community public {').text).toBe('community <redacted> {')
    expect(redact('   key 0abc1234 7 1234567890ABCDEF').text).toBe('   key 0abc1234 7 <redacted>')
  })
})
