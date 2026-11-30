# FortiOS support: gaps and plan (2026-11-30)

An audit of what Hopline Terminal does for Cisco IOS but not, or only weakly, for FortiOS. The audit came from reading code, not from running a device: each item is reproduced with a failing test before it is fixed. The command and prompt research is in [cli-fortinet-fortios.md](cli-fortinet-fortios.md).

Status: ✅ done · ⏳ in progress · ⬜ open · 🔬 needs a capture from a real FortiGate

## 1. Tightening (safety first)

| | Item | Where |
|---|---|---|
| ✅ | SNMP community (`config system snmp community` › `set name "…"`) reaches the model unmasked | `packages/guard/src/redact.ts` |
| ✅ | `execute vpn ipsec tunnel up\|down` and `diagnose vpn tunnel up\|down` are config, should be disruptive | `packages/cli-model/src/trees/fortios.ts` |
| ✅ | `get system performance top` is interactive (never returns) but classifies as a read | same |
| ✅ | `execute interface dhcpclient-renew`, `execute clear system arp table`, `execute dhcp lease-clear` are plain config | same |
| ✅ | Config lines that can cut management access are plain config: `set allowaccess`/`unset allowaccess`, `set trusthost*`, `set admin-sport`/`admin-ssh-port`, `set vdom-mode`, `set status disable` | same |

## 2. Visible on a single-VDOM FortiGate

| | Item | Where |
|---|---|---|
| ✅ | Neighbors view has no FortiOS commands (LLDP) | `apps/desktop/src/main/fleet/topology.ts` `TOPOLOGY_COMMANDS` |
| ✅ | Templates indexed upstream but not bundled: `diagnose lldprx port neighbor details`, `execute log display`, `execute ping`, `execute traceroute`, `execute date/time`, `get hardware nic <name>` (not `diagnose sys top` or `fnsysctl ifconfig`, which are refused) | `packages/parsers/scripts/fetch-templates.mjs` |
| ✅ | Equivalents: FortiOS `interface-status`, `lldp-neighbors`; new rows for ARP, HA, CPU/memory, sessions, firewall policy, DHCP leases | `packages/cli-model/src/equivalents.ts` |
| ✅ | Change check has no HA, VPN or SD-WAN checks (added; SD-WAN compares member state and SLA map only; performance moves every read and is not a check) | `apps/desktop/src/shared/device-reads.ts`, `main/productivity/device-reads.ts` |
| ✅ | `configHint` says nothing about FortiOS blocks, VDOM wrapping or `config global` | `apps/desktop/src/main/agent/config-apply.ts` |
| ✅ | Completion tree stops after the second word: about 120 tables now complete under config, show, show full-configuration and get (695 commands); fields inside a table are not modelled | `packages/cli-model/src/trees/fortios.ts` |
| ⬜ | Backup diff shows `#config-version=…:user=<admin>` header changes as differences. Left as is: masking the line would also hide firmware changes between backups. | `apps/desktop/src/shared/config-text.ts` |
| ✅ | Checked against a real FortiGate-2500E (7.x, single VDOM, standalone): interfaces parse with the bundled template; the upstream routing-table and HA templates stop on `V - BGP VPNv4`, `Group Name:`/`Group ID:`, `ses_pickup: disable` (no delay) and `number of member:`, so both have built-in parsers. Empty BGP, OSPF, tunnel and LLDP output compares as "no change". |
| ✅ | Output with content, from Fortinet's own documentation (7.2.6 OSPF example, FortiSASE BGP spoke guide, 7.6.5 SD-WAN diagnose page, community IPsec tip): the 7.x BGP summary (`VRF 0 BGP router identifier`) does not parse with the template, OSPF neighbor has no template, route codes can be two words (`O E2`, `O*E2`). Built-in parsers for BGP, OSPF, routes, HA, tunnels and SD-WAN health; SD-WAN health is now a change check (state and SLA map, not latency). |
| 🔬 | No templates exist for `get router info ospf neighbor`, `get system performance status`, `get vpn ipsec tunnel summary`, `diagnose vpn tunnel list`, `diagnose sys sdwan health-check/service/member`, `diagnose sys session stat`, `show firewall policy`, `diagnose lldprx neighbor summary`; they need real output with content (the lab box has no BGP, OSPF, tunnels, SD-WAN or LLDP neighbors) | `packages/parsers` |

## 3. Read promotions (one test each, red-team corpus stays green)

| | Item |
|---|---|
| ✅ | `diagnose sys session filter …` (the filter-then-list workflow; `filter clear` stays an approval) |
| ✅ | `execute ping-options source X` (also `interface`, `view-settings`, `reset`; count, size and timing stay approvals: a huge repeat-count turns the next ping into a flood) |
| ✅ | `diagnose firewall iprope lookup …` (policy lookup) |
| ✅ | `diagnose hardware sysinfo {memory,conserve,shm}` |
| ✅ | `diagnose sys top <delay> <lines> <iterations>` with a bounded iteration count |
| ✅ | List-type diagnose reads: `diagnose sys ha dump-by`, `diagnose debug config-error-log read`, `diagnose vpn ssl list/stats`, `diagnose firewall auth list`, `diagnose ipv6 … list`, `diagnose sys session6 list`, `diagnose firewall {fqdn,ippool,vip realserver} list`, `diagnose autoupdate versions`, `execute sensor list` |
| ⬜ | `sudo <vdom\|global> {get,show,diagnose,execute}`: read only when the inner command is a read |
| ⬜ | `diagnose debug flow` stays gated: it changes device state, and its output arrives after the prompt (needs a capture-style runner, like packet capture) |

## 4. Multi-VDOM and the safety net (last; needs a multi-VDOM box)

| | Item |
|---|---|
| 🔬 | `FGT (root) #` / `FGT (global) #` read as config mode, so every read is refused in a VDOM. Plan: treat `(x) #` as exec only on evidence (a tracked `config vdom` › `edit x` with x in the device's own VDOM list); refuse otherwise. The `(vdom)` and `(global)` prompts are unverified. |
| 🔬 | No safety net. `execute config-transaction start <min>` stages changes until commit and aborts on idle; whether anything rolls back after commit decides if it can be offered as a net. |
| ⬜ | Pager stays on (`--More--`); turning it off is a persistent global config write (`config system console` › `set output standard`) and is never typed automatically. |
| ⬜ | On-device packet capture (`diagnose sniffer packet … 6 <n> a` to pcap). |
| ⬜ | Simulator: VDOM/global contexts, VPN/SD-WAN/HA diagnose output, `config-transaction`. |
