import { describe, expect, it } from 'vitest'
import type { NeighborLink } from '@shared/device-reads'
import { diagramWidths, fitDetail, fitName, fitText, type Measure } from '../src/renderer/src/features/device/fit'

/** A fake face: mono 7 px a character; the UI face 3 px for narrow letters and 7 px for the rest. */
const measure: Measure = (t, font) => (font === 'detail' ? [...t].reduce((w, c) => w + (/[il1.·/ ]/.test(c) ? 3 : 7), 0) : t.length * 7)

describe('neighbour diagram labels, by measured width', () => {
  it('fits by drawn width, not by a character count', () => {
    expect(fitText('Gi1/0/48', 56, measure, 'port')).toBe('Gi1/0/48')
    expect(fitText('GigabitEthernet1/0/48', 56, measure, 'port')).toBe('Gigabit…')
    expect(measure(fitText('GigabitEthernet1/0/48', 56, measure, 'port'), 'port')).toBeLessThanOrEqual(56)
    // Narrow letters in the UI face fit more than a mono count would allow.
    expect(fitText('ill.1.ill.1', 40, measure, 'detail')).toBe('ill.1.ill.1')
    expect(fitText('anything', 3, measure, 'port')).toBe('')
  })

  it('a long FQDN loses its domain before it is cut; an address is never split at a dot', () => {
    expect(fitName('edge-r1.lab.example.net', 200, measure)).toBe('edge-r1.lab.example.net')
    expect(fitName('edge-r1.lab.example.net', 100, measure)).toBe('edge-r1')
    expect(fitName('edge-r1.lab.example.net', 40, measure)).toBe('edge…')
    expect(fitName('10.255.0.10', 50, measure)).toBe('10.255…')
  })

  it('the platform gives way first, so the address stays whole', () => {
    expect(fitDetail('ISR4431/K9', '10.0.0.1', 300, measure)).toBe('ISR4431/K9 · 10.0.0.1')
    expect(fitDetail('ISR4431/K9', '10.0.0.1', 50, measure)).toBe('10.0.0.1')
    expect(fitDetail(undefined, undefined, 50, measure)).toBe('')
  })

  it('boxes grow to fit their names, while the cables keep room for the longest port', () => {
    const links: NeighborLink[] = [
      { name: 'edge-r1.lab.example.net', localPort: 'Gi1/0/1', remotePort: 'Gi0/0/0', platform: 'ISR4431/K9', ip: '10.0.0.1', via: ['CDP'] },
      { name: 'dist-eos1', localPort: 'Gi1/0/48', remotePort: 'Ethernet48', ip: '10.255.0.10', via: ['LLDP'], session: { id: 'd', name: 'dist-eos1', by: 'name' } }
    ]
    const wide = diagramWidths(600, 'core-sw1', links, measure)
    expect(wide.nbW).toBe(23 * 7 + 16)
    expect(wide.devW).toBe(8 * 7 + 16)
    const narrow = diagramWidths(320, 'core-sw1', links, measure)
    expect(narrow.label).toBeGreaterThanOrEqual(10 * 7)
    expect(narrow.nbW).toBeLessThan(wide.nbW)
  })
})
