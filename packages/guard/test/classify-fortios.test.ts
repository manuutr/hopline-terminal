import { describe, expect, it } from 'vitest'
import { classify, classifyConfigLines } from '../src'

const kind = (cmd: string) => classify(cmd, 'fortios').kind
const config = (cmd: string) => classify(cmd, 'fortios', { mode: 'config' }).kind

describe('FortiOS tightening (docs/research/fortios-gaps.md §1)', () => {
  it.each([
    ['get system performance top', 'blocked'],
    ['get sys perf top', 'blocked'],
    ['execute vpn ipsec tunnel up p1-hq', 'disruptive'],
    ['execute vpn ipsec tunnel down p1-hq', 'disruptive'],
    ['diagnose vpn tunnel up p1-hq', 'disruptive'],
    ['diagnose vpn tunnel down p1-hq', 'disruptive'],
    ['diagnose vpn tunnel reset p1-hq', 'disruptive'],
    ['execute interface dhcpclient-renew port1', 'disruptive'],
    ['execute clear system arp table', 'disruptive'],
    ['execute dhcp lease-clear', 'disruptive'],
    // Unchanged reads stay reads.
    ['get system performance status', 'read'],
    ['diagnose vpn tunnel list', 'read'],
    ['execute dhcp lease-list', 'read']
  ] as const)('%s → %s', (cmd, expected) => expect(kind(cmd)).toBe(expected))

  it.each([
    ['set allowaccess ping https ssh', 'disruptive'],
    ['unset allowaccess', 'disruptive'],
    ['append allowaccess http', 'config'],
    ['set trusthost1 10.0.0.0 255.0.0.0', 'disruptive'],
    ['set ip6-trusthost3 2001:db8::/32', 'disruptive'],
    ['set admin-sport 8443', 'disruptive'],
    ['set admin-ssh-port 2222', 'disruptive'],
    ['set vdom-mode multi-vdom', 'disruptive'],
    ['set status disable', 'disruptive'],
    ['set status down', 'disruptive'],
    ['set alias WAN1', 'config'],
    ['set status enable', 'config']
  ] as const)('config line %s → %s', (cmd, expected) => expect(config(cmd)).toBe(expected))

  it('a policy change block that disables the policy is disruptive', () => {
    const kinds = classifyConfigLines(['config firewall policy', 'edit 7', 'set status disable', 'next', 'end'], 'fortios').map((c) => c.kind)
    expect(kinds).toContain('disruptive')
  })
})

describe('FortiOS everyday reads (docs/research/fortios-gaps.md §3)', () => {
  it.each([
    ['diagnose sys session filter dst 10.0.0.5', 'read'],
    ['diagnose sys session filter dport 443', 'read'],
    ['diagnose sys session filter', 'read'],
    ['diagnose sys session filter clear', 'config'],
    ['execute ping-options source 10.0.0.1', 'read'],
    ['execute ping-options repeat-count 5', 'config'],
    ['execute ping-options view-settings', 'read'],
    ['execute traceroute-options source 10.0.0.1', 'read'],
    ['execute ping6-options source 2001:db8::1', 'read'],
    ['diagnose firewall iprope lookup 10.0.0.5 1234 8.8.8.8 53 udp port1', 'read'],
    ['diagnose hardware sysinfo memory', 'read'],
    ['diagnose hardware sysinfo conserve', 'read'],
    ['diagnose hardware sysinfo shm', 'read'],
    ['diagnose sys top 2 20 3', 'read'],
    ['diagnose sys top 1 10 1', 'read'],
    ['diagnose sys top', 'blocked'],
    ['diagnose sys top 2 20', 'blocked'],
    ['diagnose sys top 2 20 500', 'blocked'],
    ['diagnose sys top-mem', 'blocked'],
    ['diagnose sys top-summary', 'blocked'],
    ['diagnose sys ha dump-by group', 'read'],
    ['diagnose debug config-error-log read', 'read'],
    ['diagnose vpn ssl list', 'read'],
    ['diagnose vpn ssl stats', 'read'],
    ['diagnose firewall auth list', 'read'],
    ['diagnose ipv6 route list', 'read'],
    ['diagnose ipv6 address list', 'read'],
    ['diagnose ipv6 neighbor-cache list', 'read'],
    ['diagnose sys session6 list', 'read'],
    ['diagnose sys session6 stat', 'read'],
    ['diagnose firewall fqdn list', 'read'],
    ['diagnose firewall ippool list', 'read'],
    ['diagnose firewall vip realserver list', 'read'],
    ['diagnose autoupdate versions', 'read'],
    ['execute sensor list', 'read'],
    ['diagnose sys sdwan health-check', 'read'],
    ['diagnose sys sdwan member', 'read'],
    ['diagnose sys sdwan service', 'read'],
    // Still gated.
    ['diagnose debug flow filter addr 10.0.0.5', 'config'],
    ['diagnose debug enable', 'disruptive'],
    ['diagnose sys session clear', 'disruptive'],
    ['diagnose firewall iprope clear', 'config']
  ] as const)('%s → %s', (cmd, expected) => expect(kind(cmd)).toBe(expected))
})
