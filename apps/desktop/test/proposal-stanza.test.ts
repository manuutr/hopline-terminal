import { describe, expect, it } from 'vitest'
import { classify } from '@netaira/guard'
import { extractStanza, interfaceOf, MAX_STANZA_READS, stanzaCommand, stanzaReads } from '../src/main/agent/stanza'
import { predictStanza, stanzaDiffs } from '../src/renderer/src/features/ai/stanza-diff'

describe('stanza reads (main, G3)', () => {
  it('reads one stanza per interface head that has lines under it', () => {
    const commands = ['interface Gi1/0/2', 'description X', 'interface Gi1/0/3', 'shutdown', 'ip domain-lookup']
    const groups = [{ head: 0, members: [1] }, { head: 2, members: [3] }]
    expect(stanzaReads('iosxe', commands, groups)).toEqual([
      { head: 'interface Gi1/0/2', command: 'show running-config interface Gi1/0/2' },
      { head: 'interface Gi1/0/3', command: 'show running-config interface Gi1/0/3' }
    ])
  })
  it('global lines, ranges and platforms without a stanza command read nothing', () => {
    expect(stanzaReads('iosxe', ['ip domain-lookup'], [])).toEqual([])
    expect(stanzaReads('iosxe', ['interface range Gi1/0/1 - 4', 'shutdown'], [{ head: 0, members: [1] }])).toEqual([])
    expect(stanzaReads('junos', ['interface ge-0/0/1', 'x'], [{ head: 0, members: [1] }])).toEqual([])
  })
  it('caps and deduplicates the reads', () => {
    const commands = Array.from({ length: 10 }, (_, i) => [`interface Gi1/0/${i}`, 'shutdown']).flat()
    const groups = Array.from({ length: 10 }, (_, i) => ({ head: i * 2, members: [i * 2 + 1] }))
    expect(stanzaReads('ios', commands, groups)).toHaveLength(MAX_STANZA_READS)
    expect(stanzaReads('ios', ['interface Gi1/0/2', 'a', 'interface Gi1/0/2', 'b'], [{ head: 0, members: [1] }, { head: 2, members: [3] }])).toHaveLength(1)
  })
  it('interface names: "Ethernet 1" joins, an injected second command does not', () => {
    expect(interfaceOf('interface Ethernet 1')).toBe('Ethernet1')
    expect(interfaceOf('interface Gi1/0/2 ; reload')).toBeNull()
    expect(interfaceOf('interface Gi1/0/2 ;')).toBeNull()
    expect(interfaceOf('description interface')).toBeNull()
  })
  it('every stanza command the reads can produce classifies as read for its platform (the guard decides at run time too)', () => {
    for (const p of ['ios', 'iosxe', 'nxos', 'eos', 'iosxr', 'asa', 'c9800', 'aoscx'] as const) {
      const cmd = stanzaCommand(p, p === 'eos' ? 'Ethernet1' : 'GigabitEthernet1/0/2')!
      expect(classify(cmd, p).kind, `${p}: ${cmd}`).toBe('read')
    }
  })
  it('cuts the stanza out of the device answer', () => {
    const out = 'Building configuration...\n\nCurrent configuration : 96 bytes\n!\ninterface GigabitEthernet1/0/2\n description uplink\n switchport mode access\nend\n'
    expect(extractStanza(out)).toEqual(['interface GigabitEthernet1/0/2', ' description uplink', ' switchport mode access'])
    expect(extractStanza('% Invalid input detected at \'^\' marker.')).toBeNull()
  })
})

describe('predicted after (renderer, G3)', () => {
  const before = ['interface GigabitEthernet1/0/2', ' description old', ' switchport mode access', ' shutdown']
  it('a single-value command replaces its line', () => expect(predictStanza(before, ['description new'])).toEqual(['interface GigabitEthernet1/0/2', ' description new', ' switchport mode access', ' shutdown']))
  it('"no X" removes X and X …', () => {
    expect(predictStanza(before, ['no shutdown'])).toEqual(['interface GigabitEthernet1/0/2', ' description old', ' switchport mode access'])
    expect(predictStanza(before, ['no description'])).toEqual(['interface GigabitEthernet1/0/2', ' switchport mode access', ' shutdown'])
  })
  it('a new line is added; one already there is not repeated', () => {
    expect(predictStanza(before, ['spanning-tree portfast', 'shutdown']).slice(-1)).toEqual([' spanning-tree portfast'])
  })
  it('turning something on replaces its explicit "no" form', () => expect(predictStanza(['interface Ethernet1/1', ' no shutdown'], ['shutdown'])).toEqual(['interface Ethernet1/1', ' shutdown']))
  it('only ticked lines count; an unticked head means no change', () => {
    const commands = ['interface Gi1/0/2', 'description new', 'no shutdown']
    const groups = [{ head: 0, members: [1, 2] }]
    const stanzas = [{ head: 'interface Gi1/0/2', lines: before }]
    expect(stanzaDiffs(stanzas, commands, groups, [true, true, false])[0]!.after).toContain(' shutdown')
    expect(stanzaDiffs(stanzas, commands, groups, [true, true, false])[0]!.after).toContain(' description new')
    expect(stanzaDiffs(stanzas, commands, groups, [false, false, false])[0]).toMatchObject({ after: before, changed: 0 })
  })
})
