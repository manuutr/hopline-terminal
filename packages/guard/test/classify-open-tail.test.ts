import { describe, expect, it } from 'vitest'
import { classify } from '../src'

/**
 * Security review 1.5 M11: words an open `...` node swallowed are options the tree does not model,
 * and the device may accept any unique prefix of its own words there. A mechanical sweep of every
 * prefix of the writer and action words under open show subtrees.
 */

const kind = (c: string, p: Parameters<typeof classify>[1]) => classify(c, p).kind
const prefixes = (w: string) => Array.from({ length: w.length }, (_, i) => w.slice(0, i + 1))

describe('open-tail writer and action words (review 1.5 M11)', () => {
  const opens = ['show logging profile wireless', 'show logging process wncd', 'show platform hardware qfp active statistics drop']

  for (const p of ['ios', 'iosxe', 'c9800'] as const)
    it(`${p}: every prefix of to-file is refused, with or without a file`, () => {
      for (const head of opens.slice(0, 2))
        for (const w of prefixes('to-file')) {
          expect(kind(`${head} ${w} bootflash:x.txt`, p), `${head} ${w}`).toBe('blocked')
          expect(kind(`${head} ${w}`, p), `${head} ${w}`).not.toBe('read')
        }
    })

  it('every prefix of clear, reset, delete and erase is more than a read', () => {
    for (const word of ['clear', 'reset', 'delete', 'erase'])
      for (const w of prefixes(word))
        for (const head of opens) expect(kind(`${head} ${w}`, 'iosxe'), `${head} ${w}`).not.toBe('read')
  })

  it('a swallowed word followed by a file-system argument is refused on every platform', () => {
    expect(kind('show logging profile wireless out bootflash:x.txt', 'iosxe')).toBe('blocked')
    expect(kind('show logging process wncd save disk0:/x', 'c9800')).toBe('blocked')
    expect(kind('show ip route x nvram:x', 'nxos')).toBe('blocked')
  })

  it('ordinary reads with addresses and modelled file arguments stay read', () => {
    expect(kind('show logging process wncd', 'iosxe')).toBe('read')
    expect(kind('show platform hardware qfp active statistics drop', 'iosxe')).toBe('read')
    expect(kind('show ipv6 route 2001:db8::1', 'iosxe')).toBe('read')
    expect(kind('show ip arp 10.0.0.1', 'ios')).toBe('read')
    expect(kind('test security-policy-match from trust to untrust source 10.0.0.1 destination 10.0.0.2 destination-port 443 protocol 6', 'panos')).toBe('read')
  })
})
