import { B, C, D, N, R, type Entry, type TreeSource } from '../dsl'
import type { ArgRule } from '../types'

/** Juniper Junos command trees (docs/research/cli-juniper-junos.md). Modes: exec = operational, config = configuration. */

const IFOPTS = '{terse|descriptions|extensive|detail|brief|statistics|media|terse routing-instance ...|diagnostics optics}'

/** A bare `delete` at [edit] deletes the whole configuration. */
export const bareDelete: ArgRule = (args) =>
  args.length ? undefined : { risk: 'blocked', reason: 'a bare "delete" removes the entire configuration at this level' }

/**
 * Scan a `set`/`edit`/`activate` path wherever it sits (top level, relative to an `edit` level,
 * or inside `groups`): stored automation is refused and a trailing `disable` needs confirmation.
 */
const AUTOMATION = new Set(['event-options', 'scripts', 'execute-commands', 'event-script'])
export const configPath: ArgRule = (args) => {
  const words = args.map((a) => a.toLowerCase())
  if (words.some((w) => AUTOMATION.has(w))) return { risk: 'blocked', reason: 'event policies and scripts run stored CLI or code on the device' }
  if (words.at(-1) === 'disable') return { risk: 'disruptive', reason: 'disables the interface or protocol at this level: if the session runs over it, access is lost' }
  return undefined
}

const SHOW: Entry[] = [
  N('show', 'Show system information', { container: true }),
  R('show interfaces [<if>] ...', 'Show interface information'),
  R(`show interfaces ${IFOPTS} [<if>] ...`),
  R(`show interfaces <if> ${IFOPTS} ...`),
  R('show bgp {summary|neighbor [<nbr>]|group [{brief|<word>}]|replication|bmp} ...', 'Show BGP information'),
  R('show route [{<ip>|<prefix>}] [{exact|longer|orlonger|best|detail|extensive|terse|brief|active-path|hidden|all|table <word>|protocol <word>}] ...', 'Show routing table information'),
  R('show route {summary|instance [{detail|brief|<vrf>}]|receive-protocol bgp <nbr>|advertising-protocol bgp <nbr>|forwarding-table ...|table <word>|protocol <word>|terse|community ...|aspath-regex ...|next-hop ...|label ...} ...'),
  R('show ospf {neighbor|interface|database|overview|route|statistics|log} ...', 'Show OSPF information'),
  R('show ospf3 {neighbor|interface|database|overview} ...'),
  R('show isis {adjacency|database|interface|overview|route} ...'),
  R('show ldp {neighbor|session|database|interface} ...'),
  R('show mpls {lsp|interface|label ...} ...'),
  R('show rsvp {session|interface|neighbor} ...'),
  R('show arp [{no-resolve|interface <if>|hostname ...|vpn ...}] ...', 'Show system Address Resolution Protocol table entries'),
  R('show ipv6 neighbors ...'),
  R('show ethernet-switching {table|interface|statistics ...} ...'),
  R('show vlans [{<word>|brief|detail|extensive}] ...'),
  R('show bridge {domain|mac-table} ...'),
  R('show lldp [{neighbors [interface <if>]|local-information|statistics}] ...'),
  R('show lacp {interfaces|statistics} ...'),
  R('show version [{detail|brief|invoke-on ...}] ...', 'Show software process revision levels'),
  R('show chassis {hardware|alarms|routing-engine|environment|fpc [pic-status]|cluster ...|fan|power|temperature-thresholds|craft-interface|mac-addresses|pic ...} ...'),
  R('show system {alarms|uptime|users|commit|storage|processes [extensive]|information|boot-messages|core-dumps|license|connections|statistics ...|buffers|queues|virtual-memory|memory|ntp ...|rollback ...|configuration ...|login ...|services ...|snapshot} ...'),
  R('show log [<word>] ...', 'Show contents of a log file'),
  R('show configuration ...', 'Show current configuration'),
  R('show firewall [{filter <filter>|counter ...|log|prefix-action-stats ...}] ...'),
  R('show bfd session ...'),
  R('show virtual-chassis ...'),
  R('show security {flow session ...|zones [terse]|policies ...|nat ...|ike ...|ipsec ...|screen ...|match-policies ...|alarms ...} ...'),
  R('show policy [<policy>] ...'),
  R('show pfe {statistics ...|terse} ...'),
  R('show class-of-service ...'),
  R('show snmp ...'),
  R('show ntp {associations|status} ...'),
  R('show cli [{history|authorization|commands|directory}] ...'),
  R('show host <host>'),
  R('show services ...'),
  R('show dhcp ...'),
  R('show evpn ...'),
  R('show multicast ...'),
  R('show pim ...'),
  R('show igmp ...'),
  R('show vrrp ...'),
  R('show poe ...'),
  R('show krt ...'),
  R('show task ...'),
  R('show subscribers ...'),
  R('show interfaces queue ...'),
  R('show spanning-tree ...'),
  R('show l2circuit ...'),
  R('show l2vpn ...'),
  R('show route-instance ...'),
  R('show validation ...'),
  R('show chassis cluster {status|interfaces|statistics} ...')
]

const EXEC: Entry[] = [
  ...SHOW,
  ...['request', 'restart', 'start', 'file', 'op', 'test', 'telnet', 'ssh', 'ftp', 'save', 'load', 'diagnose'].map((h) => B(`${h} ...`, undefined, { reason: `"${h}" is on the deny-list` })),
  // Count, size and the never-ending form without a count: packages/cli-model probe.ts (via the guard).
  R('ping <host> ...', 'Ping remote target'),
  R('traceroute <host> ...', 'Trace route to remote host'),
  R('help ...', 'Provide help information'),
  C('mtrace ...'),
  C('clear ...', 'Clear information in the system'),
  C('clear interfaces statistics ...'),
  D('clear bgp ...', undefined, { reason: 'resets BGP sessions (all peers if no address is given)' }),
  D('clear bgp neighbor [<nbr>] ...', 'Clear BGP neighbors', { reason: 'resets BGP sessions (all peers if no address is given)' }),
  C('clear bgp neighbor <nbr> {soft|soft-inbound|soft-minimum-igp} ...'),
  D('clear {ospf|ospf3|isis|ldp|rsvp|arp|ethernet-switching|security|ipv6|route|lacp|log|mpls} ...', undefined, { reason: 'resets protocol or forwarding state' }),
  B('clear system ...', undefined, { reason: '"clear system" cancels commits or kills login sessions' }),
  C('configure', 'Manipulate software configuration information', { enters: 'config' }),
  // Hopline's own wrapper: a private candidate never commits other users' work.
  C('configure private', 'Work in a private candidate configuration', { enters: 'config' }),
  B('configure {exclusive|dynamic|batch} ...', undefined, { reason: 'exclusive/dynamic/batch configuration modes lock or discard other users\' work' }),
  C('edit', 'Edit configuration (alias of configure)', { enters: 'config' }),
  C('exit'),
  C('quit'),
  C('monitor ...'),
  B('monitor {traffic|interface|start|list|stop} ...', undefined, { reason: 'monitor commands never terminate or write files' }),
  C('set ...'),
  C('set cli {screen-length <0-100000>|screen-width <0-1024>|complete-on-space {on|off}|timestamp ...|idle-timeout ...|terminal ...|prompt ...|directory ...}', 'Set CLI properties'),
  B('set {date|chassis} ...', undefined, { reason: 'changes the system clock or chassis state' })
]

const PIPE: Entry[] = [
  R('match <regex>', 'Show only text that matches a pattern'),
  R('except <regex>', 'Show only text that does not match a pattern'),
  R('count', 'Count occurrences'),
  R('no-more', "Don't paginate output"),
  R('display [{set [relative]|json|xml [rpc]|inheritance ...|detail|omit|changed|commit-scripts ...|rfc5424|translation-scripts ...|annotation}] ...', 'Show additional kinds of information'),
  R('find <regex>', 'Search for first occurrence of pattern'),
  R('last [<n>]', 'Display end of output only'),
  R('trim <n>', 'Trim specified number of columns from start of line'),
  R('resolve ...', 'Resolve IP addresses'),
  R('compare ...', 'Compare configuration changes with prior version'),
  B('save ...', 'Save output text to file', { reason: '"| save" writes a file' }),
  B('append ...', 'Append output text to file', { reason: '"| append" writes a file' }),
  B('tee ...', 'Write to standard output and file', { reason: '"| tee" writes a file' }),
  B('refresh ...', 'Refresh a continuous display of the command', { reason: '"| refresh" never terminates' }),
  B('request ...', 'Make system-level requests', { reason: '"| request message" sends to other users' }),
  B('hold', 'Hold text without exiting the --More-- prompt', { reason: '"| hold" keeps the pager open forever' })
]

const CONFIG: Entry[] = [
  C('run', 'Run an operational-mode command', { exec: 'exec', container: true }),
  C('set ...', 'Set a parameter', { rule: configPath }),
  D('set interfaces <word> [unit <word>] disable', undefined, { reason: 'shuts the interface down: if the session runs over it, access is lost' }),
  C('set {interfaces|protocols|policy-options|routing-options|system|vlans|firewall|security|routing-instances|snmp|chassis|class-of-service|services|forwarding-options|groups|apply-groups} ...'),
  // Stored automation runs CLI later, as on the other platforms' deny-lists (IOS EEM, kron, aliases).
  B('{set|activate} event-options ...', undefined, { reason: 'event policies run stored CLI when an event fires' }),
  B('{set|activate} system scripts ...', undefined, { reason: 'op, commit and event scripts run stored code on the device' }),
  // The same hierarchies reached relative to an `edit` level (the model keeps no edit path).
  B('edit event-options ...', undefined, { reason: 'event policies run stored CLI when an event fires' }),
  B('edit {system scripts|scripts} ...', undefined, { reason: 'op, commit and event scripts run stored code on the device' }),
  B('{set|activate} scripts ...', undefined, { reason: 'op, commit and event scripts run stored code on the device' }),
  D('set [<word>] [unit <word>] disable', undefined, { reason: 'disables the interface or protocol at this level: if the session runs over it, access is lost' }),
  C('delete ...', 'Delete a data element', { rule: bareDelete }),
  D('delete {protocols|routing-options|interfaces|routing-instances|security|system|vlans|policy-options|firewall} ...', undefined, { reason: 'deletes a whole configuration hierarchy' }),
  C('delete {interfaces|protocols|policy-options|firewall|vlans|system|security|routing-instances|routing-options} <word> ...'),
  C('deactivate ...', 'Add the inactive tag to a statement'),
  C('activate ...', 'Remove the inactive tag from a statement', { rule: configPath }),
  C('edit ...', 'Edit a sub-element', { rule: configPath }),
  // `top <command>` and `up [<n>] <command>` run a configuration command at another level: classify it.
  C('up [<n>]', 'Exit one level of configuration hierarchy', { exec: 'config' }),
  C('top', 'Exit to top level of configuration', { exec: 'config' }),
  C('exit [configuration-mode]', 'Exit from this level', { leaves: true }),
  C('quit', 'Quit from this level', { leaves: true }),
  C('commit [{check|confirmed [<1-65535>]|comment <line>|synchronize|and-quit|at <word>}] ...', 'Commit current set of changes'),
  C('commit and-quit ...', undefined, { leaves: true }),
  // `rollback` / `rollback 0` only discard the uncommitted candidate (back to the active config);
  // `rollback <1-49>` and `rollback rescue` load an older configuration that the next commit applies.
  C('rollback', 'Discard uncommitted changes (same as rollback 0)'),
  C('rollback 0', 'Discard uncommitted changes'),
  D('rollback <1-49> ...', 'Roll back to previous committed configuration', { reason: 'replaces the candidate with an older configuration' }),
  D('rollback rescue ...', 'Load the rescue configuration', { reason: 'replaces the candidate with the rescue configuration' }),
  B('load {override|factory-default} ...', undefined, { reason: 'replaces the whole configuration' }),
  D('load {merge|replace|set|update|patch} ...', 'Load configuration from ASCII file or terminal', { reason: 'loads configuration from a file' }),
  D('wildcard ...', undefined, { reason: 'wildcard deletes match many statements' }),
  C('annotate ...'),
  C('copy ...'),
  C('rename ...'),
  C('insert ...'),
  D('replace ...', undefined, { reason: '"replace pattern" rewrites matching statements everywhere' }),
  C('protect ...'),
  C('unprotect ...'),
  R('show ...', 'Show a parameter'),
  R('status', 'Show users currently editing configuration'),
  R('help ...'),
  B('save ...', 'Save configuration to ASCII file', { reason: 'writes a file' })
]

const HELP: Record<string, string> = {
  show: 'Show system information',
  interfaces: 'Show interface information',
  terse: 'Display terse output',
  descriptions: 'Display interface description strings',
  extensive: 'Display extensive output',
  bgp: 'Show BGP information',
  summary: 'Display BGP summary information',
  neighbor: 'Show BGP neighbors',
  route: 'Show routing table information',
  ospf: 'Show OSPF information',
  arp: 'Show system Address Resolution Protocol table entries',
  'no-resolve': "Don't attempt to print addresses symbolically",
  lldp: 'Show LLDP information',
  neighbors: 'Show neighbor information',
  version: 'Show software process revision levels',
  chassis: 'Show chassis information',
  system: 'Show system information',
  configuration: 'Show current configuration',
  log: 'Show contents of a log file',
  request: 'Make system-level requests',
  restart: 'Restart software process',
  start: 'Start shell',
  file: 'Perform file operations',
  clear: 'Clear information in the system',
  configure: 'Manipulate software configuration information',
  monitor: 'Show real-time debugging information',
  set: 'Set CLI properties, date/time, craft interface message',
  ping: 'Ping remote target',
  traceroute: 'Trace route to remote host',
  security: 'Show security information',
  vlans: 'Show VLAN information',
  'ethernet-switching': 'Show Ethernet-switching information',
  firewall: 'Show firewall information',
  run: 'Run an operational-mode command',
  commit: 'Commit current set of changes',
  rollback: 'Roll back to previous committed configuration',
  delete: 'Delete a data element',
  edit: 'Edit a sub-element',
  load: 'Load configuration from ASCII file',
  match: 'Show only text that matches a pattern',
  except: 'Show only text that does not match a pattern',
  display: 'Show additional kinds of information',
  hold: 'Hold text without exiting the --More-- prompt',
  save: 'Save output text to file'
}

export const JUNOS_TREES = {
  exec: { entries: EXEC, help: HELP },
  config: { entries: CONFIG, help: HELP },
  pipe: { entries: PIPE, help: HELP }
} satisfies Record<string, TreeSource>
