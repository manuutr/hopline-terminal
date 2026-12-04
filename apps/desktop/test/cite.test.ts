import { describe, expect, it } from 'vitest'
import { findCited, MIN_CITE, MIN_CITE_LINE } from '../src/renderer/src/lib/cite-match'

const lines = [
  'core-sw1#show ip interface brief',
  'Interface              IP-Address      OK? Method Status                Protocol',
  'GigabitEthernet1/0/1   10.0.0.1        YES manual up                    up',
  'GigabitEthernet1/0/2   unassigned      YES unset  administratively down down',
  'core-sw1#show ip interface brief',
  'GigabitEthernet1/0/2   unassigned      YES unset  down                  down',
  'interface GigabitEthernet1/0/3',
  ' shutdown',
  ' description uplink to dist-eos1 port 7'
].map((text, row) => ({ row, text }))

describe('citations', () => {
  it('finds the newest line, whatever the spacing and case', () => {
    expect(findCited(lines, 'GigabitEthernet1/0/2 unassigned YES unset down down')).toBe(5)
    expect(findCited(lines, 'gigabitethernet1/0/1   10.0.0.1')).toBe(2)
    expect(findCited(lines, 'administratively down')).toBe(3)
  })
  it('links a command to where it ran', () => {
    expect(findCited(lines, 'show ip interface brief')).toBe(4)
  })
  it('never links short or absent text', () => {
    expect('up up'.length).toBeLessThan(MIN_CITE)
    expect(findCited(lines, 'up up')).toBeNull()
    expect(findCited(lines, 'Gi0/1')).toBeNull()
    expect(findCited(lines, 'show running-config')).toBeNull()
  })
  describe('a line of a code block', () => {
    it('links when it starts a terminal line, or follows its prompt', () => {
      expect(findCited(lines, 'GigabitEthernet1/0/1   10.0.0.1', true)).toBe(2)
      expect(findCited(lines, 'show ip interface brief', true)).toBe(4)
      expect(findCited(lines, '  interface GigabitEthernet1/0/3', true)).toBe(6)
    })
    it('does not link a fragment from the middle of a line, or a short config line', () => {
      expect(findCited(lines, 'administratively down down', true)).toBeNull()
      expect(findCited(lines, 'uplink to dist-eos1 port 7', true)).toBeNull()
      expect(' shutdown'.trim().length).toBeLessThan(MIN_CITE_LINE)
      expect(findCited(lines, ' shutdown', true)).toBeNull()
      // Inline quotes still match inside a line.
      expect(findCited(lines, 'uplink to dist-eos1 port 7')).toBe(8)
    })
  })
})
