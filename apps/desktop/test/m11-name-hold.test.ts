import { describe, expect, it } from 'vitest'
import { resolve } from '@netaira/cli-model'
import { policyBlocked } from '@shared/policy-deny'
import { agentReach, reachRefusal } from '../src/main/fleet/reach'

/**
 * Security review 1.5 M11: a read that names a host can be a DNS query, a channel out of the
 * network, like a ping to a name. Junos `show host <name>` is one outright; a dotted name an open
 * `...` show swallowed may be one. The single-device agent turns them into a click; a fleet worker
 * refuses them. Addresses and plain words pass.
 */

const anyKnown = () => true

describe('name arguments outside ping and traceroute are held', () => {
  it.each([
    ['junos', 'show host x1f3a.evil.example'],
    ['junos', 'run show host x1f3a.evil.example'],
    ['junos', 'show host evil'],
    ['junos', 'show host beef'],
    ['junos', 'show host 6465616462.cafe.de'],
    ['nxos', 'show ip route x.evil.example'],
    ['eos', 'show ip route x.evil.example'],
    ['ios', 'show ip mroute x.evil.example']
  ] as const)('%s: %s', (platform, command) => {
    expect(agentReach(command, platform)).toMatch(/host name.*DNS/)
    expect(reachRefusal(command, platform, anyKnown)).toMatch(/fleet worker does not run it/)
  })

  it.each([
    ['junos', 'show host 192.0.2.1'],
    ['junos', 'show host 2001:db8::1'],
    ['iosxe', 'show ip route 10.0.0.0'],
    ['iosxe', 'show interfaces Gi0/0.100'],
    ['nxos', 'show ip route vrf MGMT'],
    ['iosxe', 'show logging process wncd'],
    ['junos', 'show log messages.0.gz']
  ] as const)('%s: %s is not held', (platform, command) => {
    expect(agentReach(command, platform)).toBeNull()
    expect(reachRefusal(command, platform, anyKnown)).toBeNull()
  })

  it('resolve reports the names', () => {
    expect(resolve('junos', 'exec', 'show host a.b.example').names).toEqual(['a.b.example'])
    expect(resolve('nxos', 'exec', 'show ip route 10.1.1.1').names).toEqual([])
  })
})

describe('team policy: show tech-support prints the configuration (review 1.5)', () => {
  const RUN = { all: ['show running-config'] }
  it.each([
    ['ios', 'show tech-support'],
    ['ios', 'show tech'],
    ['iosxe', 'sh tech'],
    ['nxos', 'show tech-support'],
    ['iosxr', 'show tech-support'],
    ['asa', 'show tech-support'],
    ['ftd', 'show tech-support'],
    ['eos', 'show tech-support'],
    ['ciscosb', 'show tech-support'],
    ['aoscx', 'show tech'],
    ['aireos', 'show tech-support']
  ] as const)('%s: "%s" is blocked when the running configuration is', (platform, command) => {
    expect(policyBlocked(RUN, platform, command)).toMatch(/blocked by team policy/)
  })
  it('Junos and VRP equivalents', () => {
    expect(policyBlocked({ junos: ['show configuration'] }, 'junos', 'request support information')).toMatch(/blocked by team policy/)
    expect(policyBlocked({ vrp: ['display current-configuration'] }, 'vrp', 'display diagnostic-information')).toMatch(/blocked by team policy/)
  })
  it('a narrower pattern does not widen', () => {
    expect(policyBlocked({ ios: ['show running-config interface'] }, 'ios', 'show tech-support')).toBeNull()
  })
  it('one-way: blocking show tech-support does not block the configuration dumps', () => {
    expect(policyBlocked({ ios: ['show tech-support'] }, 'ios', 'show tech')).toMatch(/blocked by team policy/)
    expect(policyBlocked({ ios: ['show tech-support'] }, 'ios', 'show running-config')).toBeNull()
    expect(policyBlocked({ junos: ['request'] }, 'junos', 'show configuration')).toBeNull()
  })
})
