import { B, C, D, N, R, type Entry, type TreeSource } from '../dsl'
import type { ArgRule } from '../types'

/**
 * Fortinet FortiOS trees at read-only depth (docs/research/cli-fortinet-fortios.md).
 * `execute` and `diagnose` hold both everyday reads and destructive actions, so they are
 * classified at the second token or deeper; anything not listed under them needs approval.
 */

const snifferCount: ArgRule = (args) =>
  // diagnose sniffer packet <if> '<filter>' <verbose> <count> [a|l]: without a count it never ends.
  args.length >= 4 && /^[1-9]\d*$/.test(args[3]!) ? undefined : { risk: 'blocked', reason: 'a packet sniffer without a count never terminates' }

const topIterations: ArgRule = (args) =>
  // diagnose sys top <delay> <max-lines> <iterations>: a few refreshes end by themselves; without
  // an iteration count (or with a large one) it runs until "q".
  args.length >= 3 && args.slice(0, 3).every((a) => /^[1-9]\d{0,2}$/.test(a)) && Number(args[2]) <= 10
    ? undefined
    : { risk: 'blocked', reason: 'diagnose sys top runs until "q" unless it is given an iteration count of at most 10 (diagnose sys top <delay> <lines> <iterations>)' }

const EXEC: Entry[] = [
  R('get ...', 'Get dynamic and system information'),
  R('get system {status|performance status|interface [physical]|arp|ha status|session status|global|admin ...|dns|ntp ...} ...'),
  R('get router info {routing-table {all|database|details ...|bgp|ospf|connected|static}|bgp {summary|neighbors [<ip> [{advertised-routes|received-routes|routes}]]|network ...}|ospf {neighbor [all]|interface|status|database ...}|bfd neighbor|kernel} ...'),
  R('get vpn ipsec tunnel {summary|details|name <word>} ...'),
  B('get system performance top ...', undefined, { reason: 'interactive display that runs until "q"' }),
  R('get hardware {nic <if>|status|memory|cpu} ...'),
  R('show ...', 'Show configuration'),
  C('show dns lookup ...', undefined, { reason: 'an explicit DNS lookup needs approval' }),
  R('show {system|firewall|router|vpn|user|log|switch-controller|wireless-controller} ...'),
  R('tree ...', 'Display the command tree'),
  C('config ...', 'Configure objects', { enters: 'config' }),
  C('config {system|firewall|router|vpn|user|log|vdom|global} ...', undefined, { enters: 'config' }),
  // Phase 8 M1: auto-scripts and CLI-script automation actions run stored CLI (`execute reboot`) on a timer or trigger.
  B('config system {auto-script|automation-action} ...', undefined, { reason: 'auto-scripts and automation actions run stored CLI (including deny-listed execute commands)' }),
  C('exit'),
  B('fnsysctl ...', 'Shell-like file commands', { reason: 'fnsysctl runs file operations on the box' }),
  B('sudo ...', undefined, { reason: 'runs a command in another VDOM or global context' }),
  B('alias ...', undefined, { reason: 'aliases run stored command sets' }),
  N('execute', 'Execute static commands', { container: true }),
  C('execute ...', 'Execute static commands'),
  R('execute {ping|ping6|traceroute|tracert6} <host> ...', 'Reachability test'),
  // Session-local ping and traceroute settings. Choosing the source or showing them is a read; the
  // count, size and timing stay approvals (a huge repeat-count or data-size turns the next ping into a flood).
  C('execute {ping-options|ping6-options|traceroute-options} ...', 'Ping and traceroute options for this session'),
  R('execute {ping-options|ping6-options|traceroute-options} {source|interface|view-settings|reset} ...'),
  R('execute log {display|filter ...} ...'),
  R('execute {time|date}', 'Show the system time or date'),
  R('execute dhcp lease-list ...'),
  R('execute sensor list', 'Hardware sensors'),
  B(
    'execute {reboot|shutdown|factoryreset|factoryreset2|factoryreset-shutdown|factoryreset-for-central-management|formatlogdisk|erase-disk|disk|restore|cfg|batch|config-transaction|revision|backup|usb-disk|tac|ssh|telnet|set-next-reboot|central-mgmt|update-now|upd-vd-license|wireless-controller|fortiguard-log ...|vpn certificate ...|ha manage ...} ...',
    undefined,
    { reason: 'execute command reboots, wipes, restores, exports or pivots' }
  ),
  B('execute {date|time} <word> ...', undefined, { reason: 'changes the system clock' }),
  D('execute router {clear ...|restart} ...', undefined, { reason: 'flaps routing' }),
  D('execute log {delete|delete-all|delete-logs ...} ...', undefined, { reason: 'destroys logs' }),
  D('execute ha {synchronize ...|failover ...|disconnect ...} ...', undefined, { reason: 'disrupts the HA cluster' }),
  D('execute vpn sslvpn del-tunnel ...', undefined, { reason: 'kicks VPN users' }),
  D('execute vpn ipsec tunnel {up|down} ...', undefined, { reason: 'brings an IPsec tunnel up or down' }),
  D('execute interface dhcpclient-renew ...', undefined, { reason: 'renews the interface\'s DHCP lease: its address can change' }),
  D('execute clear system arp table', undefined, { reason: 'clears the ARP table: traffic pauses while entries are relearned' }),
  D('execute dhcp lease-clear ...', undefined, { reason: 'clears DHCP leases: clients may get new addresses' }),
  N('diagnose', 'Diagnose facility', { container: true }),
  C('diagnose ...', 'Diagnose facility'),
  R('diagnose sys session {list|stat|full-stat|list-expectation} ...'),
  // The filter only narrows what "list" (and "clear") cover in this CLI session; resetting it does not.
  R('diagnose sys session filter ...', 'Set the session list filter'),
  C('diagnose sys session filter clear', undefined, { reason: 'resets the session filter: a later "clear" would cover every session' }),
  R('diagnose sys session6 {list|stat|full-stat} ...'),
  R('diagnose sys {vd list|ha {checksum ...|status|history read|dump-by ...}|sdwan ...|virtual-wan-link ...|link-monitor ...|top-summary ...|ntp status|cmdb info|flash list|device list} ...'),
  R('diagnose sys top ...', 'Top processes (with an iteration count)', { rule: topIterations }),
  B('diagnose sys {mpstat|top-mem|top-summary} ...', undefined, { reason: 'interactive display that runs until "q"' }),
  C('diagnose sys ha checksum {recalculate|recalc} ...', undefined, { reason: 'recalculates the HA configuration checksums' }),
  R('diagnose ip {arp list|route list|address list|rtcache list|proute list} ...'),
  R('diagnose ipv6 {route list|address list|neighbor-cache list} ...'),
  R('diagnose netlink {interface list|brctl ...|aggregate ...|device list} ...'),
  R('diagnose lldprx {neighbor ...|port ...} ...'),
  // FortiOS 7.6.3 and later spell it with a space.
  R('diagnose lldp rx {neighbor ...|port ...|stats} ...'),
  R('diagnose lldprx stats ...'),
  R('diagnose vpn {ike gateway list|tunnel list|ike stats ...|ssl {list|stats} ...} ...'),
  R('diagnose firewall {iprope {list ...|lookup ...}|ipmac list|proute list|auth list|fqdn list|ippool list|vip realserver list} ...'),
  R('diagnose hardware deviceinfo {nic|disk} ...'),
  R('diagnose hardware sysinfo {memory|conserve|shm|slab} ...'),
  R('diagnose debug {crashlog read|info|report|config-error-log read} ...'),
  R('diagnose autoupdate versions', 'Signature and engine versions'),
  R('diagnose switch-controller switch-info ...'),
  // Phase 8 A-L7: it sends the typed user name and password to the server; whatever the model puts there leaves.
  C('diagnose test authserver ...', undefined, { reason: 'sends a typed credential to an authentication server' }),
  C('diagnose debug {flow ...|reset|disable|console ...|cli ...} ...'),
  D('diagnose debug {enable|application ...} ...', undefined, { reason: 'debug output loads the CPU and persists after logout' }),
  D('diagnose sys session clear ...', undefined, { reason: 'clears the whole session table unless a filter is set' }),
  B('diagnose sys kill ...', undefined, { reason: 'kills daemons' }),
  B('diagnose sys flash format ...', undefined, { reason: 'formats the flash' }),
  D('diagnose sys ha reset-uptime ...', undefined, { reason: 'triggers an HA failover' }),
  D('diagnose vpn {tunnel {flush|up|down|reset}|ike gateway {clear|flush}|ike restart} ...', undefined, { reason: 'tears down or brings up VPN tunnels' }),
  B('diagnose {test|hardware test|disktest|fdsm ...} ...', undefined, { reason: 'tests restart daemons or stress hardware' }),
  // Phase 8 A-L7: it sends the typed user name and password to the server; whatever the model puts there leaves.
  C('diagnose test authserver ...', undefined, { reason: 'sends a typed credential to an authentication server' }),
  D('diagnose sniffer packet ...', 'Packet capture', { rule: snifferCount, reason: 'packet capture loads the CPU' })
]

const CONFIG: Entry[] = [
  R('get ...', 'Get the current table or entry'),
  R('show ...', 'Show the configuration of the current table or entry'),
  C('set ...', 'Modify value'),
  D('set status down', 'Bring the interface administratively down', { reason: 'shuts the interface down: if the session runs over it, access is lost' }),
  D('set status disable', 'Disable the entry', { reason: 'disables the entry (a policy stops passing traffic): if the session depends on it, access is lost' }),
  // Lines that can remove the management access this session uses (docs/research/fortios-gaps.md §1).
  D('set allowaccess ...', 'Administrative access on the interface', { reason: 'replaces the interface\'s administrative access: leaving out the protocol this session uses locks you out' }),
  D('unset allowaccess', undefined, { reason: 'removes all administrative access from the interface' }),
  D(
    'set {trusthost1|trusthost2|trusthost3|trusthost4|trusthost5|trusthost6|trusthost7|trusthost8|trusthost9|trusthost10|ip6-trusthost1|ip6-trusthost2|ip6-trusthost3|ip6-trusthost4|ip6-trusthost5|ip6-trusthost6|ip6-trusthost7|ip6-trusthost8|ip6-trusthost9|ip6-trusthost10} ...',
    'Trusted hosts for an administrator',
    { reason: 'limits where the administrator can log in from: a range without this machine locks you out' }
  ),
  D('set {admin-sport|admin-port|admin-ssh-port|admin-telnet-port} ...', undefined, { reason: 'moves the management port: the current session or the next login can lose access' }),
  D('set vdom-mode ...', undefined, { reason: 'changing the VDOM mode logs every administrator out' }),
  C('unset ...', 'Set to default value'),
  C('edit <word>', 'Add or edit an entry'),
  C('next', 'Save changes to this entry and go to the parent table'),
  C('end', 'End and save last config', { leaves: true }),
  C('abort', 'End and discard last config', { leaves: true }),
  C('config ...', 'Configure a sub-table'),
  // Inside `config global` / `config vdom` (the only place the table exists on a VDOM-enabled box).
  B('config system {auto-script|automation-action} ...', undefined, { reason: 'auto-scripts and automation actions run stored CLI (including deny-listed execute commands)' }),
  C('append ...'),
  C('select ...'),
  C('unselect ...'),
  C('clear ...'),
  C('rename ...'),
  C('move ...'),
  C('clone ...'),
  D('delete ...', 'Delete an entry', { reason: 'deletes an object (and anything that depends on it)' }),
  B('purge', 'Delete all entries in this table', { reason: '"purge" deletes the whole table and can lock you out' })
]

const PIPE: Entry[] = [R('grep ...', 'Filter output (-i -v -c -f -A n -B n)')]

const HELP: Record<string, string> = {
  get: 'Get dynamic and system information',
  show: 'Show configuration',
  execute: 'Execute static commands',
  diagnose: 'Diagnose facility',
  config: 'Configure objects',
  tree: 'Tree command',
  grep: 'Filter output',
  purge: 'Delete all entries in this table'
}

export const FORTIOS_TREES = {
  exec: { entries: EXEC, help: HELP },
  config: { entries: CONFIG, help: HELP },
  pipe: { entries: PIPE, help: HELP }
} satisfies Record<string, TreeSource>
