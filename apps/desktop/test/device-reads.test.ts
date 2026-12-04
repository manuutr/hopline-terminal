import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareCheck, compareSnapshots, durationSeconds, keyColumns, type CheckRead } from '@shared/device-reads'
import { AuditLog } from '../src/main/db/audit'
import { openDb } from '../src/main/db'
import { parseLinks, parseNeighbors, portKey, shortPort, TOPOLOGY_COMMANDS } from '../src/main/fleet/topology'
import { parseSafe } from '../src/main/parse/safe'
import { registerParser } from '../src/main/productivity/parsers'
import { GuardedRunner } from '../src/main/productivity/runner'
import { builtinTable, checkCommands, DeviceReads } from '../src/main/productivity/device-reads'
import { classify, isPlatform } from '@netaira/guard'
import { SESSION_PLATFORMS } from '@netaira/guard'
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
    expect(lost.changed).toEqual([{ key: '10.1.0.0/16', changes: [{ column: 'paths', before: 'O 10.0.0.5', after: 'none' }] }])
    // One of two next hops replaced: the finding names both, not "2 → 2".
    const moved = compareCheck(r(ecmp), r([ecmp[0]!, ['', 'O', '10.1.0.0', '16', '10.0.0.9', '1d']]))
    expect(moved.changed).toEqual([{ key: '10.1.0.0/16', changes: [{ column: 'paths', before: 'O 10.0.0.5', after: 'O 10.0.0.9' }] }])
    expect(moved.summary[0]).toBe('route 10.1.0.0/16: paths O 10.0.0.5 → O 10.0.0.9')
    expect(keyColumns('routes', H)).toEqual([0, 2, 3])
  })

  it('reports a BGP peer that bounced and came back (its uptime went down)', () => {
    const t = (up: string) => read({ table: { headers: BGP, rows: [['10.0.0.2', '65002', '100', '90', up, '120']] } })
    expect(compareCheck(t('1d02h'), t('1d03h')).outcome).toBe('same')
    expect(compareCheck(t('1d02h'), t('00:00:41')).changed).toEqual([{ key: '10.0.0.2', changes: [{ column: 'UP_DOWN', before: '1d02h', after: '00:00:41 (reset)' }] }])
    expect(compareCheck(t('never'), t('00:00:41')).outcome).toBe('same')
    expect(['00:10:00', '1d02h', '5w6d', '1y2w', '2h15m', 'never', '12'].map(durationSeconds)).toEqual([600, 93_600, 3_542_400, 32_745_600, 8100, null, null])
  })

  it('never says "no change" when a reading is missing or incomplete', () => {
    expect(compareCheck(read({}), read({ status: 'timeout', reason: 'no prompt after 8 s' }))).toMatchObject({ outcome: 'unreadable', summary: ['BGP peers: could not read after the change (no prompt after 8 s)'] })
    expect(compareCheck(read({ status: 'error', reason: 'BGP not active' }), read({ status: 'error', reason: 'BGP not active' })).outcome).toBe('unavailable')
    expect(compareCheck(read({ status: 'error' }), read({}))).toMatchObject({ outcome: 'unreadable', summary: ['BGP peers: not read before the change, so not compared'] })
    expect(compareCheck(read({ truncated: true }), read({})).outcome).toBe('unreadable')
    const r = compareSnapshots([read({}), read({ id: 'ospf', label: 'OSPF neighbors' })], [read({})])
    expect(r.checks.find((c) => c.id === 'ospf')).toMatchObject({ outcome: 'unreadable', reason: 'not read after the change' })
    expect(r.headline).toEqual(['OSPF neighbors: not read after the change'])
  })

  it('masks timers in text mode', () => {
    const t = (n: string) => read({ id: 'ospf', label: 'OSPF neighbors', output: `neighbor 10.0.0.9\n  status: full\n  lifetime remain:              ${n}\n  Dead timer due in 00:00:${n}` })
    expect(compareCheck(t('33'), t('35')).outcome).toBe('same')
    const init = read({ ...t('35'), output: t('35').output.replace('full', 'init') })
    expect(compareCheck(t('33'), init).outcome).toBe('changed')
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

  it('takes only the chosen checks, and compares the same ones after', async () => {
    const { audit, reads, tabId } = await setup()
    const b = await reads.before(tabId, ['interfaces', 'ospf'])
    expect(b.checks.map((c) => c.id)).toEqual(['interfaces', 'ospf'])
    const r = await reads.after(tabId)
    expect(r.checks.map((c) => [c.id, c.outcome])).toEqual([['interfaces', 'same'], ['ospf', 'same']])
    expect(audit.list().map((x) => x.command).sort()).toEqual(['show interfaces status', 'show interfaces status', 'show ip ospf neighbor', 'show ip ospf neighbor'])
  })

  it('Stop ends a snapshot: the rest is not sent and no snapshot is kept', async () => {
    const { reads, tabId } = await setup()
    const sentBefore = host.sent.length
    const p = reads.before(tabId)
    reads.cancel(tabId)
    await expect(p).rejects.toThrow('Stopped')
    expect(host.sent.length - sentBefore).toBeLessThanOrEqual(1)
    expect(reads.plan(tabId).before).toBeNull()
  })

  it('refuses a second read on a busy tab, and reads nothing on a closed tab', async () => {
    const { reads, tabId } = await setup()
    const first = reads.neighbors(tabId)
    await expect(reads.neighbors(tabId)).rejects.toThrow(/already running/)
    await first
    host.close(tabId)
    await expect(reads.neighbors(tabId)).rejects.toThrow(/closed/)
  })
})

describe('live reads on every simulated platform with neighbor or check commands', () => {
  const PLATFORMS = ['eos', 'nxos', 'junos', 'iosxr', 'panos', 'fortios', 'aoscx', 'vrp'] as const
  let host: SimHost
  beforeAll(async () => {
    registerParser((p, c, t, o) => parseSafe(p, c, t, o?.budgetMs, o?.budget))
    host = await simHost(PLATFORMS.map((p) => ({ name: `dev-${p}`, platform: p })))
  })
  afterAll(async () => {
    registerParser(null)
    await host.stop()
  })

  it.each(PLATFORMS)('%s: two snapshots with nothing changed report no change, and links carry both ports', async (platform) => {
    const audit = new AuditLog(openDb(':memory:'))
    const reads = new DeviceReads({ runner: new GuardedRunner({ term: host, settings: testSettings(), audit }), repo: { listSessions: () => host.sessions } })
    const { tabId } = await host.openBackground(`sess-dev-${platform}`)
    const v = await reads.neighbors(tabId)
    // A command the device refuses (no CDP on the simulated IOS XR) is a reported step, not an error.
    if (v.supported) for (const l of v.links) expect([l.localPort, l.remotePort].every(Boolean), JSON.stringify(l)).toBe(true)
    if (platform !== 'iosxr') expect(v.steps.every((s) => s.status === 'ok'), JSON.stringify(v.steps)).toBe(true)
    else expect(v.steps.find((s) => /lldp/.test(s.command))?.status).toBe('ok')
    // Every simulated device has LLDP neighbours, so an empty view is a parse failure, not a quiet device.
    expect(v.links.length, JSON.stringify(v.steps)).toBeGreaterThan(0)
    if (platform === 'iosxr' || platform === 'aoscx' || platform === 'vrp') expect(v.links.some((l) => l.ip), JSON.stringify(v.links)).toBe(true)
    const checks = checkCommands(platform)
    if (checks.length) {
      await reads.before(tabId)
      // Let clocks, uptimes and counters move between the two reads.
      await new Promise((r) => setTimeout(r, 1100))
      const r = await reads.after(tabId)
      const wrong = r.checks.filter((c) => c.outcome === 'changed')
      expect(wrong.map((c) => ({ id: c.id, mode: c.mode, summary: c.summary, lines: c.lines?.slice(0, 6) })), platform).toEqual([])
    }
    expect(host.sent.filter((s) => s.device === `dev-${platform}`).every((s) => s.kind === 'read')).toBe(true)
    host.close(tabId)
  }, 30_000)
})

describe('LLDP detail on IOS XR, AOS-CX and VRP (ntc-templates samples in packages/parsers)', () => {
  const FIX = join(__dirname, '../../../packages/parsers/test/fixtures')
  const raw = (path: string) => readFileSync(join(FIX, path), 'utf8')
  const links = (platform: 'iosxr' | 'aoscx' | 'vrp', path: string) =>
    parseLinks(platform, TOPOLOGY_COMMANDS[platform]![TOPOLOGY_COMMANDS[platform]!.length - 1]!, raw(path)).map((l) => [l.localPort, l.shown, l.remotePort, l.ip])

  it('IOS XR: show lldp neighbors detail', () => {
    expect(TOPOLOGY_COMMANDS.iosxr).toContain('show lldp neighbors detail')
    expect(links('iosxr', 'cisco_xr/show_lldp_neighbors_detail/cisco_xr_show_lldp_neighbors_detail_01.raw')).toEqual([
      ['FourHundredGigE0/0/0/0', 'router-400.router.com', 'Fou1/0/22', '172.1.1.79'],
      ['FourHundredGigE0/0/0/28', 'router2.com', 'FourHundredGigE0/0/0/28', '172.1.1.64'],
      ['FourHundredGigE0/0/0/29', 'router66.router.com', 'FourHundredGigE0/0/0/29', '172.1.1.66'],
      ['Hu0/0/0/30', 'otter-buffy', 'Eth1/4', '172.1.1.158'],
      ['Hu0/0/0/31', 'onyx.mgmt.com', 'Eth2/4', '172.1.1.158']
    ])
  })

  it('AOS-CX: show lldp neighbor-info detail; an access point shows its port description, not its MAC', () => {
    expect(TOPOLOGY_COMMANDS.aoscx).toEqual(['show lldp neighbor-info detail'])
    const got = links('aoscx', 'aruba_aoscx/show_lldp_neighbors-info_detail/show_lldp_neighbors-info_detail.raw')
    expect(got.slice(0, 3)).toEqual([
      ['1/1/1', 'ap-9999-335-fe', 'eth0', '10.252.99.12'],
      ['1/1/2', 'ap-9999-535-fe', 'eth0', '10.252.99.11'],
      ['1/1/52', 'rtr-agg-0620-a', '1/1/1', '10.252.15.17']
    ])
    expect(got).toHaveLength(6)
    // The newer `Neighbor System-Name` label.
    expect(links('aoscx', 'aruba_aoscx/show_lldp_neighbors-info_detail/show_lldp_neighbors-info_detail_issue1453.raw').map((l) => [l[0], l[1], l[3]])).toEqual([
      ['1/1/10', 'SYSNAME_TEXT', '123.123.123.123'],
      ['1/1/11', 'AP3-4-3', '123.123.123.123'],
      ['1/1/12', 'SYSNAME_TEXT', '123.123.123.123']
    ])
  })

  it('VRP: display lldp neighbor, both the S-series and CloudEngine layouts', () => {
    expect(TOPOLOGY_COMMANDS.vrp).toEqual(['display lldp neighbor'])
    expect(links('vrp', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor.raw')).toEqual([
      ['Gi0/0/1', 'tsa-2960-sw01', 'Gi1/0/1', '192.168.0.240'],
      ['Gi0/0/8', 'tsa-2960-sw01', 'Gi1/0/2', '192.168.0.241']
    ])
    expect(links('vrp', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor1.raw')).toEqual([['XGigabitEthernet0/0/1', 'ROUTER2', 'XGigabitEthernet0/0/2', '169.254.1.2']])
    expect(links('vrp', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor3.raw')).toEqual([['GE1/0/25', 'something.example.com', 'Gi2/0/10', '1.1.1.1']])
    // A MAC management address (all802) is no IP; a MAC port ID with no description stays the MAC.
    const six = links('vrp', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor6.raw')
    expect(six[0]).toEqual(['XGigabitEthernet0/0/1', 'XXXX', 'Ten-GigabitEthernet1/0/23', undefined])
    expect(six.find((l) => l[3])).toEqual(['XGigabitEthernet0/0/6', 'XXXXXXXXXX', 'XGigabitEthernet0/0/1', '20.20.20.20'])
    // A port ID that is only an index (`0`) shows the port description instead.
    const five = links('vrp', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor5.raw')
    expect(five.filter((l) => l[2] === 'eth0').length).toBe(2)
    expect(five.some((l) => l[2] === '0')).toBe(false)
  })

  it('the topology walk reads the same names and addresses (labels, including VRP `Management address value`)', () => {
    const names = (platform: 'iosxr' | 'aoscx' | 'vrp', command: string, path: string) => parseNeighbors(platform, command, raw(path)).map((n) => [n.name, n.ip])
    expect(names('vrp', 'display lldp neighbor', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor1.raw')).toEqual([['router2', '169.254.1.2']])
    expect(names('vrp', 'display lldp neighbor', 'huawei_vrp/display_lldp_neighbor/huawei_vrp_display_lldp_neighbor4.raw')).toEqual([['ap_principal', '1.1.1.1'], ['sw_380_1', '10.11.11.11']])
    expect(names('aoscx', 'show lldp neighbor-info detail', 'aruba_aoscx/show_lldp_neighbors-info_detail/show_lldp_neighbors-info_detail.raw')).toEqual([
      ['ap-9999-335-fe', '10.252.99.12'],
      ['ap-9999-535-fe', '10.252.99.11'],
      ['rtr-agg-0620-a', '10.252.15.17'],
      ['rtr-agg-0620-b', '10.252.15.18']
    ])
    expect(names('iosxr', 'show lldp neighbors detail', 'cisco_xr/show_lldp_neighbors_detail/cisco_xr_show_lldp_neighbors_detail_01.raw')[0]).toEqual(['router-400', '172.1.1.79'])
  })

  it('AOS-CX names survive a line the template rejects (labels only, no ports)', () => {
    const text = raw('aruba_aoscx/show_lldp_neighbors-info_detail/show_lldp_neighbors-info_detail.raw') + '\nSome new firmware line\n'
    expect(parseLinks('aoscx', 'show lldp neighbor-info detail', text).map((l) => [l.shown, l.ip, l.localPort])[2]).toEqual(['rtr-agg-0620-a', '10.252.15.17', undefined])
  })
})

describe('FortiOS LLDP summary (verified samples, Fortinet community articles 240590 and 401594)', () => {
  it('7.0.4 and later: local interface name, neighbour port and system', () => {
    const text = [
      "1 port 'wan1' 5 mac E0:23:FF:AE:66:5D chassis E0:23:FF:AE:66:4E port 'port15' system 'Example_Router'",
      "2 port 'b' 14 mac 78:18:EC:B4:67:C9 chassis 78:18:EC:B4:67:C8 port 'port1' system 'Example_Switch'",
      "3 port 'wan2' 6 mac 6C:41:6A:D8:CE:B0 chassis 6C:41:6A:D3:DE:80 port 'Te1/0/1' system 'Switch'"
    ].join('\n')
    expect(parseLinks('fortios', 'diagnose lldprx neighbor summary', text)).toEqual([
      { name: 'example_router', shown: 'Example_Router', localPort: 'wan1', remotePort: 'port15' },
      { name: 'example_switch', shown: 'Example_Switch', localPort: 'b', remotePort: 'port1' },
      { name: 'switch', shown: 'Switch', localPort: 'wan2', remotePort: 'Te1/0/1' }
    ])
  })
  it('before 7.0.4: only the local index; the domain is dropped from the name', () => {
    const text = "3 port 23 mac C0:D6:82:ED:A9:B4  chassis C0:D6:82:ED:A9:84 port 'Ethernet48' system 'sw-p10-pfs001.example.com'"
    expect(parseLinks('fortios', 'diagnose lldprx neighbor summary', text)).toEqual([{ name: 'sw-p10-pfs001', shown: 'sw-p10-pfs001.example.com', localPort: 'index 23', remotePort: 'Ethernet48' }])
  })
  it('no neighbours, an error, or a hostile line give nothing', () => {
    expect(parseLinks('fortios', 'diagnose lldp rx neighbor summary', 'Unknown action 0\nCommand fail. Return code -1')).toEqual([])
    expect(parseLinks('fortios', 'diagnose lldprx neighbor summary', "1 port 'x' 1 mac a chassis b port 'p' system ''")).toEqual([])
  })
})

describe('FortiOS on the simulator: neighbours, HA and IPsec checks', () => {
  let host: SimHost
  beforeAll(async () => {
    registerParser((p, c, t, o) => parseSafe(p, c, t, o?.budgetMs, o?.budget))
    host = await simHost([{ name: 'dev-fgt', platform: 'fortios' }])
  })
  afterAll(async () => {
    registerParser(null)
    await host.stop()
  })
  it('lists LLDP links with both ports and plans the HA and VPN checks', async () => {
    const audit = new AuditLog(openDb(':memory:'))
    const reads = new DeviceReads({ runner: new GuardedRunner({ term: host, settings: testSettings(), audit }), repo: { listSessions: () => host.sessions } })
    const { tabId } = await host.openBackground('sess-dev-fgt')
    const v = await reads.neighbors(tabId)
    expect(v.supported).toBe(true)
    // The 7.6.3 spelling is not tried when the older one reads.
    expect(v.steps).toEqual([{ command: 'diagnose lldprx neighbor summary', status: 'ok' }])
    expect(checkCommands('fortios').map((c) => c.id)).toEqual(['interfaces', 'bgp', 'ospf', 'routes', 'ha', 'vpn', 'sdwan'])
    const snap = await reads.before(tabId, ['ha', 'vpn', 'interfaces', 'sdwan', 'routes'])
    // The simulated FortiGate has no IPsec tunnels or SD-WAN: those checks read but find no rows.
    expect(snap.checks.map((c) => [c.id, c.status, (c.rows ?? 0) > 0])).toEqual([['interfaces', 'ok', true], ['routes', 'ok', true], ['ha', 'ok', true], ['vpn', 'ok', false], ['sdwan', 'ok', false]])
  })
})

describe('FortiOS IPsec tunnel summary table', () => {
  it('keys tunnels by name and leaves the packet counters out', () => {
    const t = builtinTable('fortios', 'get vpn ipsec tunnel summary', [
      "'HQ-VPN' 198.51.100.1:0  selectors(total,up): 2/2  rx(pkt,err): 1534/0  tx(pkt,err): 1502/1",
      "'branch_7' 203.0.113.9:4500  selectors(total,up): 1/0  rx(pkt,err): 0/0  tx(pkt,err): 12/0"
    ].join('\n'))
    expect(t).toEqual({ headers: ['TUNNEL', 'PEER', 'SELECTORS_TOTAL', 'SELECTORS_UP'], rows: [['HQ-VPN', '198.51.100.1:0', '2', '2'], ['branch_7', '203.0.113.9:4500', '1', '0']] })
    expect(builtinTable('fortios', 'get vpn ipsec tunnel summary', '')).toBeNull()
    expect(builtinTable('ios', 'get vpn ipsec tunnel summary', "'x' 1.1.1.1:0 selectors(total,up): 1/1")).toBeNull()
  })
  it('a tunnel losing its selector is a change; counters moving are not', () => {
    const read = (out: string): CheckRead => ({ id: 'vpn', label: 'IPsec tunnels', command: 'get vpn ipsec tunnel summary', status: 'ok', output: out, table: builtinTable('fortios', 'get vpn ipsec tunnel summary', out)! })
    const a = read("'HQ-VPN' 198.51.100.1:0  selectors(total,up): 1/1  rx(pkt,err): 10/0  tx(pkt,err): 10/0")
    const b = read("'HQ-VPN' 198.51.100.1:0  selectors(total,up): 1/1  rx(pkt,err): 99/0  tx(pkt,err): 98/0")
    const c = read("'HQ-VPN' 198.51.100.1:0  selectors(total,up): 1/0  rx(pkt,err): 99/0  tx(pkt,err): 98/0")
    expect(compareCheck(a, b).outcome).toBe('same')
    expect(compareCheck(a, c).outcome).toBe('changed')
  })
})

describe('FortiOS output from a real FortiGate-2500E (7.x) that the upstream templates stop on', () => {
  const fx = (f: string) => readFileSync(join(__dirname, 'fixtures', 'fortios', f), 'utf8')
  const parse = (cmd: string, out: string) => parseSafe('fortios', cmd, out)

  it('the bundled templates error on these lines (V - BGP VPNv4, Group Name/ID, ses_pickup without delay)', () => {
    expect(parse('get router info routing-table all', fx('routing-table-all_7x.txt'))?.rows.length ?? 0).toBe(0)
    expect(parse('get system ha status', fx('ha-status_standalone_7x.txt'))?.rows.length ?? 0).toBe(0)
  })

  it('routing table: one row per route and next hop, keyed by destination', () => {
    const t = builtinTable('fortios', 'get router info routing-table all', fx('routing-table-all_7x.txt'))!
    expect(t.rows).toEqual([
      ['0', 'S*', '0.0.0.0/0', '10', '0', '203.0.113.41', 'port1'],
      ['0', 'S', '10.0.0.0/8', '10', '0', '10.1.1.1', 'mgmt1'],
      ['0', 'C', '10.1.1.0/24', '', '', 'is directly connected', 'mgmt1'],
      ['0', 'C', '10.2.2.0/24', '', '', 'is directly connected', 'port7'],
      ['0', 'S', '10.3.3.3/32', '10', '0', '10.2.2.1', 'port7'],
      ['0', 'C', '203.0.113.40/29', '', '', 'is directly connected', 'port1']
    ])
    expect(keyColumns('routes', t.headers)).toEqual([0, 2])
  })

  it('routing table: ECMP continuation lines inherit the route, so a lost path is a change', () => {
    const before = 'Routing table for VRF=0\nS*      0.0.0.0/0 [10/0] via 203.0.113.41, port1, [1/0]\n                  [10/0] via 198.51.100.1, port2, [1/0]\n'
    const after = 'Routing table for VRF=0\nS*      0.0.0.0/0 [10/0] via 203.0.113.41, port1, [1/0]\n'
    const tb = builtinTable('fortios', 'get router info routing-table all', before)!
    expect(tb.rows).toHaveLength(2)
    expect(tb.rows[1]!.slice(0, 3)).toEqual(['0', 'S*', '0.0.0.0/0'])
    const read = (output: string): CheckRead => ({ id: 'routes', label: 'Routing table', command: 'get router info routing-table all', status: 'ok', output, table: builtinTable('fortios', 'get router info routing-table all', output)! })
    expect(compareCheck(read(before), read(after)).outcome).toBe('changed')
    expect(compareCheck(read(before), read(before)).outcome).toBe('same')
  })

  it('HA standalone: one row, keyed by group; a cluster failover is a change', () => {
    const t = builtinTable('fortios', 'get system ha status', fx('ha-status_standalone_7x.txt'))!
    expect(t.rows).toEqual([['0', 'FortiGate-2500E', 'Standalone', 'OK', '', '', 'disable']])
    const cluster = readFileSync(join(__dirname, '../../../packages/parsers/test/fixtures/fortinet/get_system_ha_status/fortinet_get_system_ha_status_7.0_mondev.raw'), 'utf8')
    const c = builtinTable('fortios', 'get system ha status', cluster)!
    expect(c.rows[0]!.slice(0, 3)).toEqual(['172', 'FortiGate-40F', 'HA A-P'])
    expect(c.rows[0]![4]).toBe('FGT-fw-a (FGT40FXXXXXXXXXX)')
    expect(c.rows[0]![5]).toBe('FGT-fw-b (FGT40FYYYYYYYYYY)')
    const failed = cluster.replace('Primary : FGT-fw-a, FGT40FXXXXXXXXXX', 'Primary : FGT-fw-b, FGT40FYYYYYYYYYY').replace('Secondary : FGT-fw-b, FGT40FYYYYYYYYYY', 'Secondary : FGT-fw-a, FGT40FXXXXXXXXXX')
    const read = (output: string): CheckRead => ({ id: 'ha', label: 'High availability', command: 'get system ha status', status: 'ok', output, table: builtinTable('fortios', 'get system ha status', output)! })
    expect(compareCheck(read(cluster), read(failed)).outcome).toBe('changed')
    expect(compareCheck(read(cluster), read(cluster)).outcome).toBe('same')
  })

  it('interfaces parse with the bundled template', () => {
    const out = '== [onboard]\n        ==[port1]\n                mode: static\n                ip: 203.0.113.42 255.255.255.248\n                ipv6: ::/0\n                status: up\n                speed: 100Mbps (Duplex: full)\n                FEC: none\n                FEC_cap: none\n'
    expect(parse('get system interface physical', out)?.rows[0]?.slice(0, 1)).toEqual(['port1'])
  })
})

/**
 * Output published by Fortinet, verbatim: OSPF and routing table from the FortiOS 7.2.6 "Basic OSPF example"
 * (docs.fortinet.com/document/fortigate/7.2.6/administration-guide/358640), BGP summary from the FortiSASE spoke
 * verification guide (…/848181), SD-WAN from "SD-WAN related diagnose commands" 7.6.5 (…/818746), tunnel summary
 * from the community tip "Troubleshooting Tip: IPsec VPN tunnels" (ta-p/195955).
 */
describe('FortiOS output as Fortinet documents it', () => {
  const t = (cmd: string, out: string) => builtinTable('fortios', cmd, out)!
  const read = (id: CheckRead['id'], command: string, output: string): CheckRead => ({ id, label: id, command, status: 'ok', output, table: t(command, output) })
  const cmp = (id: CheckRead['id'], command: string, a: string, b: string) => compareCheck(read(id, command, a), read(id, command, b)).outcome

  const BGP = `
VRF 0 BGP router identifier 10.20.1.2, local AS number 65400
BGP table version is 5
1 BGP AS-PATH entries
0 BGP community entries

Neighbor     V         AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd
10.10.10.253 4      65400      41      37        4    0    0 00:23:39        8
10.10.11.253 4      65400      38      34        4    0    0 00:23:33        8

Total number of neighbors 2
`
  it('BGP summary (7.x, "VRF 0 BGP router identifier"): the bundled template does not parse it; peers are rows', () => {
    expect(parseSafe('fortios', 'get router info bgp summary', BGP)?.rows.length ?? 0).toBe(0)
    expect(t('get router info bgp summary', BGP).rows).toEqual([
      ['0', '10.10.10.253', '65400', '00:23:39', '8'],
      ['0', '10.10.11.253', '65400', '00:23:33', '8']
    ])
    const later = BGP.replace('00:23:39        8', '00:24:39        9').replace('00:23:33        8', '00:24:33        8')
    expect(cmp('bgp', 'get router info bgp summary', BGP, later)).toBe('same')
    const idle = BGP.replace('0    0 00:23:33        8', '0    0 00:00:12 Active')
    expect(cmp('bgp', 'get router info bgp summary', BGP, idle)).toBe('changed')
  })

  const OSPF = `OSPF process 0, VRF 0:
Neighbor ID     Pri   State           Dead Time   Address         Interface
10.11.101.1     255   Full/DR         00:00:35    10.11.101.1     port1
10.11.103.3       1   Full/DR         00:00:38    10.11.103.3     port3
`
  it('OSPF neighbors: keyed by router ID and interface, dead time ignored', () => {
    expect(t('get router info ospf neighbor', OSPF).rows[0]).toEqual(['10.11.101.1', '255', 'Full/DR', '00:00:35', '10.11.101.1', 'port1'])
    expect(cmp('ospf', 'get router info ospf neighbor', OSPF, OSPF.replace('00:00:35', '00:00:31'))).toBe('same')
    expect(cmp('ospf', 'get router info ospf neighbor', OSPF, OSPF.split('\n').filter((l) => !l.includes('port3')).join('\n'))).toBe('changed')
  })

  const RT = `Routing table for VRF=0
O*E2    0.0.0.0/0 [110/10] via 10.11.103.3, port2, 01:03:58
C       10.11.101.0/24 is directly connected, port1
O       10.11.102.0/24 [110/2] via 10.11.103.3, port2, 00:49:01
                       [110/2] via 10.11.101.1, port1, 00:49:01
O E2    192.168.160.0/24 [110/10] via 10.11.103.3, port2, 01:39:31
`
  it('routing table: two-word codes (O E2, O*E2) and ECMP next hops', () => {
    expect(t('get router info routing-table all', RT).rows).toEqual([
      ['0', 'O*E2', '0.0.0.0/0', '110', '10', '10.11.103.3', 'port2'],
      ['0', 'C', '10.11.101.0/24', '', '', 'is directly connected', 'port1'],
      ['0', 'O', '10.11.102.0/24', '110', '2', '10.11.103.3', 'port2'],
      ['0', 'O', '10.11.102.0/24', '110', '2', '10.11.101.1', 'port1'],
      ['0', 'O E2', '192.168.160.0/24', '110', '10', '10.11.103.3', 'port2']
    ])
    expect(cmp('routes', 'get router info routing-table all', RT, RT.replace(/01:03:58|00:49:01|01:39:31/g, '02:00:00'))).toBe('same')
  })

  const SLA = `Health Check(ping):
Seq(1 R150): state(alive), packet-loss(0.000%) latency(0.100), jitter(0.017) sla_map=0x0
Seq(2 R160): state(dead), packet-loss(100.000%) sla_map=0x0
`
  it('SD-WAN health: a member going dead is a change, latency and jitter are not', () => {
    expect(t('diagnose sys sdwan health-check', SLA).rows).toEqual([
      ['ping', '1 R150', 'alive', '0x0'],
      ['ping', '2 R160', 'dead', '0x0']
    ])
    const alive = SLA.replace('Seq(2 R160): state(dead), packet-loss(100.000%) sla_map=0x0', 'Seq(2 R160): state(alive), packet-loss(0.000%) latency(0.068), jitter(0.009) sla_map=0x0')
    expect(cmp('sdwan', 'diagnose sys sdwan health-check', alive, SLA)).toBe('changed')
    expect(cmp('sdwan', 'diagnose sys sdwan health-check', alive, alive.replace('latency(0.100), jitter(0.017)', 'latency(9.900), jitter(3.017)'))).toBe('same')
    expect(t('diagnose sys sdwan health-check', 'Health Check(ping):\nSeq(1): state(alive), packet-loss(0.000%) latency(0.683), jitter(0.082) sla_map=0x0').rows[0]).toEqual(['ping', '1', 'alive', '0x0'])
    expect(builtinTable('fortios', 'diagnose sys sdwan health-check', 'SD-WAN daemon is not running.')).toBeNull()
  })

  it('tunnel summary: a selector going down is a change', () => {
    const TUN = "'to10.174.0.182' 10.174.0.182:0  selectors(total,up): 1/1  rx(pkt,err): 1921/0  tx(pkt,err): 69/2\n'to10.189.0.182' 10.189.0.182:0  selectors(total,up): 1/0  rx(pkt,err): 0/0  tx(pkt,err): 0/0\n"
    expect(t('get vpn ipsec tunnel summary', TUN).rows).toEqual([
      ['to10.174.0.182', '10.174.0.182:0', '1', '1'],
      ['to10.189.0.182', '10.189.0.182:0', '1', '0']
    ])
  })
})
