import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compareCheck, compareSnapshots, keyColumns, type CheckRead } from '@shared/device-reads'
import { AuditLog } from '../src/main/db/audit'
import { openDb } from '../src/main/db'
import { parseLinks, portKey, shortPort } from '../src/main/fleet/topology'
import { parseSafe } from '../src/main/parse/safe'
import { registerParser } from '../src/main/productivity/parsers'
import { GuardedRunner } from '../src/main/productivity/runner'
import { checkCommands, DeviceReads } from '../src/main/productivity/device-reads'
import { classify, isPlatform } from '@hopline/guard'
import { SESSION_PLATFORMS } from '@hopline/guard'
import { simHost, testSettings, type SimHost } from './fleet-helpers'

const read = (over: Partial<CheckRead>): CheckRead => ({ id: 'bgp', label: 'BGP peers', command: 'show ip bgp summary', status: 'ok', output: '', ...over })
const BGP = ['BGP_NEIGHBOR', 'NEIGHBOR_AS', 'MESSAGES_RECEIVED', 'MESSAGES_SENT', 'UP_DOWN', 'STATE_OR_PREFIXES_RECEIVED']

describe('change check: comparing two reads', () => {
  it('ignores clocks and counters, and does not count a moving prefix count as a change', () => {
    const before = read({ table: { headers: BGP, rows: [['10.0.0.2', '65002', '100', '90', '1d02h', '120'], ['10.0.0.3', '65003', '5', '5', '00:10:00', '7']] } })
    const after = read({ table: { headers: BGP, rows: [['10.0.0.2', '65002', '180', '170', '1d03h', '121'], ['10.0.0.3', '65003', '9', '9', '00:11:00', '7']] } })
    const d = compareCheck(before, after)
    expect(d.outcome).toBe('same')
    expect(d.summary).toEqual(['1 BGP peer with a different prefix count (not counted as a change)'])
  })

  it('reports a peer that went down, and one that is gone', () => {
    const before = read({ table: { headers: BGP, rows: [['10.0.0.2', '65002', '100', '90', '1d02h', '120'], ['10.0.0.3', '65003', '5', '5', '00:10:00', '7']] } })
    const after = read({ table: { headers: BGP, rows: [['10.0.0.2', '65002', '101', '91', '00:00:04', 'Idle']] } })
    const d = compareCheck(before, after)
    expect(d.outcome).toBe('changed')
    expect(d.changed).toEqual([{ key: '10.0.0.2', changes: [{ column: 'STATE_OR_PREFIXES_RECEIVED', before: '120', after: 'Idle' }] }])
    expect(d.removed.map((r) => r[0])).toEqual(['10.0.0.3'])
    expect(d.summary[0]).toBe('1 BGP peer gone: 10.0.0.3')
  })

  it('groups equal-cost routes by prefix', () => {
    const H = ['VRF', 'PROTOCOL', 'NETWORK', 'PREFIX_LENGTH', 'NEXTHOP_IP', 'UPTIME']
    const r = (rows: string[][]) => read({ id: 'routes', label: 'Routing table', command: 'show ip route', table: { headers: H, rows } })
    const ecmp = [['', 'O', '10.1.0.0', '16', '10.0.0.1', '1d'], ['', 'O', '10.1.0.0', '16', '10.0.0.5', '1d']]
    expect(compareCheck(r(ecmp), r([...ecmp].reverse().map((x) => [...x.slice(0, 5), '2d']))).outcome).toBe('same')
    const lost = compareCheck(r(ecmp), r([ecmp[0]!]))
    expect(lost.changed).toEqual([{ key: '10.1.0.0/16', changes: [{ column: 'rows', before: '2', after: '1' }] }])
    expect(keyColumns('routes', H)).toEqual([0, 2, 3])
  })

  it('never says "no change" when a reading is missing or incomplete', () => {
    expect(compareCheck(read({}), read({ status: 'timeout', reason: 'no prompt after 8 s' }))).toMatchObject({ outcome: 'unreadable', summary: ['BGP peers: could not read after the change (no prompt after 8 s)'] })
    expect(compareCheck(read({ status: 'error', reason: 'BGP not active' }), read({ status: 'error', reason: 'BGP not active' })).outcome).toBe('unavailable')
    expect(compareCheck(read({ status: 'error' }), read({})).outcome).toBe('unreadable')
    expect(compareCheck(read({ truncated: true }), read({})).outcome).toBe('unreadable')
    const r = compareSnapshots([read({}), read({ id: 'ospf', label: 'OSPF neighbors' })], [read({})])
    expect(r.checks.find((c) => c.id === 'ospf')).toMatchObject({ outcome: 'unreadable', reason: 'not read after the change' })
    expect(r.headline).toEqual(['OSPF neighbors: not read after the change'])
  })

  it('compares as text, with clocks masked, when no template parsed the output', () => {
    const out = (state: string) => `r1#show ip bgp summary\nNeighbor 10.0.0.2 up for 1d02h, state ${state}\nLast update 12:00:01\nr1#`
    const same = compareCheck(read({ output: out('Established') }), read({ output: out('Established').replace('12:00:01', '12:05:09') }))
    expect(same).toMatchObject({ outcome: 'same', mode: 'text' })
    const changed = compareCheck(read({ output: out('Established') }), read({ output: out('Idle') }))
    expect(changed.outcome).toBe('changed')
    expect(changed.lines?.map((l) => l.op)).toEqual(['del', 'add'])
  })
})

describe('change check and neighbour commands', () => {
  it('are read-only on every platform that has them', () => {
    for (const p of SESSION_PLATFORMS) {
      if (!isPlatform(p)) continue
      for (const c of checkCommands(p)) expect(classify(c.command, p).kind, `${p}: ${c.command}`).toBe('read')
    }
  })

  it('compares interface names across CDP and LLDP forms', () => {
    expect(portKey('GigabitEthernet1/0/2')).toBe(portKey('Gi1/0/2'))
    expect(portKey('Ethernet1')).toBe(portKey('Et1'))
    expect(portKey('TenGigabitEthernet1/1/1')).not.toBe(portKey('Gi1/1/1'))
    expect(['GigabitEthernet1/0/6', 'TenGigabitEthernet1/1/1', 'Ethernet48', 'xe-0/0/1', 'Gig 1/0/2'].map(shortPort)).toEqual(['Gi1/0/6', 'Te1/1/1', 'Ethernet48', 'xe-0/0/1', 'Gig 1/0/2'])
  })

  it('keeps two links to the same neighbour, and cleans device-controlled text', () => {
    const text = [
      'Local Interface    Parent Interface    Chassis Id          Port info          System Name',
      'xe-0/0/0           ae0                 00:11:22:33:44:55   Ethernet1          spine1',
      'xe-0/0/1           ae0                 00:11:22:33:44:55   Ethernet2          spine1'
    ].join('\n')
    const links = parseLinks('junos', 'show lldp neighbors', text)
    expect(links.map((l) => [l.localPort, l.remotePort, l.name])).toEqual([['xe-0/0/0', 'Ethernet1', 'spine1'], ['xe-0/0/1', 'Ethernet2', 'spine1']])
  })
})

describe('live reads on a simulated switch', () => {
  let host: SimHost
  beforeAll(async () => {
    registerParser((p, c, t, o) => parseSafe(p, c, t, o?.budgetMs, o?.budget))
    host = await simHost([{ name: 'core-sw1', platform: 'iosxe' }, { name: 'edge-r1', platform: 'iosxe' }, { name: 'dist-eos1', platform: 'eos' }])
  })
  afterAll(async () => {
    registerParser(null)
    await host.stop()
  })

  const setup = async () => {
    const audit = new AuditLog(openDb(':memory:'))
    const reads = new DeviceReads({ runner: new GuardedRunner({ term: host, settings: testSettings(), audit }), repo: { listSessions: () => host.sessions } })
    const { tabId } = await host.openBackground('sess-core-sw1')
    return { audit, reads, tabId }
  }

  it('lists one link per port, CDP and LLDP merged, matched to saved sessions; audited as neighbors', async () => {
    const { audit, reads, tabId } = await setup()
    const v = await reads.neighbors(tabId)
    expect(v).toMatchObject({ device: 'core-sw1', supported: true })
    expect(v.steps.map((s) => [s.command, s.status])).toEqual([['show cdp neighbors detail', 'ok'], ['show lldp neighbors detail', 'ok']])
    expect(v.links.map((l) => [l.localPort, l.name, l.remotePort, l.via.join('+'), l.session?.name ?? null])).toEqual([
      ['Gi1/0/1', 'edge-r1.lab.example.net', 'Gi0/0/0', 'CDP+LLDP', 'edge-r1'],
      ['Gi1/0/6', 'AP-3F-East', 'Gi0', 'CDP', null],
      ['Gi1/0/48', 'dist-eos1', 'Ethernet48', 'LLDP', 'dist-eos1']
    ])
    expect(audit.list().map((r) => [r.source, r.kind, r.decision])).toEqual([['neighbors', 'read', 'executed'], ['neighbors', 'read', 'executed']])
  })

  it('reports exactly the interface that was shut between the two snapshots', async () => {
    const { audit, reads, tabId } = await setup()
    await expect(reads.after(tabId)).rejects.toThrow(/before snapshot first/)
    const before = await reads.before(tabId)
    expect(before.checks.map((c) => [c.id, c.status])).toEqual([['interfaces', 'ok'], ['bgp', 'ok'], ['ospf', 'ok'], ['routes', 'ok']])
    const i = host.sims[0]!.device.interfaces.find((x) => x.short === 'Gi1/0/3')!
    i.adminUp = false
    try {
      const r = await reads.after(tabId)
      expect(r.checks.map((c) => [c.id, c.outcome])).toEqual([['interfaces', 'changed'], ['bgp', 'same'], ['ospf', 'same'], ['routes', 'same']])
      expect(r.checks[0]!.changed.map((c) => c.key)).toEqual(['Gi1/0/3'])
      expect(r.headline[0]).toMatch(/^interface Gi1\/0\/3: status connected → disabled/)
    } finally {
      i.adminUp = true
    }
    // Everything ran as a read, through the guard, and is on record as before and after.
    const rows = audit.list()
    expect(rows.every((x) => x.source === 'change-check' && x.kind === 'read' && x.decision === 'executed')).toBe(true)
    expect(rows.filter((x) => x.reason.includes('before')).length).toBe(4)
    expect(rows.filter((x) => x.reason.includes('after')).length).toBe(4)
    // The snapshot is kept: the check can be repeated, and forgotten.
    expect(reads.plan(tabId).before?.device).toBe('core-sw1')
    reads.forget(tabId)
    expect(reads.plan(tabId).before).toBeNull()
  }, 30_000)

  it('refuses a second read on a busy tab, and reads nothing on a closed tab', async () => {
    const { reads, tabId } = await setup()
    const first = reads.neighbors(tabId)
    await expect(reads.neighbors(tabId)).rejects.toThrow(/already running/)
    await first
    host.close(tabId)
    await expect(reads.neighbors(tabId)).rejects.toThrow(/closed/)
  })
})
