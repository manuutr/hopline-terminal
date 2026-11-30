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
