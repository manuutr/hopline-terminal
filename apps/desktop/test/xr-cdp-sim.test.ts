import { describe, expect, it } from 'vitest'
import { Shell } from '../../../packages/simulator/src/shell.ts'
import { makeIosxrDevice } from '../../../packages/simulator/src/devices/iosxr.ts'
import { parseLinks, parseNeighbors } from '../src/main/fleet/topology'

/** The neighbour view's first IOS XR step reads the simulator's CDP detail (1.8.1 follow-up). */
describe('IOS XR CDP detail from the simulator', () => {
  it('parses into neighbours with addresses and both ports', async () => {
    const d = makeIosxrDevice(Date.UTC(2026, 10, 24))
    let out = ''
    const sh = new Shell(d, { write: (s) => (out += s), close: () => {} }, 1000)
    sh.start()
    sh.input('show cdp neighbors detail\r')
    await sh.idle()
    await new Promise((r) => setTimeout(r, 2))
    const text = out.replace(/\r\n/g, '\n')
    const ns = parseNeighbors('iosxr', 'show cdp neighbors detail', text)
    expect(ns.length).toBeGreaterThan(0)
    expect(ns[0]).toMatchObject({ name: 'pe2', ip: '10.1.0.10' })
    const links = parseLinks('iosxr', 'show cdp neighbors detail', text)
    expect(links[0]).toMatchObject({ name: 'pe2' })
    expect(links[0]!.localPort).toMatch(/0\/0\/0\/2/)
    expect(links[0]!.remotePort).toMatch(/0\/0\/0\/2/)
  })
})
