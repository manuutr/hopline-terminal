# Neighbors and change check

The device panel docks to the right of the terminal and reads the device in the focused tab. It has two views:

- **Neighbors** lists the device's CDP and LLDP links: the local port, the neighbor, the neighbor's port, its platform and management address.
- **Change check** takes a snapshot before you change the device by hand, then reads again and tells you what is different.

Open it from **Neighbors** in the status bar, **Session → CDP/LLDP neighbors** or **Session → Change check…**, or the command palette. It needs a connected tab.

Both views send only read-only show commands, on the tab you are looking at. They go through the same guard as snippets and multi-device runs: each command is classified for the tab's platform and refused unless it is read-only, and the output is redacted. Each command is recorded in the audit log, labelled **neighbors** or **change check**. You see the commands and their output in the terminal, as if you had typed them.

Nothing is saved to disk. The panel describes the device right now, for you; it is not an inventory, a map of the network or a change record.

## Neighbors

![The device panel beside the terminal, listing three CDP and LLDP links of core-sw1](img/neighbors-panel.png)

Opening the view reads the neighbors once. **Refresh** reads them again.

- Each row is one link. When CDP and LLDP both report the same cable, the row shows **CDP + LLDP**. Two cables to the same switch are two rows.
- Ports use the usual short names (`Gi1/0/1`, `Te1/1/1`).
- When a neighbor looks like one of your saved sessions (by name, host or management address), the row has **Connect**, which opens that session. Other neighbors show **not saved**. Hopline never adds them to your sessions.
- If one of the commands fails (CDP disabled, for example), the panel says which one and why, and lists what the other command found.

Neighbor names come from the device and are shown as plain text, cut to 64 characters. They are never sent to the assistant from this view.

| Platform | Commands |
| --- | --- |
| IOS, IOS XE, Catalyst 9800, NX-OS, IOS XR | `show cdp neighbors detail`, `show lldp neighbors detail` |
| EOS | `show lldp neighbors detail` |
| Junos | `show lldp neighbors` |
| PAN-OS | `show lldp neighbors all` |

Other platforms show "Hopline has no neighbor commands for this platform".

## Change check

![A change check after shutting Gi1/0/3: Interfaces changed, the other checks unchanged](img/change-check.png)

1. Open **Change check**, untick any check you do not need, and choose **Take before snapshot**. Hopline reads interfaces, BGP peers, OSPF neighbors and the routing table, using each platform's own commands. Your choice of checks is remembered on this computer. **Stop** ends a read: the command running on the device is interrupted, the rest are not sent, and no snapshot is kept.
2. Make your change in the terminal. Leave configuration mode when you are done (`end`): show commands only run at the exec prompt, and the panel says so if you compare too early.
3. Choose **Compare now**. The findings at the top list what is gone, what changed and what is new, most important first. Each check below says **no change**, **changed**, **could not compare** or **not available**.

You can compare as often as you like; the before snapshot stays until you choose **Retake before** or **Discard**, or quit Hopline. It is kept in memory for the session, so it survives a window reload but not a restart.

How rows are compared:

- Rows are matched by what identifies them: the port, the BGP peer, the OSPF neighbor and interface, or the prefix and length. Routes with several next hops are compared as a group.
- Timers, message counters and queue depths are ignored. A BGP prefix count that moves while the peer stays up is noted but not counted as a change. A count that turns into `Idle` or `Active` is, and so is a peer whose uptime went down (it reset and came back) or whose flap count went up.
- For a prefix with several next hops, the finding names the paths that went and came.
- When no bundled template parses the output, the check compares the text with clocks and counters masked, and says **compared as text**.

Hopline never reports "no change" for something it could not read. A command that fails after the change, output larger than Hopline keeps (64 KB), or a check missing from one snapshot shows **could not compare**, at the top of the findings. A full routing table on a router with about 900 or more routes is too large: the before snapshot marks it **too large**, so discard and leave it out. A command that fails both times (for example `show ip bgp summary` on a device without BGP) shows **not available**.

If the prompt shows a different hostname than when the snapshot was taken (a nested SSH or Telnet hop), the comparison is refused.
