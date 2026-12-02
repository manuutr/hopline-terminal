import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compareCheck, type CheckRead } from '@shared/device-reads'
import { AuditLog } from '../src/main/db/audit'
import { openDb } from '../src/main/db'
import { parseSafe } from '../src/main/parse/safe'
import { registerParser } from '../src/main/productivity/parsers'
import { GuardedRunner } from '../src/main/productivity/runner'
import { DeviceReads, ROUTE_SUMMARY, routeCounts, checkCommands } from '../src/main/productivity/device-reads'
import { classify, isPlatform } from '@hopline/guard'
import { simHost, testSettings, type SimHost } from './fleet-helpers'

const IOS = `IP routing table name is default (0x0)
IP routing table maximum-paths is 32
Route Source    Networks    Subnets     Replicates  Overhead    Memory (bytes)
application     0           0           0           0           0
connected       0           4           0           384         1216
static          1           0           0           96          304
ospf 1          0           12          0           1152        3648
  Intra-area: 6 Inter-area: 4 External-1: 0 External-2: 2
  NSSA External-1: 0 NSSA External-2: 0
bgp 65000       450         350         0           76800       243200
  External: 800 Internal: 0 Local: 0
internal        5                                               2340
Total           451         366         0           78432       250708`

const NXOS = `IP Route Table for VRF "default"
Total number of routes: 913
Total number of paths:  914

Best paths per protocol:      Backup paths per protocol:
  am             : 2            None
  local          : 4
  direct         : 4
  broadcast      : 3
  ospf-1         : 12
  bgp-65000      : 888

Number of routes per mask-length:
  /8 : 1       /24: 800`

const EOS = `VRF: default
   Route Source                                Number Of Routes
------------------------------------- -------------------------
   connected                                                 3
   static (persistent)                                       0
   ospf                                                      4
     Intra-area: 2 Inter-area: 2 External-1: 0 External-2: 0
   bgp                                                     900
     External: 900 Internal: 0

   Total Routes                                            907`

const XR = `Route Source                     Routes     Backup     Deleted     Memory(bytes)
local                            3          0          0           720
connected                        3          0          0           720
ospf 1                           10         0          0           2400
bgp 65000                        880        0          0           211200
dagr                             0          0          0           0
Total                            896        0          0           215040`

const JUNOS = `Autonomous system number: 65000
Router ID: 10.0.0.1

inet.0: 905 destinations, 910 routes (905 active, 0 holddown, 0 hidden)
              Direct:      4 routes,      4 active
               Local:      4 routes,      4 active
                OSPF:     12 routes,     12 active
                 BGP:    889 routes,    884 active
              Static:      1 routes,      1 active

inet6.0: 3 destinations, 3 routes (3 active, 0 holddown, 0 hidden)
               Local:      3 routes,      3 active`

describe('route counts from a route summary', () => {
  it('reads networks plus subnets per source on IOS and leaves internal entries out', () => {
    expect(routeCounts('ios', IOS)?.rows).toEqual([
      ['application', '0'],
      ['connected', '4'],
      ['static', '1'],
      ['ospf 1', '12'],
      ['bgp 65000', '800'],
      ['total', '817']
    ])
  })

  it('reads best paths per protocol on NX-OS', () => {
    expect(routeCounts('nxos', NXOS)?.rows).toEqual([['total', '913'], ['am', '2'], ['local', '4'], ['direct', '4'], ['broadcast', '3'], ['ospf-1', '12'], ['bgp-65000', '888']])
  })

  it('reads EOS, IOS-XR and Junos', () => {
    expect(routeCounts('eos', EOS)?.rows).toEqual([['connected', '3'], ['static (persistent)', '0'], ['ospf', '4'], ['bgp', '900'], ['total', '907']])
    expect(routeCounts('iosxr', XR)?.rows).toEqual([['local', '3'], ['connected', '3'], ['ospf 1', '10'], ['bgp 65000', '880'], ['dagr', '0'], ['total', '896']])
    expect(routeCounts('junos', JUNOS)?.rows).toEqual([['inet.0 total', '910'], ['inet.0 direct', '4'], ['inet.0 local', '4'], ['inet.0 ospf', '12'], ['inet.0 bgp', '889'], ['inet.0 static', '1'], ['inet6.0 total', '3'], ['inet6.0 local', '3']])
  })

  it('gives nothing for an error or unrelated text', () => {
    expect(routeCounts('ios', '% Invalid input detected at \'^\' marker.')).toBeNull()
    expect(routeCounts('junos', 'error: syntax error')).toBeNull()
    expect(routeCounts('nxos', '')).toBeNull()
  })

  it('every summary command is read-only for the guard', () => {
    for (const [p, cmd] of Object.entries(ROUTE_SUMMARY)) {
      expect(isPlatform(p), p).toBe(true)
      expect(classify(cmd!, p as never).kind, `${p}: ${cmd}`).toBe('read')
      expect(checkCommands(p).some((c) => c.id === 'routes'), p).toBe(true)
    }
  })
})

describe('comparing route counts', () => {
  const counts = (output: string, platform = 'ios'): CheckRead => ({ id: 'routes', label: 'Routing table', command: 'show ip route summary', status: 'ok', output, table: routeCounts(platform, output)!, counts: true })

  it('is the same when no count moved', () => {
    expect(compareCheck(counts(IOS), counts(IOS))).toMatchObject({ outcome: 'same', mode: 'counts', command: 'show ip route summary' })
  })

  it('names the protocols whose counts moved, the total first', () => {
    const lost = IOS.replace('bgp 65000       450         350', 'bgp 65000       0           3').replace('Total           451         366', 'Total           1           20')
    const d = compareCheck(counts(IOS), counts(lost))
    expect(d.outcome).toBe('changed')
    expect(d.summary).toEqual(['Routes, total: 817 → 21', 'Routes from bgp 65000: 800 → 3'])
    const j = compareCheck(counts(JUNOS, 'junos'), counts(JUNOS.replace('BGP:    889 routes', 'BGP:      2 routes').replace('905 destinations, 910 routes', '18 destinations, 23 routes'), 'junos'))
    expect(j.summary).toEqual(['Routes in inet.0, total: 910 → 23', 'Routes from inet.0 bgp: 889 → 2'])
  })

  it('reports a protocol that is gone or new', () => {
    const noOspf = IOS.split('\n').filter((l) => !l.startsWith('ospf 1')).join('\n')
    const d = compareCheck(counts(IOS), counts(noOspf))
    expect(d.removed).toEqual([['ospf 1', '12']])
    expect(d.summary).toContain('Routes from ospf 1: 12 → none')
    expect(compareCheck(counts(noOspf), counts(IOS)).summary).toContain('Routes from ospf 1: none → 12')
  })

  it('never compares counts with a full table', () => {
    const full: CheckRead = { id: 'routes', label: 'Routing table', command: 'show ip route', status: 'ok', output: 'x', table: { headers: ['NETWORK'], rows: [['10.0.0.0']] } }
    expect(compareCheck(full, counts(IOS))).toMatchObject({ outcome: 'unreadable', mode: 'counts' })
    expect(compareCheck(full, counts(IOS)).reason).toMatch(/grew larger .* after the change/)
    expect(compareCheck(counts(IOS), full).reason).toMatch(/before snapshot has route counts only/)
  })
})

describe('change check on a router whose table is larger than Hopline Terminal keeps', () => {
  const PLATFORMS = ['iosxe', 'nxos', 'eos', 'asa', 'iosxr', 'junos'] as const
  let host: SimHost
  beforeAll(async () => {
    registerParser((p, c, t, o) => parseSafe(p, c, t, o?.budgetMs, o?.budget))
    // The shared helper runs an IOS device for `asa`; the ASA simulator has its own layout.
    host = await simHost(PLATFORMS.map((p) => ({ name: `big-${p}`, platform: p, ...(p === 'asa' ? { sim: 'asa' as const } : {}) })))
  })
  afterAll(async () => {
    registerParser(null)
    await host.stop()
  })

  const setup = async (platform: string, settings = {}, patch?: (runner: GuardedRunner) => void) => {
    const audit = new AuditLog(openDb(':memory:'))
    const runner = new GuardedRunner({ term: host, settings: testSettings(settings), audit })
    patch?.(runner)
    const reads = new DeviceReads({ runner, repo: { listSessions: () => host.sessions } })
    const { tabId } = await host.openBackground(`sess-big-${platform}`)
    const device = host.sims[PLATFORMS.indexOf(platform as (typeof PLATFORMS)[number])]!.device
    return { audit, reads, tabId, device }
  }
  /** Routes for the first BGP peer: enough to pass 64 KB of `show ip route`. */
  const feed = (n: number) => Array.from({ length: n }, (_, i) => ({ prefix: `172.${16 + (i >> 8)}.${i & 255}.0`, mask: 24 }))

  it.each(PLATFORMS)('%s: every route-summary command the change check uses runs on the simulator and parses', async (platform) => {
    const { reads, tabId } = await setup(platform)
    // A small table reads in full; asking for counts directly proves the summary parses here.
    const snap = await (reads as unknown as { snapshot(t: string, p: string, o: string[], c: Set<string>): Promise<{ reads: CheckRead[] }> }).snapshot(tabId, 'before', ['routes'], new Set(['routes']))
    const r = snap.reads[0]!
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'ok', counts: true, command: ROUTE_SUMMARY[platform] })
    expect(r.table!.rows.length).toBeGreaterThan(0)
    host.close(tabId)
  }, 30_000)

  it('reads route counts instead of "too large", and names the BGP routes that went', async () => {
    const { audit, reads, tabId, device } = await setup('iosxe')
    const peer = device.bgp.find((n) => n.upSince !== undefined && (n.routes?.length ?? 0) >= 0)!
    const saved = peer.routes
    peer.routes = [...(saved ?? []), ...feed(1600)]
    try {
      const before = await reads.before(tabId, ['routes', 'bgp'])
      expect(before.checks.find((c) => c.id === 'routes')).toMatchObject({ status: 'ok', counts: true, command: 'show ip route summary' })
      expect(before.checks.find((c) => c.id === 'routes')?.truncated).toBeUndefined()
      // The after snapshot goes straight to the summary: no second 64 KB table through the terminal.
      const sentBefore = audit.list().length
      const same = await reads.after(tabId)
      expect(same.checks.find((c) => c.id === 'routes')).toMatchObject({ outcome: 'same', mode: 'counts' })
      expect(audit.list().slice(0, audit.list().length - sentBefore).map((x) => x.command)).not.toContain('show ip route')

      peer.routes = saved
      const lost = await reads.after(tabId)
      const routes = lost.checks.find((c) => c.id === 'routes')!
      expect(routes.outcome).toBe('changed')
      expect(routes.summary.some((s) => /^Routes from bgp \d+: \d+ → \d+$/.test(s)), routes.summary.join('\n')).toBe(true)
      expect(lost.headline.some((h) => h.startsWith('Routes, total:'))).toBe(true)
    } finally {
      peer.routes = saved
    }
    expect(audit.list().every((x) => x.kind === 'read' && x.decision === 'executed')).toBe(true)
  }, 60_000)

  it('a table that grows past the limit after the change is "could not compare", never "same"', async () => {
    const { reads, tabId, device } = await setup('iosxe')
    const peer = device.bgp.find((n) => n.upSince !== undefined)!
    const saved = peer.routes
    try {
      await reads.before(tabId, ['routes'])
      peer.routes = [...(saved ?? []), ...feed(1600)]
      const r = await reads.after(tabId)
      expect(r.checks[0]).toMatchObject({ id: 'routes', outcome: 'unreadable', mode: 'counts' })
      expect(r.checks[0]!.reason).toMatch(/new before snapshot/)
    } finally {
      peer.routes = saved
    }
  }, 60_000)

  // Drives a full simulated session with a 1,600-route table; on a loaded CI runner the read can come back late (release run 46780072517).
  it('falls back to route counts when the full table hits the output cap', { retry: 2, timeout: 60_000 }, async () => {
    const { reads, tabId, device } = await setup('iosxe', { outputCapBytes: 16 * 1024 })
    const peer = device.bgp.find((n) => n.upSince !== undefined)!
    const saved = peer.routes
    peer.routes = [...(saved ?? []), ...feed(1600)]
    try {
      const b = await reads.before(tabId, ['routes'])
      expect(b.checks[0]).toMatchObject({ status: 'ok', counts: true, command: 'show ip route summary' })
      expect(b.checks[0]!.reason).toBeUndefined()
    } finally {
      peer.routes = saved
    }
  })

  it('a summary without counts leaves the table "could not compare", never "no change"', async () => {
    // The device answers the summary with something Hopline cannot read (another firmware's layout).
    const { reads, tabId, device } = await setup('iosxe', {}, (runner) => {
      const run = runner.run.bind(runner)
      runner.run = async (t, a, o) => {
        const r = await run(t, a, o)
        return a.commands.includes('show ip route summary') ? { ...r, output: 'Route table summary not available' } : r
      }
    })
    const peer = device.bgp.find((n) => n.upSince !== undefined)!
    const saved = peer.routes
    peer.routes = [...(saved ?? []), ...feed(1600)]
    try {
      const b = await reads.before(tabId, ['routes'])
      expect(b.checks[0]).toMatchObject({ status: 'ok', truncated: true, command: 'show ip route' })
      const r = await reads.after(tabId)
      expect(r.checks[0]!.outcome).toBe('unreadable')
      expect(r.headline.length).toBeGreaterThan(0)
    } finally {
      peer.routes = saved
    }
  }, 60_000)
})
