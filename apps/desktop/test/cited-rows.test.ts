import { describe, expect, it } from 'vitest'
import { citedNames, citedRows } from '../src/renderer/src/features/ai/cited-names'

const answer = 'BGP to **10.0.0.2** is **Idle** because its uplink is down.\n- `show ip interface brief`: GigabitEthernet1/0/2 is **administratively down**.\nRun `no shutdown` on Gi1/0/2.'
const screen = [
  'core-sw1#show ip bgp summary',
  'BGP router identifier 10.255.0.1, local AS number 65001',
  'Neighbor        V           AS MsgRcvd MsgSent',
  '10.0.0.2        4        65002       0       0',
  '10.0.0.6        4        65000   61234   61190',
  'core-sw1#show ip interface brief',
  'GigabitEthernet1/0/1   10.0.0.5        YES NVRAM  up',
  'GigabitEthernet1/0/2   10.0.0.1        YES manual administratively down down',
  'Loopback0              10.255.0.1      YES NVRAM  up'
]

describe('cited rows', () => {
  it('names addresses and full interface names, not abbreviations or words', () => {
    expect(citedNames(answer)).toEqual(['10.0.0.2', 'GigabitEthernet1/0/2'])
  })
  it('marks only rows that start with a cited name, newest first', () => {
    expect(citedRows(screen, citedNames(answer))).toEqual([7, 3])
  })
  it('a mention mid-line is not a row about it', () => {
    expect(citedRows(screen, ['10.255.0.1'])).toEqual([])
  })
  it('caps how many rows one answer marks', () => {
    expect(citedRows(Array(20).fill('Vlan1  up'), ['Vlan1'], 6)).toHaveLength(6)
  })
  it('an answer with no names marks nothing', () => {
    expect(citedNames('The device looks healthy.')).toEqual([])
    expect(citedRows(screen, [])).toEqual([])
  })
})
